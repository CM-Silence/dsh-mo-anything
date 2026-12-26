import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { mediaModelIdOf } from './media-model-contract.js';
import { mediaProcessRunner } from './local-media.js';
import { probeVideo } from './video-read.js';

export const VIDEO_REFERENCE_INPUTS = Object.freeze(['none', 'url', 'json', 'base64', 'data-url', 'multipart']);
export const MAX_VIDEO_REFERENCES = 10;
export const VIDEO_FILE_TYPES = Object.freeze({ mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' });

const SINGLE = /\{\{\s*(?:video|video_url)\s*\}\}/;
const MULTIPLE = /^\{\{\s*(?:videos|videos_url)\s*\}\}$/;
const ASSET_ID = /^asset:\/\/[\w.-]{1,256}$/;
const RUNWAY_URI = /^runway:\/\/[\w/.-]{1,2048}$/;

function contains(value, pattern) {
  if (typeof value === 'string') return pattern.test(value);
  return value !== null && typeof value === 'object' && Object.values(value).some((item) => contains(item, pattern));
}

function referenceCount(template) {
  return contains(template, MULTIPLE) ? MAX_VIDEO_REFERENCES : contains(template, SINGLE) ? 1 : 0;
}

export function normalizeVideoReferenceJson(value) {
  let template;
  if (typeof value === 'string' && value.length <= 32 * 1024) {
    try { template = JSON.parse(value); } catch { /* Report a configuration error below. */ }
  }
  if (!template || typeof template !== 'object' || Array.isArray(template) || !referenceCount(template)) {
    throw new Error('参考视频 JSON 需要一个不超过 32 KiB 的对象，包含 {{video_url}} 或独立的 {{videos_url}} 值。');
  }
  return template;
}

export function videoReferenceCapability(preset, model, input, request, template, field) {
  if (preset?.kind !== 'video' || input === 'none') return null;
  if (preset.id === 'custom-video') {
    if (!VIDEO_REFERENCE_INPUTS.includes(input)) return null;
    let source = template;
    if (input !== 'json' && request?.body) {
      try { source = JSON.parse(request.body); } catch { return null; }
    }
    const maxCount = referenceCount(source);
    const capability = field && input !== 'json' ? simpleVideoReference(field)
      : maxCount ? { maxCount, imageModes: ['reference', 'first_frame'] } : null;
    if (!capability || !['base64', 'data-url', 'multipart'].includes(input)) return capability;
    return { ...capability, supportsLocal: true, allowUrl: false, formats: Object.keys(VIDEO_FILE_TYPES),
      maxLocalBytes: 45 * 1024 * 1024, maxLocalTotalBytes: 45 * 1024 * 1024 };
  }
  const canonical = mediaModelIdOf(preset, model);
  return preset.videoReferences?.[canonical] || (field && preset.setup !== 'workflow' ? simpleVideoReference(field) : null);
}

function simpleVideoReference(field) {
  return { maxCount: field.multiple ? MAX_VIDEO_REFERENCES : 1, imageModes: ['reference', 'first_frame', 'first_last_frames'] };
}

export function videoReferenceImageMode(reference, imageModes, imageCount, requested) {
  if (reference.requiredImages && imageCount !== reference.requiredImages) {
    throw new Error(`当前模型使用参考视频时需要 ${reference.requiredImages} 张参考图。`);
  }
  if (!imageCount) return requested;
  const mode = requested ?? (imageModes.reference && reference.imageModes?.includes('reference')
    ? 'reference' : imageCount === 1 ? 'first_frame' : 'first_last_frames');
  if (!reference.imageModes?.includes(mode)) {
    throw new Error('当前模型不支持将参考视频与这种参考图用途混用。');
  }
  return mode;
}

export function videoReferenceUrl(value, reference) {
  if (typeof value !== 'string' || value.length > 8192) return '';
  if (reference.acceptsAssetId && ASSET_ID.test(value)) return value;
  if (reference.assetScheme === 'mm_file' && /^mm_file:\/\/[\w.-]{1,256}$/.test(value)) return value;
  if (reference.acceptsRunwayUri && RUNWAY_URI.test(value)) return value;
  try {
    const url = new URL(value);
    if (url.username || url.password || reference.allowUrl === false) return '';
    if (url.protocol === 'https:' || (!reference.httpsOnly && url.protocol === 'http:')) return url.href;
  } catch { /* A local path is handled separately. */ }
  return '';
}

export function checkVideoReferenceCount(count, reference, model) {
  if (!count) return;
  if (!reference) throw new Error(`当前模型 ${model} 未启用参考视频。请在模型的输入设置中启用支持，或选择支持参考视频的模型。`);
  if (count > reference.maxCount) throw new Error(`当前模型最多支持 ${reference.maxCount} 个参考视频。`);
}

export function validateVideoReferences(videos, reference, model) {
  if (!Array.isArray(videos)) throw new Error('参考视频必须是数组。');
  checkVideoReferenceCount(videos.length, reference, model);
  let bytes = 0;
  for (const [index, video] of videos.entries()) {
    if (video?.url !== undefined) {
      if (!videoReferenceUrl(video.url, reference)) throw new Error(`第 ${index + 1} 个参考视频的链接不受当前模型支持。`);
      continue;
    }
    const maxBytes = reference.maxLocalBytes || 0;
    if (!reference.supportsLocal || !Buffer.isBuffer(video?.buffer) || !video.buffer.length
        || !reference.formats?.some((format) => VIDEO_FILE_TYPES[format] === video.contentType)) {
      throw new Error(`第 ${index + 1} 个参考视频的来源或文件格式不受当前模型支持。`);
    }
    if (video.buffer.length > maxBytes) throw new Error(`第 ${index + 1} 个参考视频超过当前模型的文件大小上限。`);
    bytes += video.buffer.length;
    if (bytes > (reference.maxLocalTotalBytes || maxBytes)) throw new Error('参考视频总大小超过当前模型的上限。');
  }
}

async function readVideoFile(file, reference, remaining, signal, checkDuration) {
  const format = path.extname(file).slice(1).toLowerCase();
  if (!reference.formats?.includes(format)) {
    throw new Error(`参考视频只支持 ${reference.formats?.join(' / ')}：${file}`);
  }
  const handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || !info.size) throw new Error(`参考视频必须是非空文件：${file}`);
    if (info.size > reference.maxLocalBytes || info.size > remaining) throw new Error('参考视频超过当前模型的文件大小上限。');
    if (checkDuration) await checkDuration(file);
    const bytes = Buffer.allocUnsafe(info.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      signal.throwIfAborted();
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size) throw new Error(`参考视频读取期间发生变化：${file}`);
    const isoMedia = offset >= 8 && ['ftyp', 'moov', 'mdat', 'wide', 'free'].includes(bytes.toString('ascii', 4, 8));
    const webm = offset >= 4 && bytes.readUInt32BE(0) === 0x1a45dfa3;
    if (!(format === 'webm' ? webm : isoMedia)) throw new Error(`参考视频与文件格式不匹配：${file}`);
    return { buffer: bytes.subarray(0, offset), contentType: VIDEO_FILE_TYPES[format] };
  } finally {
    await handle.close();
  }
}

export async function readVideoReferences(sources, reference, signal, cacheDirectory) {
  if (!sources.length) return [];
  const videos = [];
  let remaining = reference.maxLocalTotalBytes ?? reference.maxLocalBytes;
  let seconds = 0;
  const run = mediaProcessRunner({ cwd: process.cwd(), signal, cacheDirectory });
  const checkDuration = (reference.minSeconds || reference.maxSeconds || reference.maxTotalSeconds) ? async (file) => {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(3000)]);
    let metadata;
    try { metadata = await probeVideo(file, (tool, args) => run(tool, args, { deadline })); }
    catch { signal.throwIfAborted(); return; } // ffprobe remains optional for generation.
    if (metadata.duration === null) return;
    const length = metadata.duration - metadata.start;
    if (length + 0.001 < (reference.minSeconds ?? 0) || length - 0.001 > (reference.maxSeconds ?? Infinity)) {
      throw new Error(`此模型的单段参考视频时长要求为 ${reference.minSeconds ?? 0}–${reference.maxSeconds ?? '不限'} 秒。`);
    }
    seconds += length;
    if (seconds - 0.001 > (reference.maxTotalSeconds ?? Infinity)) {
      throw new Error(`本地参考视频总时长超过 ${reference.maxTotalSeconds} 秒。`);
    }
  } : undefined;
  for (const [index, source] of sources.entries()) {
    signal.throwIfAborted();
    const value = source.trim();
    const url = videoReferenceUrl(value, reference);
    if (url) {
      videos.push({ url });
    } else if (reference.supportsLocal && path.isAbsolute(value)) {
      const video = await readVideoFile(value, reference, remaining, signal, checkDuration);
      remaining -= video.buffer.length;
      videos.push(video);
    } else {
      const links = reference.httpsOnly ? 'HTTPS URL' : 'HTTP(S) URL';
      const scheme = reference.acceptsAssetId ? 'asset://' : reference.assetScheme ? `${reference.assetScheme}://`
        : reference.acceptsRunwayUri ? 'runway://' : '';
      if (reference.allowUrl === false) throw new Error('请为内联视频提供支持格式的本地绝对路径。');
      throw new Error(`第 ${index + 1} 个参考视频需要${reference.supportsLocal ? '本地绝对路径或' : ''}可访问的 ${links}${scheme ? ` 或 ${scheme} 素材地址` : ''}。`);
    }
  }
  return videos;
}
