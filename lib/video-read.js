import { encodePng, resizeRgba } from './png-scale.js';

const MIB = 1024 * 1024;
const DEMUXERS = 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpegts,mpeg,flv,asf,ogg';
const LOCAL_INPUT = ['-protocol_whitelist', 'file,pipe', '-format_whitelist', DEMUXERS];
const SCENE_SCAN_SECONDS = 90;
const SCENE_SCAN_PIXELS = 1920 * 1080;
const DETAIL_PIXELS = 640_000;
const SHEET_PIXELS = 512_000;
const MAX_LONG_EDGE = 1280;
const MAX_ALLOCATION = String(128 * MIB);
export const MAX_VIDEO_SAMPLES = 12;
export const MAX_VIDEO_DETAILS = 4;

function numberOrNull(value) {
  return value !== '' && value != null && Number.isFinite(Number(value)) ? Number(value) : null;
}

function ratio(value) {
  const [numerator, denominator] = String(value || '').split(/[/:]/).map(Number);
  return numerator > 0 && denominator > 0 && Number.isFinite(numerator / denominator) ? numerator / denominator : null;
}

const rounded = (seconds) => Number(seconds.toFixed(6));

export async function probeVideo(input, run) {
  const { data } = await run('ffprobe', ['-v', 'error', '-max_alloc', MAX_ALLOCATION, ...LOCAL_INPUT,
    '-show_entries', 'format=duration,start_time:stream=index,codec_type,width,height,sample_aspect_ratio,avg_frame_rate,start_time,duration:stream_disposition=attached_pic,default:stream_side_data=rotation',
    '-of', 'json', '-i', input]);
  const probe = JSON.parse(data.toString('utf8'));
  const streams = Array.isArray(probe.streams) ? probe.streams : [];
  const videoTracks = streams.filter((stream) => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
  const stream = videoTracks.find((track) => track.disposition?.default) ?? videoTracks[0];
  if (!stream || !Number.isInteger(stream.index) || !(stream.width > 0 && stream.height > 0)) {
    throw new Error('这个文件没有可读取的视频画面。');
  }
  const fps = ratio(stream.avg_frame_rate);
  const width = stream.width * (ratio(stream.sample_aspect_ratio) || 1);
  const rotation = Number(stream.side_data_list?.find((entry) => entry.rotation !== undefined)?.rotation ?? 0);
  const turned = Math.abs(rotation % 180) === 90;
  const start = Math.max(0, (numberOrNull(stream.start_time) ?? 0) - (numberOrNull(probe.format?.start_time) ?? 0));
  const streamDuration = numberOrNull(stream.duration);
  const duration = streamDuration > 0 ? start + streamDuration : numberOrNull(probe.format?.duration);
  return {
    stream: stream.index, start, duration: duration > start ? rounded(duration) : null,
    width: Math.round(turned ? stream.height : width), height: Math.round(turned ? width : stream.height),
    fps: fps ? Number(fps.toFixed(3)) : null, codedPixels: stream.width * stream.height,
    hasAudio: streams.some((item) => item.codec_type === 'audio'),
    hasSubtitles: streams.some((item) => item.codec_type === 'subtitle')
  };
}

function ffmpegInput(input, stream, seek, duration) {
  return ['-hide_banner', '-nostdin', '-loglevel', 'info', '-nostats', '-max_alloc', MAX_ALLOCATION,
    '-filter_threads', '1', '-threads', '2', ...LOCAL_INPUT,
    ...seek, ...duration, '-copyts', '-start_at_zero', '-i', input, '-map', `0:${stream}`, '-an', '-sn', '-dn'];
}

async function detectCuts(input, video, from, to, run, signal) {
  if (to - from > SCENE_SCAN_SECONDS || video.codedPixels > SCENE_SCAN_PIXELS) return [];
  try {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
    const { log, logTruncated } = await run('ffmpeg', [
      ...ffmpegInput(input, video.stream, ['-ss', String(from)], ['-t', String(to - from)]),
      '-vf', 'scale=160:90:force_original_aspect_ratio=decrease:flags=area,scdet=t=12', '-f', 'null', '-'
    ], { deadline, diagnostics: 256 * 1024 });
    if (logTruncated) return [];
    return [...log.matchAll(/lavfi\.scd\.score:\s*([\d.]+),\s*lavfi\.scd\.time:\s*([-\d.]+)/g)]
      .map((match) => ({ score: Number(match[1]), at: Number(match[2]) }))
      .filter(({ at }) => at > from && at < to);
  } catch (error) {
    signal.throwIfAborted();
    // Scene detection is optional. The uniform overview still works on older builds.
    return [];
  }
}

function scanTimes(from, to, count, cuts) {
  const span = to - from;
  const times = Array.from({ length: count }, (_, i) => from + span * (i + 0.5) / count);
  const used = new Set();
  const scored = cuts.map((cut, i) => ({ ...cut, next: cuts[i + 1]?.at ?? to })).sort((a, b) => b.score - a.score);
  for (const { at, next } of scored) {
    if (used.size >= Math.floor(count / 2)) break;
    const position = Math.min(count - 1, Math.floor((at - from) / span * count));
    if (used.has(position)) continue;
    const end = Math.min(next, from + span * (position + 1) / count);
    // Sample inside the new shot and within its original time stratum.
    times[position] = at + Math.min(0.15, (end - at) / 2);
    used.add(position);
  }
  return { times, sampling: used.size ? 'scene+uniform' : 'uniform' };
}

function fit(width, height, maxWidth, maxHeight, maxPixels) {
  const ratio = Math.min(1, maxWidth / width, maxHeight / height, Math.sqrt(maxPixels / width / height));
  return { width: Math.max(1, Math.floor(width * ratio)), height: Math.max(1, Math.floor(height * ratio)) };
}

function layoutOf(video, count, widthLimit, pixelLimit) {
  let best;
  for (let columns = 1; columns <= count; columns++) {
    const rows = Math.ceil(count / columns);
    const cell = fit(video.width, video.height, Math.floor(widthLimit / columns) - 3, Math.floor(widthLimit / rows) - 3,
      Math.floor(pixelLimit / (columns * rows)) * 0.94);
    const sheetWidth = cell.width * columns + (columns - 1) * 2;
    const sheetHeight = cell.height * rows + (rows - 1) * 2;
    if (sheetWidth > widthLimit || sheetHeight > widthLimit || sheetWidth * sheetHeight > pixelLimit) continue;
    const area = cell.width * cell.height;
    if (!best || area > best.area) best = { ...cell, columns, area };
  }
  if (!best) throw new Error('宿主的图片尺寸上限太小，无法生成视频宫格。');
  return best;
}

async function sampleFrame(input, video, at, size, run) {
  const output = size.width * size.height * 4;
  const endPts = Math.round(at * 1_000_000) + 1;
  const start = Math.max(0, at - 0.25);
  // The nearby pass has a short time range. Buffer only scaled, single-threaded frames.
  const frameLimit = Math.floor(24 * MIB / output);
  const reverse = video.fps > 0 && Math.ceil(video.fps / 4) + 2 <= frameLimit;
  async function decode(seek, oneFrame) {
    const { data, log } = await run('ffmpeg', [
      ...ffmpegInput(input, video.stream, seek, []),
      '-vf', `settb=AVTB,trim=end_pts=${endPts}${oneFrame ? `,trim=end_frame=${frameLimit}` : ''},scale=${size.width}:${size.height}:flags=area,setsar=1,format=rgba,showinfo=checksum=0${oneFrame ? ',reverse' : ''}`,
      ...(oneFrame ? ['-frames:v', '1'] : []),
      '-fps_mode', 'passthrough', '-c:v', 'rawvideo', '-threads:v', '1', '-f', 'rawvideo', 'pipe:1'
    ], { output, lastFrame: !oneFrame });
    if (!data.length) return null;
    const last = [...log.matchAll(/\bn:\s*(\d+)\s+pts:\s*(-?\d+)\s+pts_time:/g)].at(-1);
    if (data.length !== output || !last) throw new Error('FFmpeg 返回了画面，但无法核对该帧的时间戳。');
    // VFR can pack more frames into the window than its average FPS suggests.
    if (oneFrame && Number(last[1]) + 1 >= frameLimit) return decode(seek, false);
    return { at: Math.max(0, Number(last[2])) / 1_000_000, data };
  }
  // The first pass normally decodes just a short window. Sparse VFR clips may hold an older frame.
  const nearby = await decode(['-ss', String(start)], reverse);
  return nearby ?? (at > 0.25 ? decode(['-noaccurate_seek', '-ss', String(at)], false) : null);
}

function contactSheet(frames, { columns, width, height }) {
  const stride = Math.min(columns, frames.length);
  const rows = Math.ceil(frames.length / stride);
  const sheetWidth = stride * (width + 2) - 2;
  const sheetHeight = rows * (height + 2) - 2;
  const bytes = Buffer.alloc(sheetWidth * sheetHeight * 4, '686868ff', 'hex');
  for (const [index, { data }] of frames.entries()) {
    const x = (index % stride) * (width + 2);
    const top = Math.floor(index / stride) * (height + 2);
    for (let y = 0; y < height; y++) {
      data.copy(bytes, ((top + y) * sheetWidth + x) * 4, y * width * 4, (y + 1) * width * 4);
    }
  }
  return { data: bytes, columns: stride, width: sheetWidth, height: sheetHeight };
}

function pngWithinBudget(image, bytes) {
  let { data, width, height } = image;
  for (let attempt = 0; attempt < 4; attempt++) {
    const png = encodePng(data, width, height);
    if (png.length <= bytes) return png;
    const scale = Math.min(0.8, Math.sqrt(bytes / png.length) * 0.9);
    const smaller = { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
    data = resizeRgba(data, width, height, smaller.width, smaller.height);
    ({ width, height } = smaller);
  }
  throw new Error('抽帧后的图片超过宿主附件大小上限。');
}

export async function readVideoImages(input, video, request, { run, signal, limits = {} }) {
  const dimension = Math.min(MAX_LONG_EDGE, limits.maxImageDimension || MAX_LONG_EDGE);
  const frames = [];
  if (request.mode === 'frames') {
    const side = Math.min(request.width ?? 960, dimension);
    const size = fit(video.width, video.height, side, side, Math.min(DETAIL_PIXELS, limits.maxImagePixels || DETAIL_PIXELS));
    const maxBytes = Math.min(limits.maxImageBytes || 2 * MIB, Math.floor((limits.maxMessageImageBytes || 4 * MIB) / request.times.length));
    const encoded = new Map();
    for (const at of request.times) {
      const frame = await sampleFrame(input, video, at, size, run);
      if (!frame) throw new Error(`${at} 秒处没有可解码的画面。请选一个视频画面出现后的时间。`);
      if (!encoded.has(frame.at)) encoded.set(frame.at, pngWithinBudget({ ...size, data: frame.data }, maxBytes));
      frames.push({ at: frame.at, requestedAt: at, png: encoded.get(frame.at) });
    }
    return { frames };
  }

  const { from, to, count } = request;
  const pixelLimit = Math.min(SHEET_PIXELS, limits.maxImagePixels || SHEET_PIXELS);
  const size = layoutOf(video, count, Math.min(1024, dimension), pixelLimit);
  const cuts = await detectCuts(input, video, from, to, run, signal);
  const { times, sampling } = scanTimes(from, to, count, cuts);
  for (const at of times) {
    const frame = await sampleFrame(input, video, at, size, run);
    // A frame decoded before the window may still be visible within it, especially in VFR video.
    if (frame && frame.at < to && frame.at !== frames.at(-1)?.at) frames.push(frame);
  }
  if (!frames.length) throw new Error('所选区间没有可解码的画面。请扩大时间范围或选择另一个区间。');
  const sheet = contactSheet(frames, size);
  const maxBytes = Math.min(limits.maxImageBytes || 2 * MIB, limits.maxMessageImageBytes || 2 * MIB);
  return { sheet: pngWithinBudget(sheet, maxBytes), columns: sheet.columns, sampling, times: frames.map((frame) => frame.at) };
}
