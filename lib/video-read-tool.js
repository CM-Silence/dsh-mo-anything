import { mediaProcessRunner, resolveMediaInput } from './local-media.js';
import { INSTALL_TIMEOUT, prepareReader, readerInstallParameter } from './reader-setup.js';
import { createImageQueue } from './image-queue.js';
import { MAX_VIDEO_DETAILS, MAX_VIDEO_SAMPLES, probeVideo, readVideoImages } from './video-read.js';

const NAME = 'mo_video_read';
const TIMEOUT = 90_000;
const MODES = ['probe', 'scan', 'frames'];
const scanParameters = ['from', 'to', 'samples'];

function validateRequest(args) {
  if (typeof args?.input !== 'string' || !args.input.trim()) throw new Error('请提供要读取的视频文件路径。');
  const input = args.input.trim();
  if (input.includes('\0') || /^(?:https?|file|rtsp|data|concat):/i.test(input)) {
    throw new Error('请先将视频保存为本地文件，或作为 DSH 附件提供路径。');
  }
  const mode = args.mode ?? (args.times === undefined ? 'scan' : 'frames');
  if (!MODES.includes(mode)) throw new Error('请为视频读取选择 probe、scan 或 frames。');
  if (mode !== 'scan' && scanParameters.some((key) => args[key] !== undefined)) {
    throw new Error('from、to 和 samples 用于 scan 模式。');
  }
  if (mode !== 'frames' && (args.times !== undefined || args.width !== undefined)) {
    throw new Error('times 和 width 用于 frames 模式。');
  }
  const number = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  if (mode === 'frames' && (!Array.isArray(args.times) || !args.times.length || args.times.length > MAX_VIDEO_DETAILS
    || !args.times.every(number))) throw new Error(`请在 times 中提供 1 至 ${MAX_VIDEO_DETAILS} 个非负秒数。`);
  if (args.width !== undefined && (!Number.isInteger(args.width) || args.width < 64 || args.width > 1280)) {
    throw new Error('精确帧的最长边上限必须是 64 到 1280 像素。');
  }
  if (args.samples !== undefined && (!Number.isInteger(args.samples) || args.samples < 1 || args.samples > MAX_VIDEO_SAMPLES)) {
    throw new Error(`宫格采样数必须是 1 到 ${MAX_VIDEO_SAMPLES}。`);
  }
  if ((args.from !== undefined && !number(args.from)) || (args.to !== undefined && !number(args.to))) {
    throw new Error('视频区间需要非负秒数。');
  }
  return { ...args, input, mode };
}

function samplingRequest(request, video, limits) {
  if (request.mode === 'frames') {
    if (request.times.some((at) => at < video.start - 0.00001 || (video.duration != null && at > video.duration))) {
      throw new Error(`定点时间应在视频画面范围内，起点 ${video.start} 秒${video.duration ? `，终点 ${video.duration} 秒` : ''}。`);
    }
    const times = [...new Set(request.times)];
    if (limits.maxImagesPerMessage && times.length > limits.maxImagesPerMessage) {
      throw new Error(`当前宿主单次最多回传 ${limits.maxImagesPerMessage} 张帧图。请减少 times 中的时间点。`);
    }
    return { mode: 'frames', times, width: request.width };
  }
  const from = Math.max(request.from ?? 0, video.start);
  const to = Math.min(request.to ?? video.duration ?? Infinity, video.duration ?? Infinity);
  if (!Number.isFinite(to) || to <= from) throw new Error('请选择有效的视频区间。无法获知时长的视频需指定 to。');
  const count = request.samples ?? Math.min(8, Math.max(2, Math.ceil((to - from) / 2)));
  return { mode: 'scan', from, to, count };
}

async function imageStore(ctx, exec, signal) {
  const attachments = ctx.get?.('attachments');
  if (typeof attachments?.saveImage !== 'function' || !attachments.imageLimits?.mediaTypes?.includes('image/png')) {
    throw new Error('当前宿主的附件服务无法回传视频帧。');
  }
  const llm = ctx.get?.('llm');
  const routed = exec?.agent?.session?.requestHeader?.()?.config;
  const provider = routed?.provider ?? exec?.agent?.options?.provider;
  const model = routed?.model ?? exec?.agent?.options?.model;
  const modelInfo = provider && model && await llm?.resolveModelInfo?.(provider, model, signal);
  if (!modelInfo?.inputModalities?.includes('image')) {
    throw new Error('请切换到支持图片输入的对话模型来查看视频画面。');
  }
  return attachments;
}

function renderVideoRead(_args, value) {
  const { sheet, frames, ...summary } = value;
  const pictures = new Map();
  for (const { at, image } of frames ?? []) if (!pictures.has(at)) pictures.set(at, { image, index: pictures.size + 1 });
  const shared = frames && pictures.size !== frames.length;
  const text = { ...summary, ...(frames && { frames: frames.map(({ at, requestedAt }) => ({ at, requestedAt,
    ...(shared && { imageIndex: pictures.get(at).index }) })) }) };
  return [{ type: 'text', text: JSON.stringify(text) },
    ...(sheet ? [{ type: 'image', attachment: sheet }] : []),
    ...Array.from(pictures.values(), ({ image }) => ({ type: 'image', attachment: image }))];
}

export function videoReadTool(ctx, host) {
  const queue = createImageQueue({ concurrency: 1, maxWaiting: 4, taskLabel: '视频读取' });
  return {
    name: NAME,
    description: 'Read a user-specified local video or DSH video attachment on request. You may also inspect relevant user uploads when Proactive reading is on. Use probe for duration or media metadata (no images). Use scan for a broad visual question: one contact sheet, with actual frame times in row-major order. Use times for a known moment, small on-screen text, or fine actions: returns larger individual frames. Narrow the range or request one exact moment before adding more images. Snapshots do not prove what happened between them. Audio and subtitle tracks are detected but not read. Only inspect a generated video when the user asks you to check its content. Load mo-video-read only for needed guidance missing from context.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['input'],
      properties: {
        input: { type: 'string', description: 'Local video file path or the path of a DSH video attachment.' },
        request_install: readerInstallParameter,
        mode: { type: 'string', enum: MODES, description: 'Defaults to scan, or frames when times is supplied.' },
        from: { type: 'number', description: 'Scan start in seconds (non-negative).' },
        to: { type: 'number', description: 'Scan end in seconds (non-negative).' },
        samples: { type: 'integer', description: `Maximum scan cells (1–${MAX_VIDEO_SAMPLES}). Defaults to 2–8 based on duration.` },
        times: { type: 'array', items: { type: 'number' },
          description: `1–${MAX_VIDEO_DETAILS} non-negative playback times in seconds. Shared frames use a one-based imageIndex.` },
        width: { type: 'integer', description: 'Longest edge limit for exact frames (64–1280 pixels). Defaults to 960.' }
      }
    },
    output: {
      schema: { type: 'object', required: ['mode', 'video'], properties: {
        mode: { type: 'string', enum: MODES }, video: { type: 'object' }, sampling: { type: 'string' },
        range: { type: 'array', items: { type: 'number' } }, times: { type: 'array', items: { type: 'number' } },
        columns: { type: 'integer' }, sheet: { type: 'object' }, frames: { type: 'array', items: { type: 'object' } }
      } },
      render: renderVideoRead
    },
    timeoutMs: INSTALL_TIMEOUT,
    async execute(args, exec = {}) {
      const request = validateRequest(args);
      const timeout = (args.request_install === true ? INSTALL_TIMEOUT : TIMEOUT) - 1000;
      const signal = host.makeSignal(exec, timeout) ?? AbortSignal.timeout(timeout);
      const attachments = request.mode === 'probe' ? null : await imageStore(ctx, exec, signal);
      const { file: input, cwd } = await resolveMediaInput(ctx, host, exec, request.input, signal);
      const { commands } = await prepareReader(ctx, exec, {
        directory: host.directory, mode: request.mode, requestInstall: args.request_install, signal
      });
      const run = mediaProcessRunner({ cwd, signal, subprocess: ctx.get?.('subprocess'), commands });
      const release = await queue.acquire(signal);
      try {
        const video = await probeVideo(input, run);
        const { stream, codedPixels, ...metadata } = video;
        if (!attachments) return { mode: 'probe', video: metadata };
        const sampling = samplingRequest(request, video, attachments.imageLimits);
        const result = await readVideoImages(input, video, sampling, { run, signal, limits: attachments.imageLimits });
        const commit = (png, name) => {
          signal.throwIfAborted();
          return attachments.saveImage({ data: png, mediaType: 'image/png', name });
        };
        if (result.sheet) {
          const sheet = await commit(result.sheet, 'video-overview.png');
          signal.throwIfAborted();
          return { mode: 'scan', video: metadata, range: [sampling.from, sampling.to], sampling: result.sampling,
            columns: result.columns, times: result.times, sheet };
        }
        const frames = [];
        const images = new Map();
        for (const { at, requestedAt, png } of result.frames) {
          if (!images.has(at)) images.set(at, await commit(png, `video-frame-${at.toFixed(3)}s.png`));
          frames.push({ at, requestedAt, image: images.get(at) });
        }
        signal.throwIfAborted();
        return { mode: 'frames', video: metadata, frames };
      } finally {
        release();
      }
    }
  };
}
