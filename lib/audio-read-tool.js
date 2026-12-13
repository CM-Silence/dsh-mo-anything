import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createAudioInference } from './audio-inference.js';
import { INSTALL_TIMEOUT, prepareReader, readerInstallParameter } from './reader-setup.js';
import { createImageQueue } from './image-queue.js';
import { mediaProcessRunner, resolveMediaInput } from './local-media.js';

const MODES = ['probe', 'events', 'transcribe'];
const LANGUAGES = ['auto', 'zh', 'yue', 'en', 'ja', 'ko'];
const TIMEOUT = 90_000;
const MAX_SECONDS = { events: 120, transcribe: 180 };
const SAMPLE_RATE = 16_000;
const LOCAL_INPUT = ['-protocol_whitelist', 'file,pipe', '-format_whitelist',
  'wav,mp3,flac,aac,ogg,aiff,caf,ac3,eac3,amr,ape,au,mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpegts,mpeg,flv,asf'];

const finite = (value) => value != null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null;

function parseRequest(args) {
  const input = typeof args?.input === 'string' ? args.input.trim() : '';
  if (!input || input.includes('\0') || /^(?:https?|file|rtsp|data|concat):/i.test(input)) {
    throw new Error('请提供本地音频、视频文件或 DSH 附件的路径。');
  }
  const { mode = 'events', language = 'auto', delivery = 'text', from, to } = args;
  const validTime = (value) => value === undefined || (typeof value === 'number' && Number.isFinite(value) && value >= 0);
  if (!MODES.includes(mode)) throw new Error('请选择 probe、events 或 transcribe。');
  if (!LANGUAGES.includes(language)) throw new Error('请选择支持的转写语言。');
  if (delivery !== 'text' && (delivery !== 'file' || mode !== 'transcribe')) throw new Error('转写支持 text 或 file 交付方式。');
  if (!validTime(from) || !validTime(to) || (from !== undefined && to !== undefined && to <= from)) {
    throw new Error('请指定有效的音频时间区间，单位为秒。');
  }
  return { input, mode, language: language === 'yue' ? 'zh' : language, delivery, from, to };
}

async function probeAudio(input, run) {
  const { data } = await run('ffprobe', ['-v', 'error', '-max_alloc', '134217728', ...LOCAL_INPUT,
    '-show_entries', 'format=duration,start_time:stream=index,codec_type,codec_name,sample_rate,channels,start_time,duration:stream_disposition=default',
    '-of', 'json', '-i', input]);
  const probe = JSON.parse(data.toString('utf8'));
  const tracks = (probe.streams ?? []).filter((stream) => stream.codec_type === 'audio');
  const track = tracks.find((item) => item.disposition?.default) ?? tracks[0];
  if (!track || !Number.isInteger(track.index)) throw new Error('该文件没有可读取的音轨。');
  const start = Math.max(0, (finite(track.start_time) ?? 0) - (finite(probe.format?.start_time) ?? 0));
  const length = finite(track.duration);
  const end = length > 0 ? start + length : finite(probe.format?.duration);
  return { stream: track.index, start, end: end > start ? end : null, sampleRate: finite(track.sample_rate),
    channels: track.channels ?? null, codec: track.codec_name ?? null };
}

async function decodeAudio(input, audio, request, run) {
  const from = Math.max(request.from ?? 0, audio.start);
  const wanted = Math.min(request.to ?? Infinity, audio.end ?? Infinity);
  const to = Math.min(wanted, from + MAX_SECONDS[request.mode]);
  if (to <= from) throw new Error('指定的区间内没有音频。');
  const { data } = await run('ffmpeg', ['-hide_banner', '-nostdin', '-v', 'error', '-max_alloc', '134217728',
    '-threads', '2', ...LOCAL_INPUT, '-ss', String(from), '-i', input, '-map', `0:${audio.stream}`,
    '-vn', '-sn', '-dn', '-t', String(to - from), '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 'f32le', 'pipe:1'],
  { output: (Math.ceil((to - from) * SAMPLE_RATE) + 16) * 4 });
  if (!data.length || data.length % 4) throw new Error('指定的区间内没有可解码的音频。');
  const samples = new Float32Array(data.buffer, data.byteOffset, data.length / 4);
  const actualEnd = from + samples.length / SAMPLE_RATE;
  return { samples, from, to: Math.round(actualEnd * 1000) / 1000,
    partial: (Number.isFinite(wanted) ? wanted : to) - actualEnd > 0.05 || (!Number.isFinite(wanted) && actualEnd >= to - 0.05) };
}

async function saveTranscript(host, exec, { segments, moreText }, signal) {
  const directory = path.join(host.cwd(exec) || path.join(host.directory, 'out'), 'transcripts');
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, `transcript-${randomUUID()}.txt`);
  const text = segments.map(({ from, to, text }) => `[${from.toFixed(3)} – ${to.toFixed(3)} s] ${text}`).join('\n');
  try {
    await writeFile(file, (text || '未识别到语音。') + '\n', { flag: 'wx', signal });
    signal.throwIfAborted();
  } catch (error) {
    if (error.code !== 'EEXIST') await rm(file, { force: true }).catch(() => {});
    throw error;
  }
  host.present?.(exec, file, '语音转写');
  return { path: file, segmentCount: segments.length, moreText };
}

export function audioReadTool(ctx, host) {
  const queue = createImageQueue({ concurrency: 1, maxWaiting: 4, taskLabel: '音频读取' });
  const inferAudio = createAudioInference(ctx);
  return {
    name: 'mo_audio_read',
    description: 'Read a local audio file, DSH attachment, or video soundtrack on request. You may also inspect relevant user uploads when Proactive reading is on. Only inspect generated audio if the user asks. Use probe for metadata, events for approximate common sound labels, and transcribe for speech. Use delivery:file when the user asks for a transcript document, or delivery:text for preparatory reads or spoken-content questions. Use from/to to focus the read. A bounded result covers only the returned range. All inference runs locally. Load mo-audio-read only for needed guidance missing from context.',
    parameters: { type: 'object', additionalProperties: false, required: ['input'], properties: {
      input: { type: 'string', description: 'Local media file path or DSH attachment path.' },
      request_install: readerInstallParameter,
      mode: { type: 'string', enum: MODES, description: 'Defaults to events.' },
      from: { type: 'number', description: 'Start in seconds relative to file playback.' },
      to: { type: 'number', description: 'End in seconds. Events cover up to 120 seconds, transcribe up to 180 seconds per call.' },
      language: { type: 'string', enum: LANGUAGES, description: 'Speech language for transcribe. Defaults to auto. Cantonese (yue) uses Chinese mode and may produce standard written Chinese.' },
      delivery: { type: 'string', enum: ['text', 'file'], description: 'Transcript delivery. File delivery shows the full transcript to the user and returns its path.' }
    } },
    output: { schema: { type: 'object', required: ['mode', 'audio'], properties: {
      mode: { type: 'string', enum: MODES }, audio: { type: 'object' }, range: { type: 'array', items: { type: 'number' } },
      partial: { type: 'boolean' }, windowSeconds: { type: 'number' }, moreEvents: { type: 'boolean' },
      events: { type: 'array', items: { type: 'object' } }, moreText: { type: 'boolean' }, segments: { type: 'array', items: { type: 'object' } },
      path: { type: 'string' }, segmentCount: { type: 'integer' }
    } }, render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }] },
    timeoutMs: INSTALL_TIMEOUT,
    async execute(args, exec = {}) {
      const request = parseRequest(args);
      const timeout = (args.request_install === true ? INSTALL_TIMEOUT : TIMEOUT) - 1000;
      const signal = host.makeSignal(exec, timeout) ?? AbortSignal.timeout(timeout);
      const { file, cwd } = await resolveMediaInput(ctx, host, exec, request.input, signal);
      const { files, runtime, commands } = await prepareReader(ctx, exec, {
        directory: host.directory, mode: request.mode, requestInstall: args.request_install, signal
      });
      const run = mediaProcessRunner({ cwd, signal, subprocess: ctx.get?.('subprocess'), commands });
      const release = await queue.acquire(signal);
      try {
        const audio = await probeAudio(file, run);
        const { stream, ...metadata } = audio;
        if (request.mode === 'probe') return { mode: 'probe', audio: metadata };
        const { samples, from, to, partial } = await decodeAudio(file, audio, request, run);
        const result = await inferAudio({ mode: request.mode, samples, offset: from, files, runtime, language: request.language, delivery: request.delivery }, signal);
        const output = request.delivery === 'file' ? await saveTranscript(host, exec, result, signal) : result;
        return { mode: request.mode, audio: metadata, range: [from, to], partial, ...output };
      } finally {
        release();
      }
    }
  };
}
