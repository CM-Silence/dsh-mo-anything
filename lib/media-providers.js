import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { authenticatedUrl, authHeaders, credentialText, findOutputField, readUpstreamError, upstreamErrorDetail, upstreamErrorOf } from './adapter-kit.js';
import { comfyLoaderModels, comfyNodeInputOptions, parseWorkflow, workflowInputPlaceholders } from './comfy-workflow.js';
import { localizedError } from './localized-error.js';
import { MAX_DOWNLOAD_RETRIES, MAX_POLL_RETRIES, parseRetryAfter, retryDelayMs } from './retry.js';
import { DOUBAO_DIRECTION_VOICES, MINIMAX_EMOTION_MODELS, TENCENT_EMOTION_VOICE, speechDeliverySpec } from './media-prompt-profiles.js';
import { customMediaBody, fillMediaTemplate } from './media-request-template.js';
import {
  InlineMedia, chatMediaLink, jsonMediaInit, knownMediaPath, mediaClipResult, mediaLink, mediaResultLink, mediaTaskPaths,
  mediaValue, readMediaEvents, relayMediaLink, validMediaOutputPath
} from './media-json-transport.js';
import { normalizeVideoReferenceJson, validateVideoReferences, videoReferenceCapability, videoReferenceImageMode } from './video-references.js';
import { defaultOptionTextLimit, inferMediaAudioType, mediaMappedSpec, mediaSpeechDelivery, mediaModelIdOf, mediaOptionSpec, validMediaOption } from './media-model-contract.js';
import { tc3Headers, volcengineHeaders, webSocketUrl, xfyunSignedUrl } from './media-signers.js';
import { MAX_AUDIO_REFERENCES, normalizeFrameInput, normalizeReferenceFields, referenceValue, setReferenceField, videoImageSource } from './media-reference-fields.js';
import { canvasVideoTransport, matchCanvasCapabilities } from './canvas-capabilities.js';

export { mediaModelIdOf, mediaOptionSpec, validMediaOption };

const formats = {
  mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', pcm: 'audio/pcm',
  opus: 'audio/ogg', ogg: 'audio/ogg', aac: 'audio/aac', m4a: 'audio/mp4',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime'
};
const mediaFormats = {
  audio: ['mp3', 'wav', 'flac', 'opus', 'ogg', 'aac', 'm4a'],
  video: ['mp4', 'webm', 'mov']
};
const HTTP_RETURN_FORMATS = ['binary', 'url', 'base64'];
const JOB_RETURN_FORMATS = ['url', 'base64'];
const MIB = 1024 * 1024;
export const MEDIA_OUTPUT_LIMITS = Object.freeze({ audio: 32 * MIB, video: 128 * MIB });
const { audio: AUDIO_LIMIT, video: VIDEO_LIMIT } = MEDIA_OUTPUT_LIMITS;
const RUNWAY_BASE_URL = 'https://api.dev.runwayml.com/v1';
const RUNWAY_HEADERS = { 'X-Runway-Version': '2024-11-06' };
export const VIDEO_IMAGE_TOTAL_BYTES = 45 * MIB;
export const VIDEO_IMAGE_MAX_COUNT = 30;
export const VIDEO_IMAGE_INPUTS = ['none', 'url', 'base64', 'data-url', 'json', 'multipart'];
export const VIDEO_IMAGE_MODES = ['first_frame', 'first_last_frames', 'reference', 'last_frame'];
const firstFrame = { first_frame: 1 };
const keyframes = { ...firstFrame, first_last_frames: 2 };
const withReferences = (count) => ({ ...keyframes, reference: count });
const wanImageToVideo = {
  'Wan-AI/Wan2.1-I2V-14B-480P-Diffusers': firstFrame,
  'Wan-AI/Wan2.1-I2V-14B-720P-Diffusers': firstFrame,
  'Wan-AI/Wan2.2-I2V-A14B-Diffusers': firstFrame,
  'Wan-AI/Wan2.2-TI2V-5B-Diffusers': firstFrame
};
const mixedVideoReferences = (maxCount, limits = {}) => ({ maxCount, imageModes: ['reference'], ...limits });
const runwayVideoReferences = (maxCount) => mixedVideoReferences(maxCount, {
  httpsOnly: true, acceptsRunwayUri: true, supportsLocal: true, formats: ['mp4', 'mov', 'webm'],
  maxLocalBytes: 3_749_900, maxLocalTotalBytes: maxCount * 3_749_900, maxTotalSeconds: 30
});
const wanVideoReferences = mixedVideoReferences(5, { formats: ['mp4', 'mov'], minSeconds: 1, maxSeconds: 15, maxTotalSeconds: 15 });
const minimaxVideoReferences = mixedVideoReferences(3, {
  supportsLocal: true, assetScheme: 'mm_file', formats: ['mp4'], maxLocalBytes: VIDEO_IMAGE_TOTAL_BYTES,
  minSeconds: 2, maxSeconds: 15, maxTotalSeconds: 15
});
const videoReferenceModels = {
  'runway-seedance': { seedance2_5: runwayVideoReferences(10), seedance2_5_flash: runwayVideoReferences(5) },
  'dashscope-wan3': { 'wan3.0-video': wanVideoReferences, 'wan3.0-video-prime': wanVideoReferences },
  'google-video': { 'gemini-omni-1.2-flash': mixedVideoReferences(3, {
    httpsOnly: true, supportsLocal: true, formats: ['mp4', 'mov', 'webm'],
    maxLocalBytes: VIDEO_IMAGE_TOTAL_BYTES, maxSeconds: 3
  }) },
  'seedance-ark': {
    'doubao-seedance-2-5-260628': mixedVideoReferences(10, {
      acceptsAssetId: true, formats: ['mp4', 'mov'], minSeconds: 2, maxSeconds: 30, maxTotalSeconds: 30
    }),
    'doubao-seedance-2-0-260128': mixedVideoReferences(3, {
      acceptsAssetId: true, formats: ['mp4', 'mov'], minSeconds: 2, maxSeconds: 15, maxTotalSeconds: 15
    })
  },
  kling: {
    'kling-4.0': mixedVideoReferences(5, { httpsOnly: true, formats: ['mp4', 'mov'], minSeconds: 3, maxSeconds: 30, maxTotalSeconds: 30 }),
    'kling-2.6': { maxCount: 1, imageModes: ['first_frame'], requiredImages: 1, formats: ['mp4', 'mov'], minSeconds: 3, maxSeconds: 30 }
  },
  'minimax-video': { 'MiniMax-H3': minimaxVideoReferences },
  'minimax-video-fast': {
    'MiniMax-H3-Highspeed': minimaxVideoReferences,
    'MiniMax-H3-Lite': minimaxVideoReferences,
    'MiniMax-H3-Max': minimaxVideoReferences
  }
};
const videoImageModels = {
  'localai-video': { 'longcat-video': firstFrame },
  'vllm-omni-video': wanImageToVideo,
  'sglang-video': wanImageToVideo,
  runway: { 'gen4.5': firstFrame },
  'runway-seedance': { seedance2_5: withReferences(30), seedance2_5_flash: withReferences(10) },
  'dashscope-wan3': { 'wan3.0-video': withReferences(10), 'wan3.0-video-prime': withReferences(10) },
  'google-video': { 'gemini-omni-1.2-flash': withReferences(6) },
  'seedance-ark': { 'doubao-seedance-2-5-260628': withReferences(30), 'doubao-seedance-2-0-260128': withReferences(9) },
  kling: { 'kling-4.0': withReferences(10), 'kling-2.6': keyframes, 'kling-2.5-turbo': keyframes },
  'zhipu-video': { 'cogvideox-3': keyframes, 'cogvideox-2': firstFrame, 'cogvideox-flash': firstFrame },
  'minimax-video': { 'MiniMax-H3': withReferences(9) },
  'minimax-video-fast': {
    'MiniMax-H3-Highspeed': withReferences(9), 'MiniMax-H3-Lite': withReferences(9), 'MiniMax-H3-Max': withReferences(9)
  }
};

const nativeReferenceNames = {
  'localai-video': { image: 'start_image' },
  'vllm-omni-video': { image: 'input_reference' },
  'sglang-video': { image: 'input_reference' },
  runway: { image: 'promptImage' },
  'runway-seedance': { image: 'promptImage / references', video: 'referenceVideos' },
  'dashscope-wan3': { image: 'url', video: 'url' },
  'google-video': { image: 'data', video: 'uri / data' },
  'seedance-ark': { image: 'image_url', video: 'video_url' },
  kling: { image: 'url', video: 'url' },
  'zhipu-video': { image: 'image_url' },
  'minimax-video': { image: 'image_url', video: 'video_url' },
  'minimax-video-fast': { image: 'image_url', video: 'video_url' }
};

const configurableAudioProtocol = (provider) => provider.audioReferenceField !== false
  && !provider.setup && !provider.signer && provider.transport !== 'websocket'
  && provider.generate !== iflytekLongSpeech;

export function videoImageInput(protocol, model) {
  if (!Object.keys(videoImageModes(protocol, model)).length) return 'none';
  return videoReferenceEncoding(protocol);
}

function videoReferenceEncoding(protocol) {
  if (protocol === 'vllm-omni-video' || protocol === 'sglang-video') return 'multipart';
  return protocol === 'google-video' || protocol === 'kling' ? 'base64' : 'data-url';
}

const customImageList = /^\{\{\s*images\s*\}\}$/;
const customSingleImage = /\{\{\s*image\s*\}\}/;
const imageJsonFormats = {
  url: ['image_url', 'images_url'], base64: ['image_base64', 'images_base64'],
  'data-url': ['image_data_url', 'images_data_url']
};

function containsTemplateValue(value, match) {
  if (typeof value === 'string') return match.test(value);
  return value !== null && typeof value === 'object' && Object.values(value).some((item) => containsTemplateValue(item, match));
}

export function normalizeVideoImageJson(value) {
  let template;
  if (typeof value === 'string' && value.length <= 32 * 1024) {
    try { template = JSON.parse(value); } catch { /* Report a configuration error below. */ }
  }
  if (!template || typeof template !== 'object' || Array.isArray(template) || !Object.keys(template).length) {
    throw new Error('参考图输入需要一个非空的 JSON 对象，最多 32 KiB。');
  }
  const formats = Object.entries(imageJsonFormats).filter(([, [single, array]]) =>
    containsTemplateValue(template, new RegExp(`\\{\\{\\s*${single}\\s*\\}\\}`))
    || containsTemplateValue(template, new RegExp(`^\\{\\{\\s*${array}\\s*\\}\\}$`)));
  if (!formats.length) throw new Error('参考图 JSON 至少需要一个参考图占位值，例如 {{image_data_url}}。');
  const list = formats.some(([, [, key]]) => containsTemplateValue(template, new RegExp(`^\\{\\{\\s*${key}\\s*\\}\\}$`)));
  const usesUrl = formats.some(([format]) => format === 'url');
  return { template, formats, list, source: usesUrl ? formats.length === 1 ? 'url' : 'both' : 'bytes' };
}

function defaultImageModes(protocol, model, imageInput, request, imageJson, field) {
  if (imageInput === 'none') return {};
  if (protocol === 'custom-video' && imageInput === 'json') {
    return imageJson?.list ? { ...firstFrame, reference: VIDEO_IMAGE_MAX_COUNT } : firstFrame;
  }
  if (protocol === 'custom-video' && !field && request?.body && imageInput) {
    const template = JSON.parse(request.body);
    if (containsTemplateValue(template, customImageList)) return { ...firstFrame, reference: VIDEO_IMAGE_MAX_COUNT };
    if (containsTemplateValue(template, customSingleImage)) return firstFrame;
  }
  const rows = Object.hasOwn(videoImageModels, protocol) ? videoImageModels[protocol] : {};
  const canonical = mediaModelIdOf(MEDIA_PRESETS[protocol], model) || model;
  if (Object.hasOwn(rows, canonical)) return rows[canonical];
  return field && imageInput ? (field.multiple ? { ...firstFrame, reference: VIDEO_IMAGE_MAX_COUNT } : firstFrame) : {};
}

export function videoImageModes(protocol, model, imageInput, request, imageJson, field, settings = {}) {
  const native = defaultImageModes(protocol, model, imageInput, request, imageJson, field);
  const roles = settings.imageRoles || {};
  const separate = protocol === 'custom-video' && settings.frameInput && settings.frameInput.enabled !== false;
  const modes = separate ? { ...keyframes } : { ...native };
  if ((protocol === 'custom-video' || (field && videoImageInput(protocol, model) === 'none')) &&
      native.first_frame && (separate || roles.reference)) {
    modes.reference = native.reference || 1;
  }
  if (roles.last_frame && (separate || (native.first_frame && ['minimax-video', 'minimax-video-fast'].includes(protocol)))) {
    modes.last_frame = 1;
  }
  for (const role of VIDEO_IMAGE_MODES) if (roles[role] === false) delete modes[role];
  return modes;
}

export function videoAudioCapability(protocol, model) {
  const hit = matchCanvasCapabilities('video', model, '', protocol);
  if (hit?.audios && canvasVideoTransport(protocol, hit.profile)) {
    return { maxCount: hit.audios, ...(hit.audioNeedsVisual && { needsVisual: true }),
      ...(hit.maxReferences && { maxReferences: hit.maxReferences }) };
  }
}

export function resolveVideoImageMode(protocol, model, count, requested, imageInput, request, imageJson, field, allowTail = false, settings = {}) {
  if (!count) {
    if (requested !== undefined) throw new Error('请提供与图片用途对应的视频参考图。');
    return undefined;
  }
  const modes = videoImageModes(protocol, model, imageInput, request, imageJson, field, settings);
  if (allowTail && requested === 'last_frame' && settings.imageRoles?.last_frame !== false && count === 1 && modes.first_frame
      && ['minimax-video', 'minimax-video-fast'].includes(protocol)) return 'last_frame';
  if (!Object.keys(modes).length) {
    throw new Error(`该模型不支持图生视频：${model}。请到设置 → 视频模型换一个支持参考图的模型。`);
  }
  const mode = requested ?? (count === 1 && modes.first_frame ? 'first_frame' : modes.reference ? 'reference'
    : count === 1 && modes.last_frame ? 'last_frame' : 'first_last_frames');
  if (!Object.hasOwn(modes, mode)) throw new Error(`当前模型 ${model} 不支持此图片用途或数量。`);
  const limit = modes[mode];
  if (mode === 'reference' ? count > limit : count !== limit) {
    throw new Error(mode === 'reference' ? `当前模型最多支持 ${limit} 张参考图。` : `此图片用途需要 ${limit} 张图。`);
  }
  return mode;
}

function imageDataUri({ contentType, buffer }) {
  return `data:${contentType};base64,${buffer.toString('base64')}`;
}

function videoImageRole(mode, index) {
  if (mode === 'reference') return 'reference_image';
  if (mode === 'last_frame') return 'last_frame';
  return index === 0 ? 'first_frame' : 'last_frame';
}

function audioUrlContent(urls) {
  return urls.map(url => ({ type: 'audio_url', role: 'reference_audio', audio_url: { url } }));
}

function imageUrlContent(images, mode, encode = imageDataUri, name) {
  return images.map((image, index) => setReferenceField({ type: 'image_url', role: videoImageRole(mode, index) },
    'image_url', { url: encode(image) }, name));
}

function validateVideoImage(protocol, image, index, source) {
  if (source === 'url' || source === 'both') {
    if (!image?.url) throw new Error(`第 ${index + 1} 张视频参考图需要可访问的 HTTP(S) URL。`);
    httpUrl(image.url);
    if (source === 'url') return;
  }
  const formats = ['image/png', 'image/jpeg'];
  if (protocol !== 'kling' && protocol !== 'zhipu-video') formats.push('image/webp');
  if (protocol === 'seedance-ark' || protocol === 'custom-video') formats.push('image/gif');
  if (!Buffer.isBuffer(image?.buffer) || !image.buffer.length || !formats.includes(image.contentType)) {
    throw new Error(`第 ${index + 1} 张视频参考图格式不适用，请使用 ${formats.map((type) => type.slice(6).toUpperCase()).join(' / ')}。`);
  }
  const bytes = image.buffer.length;
  if (protocol === 'zhipu-video' && bytes > 5_000_000) throw new Error(`第 ${index + 1} 张视频参考图超过 5 MB。`);
  if ((protocol === 'runway' || protocol === 'runway-seedance') && 4 * Math.ceil(bytes / 3) + 32 > 5_000_000) {
    throw new Error(`第 ${index + 1} 张视频参考图编码后超过 Runway 的 5 MB 限制。`);
  }
}
const BAILIAN_WORKSPACE_URL = 'https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api/v1';
const BAILIAN_KEY_URL = 'https://bailian.console.aliyun.com/?tab=model#/api-key';
const DOUBAO_SPEECH_URL = 'https://openspeech.bytedance.com';
const DOUBAO_SPEECH_KEY_URL = 'https://console.volcengine.com/speech/new/setting/apikeys';
const TENCENT_KEY_URL = 'https://console.cloud.tencent.com/cam/capi';
const TENCENT_VOD_URL = 'https://vod.tencentcloudapi.com';
const GENERATE_PATHS = {
  elevenlabs: '/text-to-speech/{voice}',
  'elevenlabs-music': '/music',
  'elevenlabs-sound-effects': '/sound-generation',
  'minimax-speech': '/t2a_v2',
  'minimax-music': '/music_generation',
  'google-speech': '/interactions',
  'openai-compatible-speech': '/audio/speech',
  'kokoro-speech': '/audio/speech',
  'localai-speech': '/audio/speech',
  'localai-music': '/sound-generation',
  'localai-sound-effects': '/sound-generation',
  'vllm-omni-speech': '/audio/speech',
  'vllm-omni-audio': '/audio/generate',
  'gpt-sovits-speech': '/tts',
  'cosyvoice-speech': '/inference_sft',
  'ace-step-music': '/release_task',
  'localai-video': '/video',
  'vllm-omni-video': '/videos',
  'sglang-video': '/videos',
  'openai-videos': '/videos',
  runway: '/text_to_video',
  'dashscope-video': '/services/aigc/video-generation/video-synthesis',
  'seedance-ark': '/contents/generations/tasks',
  kling: '/text-to-video/{model}',
  'zhipu-video': '/videos/generations',
  'minimax-video': '/v2/video_generation',
  'bailian-tts': '/api/v1/services/aigc/multimodal-generation/generation',
  'bailian-music': '/services/audio/music/generation',
  'bailian-scene-audio': '/services/audio/tts/SpeechSynthesizer',
  'siliconflow-speech': '/v1/audio/speech',
  'zhipu-speech': '/audio/speech',
  'doubao-tts': '/api/v1/tts',
  'doubao-tts-v3': '/api/v3/tts/unidirectional/sse',
  'doubao-scene-audio': '/api/v3/tts/create',
  'doubao-music': '/',
  'kling-audio': '/v1/audio/text-to-audio',
  'tencent-tts': '/',
  'tencent-mureka': '/wand/mureka-music/easy-generation',
  'tencent-vod-music': '/',
  'tencent-vod-sfx': '/',
  'iflytek-tts': '/v2/tts',
  'iflytek-long-tts': '/v1/private/dts_create',
  'iflytek-long-tts-query': '/v1/private/dts_query',
  comfyui: '/prompt'
};

const textOption = (label, labelZh, maxLength = defaultOptionTextLimit) => ({ label, labelZh, type: 'string', maxLength });
const speechStyle = { ...textOption('Speech style', '说话风格'), picker: false };
const emotionOption = (...choices) => ({ label: 'Emotion', labelZh: '情绪', type: 'string', choices, picker: false });
const voice = (value, name) => ({
  ...textOption('Voice', '音色'), default: value, voice: true, labels: { [value]: name }
});
const formatLabels = {
  mp3: 'MP3', wav: 'WAV', flac: 'FLAC', opus: 'Opus', ogg: 'Ogg', ogg_opus: 'Ogg Opus',
  pcm: 'PCM', aac: 'AAC', m4a: 'M4A',
  mp3_44100_128: 'MP3 · 44.1 kHz · 128 kbps', mp3_44100_64: 'MP3 · 44.1 kHz · 64 kbps'
};
const format = (...choices) => ({
  label: 'Format', labelZh: '格式', type: 'string', default: choices[0], choices,
  labels: Object.fromEntries(choices.map((value) => [value, formatLabels[value] || value]))
});
const duration = (value, min, max) => ({
  label: 'Duration (seconds)', labelZh: '时长（秒）', type: 'number', default: value, min, max, integer: true
});
const speechLevels = {
  speed: { label: 'Speed', labelZh: '语速', baselineLabel: 'media.normalSpeed' },
  volume: { label: 'Volume', labelZh: '音量', baselineLabel: 'media.originalVolume' },
  pitch: { label: 'Pitch', labelZh: '音高', baselineLabel: 'media.originalPitch' }
};
const speechLevel = (key, baseline, min, max, overrides = {}) => ({
  ...speechLevels[key], type: 'number', default: baseline, baseline, min, max, ...overrides
});
const localVoice = { ...textOption('Voice', '音色'), voice: true };
const localSpeechFormat = format('wav', 'mp3', 'flac', 'opus');
const localSpeechSpeed = speechLevel('speed', 1, 0.25, 4, { default: undefined });
const localLyrics = { ...textOption('Lyrics', '歌词', 5000), picker: false };
const localVideoOptions = {
  size: { ...textOption('Size (width × height)', '尺寸（宽 × 高）', 16), group: 'size' },
  frames: { label: 'Frames', labelZh: '帧数', type: 'number', min: 1, integer: true },
  fps: { label: 'Frames per second', labelZh: '帧率', type: 'number', min: 1, integer: true },
  seed: { label: 'Seed', labelZh: '随机种子', type: 'number', min: 0, max: 2 ** 32 - 1, integer: true }
};
const aspectRatio = (...choices) => ({
  label: 'Aspect ratio', labelZh: '宽高比', group: 'size', type: 'string', default: choices[0], choices
});
const resolution = (...choices) => ({
  label: 'Resolution', labelZh: '分辨率', group: 'size', type: 'string', default: choices[0], choices
});
// 音色的显示名独立于提交给提供商的值。
const voiceChoices = (pairs) => ({
  label: 'Voice', labelZh: '音色', type: 'string', default: pairs[0][0], voice: true,
  choices: pairs.map(([value]) => value), labels: Object.fromEntries(pairs)
});
const modelNames = {
  eleven_v4: 'Eleven v4',
  eleven_multilingual_v2: 'Eleven Multilingual v2',
  eleven_flash_v2_5: 'Eleven Flash v2.5',
  eleven_v3: 'Eleven v3',
  music_v2_5: 'Eleven Music v2.5',
  music_v2: 'Eleven Music v2',
  eleven_text_to_sound_v3: 'Eleven Sound Effects v3',
  eleven_text_to_sound_v2: 'Eleven Sound Effects v2',
  'speech-2.8-hd': 'MiniMax Speech 2.8 HD',
  'speech-2.8-turbo': 'MiniMax Speech 2.8 Turbo',
  'music-3.0': 'MiniMax Music 3.0',
  'music-2.6': 'MiniMax Music 2.6',
  'gemini-3.8-flash-tts': 'Gemini 3.8 Flash TTS',
  'gemini-3.8-flash-lite-tts': 'Gemini 3.8 Flash-Lite TTS',
  'gen4.5': 'Runway Gen-4.5',
  seedance2_5: 'Seedance 2.5',
  seedance2_5_flash: 'Seedance 2.5 Flash',
  'wan2.7-t2v': 'Wan 2.7',
  'wan2.7-t2v-2026-06-12': 'Wan 2.7 (2026-06-12)',
  'wan3.0-video': 'Wan 3.0',
  'wan3.0-video-prime': 'Wan 3.0 Prime',
  'gemini-omni-1.2-flash': 'Gemini Omni 1.2 Flash',
  'doubao-seedance-2-5-260628': 'Seedance 2.5',
  'doubao-seedance-2-0-260128': 'Seedance 2.0',
  'kling-4.0': 'Kling 4.0',
  'kling-2.6': 'Kling 2.6',
  'kling-2.5-turbo': 'Kling 2.5 Turbo',
  'cogvideox-3': 'CogVideoX 3',
  'cogvideox-2': 'CogVideoX 2',
  'cogvideox-flash': 'CogVideoX Flash',
  'viduq1-text': 'Vidu Q1',
  'MiniMax-H3': 'MiniMax H3',
  'MiniMax-H3-Highspeed': 'MiniMax H3 Highspeed',
  'MiniMax-H3-Lite': 'MiniMax H3 Lite',
  'MiniMax-H3-Max': 'MiniMax H3 Max',
  'qwen3-tts-flash': 'Qwen3 TTS Flash',
  'fun-music-v1': 'Fun Music v1',
  'fun-music-preview': 'Fun Music Preview',
  'qwen-audio-3.1-tts-next': 'Qwen Audio 3.1 TTS Next',
  'kling-text-to-audio': 'Kling Text to Audio',
  'FunAudioLLM/CosyVoice2-0.5B': 'CosyVoice 2 · 0.5B',
  'glm-tts': 'GLM-TTS',
  'seed-tts-1.1': 'Doubao TTS 1.1',
  'seed-tts-2.0': 'Doubao TTS 2.0',
  'seed-audio-1.0': 'Seed Audio 1.0',
  'doubao-music-song': 'Doubao Music · Song',
  'doubao-music-bgm': 'Doubao Music · Instrumental',
  TextToVoice: 'Tencent Cloud TTS',
  'mureka-music-v9': 'Mureka Music v9',
  MiniMaxMusic: 'MiniMax Music',
  Kling: 'Kling Sound Effects',
  'online-tts': 'iFlytek Online TTS',
  'long-text-tts': 'iFlytek Long Text TTS'
};
const legacyCogVideoOptions = {
  size: { ...resolution('720x480', '1024x1024', '1280x960', '960x1280', '1920x1080', '1080x1920', '2048x1080', '3840x2160'),
    default: undefined },
  duration: null
};
const instrumental = { label: 'Instrumental', labelZh: '纯音乐', type: 'boolean', default: false };
const singingGender = { label: 'Singer gender', labelZh: '演唱性别', type: 'string', choices: ['female', 'male'] };
const tencentSecretId = { name: 'secretId', label: 'Secret ID', labelZh: 'SecretId', required: true, docs: TENCENT_KEY_URL };
const tencentVod = {
  kind: 'audio', baseUrl: TENCENT_VOD_URL, website: TENCENT_KEY_URL, signer: 'tc3', promptLimit: 1000,
  credentials: [tencentSecretId, {
    name: 'subAppId', label: 'VOD application ID', labelZh: '点播应用 ID',
    docs: 'https://console.cloud.tencent.com/vod/media'
  }],
  options: { format: format('mp3') }
};

const providers = {
  elevenlabs: {
    kind: 'audio', label: 'ElevenLabs', baseUrl: 'https://api.elevenlabs.io/v1',
    website: 'https://elevenlabs.io/app/settings/api-keys',
    models: ['eleven_v4', 'eleven_multilingual_v2', 'eleven_flash_v2_5', 'eleven_v3'],
    promptLimit: { eleven_v4: 100000, eleven_multilingual_v2: 10000, eleven_flash_v2_5: 40000, eleven_v3: 5000 },
    options: { voice: voice('JBFqnCBsd6RMkjVDRZzb', 'George'), format: format('mp3_44100_128', 'mp3_44100_64') },
    auth: 'xi-api-key', modelsPath: '/models', catalogFormat: 'elevenlabs', generate: elevenLabsSpeech
  },
  'elevenlabs-music': {
    kind: 'audio', label: 'ElevenLabs · Music', baseUrl: 'https://api.elevenlabs.io/v1',
    website: 'https://elevenlabs.io/app/settings/api-keys',
    models: ['music_v2_5', 'music_v2'], promptLimit: 4100,
    options: {
      duration: { ...duration(undefined, 3, 600), defaultLabel: 'media.durationFromPrompt' },
      instrumental: { label: 'Instrumental', labelZh: '纯音乐', type: 'boolean', default: false }
    },
    auth: 'xi-api-key', generate: elevenLabsMusic
  },
  'elevenlabs-sound-effects': {
    kind: 'audio', label: 'ElevenLabs · Sound effects', baseUrl: 'https://api.elevenlabs.io/v1',
    website: 'https://elevenlabs.io/app/settings/api-keys', models: ['eleven_text_to_sound_v3', 'eleven_text_to_sound_v2'],
    options: {
      duration: { ...duration(undefined, 0.5, 30), integer: false, defaultLabel: 'media.durationFromPrompt' },
      loop: { label: 'Loop', labelZh: '循环', type: 'boolean', default: false },
      promptInfluence: { label: 'Prompt influence', labelZh: '提示词影响', type: 'number', min: 0, max: 1, default: 0.3 },
      format: format('mp3_44100_128', 'mp3_44100_64')
    },
    auth: 'xi-api-key', generate: elevenLabsSoundEffects
  },
  'minimax-speech': {
    kind: 'audio', label: 'MiniMax', labelZh: 'MiniMax · 语音', baseUrl: 'https://api.minimax.io/v1',
    website: 'https://platform.minimax.io/user-center/basic-information/interface-key',
    models: MINIMAX_EMOTION_MODELS, promptLimit: 9999,
    modelOptionOverrides: Object.fromEntries(MINIMAX_EMOTION_MODELS.map((model) => [model, {
      emotion: emotionOption('happy', 'sad', 'angry', 'fearful', 'disgusted', 'surprised', 'calm')
    }])),
    options: {
      voice: voice('English_expressive_narrator', 'Expressive Narrator'), format: format('mp3', 'wav', 'flac'),
      speed: speechLevel('speed', 1, 0.5, 2)
    },
    generate: miniMaxSpeech
  },
  'minimax-music': {
    kind: 'audio', label: 'MiniMax · Music', labelZh: 'MiniMax · 音乐', baseUrl: 'https://api.minimax.io/v1',
    website: 'https://platform.minimax.io/user-center/basic-information/interface-key',
    models: ['music-3.0', 'music-2.6'], promptLimit: 2000,
    options: {
      lyrics: textOption('Lyrics', '歌词', 3500),
      instrumental,
      format: format('mp3', 'wav')
    },
    generate: miniMaxMusic
  },
  'google-speech': {
    kind: 'audio', label: 'Google Gemini · Speech', baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    website: 'https://aistudio.google.com/apikey',
    models: ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts'],
    options: {
      voice: voice('Kore', 'Kore'), style: speechStyle
    },
    auth: 'x-goog-api-key', generate: googleSpeech
  },
  'openai-compatible-speech': {
    kind: 'audio', source: 'custom', label: 'OpenAI-compatible · Speech', baseUrl: '', models: [], optionalKey: true,
    modelsPath: '/models',
    options: {
      voice: voice('alloy', 'Alloy'), format: format('mp3', 'wav', 'flac', 'opus', 'aac'),
      instructions: { ...textOption('Speech instructions', '说话要求', 4096), picker: false },
      speed: speechLevel('speed', 1, 0.25, 4, { default: undefined })
    },
    generate: compatibleSpeech
  },
  'openai-videos': {
    kind: 'video', source: 'custom', label: 'OpenAI Videos API', baseUrl: '', models: [],
    modelsPath: '/models', optionalKey: true,
    options: { size: localVideoOptions.size, duration: duration(4, 1, 60) },
    returnFormats: JOB_RETURN_FORMATS, generate: openaiVideos
  },
  runway: {
    kind: 'video', label: 'Runway · Gen-4.5', baseUrl: RUNWAY_BASE_URL,
    website: 'https://dev.runway.com/',
    models: ['gen4.5'], promptLimit: { 'gen4.5': 1000 },
    options: { ratio: aspectRatio('1280:720', '720:1280'), duration: duration(5, 2, 10) },
    headers: RUNWAY_HEADERS, returnFormats: JOB_RETURN_FORMATS, generate: runwayVideo
  },
  'runway-seedance': {
    kind: 'video', label: 'Runway · Seedance 2.5', baseUrl: RUNWAY_BASE_URL,
    website: 'https://dev.runway.com/',
    models: ['seedance2_5', 'seedance2_5_flash'],
    options: { ratio: aspectRatio('1280:720', '720:1280'), duration: duration(5, 4, 30) },
    headers: RUNWAY_HEADERS, returnFormats: JOB_RETURN_FORMATS, generate: runwayVideo
  },
  'dashscope-video': {
    kind: 'video', label: 'Alibaba Cloud · Wan', labelZh: '阿里云百炼 · 通义万相', baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    baseUrlPlaceholder: BAILIAN_WORKSPACE_URL,
    website: 'https://bailian.console.aliyun.com/?tab=model#/api-key',
    models: ['wan2.7-t2v', 'wan2.7-t2v-2026-06-12'], promptLimit: 5000,
    options: {
      ratio: aspectRatio('16:9', '9:16', '1:1', '4:3', '3:4'),
      resolution: resolution('720P', '1080P'),
      duration: duration(5, 2, 15),
      negativePrompt: textOption('Negative prompt', '反向提示词', 500)
    },
    returnFormats: JOB_RETURN_FORMATS, generate: dashScopeVideo
  },
  'dashscope-wan3': {
    kind: 'video', label: 'Alibaba Cloud · Wan 3.0', labelZh: '阿里云百炼 · Wan 3.0', baseUrl: '',
    baseUrlPlaceholder: BAILIAN_WORKSPACE_URL,
    modelsPath: '/models', catalogFormat: 'bailian', catalogFamily: /^wan3\.0-video(?:-prime)?$/,
    website: 'https://bailian.console.aliyun.com/?tab=model#/api-key',
    models: ['wan3.0-video', 'wan3.0-video-prime'],
    options: {
      ratio: aspectRatio('adaptive', '16:9', '9:16', '1:1', '4:3', '3:4', '21:9'),
      resolution: resolution('720P', '480P', '1080P'),
      duration: duration(5, 2, 30),
      audio: { label: 'Include audio', labelZh: '包含声音', type: 'boolean', default: true }
    },
    returnFormats: JOB_RETURN_FORMATS, generate: dashScopeVideo
  },
  'google-video': {
    kind: 'video', label: 'Google Gemini · Omni', baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    website: 'https://aistudio.google.com/apikey',
    models: ['gemini-omni-1.2-flash'],
    options: { ratio: aspectRatio('16:9', '9:16'), duration: duration(5, 3, 15) },
    auth: 'x-goog-api-key', generate: googleVideo
  },
  'seedance-ark': {
    kind: 'video', label: 'Volcengine Ark · Seedance', labelZh: '火山方舟 · Seedance',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    website: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey',
    models: ['doubao-seedance-2-5-260628', 'doubao-seedance-2-0-260128'],
    modelsPath: '/models', catalogFamily: /^doubao-seedance-2-(?:5-260628|0-260128)$/,
    options: {
      resolution: resolution('720p', '480p', '1080p', '4k'),
      ratio: aspectRatio('adaptive', '16:9', '9:16', '1:1', '4:3', '3:4', '21:9'),
      duration: duration(5, 4, 30),
      audio: { label: 'Generate audio', labelZh: '生成配音', type: 'boolean', default: true }
    },
    modelOptionOverrides: { 'doubao-seedance-2-0-260128': { duration: duration(5, 4, 15) } },
    httpError: arkVideoHttpError,
    returnFormats: JOB_RETURN_FORMATS, generate: seedanceVideo
  },
  kling: {
    kind: 'video', label: 'Kling', labelZh: '可灵 Kling', baseUrl: 'https://api-beijing.klingai.com',
    website: 'https://kling.ai/dev/api-key',
    models: ['kling-4.0', 'kling-2.6', 'kling-2.5-turbo'],
    promptLimit: { 'kling-4.0': 11000, 'kling-2.6': 2500, 'kling-2.5-turbo': 2500 },
    options: {
      // 取各代模型的交集：4.0 支持 4k/21:9/3-30 秒，2.6 只有 720p|1080p、16:9|9:16|1:1、5|10 秒。
      resolution: resolution('720p', '1080p'),
      ratio: aspectRatio('16:9', '9:16', '1:1'),
      duration: { label: 'Duration (seconds)', labelZh: '时长（秒）', type: 'number', default: 5, choices: [5, 10] }
    },
    returnFormats: JOB_RETURN_FORMATS, generate: klingVideo
  },
  'zhipu-video': {
    kind: 'video', label: 'BigModel · CogVideoX', labelZh: '智谱 · CogVideoX', baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    website: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys',
    models: ['cogvideox-3', 'cogvideox-2', 'cogvideox-flash', 'viduq1-text'],
    promptLimit: 512,
    options: {
      size: resolution('1280x720', '720x1280', '1024x1024', '1920x1080', '1080x1920', '2048x1080', '3840x2160'),
      fps: { label: 'FPS', labelZh: '帧率', type: 'number', default: 30, choices: [30, 60] },
      duration: { label: 'Duration (seconds)', labelZh: '时长（秒）', type: 'number', default: 5, choices: [5, 10] },
      quality: { label: 'Quality', labelZh: '质量', role: 'quality', type: 'string', default: 'speed', choices: ['speed', 'quality'] },
      withAudio: { label: 'Include audio', labelZh: '包含声音', type: 'boolean', default: false },
      watermark: { label: 'Watermark', labelZh: '水印', type: 'boolean', default: true }
    },
    modelOptionOverrides: {
      'cogvideox-2': legacyCogVideoOptions,
      'cogvideox-flash': legacyCogVideoOptions,
      'viduq1-text': {
        size: resolution('1920x1080'),
        duration: { label: 'Duration (seconds)', labelZh: '时长（秒）', type: 'number', default: 5, choices: [5] },
        fps: null, quality: null, withAudio: null, watermark: null,
        ratio: aspectRatio('16:9', '9:16', '1:1'),
        style: { label: 'Style', labelZh: '风格', type: 'string', default: 'general', choices: ['general', 'anime'] },
        movementAmplitude: {
          label: 'Movement amplitude', labelZh: '运动幅度', type: 'string', default: 'auto',
          choices: ['auto', 'small', 'medium', 'large']
        }
      }
    },
    returnFormats: JOB_RETURN_FORMATS, generate: zhipuVideo
  },
  'minimax-video': {
    kind: 'video', label: 'MiniMax · Hailuo', labelZh: 'MiniMax · 海螺', baseUrl: 'https://api.minimax.cn',
    website: 'https://platform.minimax.cn/user-center/basic-information/interface-key',
    models: ['MiniMax-H3'],
    promptLimit: 7000,
    options: {
      // H3 的分辨率档位是 768P / 2K，另外三个型号只有 480P / 768P，所以拆成两个预设。
      resolution: resolution('768P', '2K'),
      duration: duration(6, 4, 15),
      ratio: aspectRatio('16:9', '9:16', '1:1', '4:3', '3:4', '21:9')
    },
    returnFormats: JOB_RETURN_FORMATS, generate: miniMaxVideo
  },
  'minimax-video-fast': {
    kind: 'video', label: 'MiniMax · Hailuo Fast', labelZh: 'MiniMax · 海螺 极速', baseUrl: 'https://api.minimax.cn',
    website: 'https://platform.minimax.cn/user-center/basic-information/interface-key',
    models: ['MiniMax-H3-Highspeed', 'MiniMax-H3-Lite', 'MiniMax-H3-Max'],
    promptLimit: 7000,
    options: {
      resolution: resolution('768P', '480P'),
      duration: duration(5, 5, 15),
      ratio: aspectRatio('16:9', '9:16', '1:1', '4:3', '3:4', '21:9')
    },
    returnFormats: JOB_RETURN_FORMATS, generate: miniMaxVideo
  },
  'bailian-tts': {
    kind: 'audio', label: 'Alibaba Cloud · Qwen TTS', labelZh: '阿里云百炼 · 千问语音', baseUrl: 'https://dashscope.aliyuncs.com',
    website: BAILIAN_KEY_URL, models: ['qwen3-tts-flash'], promptLimit: 600,
    options: {
      voice: voiceChoices([['Cherry', '芊悦'], ['Ethan', '晨煦'], ['Nofish', '不吃鱼'], ['Serena', '苏瑶'], ['Katerina', '卡捷琳娜']]),
      language: {
        label: 'Language', labelZh: '语言', type: 'string', default: 'Auto',
        choices: ['Auto', 'Chinese', 'English', 'Japanese', 'Korean']
      }
    },
    generate: bailianSpeech
  },
  'bailian-music': {
    kind: 'audio', label: 'Alibaba Cloud · Workspace Audio', labelZh: '阿里云百炼 · 工作空间音频',
    baseUrl: '', baseUrlPlaceholder: BAILIAN_WORKSPACE_URL, website: BAILIAN_KEY_URL,
    models: ['fun-music-v1', 'fun-music-preview'], promptLimit: 2000,
    modelsPath: '/models', catalogFormat: 'bailian', catalogFamily: /^(?:fun-music-(?:v1|preview)|qwen-audio-3\.1-tts-next)$/,
    options: {
      lyrics: textOption('Lyrics', '歌词', 2000),
      instrumental, gender: singingGender, format: format('mp3', 'wav')
    },
    modelOptionOverrides: { 'fun-music-preview': { gender: null } },
    generate: bailianMusic
  },
  'bailian-scene-audio': {
    kind: 'audio', label: 'Alibaba Cloud · Scene Audio', labelZh: '阿里云百炼 · 千问场景音频',
    baseUrl: '', baseUrlPlaceholder: BAILIAN_WORKSPACE_URL, website: BAILIAN_KEY_URL,
    models: ['qwen-audio-3.1-tts-next'], promptLimit: 3000,
    options: {
      format: format('wav', 'mp3', 'pcm'),
      sampleRate: { label: 'Sample rate', labelZh: '采样率', type: 'number', default: 48000, choices: [8000, 16000, 24000, 44100, 48000] },
      channels: { label: 'Channels', labelZh: '声道数', type: 'number', default: 2, choices: [1, 2] }
    },
    generate: bailianSceneAudio
  },
  'kling-audio': {
    kind: 'audio', label: 'Kling · Sound Effects', labelZh: '可灵 · 文生音效',
    baseUrl: 'https://api-singapore.klingai.com', website: 'https://kling.ai/dev/api-key',
    models: ['kling-text-to-audio'], promptLimit: 200,
    options: { duration: { ...duration(5, 3, 10), integer: false }, format: format('mp3', 'wav') },
    returnFormats: JOB_RETURN_FORMATS, generate: klingSoundEffects
  },
  'siliconflow-speech': {
    kind: 'audio', label: 'SiliconFlow · Speech', labelZh: '硅基流动 · 语音', baseUrl: 'https://api.siliconflow.cn',
    website: 'https://cloud.siliconflow.cn/account/ak', models: ['FunAudioLLM/CosyVoice2-0.5B'], promptLimit: 128000,
    modelsPath: '/v1/models?type=audio', catalogFamily: /^FunAudioLLM\/CosyVoice2-0\.5B$/,
    options: {
      voice: voiceChoices(['Alex', 'Benjamin', 'Charles', 'David', 'Anna', 'Bella', 'Claire', 'Dian']
        .map((name) => [name.toLowerCase(), name])),
      format: format('mp3', 'wav', 'opus', 'pcm'),
      speed: speechLevel('speed', 1, 0.25, 4)
    },
    generate: siliconFlowSpeech
  },
  'zhipu-speech': {
    kind: 'audio', label: 'BigModel · GLM-TTS', labelZh: '智谱 · GLM-TTS', baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    website: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys',
    models: ['glm-tts'], promptLimit: 1024,
    options: {
      voice: voiceChoices([
        ['tongtong', '彤彤'], ['chuichui', '锤锤'], ['xiaochen', '小陈'], ['jam', 'Jam'],
        ['kazi', 'Kazi'], ['douji', 'Douji'], ['luodo', 'Luodo']
      ]),
      speed: speechLevel('speed', 1, 0.5, 2),
      volume: speechLevel('volume', 1, 0.1, 10)
    },
    generate: zhipuSpeech
  },
  'doubao-tts': {
    kind: 'audio', label: 'Volcengine · Doubao Speech', labelZh: '火山引擎 · 豆包语音',
    baseUrl: 'https://openspeech.bytedance.com', website: 'https://console.volcengine.com/speech/app',
    models: ['seed-tts-1.1'], promptLimit: 300,
    // V1 非流式接口：鉴权头是 `Bearer;<token>`（分号、无空格），appid 只在请求体里。
    auth: { mode: 'custom', header: 'Authorization', prefix: 'Bearer;' },
    credentials: [{ name: 'appId', label: 'App ID', labelZh: '应用 ID', required: true, docs: 'https://console.volcengine.com/speech/app' }],
    options: {
      voice: voiceChoices([
        ['zh_female_qingxinnvsheng_moon_bigtts', '清新女声'],
        ['zh_male_yangguangqingnian_moon_bigtts', '阳光青年'],
        ['zh_female_shuangkuaisisi_moon_bigtts', '爽快思思'],
        ['zh_female_tianmeitaozi_mars_bigtts', '甜美桃子'],
        ['zh_male_lengkugege_emo_v2_mars_bigtts', '冷酷哥哥']
      ]),
      format: format('mp3', 'wav', 'pcm'),
      rate: { label: 'Sample rate', labelZh: '采样率', type: 'number', default: 24000, choices: [8000, 16000, 24000] },
      speed: speechLevel('speed', 1, 0.1, 2),
      volume: speechLevel('volume', 1, 0.5, 2)
    },
    generate: doubaoSpeech
  },
  'doubao-tts-v3': {
    kind: 'audio', label: 'Volcengine · Doubao Audio V3', labelZh: '火山引擎 · 豆包音频 V3',
    baseUrl: DOUBAO_SPEECH_URL, website: DOUBAO_SPEECH_KEY_URL,
    // 只能配 uranus 音色：seed-tts-2.0 的资源 ID 与音色家族是一一对应的，混着放会一路报 45000000。
    models: ['seed-tts-2.0'],
    modelOptionOverrides: { 'seed-tts-2.0': { style: speechStyle } },
    // V3 单向流式：新版控制台只要一个 API Key（放 X-Api-Key），版本由 X-Api-Resource-Id 选。
    auth: { mode: 'custom', header: 'X-Api-Key' },
    options: {
      voice: voiceChoices([
        [DOUBAO_DIRECTION_VOICES[0], 'vivi 2.0'],
        [DOUBAO_DIRECTION_VOICES[1], '小何 2.0']
      ]),
      format: format('mp3', 'ogg_opus', 'pcm'),
      sampleRate: {
        label: 'Sample rate', labelZh: '采样率', type: 'number', defaultLabel: 'media.sampleRateByFormat',
        choices: [8000, 16000, 22050, 24000, 32000, 44100, 48000]
      },
      speed: speechLevel('speed', 0, -50, 100),
      volume: speechLevel('volume', 0, -50, 100)
    },
    returnFormats: [], generate: doubaoSpeechV3
  },
  'doubao-scene-audio': {
    kind: 'audio', label: 'Volcengine · Seed Audio', labelZh: '火山引擎 · 豆包音频生成',
    baseUrl: DOUBAO_SPEECH_URL, website: DOUBAO_SPEECH_KEY_URL,
    models: ['seed-audio-1.0'], promptLimit: 3000, auth: { mode: 'custom', header: 'X-Api-Key' },
    options: { format: format('mp3', 'wav', 'ogg_opus', 'pcm') },
    generate: doubaoSceneAudio
  },
  'doubao-music': {
    kind: 'audio', label: 'Volcengine · Doubao Music', labelZh: '火山引擎 · 豆包音乐',
    baseUrl: 'https://open.volcengineapi.com', website: 'https://console.volcengine.com/iam/keymanage/',
    models: ['doubao-music-song', 'doubao-music-bgm'], promptLimit: 2000,
    signer: 'volcengine', auth: { mode: 'none' }, keyRequired: true,
    credentials: [{
      name: 'accessKeyId', label: 'Access Key ID', labelZh: 'Access Key ID', required: true,
      docs: 'https://console.volcengine.com/iam/keymanage/'
    }],
    options: {
      lyrics: textOption('Lyrics', '歌词', 2000),
      duration: duration(undefined, 30, 240), format: format('wav', 'mp3'),
      prepaid: { label: 'Use prepaid credits', labelZh: '使用预付费额度', type: 'boolean', default: false }
    },
    modelOptionOverrides: {
      'doubao-music-bgm': { duration: duration(undefined, 30, 120), lyrics: null, format: null }
    },
    returnFormats: JOB_RETURN_FORMATS, generate: doubaoMusic
  },
  'tencent-tts': {
    kind: 'audio', label: 'Tencent Cloud · Speech', labelZh: '腾讯云 · 语音合成',
    baseUrl: 'https://tts.tencentcloudapi.com', website: TENCENT_KEY_URL,
    models: ['TextToVoice'], promptLimit: 150, signer: 'tc3',
    modelOptionOverrides: { TextToVoice: {
      emotion: emotionOption('neutral', 'sad', 'happy', 'angry', 'fear', 'sajiao', 'amaze', 'disgusted', 'peaceful')
    } },
    credentials: [tencentSecretId],
    options: {
      voice: voiceChoices([
        ['101001', '智瑜（情感女声）'],
        ['101004', '智云（通用男声）'],
        ['501000', '智斌（阅读男声）'],
        [TENCENT_EMOTION_VOICE, '爱小豪（聊天男声）'],
        ['402000', '云晓芙（超自然女声）']
      ]),
      codec: format('wav', 'mp3', 'pcm'),
      sampleRate: { label: 'Sample rate', labelZh: '采样率', type: 'number', default: 16000, choices: [16000, 8000, 24000] },
      speed: speechLevel('speed', 0, -2, 6),
      volume: speechLevel('volume', 0, -10, 10)
    },
    generate: tencentSpeech
  },
  'tencent-mureka': {
    kind: 'audio', label: 'Tencent Cloud TokenHub · Mureka', labelZh: '腾讯云 TokenHub · Mureka',
    baseUrl: 'https://tokenhub.tencentmaas.com/v1', website: 'https://console.cloud.tencent.com/tokenhub/apikey',
    models: ['mureka-music-v9'], promptLimit: 2000, modelsPath: '/models', catalogFamily: /^mureka-music-v9$/,
    options: { lyrics: textOption('Lyrics', '歌词', 5000), instrumental },
    generate: tencentMurekaMusic
  },
  'tencent-vod-music': {
    ...tencentVod, label: 'Tencent Cloud VOD · Audio', labelZh: '腾讯云点播 · 音频生成',
    models: ['MiniMaxMusic'],
    options: {
      ...tencentVod.options,
      lyrics: textOption('Lyrics', '歌词', 3500)
    },
    returnFormats: JOB_RETURN_FORMATS, generate: (args) => tencentVodAudio('music', args)
  },
  'tencent-vod-sfx': {
    ...tencentVod, label: 'Tencent Cloud VOD · Sound Effects', labelZh: '腾讯云点播 · 音效',
    models: ['Kling'],
    returnFormats: JOB_RETURN_FORMATS, generate: (args) => tencentVodAudio('sfx', args)
  },
  'iflytek-tts': {
    kind: 'audio', label: 'iFlytek · Speech', labelZh: '讯飞 · 语音合成',
    baseUrl: 'https://tts-api.xfyun.cn', website: 'https://console.xfyun.cn/services/tts',
    models: ['online-tts'], promptLimit: 2000, transport: 'websocket',
    credentials: [
      { name: 'appId', label: 'App ID', labelZh: '应用 ID', required: true, docs: 'https://console.xfyun.cn/services/tts' },
      { name: 'apiSecret', label: 'API Secret', labelZh: 'API Secret', secret: true, required: true, docs: 'https://console.xfyun.cn/services/tts' }
    ],
    options: {
      voice: voiceChoices([
        ['xiaoyan', '小燕'],
        ['x4_yeting', '希涵（影视解说）'],
        ['x4_guanshan', '关山（纪录片）'],
        ['x4_pengfei', '小鹏（新闻）'],
        ['x4_qianxue', '千雪（听书）'],
        ['x4_mingge', '明哥（听书）']
      ]),
      format: format('mp3', 'pcm'),
      speed: speechLevel('speed', 50, 0, 100),
      volume: speechLevel('volume', 50, 0, 100),
      pitch: speechLevel('pitch', 50, 0, 100)
    },
    returnFormats: [], generate: iflytekSpeech
  },
  'iflytek-long-tts': {
    kind: 'audio', label: 'iFlytek · Long Text Speech', labelZh: '讯飞 · 长文本语音合成',
    baseUrl: 'https://api-dx.xf-yun.com', website: 'https://console.xfyun.cn/services/longText',
    // 单次约 10 万字符：先把整段文本提交成任务，再轮询任务、最后下载音频。
    models: ['long-text-tts'], promptLimit: 100000, keyRequired: true,
    // 鉴权全在 query 签名里（host / date / authorization），不发 Authorization 头。
    auth: { mode: 'none' },
    credentials: [
      { name: 'appId', label: 'App ID', labelZh: '应用 ID', required: true, docs: 'https://console.xfyun.cn/services/longText' },
      { name: 'apiSecret', label: 'API Secret', labelZh: 'API Secret', secret: true, required: true, docs: 'https://console.xfyun.cn/services/longText' }
    ],
    options: {
      voice: voiceChoices([
        ['x4_yeting', '希涵'],
        ['x4_qianxue', '千雪听书'],
        ['x4_lingbosong', '聆伯松（老年男）'],
        ['x4_xiuying', '秀英（老年女）'],
        ['x4_mingge', '明哥听书'],
        ['x4_guanshan', '关山专题'],
        ['x4_pengfei', '小鹏新闻'],
        ['x4_doudou', '豆豆（男童）'],
        ['x4_xiaoguo', '小果'],
        ['x4_chaoge', '超哥'],
        ['x4_wangqianqian', '嘉欣'],
        ['x4_lingxiaozhen_eclives', '聆小臻']
      ]),
      format: format('mp3', 'pcm'),
      sampleRate: { label: 'Sample rate', labelZh: '采样率', type: 'number', default: 16000, choices: [16000, 8000, 24000] },
      speed: speechLevel('speed', 50, 0, 100, { integer: true }),
      volume: speechLevel('volume', 50, 0, 100, { integer: true }),
      pitch: speechLevel('pitch', 50, 0, 100, { integer: true })
    },
    returnFormats: JOB_RETURN_FORMATS, generate: iflytekLongSpeech
  },
  ...Object.fromEntries(Object.keys(mediaFormats).flatMap((kind) => [
    ['comfyui-' + kind, {
      kind, source: 'local', label: 'ComfyUI', website: 'https://www.comfy.org/',
      baseUrl: 'http://127.0.0.1:8188', optionalKey: true, models: [], options: {},
      modelsPath: '/object_info', catalogFormat: 'comfyui',
      setup: 'workflow', formats: mediaFormats[kind], returnFormats: JOB_RETURN_FORMATS, generate: (args) => comfyMedia(kind, args)
    }],
    ['custom-' + kind, {
      kind, source: 'custom', label: 'Custom', labelKey: 'form.customProtocol',
      baseUrl: '', optionalKey: true, models: [], options: {},
      setup: 'request', formats: mediaFormats[kind], generate: (args) => customMedia(kind, args)
    }]
  ])),
  'kokoro-speech': {
    kind: 'audio', source: 'local', label: 'Kokoro-FastAPI', website: 'https://github.com/remsky/Kokoro-FastAPI',
    baseUrl: 'http://127.0.0.1:8880/v1', optionalKey: true, models: ['kokoro'],
    options: { voice: voice('af_bella', 'Bella'), format: format('mp3', 'wav', 'flac', 'opus'), speed: localSpeechSpeed },
    generate: compatibleSpeech
  },
  'gpt-sovits-speech': {
    kind: 'audio', source: 'local', label: 'GPT-SoVITS (API v2)', website: 'https://github.com/RVC-Boss/GPT-SoVITS/blob/main/api_v2.py',
    baseUrl: 'http://127.0.0.1:9880', optionalKey: true, models: ['GPT-SoVITS'], audioReferenceField: false,
    options: {
      referencePath: { ...textOption('Reference WAV path on the server', '服务端参考音频路径'), picker: false },
      referenceText: { ...textOption('Reference transcript', '参考音频文本'), picker: false },
      referenceLanguage: { ...textOption('Reference language', '参考音频语种'), default: 'zh', picker: false },
      language: { ...textOption('Text language', '合成文本语种'), default: 'auto' },
      speed: localSpeechSpeed
    },
    generate: gptSoVitsSpeech
  },
  'cosyvoice-speech': {
    kind: 'audio', source: 'local', label: 'CosyVoice (SFT)', website: 'https://github.com/QwenAudio/CosyVoice#build-for-deployment',
    baseUrl: 'http://127.0.0.1:50000', optionalKey: true, models: ['CosyVoice-300M-SFT'], audioReferenceField: false,
    options: { voice: voice('中文女', '中文女'), sampleRate: { label: 'Sample rate', labelZh: '采样率', type: 'number',
      default: 22050, min: 8000, max: 48000, integer: true, picker: false } },
    returnFormats: ['binary'], generate: cosyVoiceSpeech
  },
  'ace-step-music': {
    kind: 'audio', source: 'local', label: 'ACE-Step 1.5', website: 'https://github.com/ACE-Music/ACE-Step-1.5/blob/main/docs/en/API.md',
    baseUrl: 'http://127.0.0.1:8001', optionalKey: true, models: [], modelsPath: '/v1/models', catalogFormat: 'ace-step',
    audioReferenceField: false, options: {
      lyrics: localLyrics, duration: duration(undefined, 10, 600), format: format('mp3', 'wav', 'flac', 'opus', 'aac')
    }, returnFormats: JOB_RETURN_FORMATS, generate: aceStepMusic
  },
  'localai-speech': {
    kind: 'audio', source: 'local', label: 'LocalAI · Speech', labelZh: 'LocalAI · 语音',
    website: 'https://localai.io/docs/models/capabilities/audio/text-to-audio/',
    baseUrl: 'http://127.0.0.1:8080/v1', optionalKey: true, models: [], modelsPath: '/models',
    catalogFamily: /tts|speech|piper|kokoro|cosyvoice|parler/i,
    options: { voice: localVoice, format: localSpeechFormat, instructions: speechStyle, speed: localSpeechSpeed },
    generate: compatibleSpeech
  },
  'localai-music': {
    kind: 'audio', source: 'local', label: 'LocalAI · Music', labelZh: 'LocalAI · 音乐',
    website: 'https://localai.io/docs/models/capabilities/audio/text-to-audio/#music-and-sound-generation-api-v1sound-generation',
    baseUrl: 'http://127.0.0.1:8080/v1', optionalKey: true, models: [], modelsPath: '/models',
    catalogFamily: /ace[-_]?step|yue|music|stable[-_]?audio|audioldm/i, audioReferenceField: false,
    options: { lyrics: localLyrics, duration: duration(undefined, 1, 600), instrumental }, generate: localAiSound
  },
  'localai-sound-effects': {
    kind: 'audio', source: 'local', label: 'LocalAI · Sound effects', labelZh: 'LocalAI · 音效',
    website: 'https://localai.io/docs/models/capabilities/audio/text-to-audio/#music-and-sound-generation-api-v1sound-generation',
    baseUrl: 'http://127.0.0.1:8080/v1', optionalKey: true, models: [], modelsPath: '/models',
    catalogFamily: /stable[-_]?audio|audioldm|sound/i, audioReferenceField: false,
    options: { duration: duration(undefined, 1, 600) }, generate: localAiSound
  },
  'vllm-omni-speech': {
    kind: 'audio', source: 'local', label: 'vLLM-Omni · Speech', labelZh: 'vLLM-Omni · 语音',
    website: 'https://docs.vllm.ai/projects/vllm-omni/en/stable/serving/speech_api/',
    baseUrl: 'http://127.0.0.1:8091/v1', optionalKey: true, models: [], modelsPath: '/models', catalogFormat: 'served-model',
    options: { voice: localVoice, format: localSpeechFormat, instructions: speechStyle, speed: localSpeechSpeed,
      taskType: { label: 'Qwen3-TTS task', labelZh: 'Qwen3-TTS 任务', type: 'string', choices: ['CustomVoice', 'VoiceDesign', 'Base'], picker: false },
      referenceText: { ...textOption('Reference transcript', '参考音频文本'), picker: false } },
    generate: compatibleSpeech
  },
  'vllm-omni-audio': {
    kind: 'audio', source: 'local', label: 'vLLM-Omni · Audio generation', labelZh: 'vLLM-Omni · 音乐与音效',
    website: 'https://docs.vllm.ai/projects/vllm-omni/en/stable/serving/audio_generate_api/',
    baseUrl: 'http://127.0.0.1:8091/v1', optionalKey: true, models: [], modelsPath: '/models', catalogFormat: 'served-model',
    audioReferenceField: false, options: { duration: duration(undefined, 1, 600), format: localSpeechFormat }, generate: vllmOmniAudio
  },
  'localai-video': {
    kind: 'video', source: 'local', label: 'LocalAI', website: 'https://localai.io/docs/models/capabilities/vision/video-generation/',
    baseUrl: 'http://127.0.0.1:8080', optionalKey: true, models: [], modelsPath: '/v1/models',
    catalogFamily: /video|wan[\d.]|ltx|hunyuan|minimax.h3|mochi|cogvideo|sora|cosmos/i,
    options: localVideoOptions, returnFormats: JOB_RETURN_FORMATS, generate: localAiVideo
  },
  'vllm-omni-video': {
    kind: 'video', source: 'local', label: 'vLLM-Omni', website: 'https://docs.vllm.ai/projects/vllm-omni/en/stable/serving/videos_api/',
    baseUrl: 'http://127.0.0.1:8091/v1', optionalKey: true, models: [], modelsPath: '/models', catalogFormat: 'served-model',
    options: localVideoOptions, returnFormats: JOB_RETURN_FORMATS, generate: videoApiJob
  },
  'sglang-video': {
    kind: 'video', source: 'local', label: 'SGLang Diffusion', website: 'https://github.com/sgl-project/sglang/blob/main/docs/docs/sglang-diffusion/api/openai_api.mdx',
    baseUrl: 'http://127.0.0.1:30010/v1', optionalKey: true, models: [], modelsPath: '/models', catalogFormat: 'sglang-video',
    options: localVideoOptions, returnFormats: JOB_RETURN_FORMATS, generate: videoApiJob
  }
};

const ELEVENLABS_AUDIO = { speech: 'elevenlabs', music: 'elevenlabs-music', 'sound-effects': 'elevenlabs-sound-effects' };
const MINIMAX_AUDIO = { speech: 'minimax-speech', music: 'minimax-music' };
const LOCALAI_SOUND = { music: 'localai-music', 'sound-effects': 'localai-sound-effects' };
const AUDIO_GENERATORS = {
  'kokoro-speech': { speech: 'kokoro-speech' },
  'localai-speech': { speech: 'localai-speech' },
  'localai-music': LOCALAI_SOUND,
  'localai-sound-effects': LOCALAI_SOUND,
  'vllm-omni-speech': { speech: 'vllm-omni-speech' },
  'vllm-omni-audio': { 'sound-effects': 'vllm-omni-audio', music: 'vllm-omni-audio' },
  'gpt-sovits-speech': { speech: 'gpt-sovits-speech' },
  'cosyvoice-speech': { speech: 'cosyvoice-speech' },
  'ace-step-music': { music: 'ace-step-music' },
  elevenlabs: ELEVENLABS_AUDIO,
  'elevenlabs-music': ELEVENLABS_AUDIO,
  'elevenlabs-sound-effects': ELEVENLABS_AUDIO,
  'minimax-speech': MINIMAX_AUDIO,
  'minimax-music': MINIMAX_AUDIO,
  'google-speech': { speech: 'google-speech' },
  'bailian-tts': { speech: 'bailian-tts' },
  'siliconflow-speech': { speech: 'siliconflow-speech' },
  'zhipu-speech': { speech: 'zhipu-speech' },
  'doubao-tts': { speech: 'doubao-tts' },
  'doubao-tts-v3': { speech: 'doubao-tts-v3', 'sound-effects': 'doubao-scene-audio' },
  'doubao-scene-audio': { 'sound-effects': 'doubao-scene-audio' },
  'doubao-music': { music: 'doubao-music' },
  'bailian-music': { music: 'bailian-music', 'sound-effects': 'bailian-scene-audio' },
  'bailian-scene-audio': { 'sound-effects': 'bailian-scene-audio' },
  'kling-audio': { 'sound-effects': 'kling-audio' },
  'tencent-tts': { speech: 'tencent-tts' },
  'tencent-mureka': { music: 'tencent-mureka' },
  'tencent-vod-music': { music: 'tencent-vod-music', 'sound-effects': 'tencent-vod-sfx' },
  'tencent-vod-sfx': { 'sound-effects': 'tencent-vod-sfx' },
  'iflytek-tts': { speech: 'iflytek-tts' },
  'iflytek-long-tts': { speech: 'iflytek-long-tts' },
  'openai-compatible-speech': { speech: 'openai-compatible-speech' },
  'comfyui-audio': { speech: 'comfyui-audio', music: 'comfyui-audio', 'sound-effects': 'comfyui-audio' },
  'custom-audio': { speech: 'custom-audio', music: 'custom-audio', 'sound-effects': 'custom-audio' }
};
const AUDIO_VARIANT_PRESETS = new Set([
  'elevenlabs-music', 'elevenlabs-sound-effects', 'minimax-music',
  'bailian-scene-audio', 'doubao-scene-audio', 'tencent-vod-sfx'
]);

// Keep matching at token boundaries: short IDs such as gen4.5 must not match gen4.50.
function modelMatcherSource(model) {
  const name = model.split(/([-_.]+)/).map((part, index) => index % 2
    ? '[-_.]+' : part.replace(/[.*+?^$\{\}()|[\]\\]/g, '\\$&')).join('');
  return '(?:^|[^a-z0-9])' + name + '(?=$|[^a-z0-9])';
}

const MODEL_RULES = [...new Set(Object.values(providers).flatMap((provider) => provider.models))]
  .map((model) => ({ model, pattern: modelMatcherSource(model), weight: model.replace(/[^a-z0-9]/gi, '').length }))
  .sort((a, b) => b.weight - a.weight);

function presetModelMatchers(models) {
  const accepted = new Set(models);
  const local = models.map((model) => new RegExp(modelMatcherSource(model), 'i'));
  // Include more specific sibling IDs to stop a broad preset from taking their capabilities.
  return MODEL_RULES.filter((rule) => accepted.has(rule.model) || local.some((pattern) => pattern.test(rule.model)))
    .map(({ model, pattern, weight }) => ({ model, pattern, weight, supported: accepted.has(model) }));
}

const returnFormatsOf = (provider) => provider.returnFormats || HTTP_RETURN_FORMATS;

// 协议选择器按请求实现分组。提供商 ID 仍决定地址、模型目录、选项及凭据作用域。
const protocolGroups = [
  ['OpenAI Audio Speech', 'openai-compatible-speech', 'kokoro-speech', 'localai-speech'],
  ['LocalAI Sound Generation', 'localai-music', 'localai-sound-effects'],
  ['Runway', 'runway', 'runway-seedance'],
  ['DashScope Video', 'dashscope-video', 'dashscope-wan3'],
  ['MiniMax Video', 'minimax-video', 'minimax-video-fast'],
  ['OpenAI Videos (multipart)', 'vllm-omni-video', 'sglang-video']
];
const protocolInfo = new Map(protocolGroups.flatMap(([protocolLabel, ...ids]) =>
  ids.map(id => [id, { protocolId: ids[0], protocolLabel }])));

// 可移植的格式只读取最终响应。握手、提交与轮询仍由请求协议负责。
const binaryOutputs = new Set([
  'elevenlabs', 'elevenlabs-music', 'elevenlabs-sound-effects', 'openai-compatible-speech',
  'siliconflow-speech', 'zhipu-speech', 'kokoro-speech', 'gpt-sovits-speech',
  'localai-speech', 'localai-music', 'localai-sound-effects', 'vllm-omni-speech', 'vllm-omni-audio'
]);
const jsonOutputs = {
  'google-video': (r, _, format, client) => googleVideoOutput(r, client),
  'comfyui-audio': (r, _, format, client) => comfyOutput(r, client, 'audio', format),
  'comfyui-video': (r, _, format, client) => comfyOutput(r, client, 'video', format),
  'doubao-scene-audio': (r, get, format) => doubaoSceneOutput(r, get, format || 'mp3'),
  'minimax-speech': (r, _, format) => miniMaxAudio(r, format || 'mp3'),
  'minimax-music': (r, _, format) => miniMaxAudio(r, format || 'mp3'),
  'google-speech': r => encodedMedia(googleOutput(r, 'audio')?.data, 'base64', 'wav'),
  'tencent-tts': (r, _, format) => encodedMedia(tencentResponse(r, 'speech')?.Audio, 'base64', format || 'mp3'),
  'doubao-tts': (r, _, format) => doubaoSpeechOutput(r, format || 'mp3'),
  // HTTP 中转可以合并讯飞音频帧。原生 WebSocket 仍逐帧读取，不能把中间帧当成整段音频。
  'iflytek-tts': (r, _, format) => {
    const frames = Array.isArray(r) ? r : [r];
    const chunks = [];
    let remaining = AUDIO_LIMIT;
    for (const frame of frames) {
      if (frame?.code !== undefined && frame.code !== 0) throw submissionError('iFlytek synthesis failed', Number.isInteger(frame.code));
      if (frame?.data?.audio) {
        const chunk = decodeMedia(frame.data.audio, 'base64', remaining);
        chunks.push(chunk);
        remaining -= chunk.length;
      }
      if (frame?.data?.status === 2) return mediaResult(Buffer.concat(chunks), format || 'mp3');
    }
    throw new Error('iFlytek returned incomplete audio');
  },
  'bailian-tts': (r, get, format) => get(r?.output?.audio?.url, format || 'wav'),
  'bailian-music': (r, get, format) => get(r?.output?.audio?.url, format || 'mp3'),
  'bailian-scene-audio': (r, get, format) => get(r?.output?.audio?.url, format || 'wav'),
  'doubao-music': (r, get, format) => get(r?.Result?.SongDetail?.AudioUrl, format || 'mp3'),
  'tencent-mureka': (r, get) => get(r?.choices?.[0]?.url, 'mp3'),
  'tencent-vod-music': (r, get, format) => get(r?.Response?.AigcAudioTask?.Output?.AudioInfos?.[0]?.FileUrl, format || 'mp3'),
  'kling-audio': (r, get, format) => {
    const audio = r?.data?.task_result?.audios?.[0];
    return get(audio?.['url_' + format] || audio?.url_mp3 || audio?.url_wav, format || 'mp3');
  },
  'ace-step-music': (r, get, format) => {
    const tracks = typeof r?.result === 'string' ? JSON.parse(r.result) : r?.result;
    return get(tracks?.find(track => track?.status === 1 && track.file)?.file, format || 'mp3');
  },
  'iflytek-long-tts': (r, get, format) => get(Buffer.from(r?.payload?.audio?.audio || '', 'base64').toString().trim(), format || 'mp3'),
  runway: (r, get) => get(r?.output?.[0], 'mp4'),
  'openai-videos': (r, get) => get(r?.video_url || r?.url || 'videos/' + pathId(r?.id, 'video ID') + '/content', 'mp4'),
  'dashscope-video': (r, get) => get(r?.output?.results?.[0]?.video_url ?? r?.output?.video_url, 'mp4'),
  'seedance-ark': (r, get) => get(r?.content?.video_url, 'mp4'),
  kling: (r, get) => get(r?.data?.[0]?.outputs?.find(item => item?.type === 'video')?.url, 'mp4'),
  'zhipu-video': (r, get) => get(r?.video_result?.[0]?.url, 'mp4'),
  'minimax-video': (r, get) => get(r?.task?.content?.url, 'mp4'),
  'localai-video': (r, get) => get(r?.data?.[0]?.url, 'mp4'),
  'vllm-omni-video': (r, get) => get(r?.url || (r?.id && 'videos/' + pathId(r.id, 'video ID') + '/content'), 'mp4')
};
// 返回格式独立于请求协议。旧配置仍可使用原 ID 和原有的缺省文件格式。
const outputAliases = new Map([
  ...[...binaryOutputs].map(id => [id, 'binary']),
  ['minimax-music', 'minimax-speech'],
  ['bailian-music', 'bailian-tts'], ['bailian-scene-audio', 'bailian-tts'],
  ['tencent-vod-sfx', 'tencent-vod-music'],
  ['runway-seedance', 'runway'], ['dashscope-wan3', 'dashscope-video'],
  ['minimax-video-fast', 'minimax-video'],
  ['vllm-omni-video', 'openai-videos'], ['sglang-video', 'openai-videos']
]);
const outputIdOf = id => outputAliases.get(id) || id;
const outputLabels = {
  'minimax-speech': 'MiniMax · data.audio (Hex)',
  'bailian-tts': 'DashScope · output.audio.url',
  'google-speech': 'Gemini Interactions · steps[].content[].data (Base64)',
  'kling-audio': 'Kling · data.task_result.audios[].url_mp3 / url_wav',
  'doubao-tts': 'Doubao TTS · data (Base64)',
  'doubao-tts-v3': 'Doubao TTS V3 · SSE · data (Base64)',
  'doubao-scene-audio': 'Doubao Audio · url / audio (Base64)',
  'doubao-music': 'Doubao Music · Result.SongDetail.AudioUrl',
  'tencent-tts': 'Tencent TTS · Response.Audio (Base64)',
  'tencent-mureka': 'Mureka · choices[0].url',
  'tencent-vod-music': 'Tencent VOD · AudioInfos[0].FileUrl',
  'iflytek-tts': 'iFlytek · data.audio (Base64) + data.status',
  'iflytek-long-tts': 'iFlytek · payload.audio.audio (Base64 URL)',
  'comfyui-audio': 'ComfyUI · /history → outputs → /view',
  'cosyvoice-speech': 'CosyVoice · PCM16LE → WAV (22050 Hz)',
  'ace-step-music': 'ACE-Step · result[].file',
  'openai-videos': 'OpenAI Videos · video_url / url / /videos/{id}/content',
  runway: 'Runway · output[0]',
  'dashscope-video': 'DashScope · output.results[0].video_url / output.video_url',
  'google-video': 'Gemini Interactions · steps[].content[] · data / uri',
  'seedance-ark': 'Seedance · content.video_url',
  kling: 'Kling · data[0].outputs[].url',
  'zhipu-video': 'CogVideoX · video_result[0].url',
  'minimax-video': 'MiniMax · task.content.url',
  'comfyui-video': 'ComfyUI · /history → outputs → /view',
  'localai-video': 'LocalAI · data[0].url'
};
for (const [alias, target] of outputAliases) {
  if (target !== 'binary') jsonOutputs[alias] ||= jsonOutputs[target];
}

function outputModes(id, modes) {
  const provider = providers[id];
  // 只列当前传输能读取的类型。即使是 WebSocket 等专用协议，也始终可显式选回原生读取器。
  const compatible = Object.keys(providers).filter(key => providers[key].kind === provider.kind && (
    (modes.includes('binary') && (binaryOutputs.has(key) || key === 'cosyvoice-speech' || key === 'doubao-tts-v3') && id !== 'cosyvoice-speech') ||
    (modes.includes('url') && Object.hasOwn(jsonOutputs, key))));
  const formats = modes.includes('url') ? [
    'text-url', 'text-base64', 'chat-link', 'filtered-json',
    ...(provider.kind === 'audio' ? ['chat-audio', 'gemini-audio', 'hex'] : []),
    ...(provider.kind === 'audio' && modes.includes('binary') ? ['pcm16'] : []),
    // Built-in async protocols already own their polling loop. Only a raw
    // submission can supply a new task, never start a second job from a result.
    ...(provider.setup === 'request'
      ? ['task-json', provider.kind === 'audio' ? 'task-suno' : 'task-videos', 'task-kie'] : [])
  ] : [];
  return [...new Set(['detect', ...modes, ...formats, ...(provider.setup === 'request' ? [] : [id]), ...compatible].map(outputIdOf))];
}

export const MEDIA_PRESETS = Object.fromEntries(Object.entries(providers).map(([id, provider]) => {
  const { kind, label, labelZh, labelKey, website, baseUrl, baseUrlPlaceholder,
    models, options, modelOptionOverrides, optionalKey, setup, formats, source = 'catalog' } = provider;
  const defaultAuth = typeof provider.auth === 'string' ? { mode: 'custom', header: provider.auth }
    : provider.auth || { mode: 'bearer' };
  // 除 Key 之外还要的凭据（appid、SecretId…）。只把字段名和显示名发给客户端，值永远不出宿主。
  const credentials = (provider.credentials || []).map((entry) => ({
    name: entry.name, label: entry.label || entry.name, labelZh: entry.labelZh || entry.label || entry.name,
    secret: entry.secret === true, required: entry.required === true, docs: entry.docs
  }));
  const pathKey = {
    'runway-seedance': 'runway', 'dashscope-wan3': 'dashscope-video', 'google-video': 'google-speech',
    'minimax-video-fast': 'minimax-video'
  }[id] || id;
  const generatePath = setup === 'workflow' ? GENERATE_PATHS.comfyui : GENERATE_PATHS[pathKey];
  const generators = Object.entries(AUDIO_GENERATORS[id] || {});
  const catalogModels = kind === 'audio' ? [...new Set(generators.flatMap(([, generator]) => providers[generator].models))] : models;
  const catalogNames = Object.fromEntries(catalogModels.filter((model) => Object.hasOwn(modelNames, model))
    .map((model) => [model, modelNames[model]]));
  const audio = kind === 'audio' ? {
    defaultAudioType: generators.find(([, generator]) => generator === id)?.[0],
    audioTypes: Object.fromEntries(generators.map(([type, generator]) => [type, {
      models: providers[generator].models, options: providers[generator].options,
      ...(configurableAudioProtocol(providers[generator]) && { audioReferenceField: true }),
      generatePath: GENERATE_PATHS[generator] || generatePath, outputId: outputIdOf(generator),
      returnFormats: outputModes(id, returnFormatsOf(providers[generator]))
    }])),
    speechDelivery: speechDeliverySpec(AUDIO_GENERATORS[id]?.speech),
    catalogVisible: !AUDIO_VARIANT_PRESETS.has(id)
  } : {};
  return [id, { id, kind, label, labelZh, labelKey, website, baseUrl, baseUrlPlaceholder, models, catalogModels, catalogNames,
    ...protocolInfo.get(id), outputId: outputIdOf(id), outputLabel: outputLabels[id],
    modelMatchers: presetModelMatchers(catalogModels),
    options, modelOptionOverrides,
    ...(kind === 'video' && {
      referenceNames: nativeReferenceNames[id],
      imageModes: videoImageModels[id] || {},
      videoReferences: videoReferenceModels[id] || {},
      imageInputs: Object.fromEntries([...new Set([...models, ...Object.keys(videoImageModels[id] || {})])]
        .map((model) => [model, videoImageModels[id]?.[model] ? videoReferenceEncoding(id) : 'none']))
    }),
    optionalKey, setup, formats, source,
    returnFormats: outputModes(id, returnFormatsOf(provider).filter((mode) =>
      generators.every(([, generator]) => returnFormatsOf(providers[generator]).includes(mode)))),
    defaultAuth, generatePath, modelsPath: provider.modelsPath, credentials, signer: provider.signer,
    keyRequired: provider.keyRequired === true, transport: provider.transport, ...audio }];
}));

export function mediaAudioType(adapter, model, explicit) {
  if (adapter.kind !== 'audio') return undefined;
  if (explicit !== undefined && explicit !== '') {
    if (typeof explicit !== 'string' || !Object.hasOwn(adapter.audioTypes, explicit)) {
      throw new Error('Choose an audio type supported by this protocol.');
    }
    return explicit;
  }
  return inferMediaAudioType(adapter, model);
}

export function mediaGeneratorId(protocol, audioType) {
  return audioType ? AUDIO_GENERATORS[protocol][audioType] : protocol;
}

export function validateMediaPrompt(prompt, generatorId, canonicalModel) {
  const limits = providers[generatorId].promptLimit;
  const configuredLimit = typeof limits === 'number' ? limits : limits?.[canonicalModel];
  const limit = Number.isInteger(configuredLimit) ? configuredLimit : 32_000;
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('Provide a nonempty prompt.');
  if (prompt.length > limit) throw new Error(`The selected media model accepts prompts of up to ${limit} characters`);
}

export function validMediaPath(value) {
  return typeof value === 'string' && value.length <= 2048 && /^\/(?!\/)[^\\\s#]*$/.test(value);
}

export function parseMediaWorkflow(value) {
  const parsed = parseWorkflow(value);
  if (parsed.format !== 'api' || !workflowInputPlaceholders(parsed.graph).has('prompt')) {
    throw new Error('Export a ComfyUI API-format workflow and put {{prompt}} in a text input.');
  }
  return parsed.graph;
}

export function normalizeMediaOutput(value, kind, returnFormats = MEDIA_PRESETS['custom-' + kind]?.returnFormats || HTTP_RETURN_FORMATS) {
  const { responseType, format } = value || {};
  if (!returnFormats.includes(outputIdOf(responseType)) ||
      (outputAliases.has(responseType) && providers[responseType].kind !== kind)) {
    throw new Error('Choose a return format supported by this protocol.');
  }
  const task = responseType === 'task-json';
  const filtered = responseType === 'filtered-json';
  const result = task ? value.resultType || 'auto' : filtered ? value.resultType || 'url' : responseType;
  const responsePath = value.responsePath || (result === 'hex' ? 'data.audio' : undefined);
  const needsPath = ['url', 'base64', 'hex'].includes(result) || (task && result === 'auto' && !!responsePath);
  if (needsPath && !validMediaOutputPath(responsePath)) {
    throw new Error('Enter the JSON response field path, for example data.0.url.');
  }
  const fields = {};
  if (task || filtered) {
    if (!['url', 'base64', ...(kind === 'audio' ? ['hex'] : []), ...(task ? ['auto', 'content'] : [])].includes(result)) {
      throw new Error('Choose a supported result format.');
    }
    if (result !== 'auto') fields.resultType = result;
    for (const key of [task ? 'taskIdPath' : 'listPath', 'statusPath']) {
      if (task && !value[key]) continue;
      if (!validMediaOutputPath(value[key])) throw new Error((task ? 'Invalid task field path: ' : 'Invalid list field path: ') + key);
      fields[key] = value[key];
    }
    const states = new Set();
    for (const key of task ? ['successStatus', 'failureStatus', 'pendingStatus'] : ['successStatus']) {
      if (task && !value[key]) continue;
      if (typeof value[key] !== 'string' || value[key].length > 256 || value[key].split(',').some(
        word => !word.trim() || !/^[\w .-]+$/.test(word))) throw new Error('Invalid task status: ' + key);
      for (const word of value[key].split(',').map(jobStatus)) {
        if (states.has(word)) throw new Error('Duplicate task status: ' + word);
        states.add(word);
      }
      fields[key] = value[key];
    }
  }
  if (task) {
    for (const key of ['pollPath', ...(result === 'content' ? ['contentPath'] : [])]) {
      if (!value[key] && key === 'pollPath') continue; // status_url, polling_url, urls.get or Location
      if (!validMediaPath(value[key]) || !value[key].includes('{taskId}') || /[{}]/.test(value[key].replaceAll('{taskId}', ''))) {
        throw new Error('Enter a relative path containing {taskId}, for example /tasks/{taskId}.');
      }
      fields[key] = value[key];
    }
  }
  if (responseType === 'pcm16' && value.byteOrder) {
    if (!['le', 'be'].includes(value.byteOrder)) throw new Error('Invalid PCM byte order.');
    fields.byteOrder = value.byteOrder;
  }
  if (['chat-audio', 'gemini-audio', 'pcm16'].includes(responseType) && value.sampleRate !== undefined && value.sampleRate !== '') {
    const rate = Number(value.sampleRate);
    if (!Number.isInteger(rate) || rate < 8000 || rate > 192000) throw new Error('Invalid PCM sample rate.');
    fields.sampleRate = rate;
  }
  // Existing custom configurations can supply a hint for headerless audio or opaque files.
  return { responseType, ...fields, ...(needsPath && { responsePath }),
    ...(mediaFormats[kind].includes(format) && { format }) };
}

export function normalizeMediaRequest(value, kind, { optionalPath = false } = {}) {
  const { path, body, transport } = value || {};
  if (transport && !['json', 'multipart'].includes(transport)) throw new Error('Choose JSON or multipart/form-data.');
  if (!validMediaPath(path) && !(optionalPath && path === '')) {
    throw new Error('Enter an API path beginning with a single slash, for example /generate.');
  }
  let template;
  if (typeof body === 'string' && body.length <= 256 * 1024) {
    try { template = JSON.parse(body); } catch { /* reported below */ }
  }
  if (!template || typeof template !== 'object' || Array.isArray(template)) {
    throw new Error('The request body must be a JSON object (up to 256 KiB).');
  }
  return { path, body, ...(transport === 'multipart' && { transport }), ...normalizeMediaOutput(value, kind) };
}

function httpUrl(value, base) {
  let url;
  try { url = new URL(value, base); } catch { throw new Error('Invalid media endpoint URL'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Invalid media endpoint URL');
  }
  return url;
}

export function mappedMediaOptionSpec(spec, mappings) {
  if (!Object.keys(mappings || {}).length) return spec;
  return Object.fromEntries(Object.entries(spec).map(([key, field]) =>
    [key, mediaMappedSpec(field, Object.hasOwn(mappings, key) ? mappings[key] : undefined)]));
}

function normalizeOptions(specs, supplied) {
  const options = {};
  for (const [key, spec] of Object.entries(specs)) {
    const value = supplied?.[key] ?? spec.default;
    if (value === undefined) continue;
    if (!validMediaOption(value, spec)) {
      const range = spec.min !== undefined && spec.max !== undefined ? ' (' + spec.min + '–' + spec.max + ')' : '';
      throw new Error('Invalid media option: ' + key + range);
    }
    options[key] = value;
  }
  return options;
}

function pathId(value, name) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(value)) throw new Error(`Invalid or missing ${name}`);
  return value;
}

function pathSegment(value, name) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9._-]{1,64}$/.test(value)) throw new Error(`Invalid or missing ${name}`);
  return value;
}

function httpFailure(operation, status, upstream) {
  const detail = upstreamErrorDetail(upstream).slice(0, 600);
  return new Error(`${operation} failed (HTTP ${status})` + (detail ? ': ' + detail : ''));
}

function requestClient({ generationProtection, baseUrl, headers: extraHeaders, connection, fetch, signal, httpError, streamOutput, kind, output, detection, referenceFields, pollIntervalMs, onJob,
  redact = (value) => credentialText(value, connection) }) {
  const base = httpUrl(baseUrl);
  if (base.search || base.hash) throw new Error('Media base URL must not contain a query string or fragment');
  const root = base.href.replace(/\/+$/, '');
  // 显式传入的头优先：腾讯的 TC3 签名要覆盖掉通用的 Authorization。
  const headers = { ...authHeaders(connection), ...extraHeaders };

  async function send(url, init, operation, { allowRedirect = false, describeError } = {}) {
    signal.throwIfAborted();
    let response;
    try { response = await fetch(String(url), { ...init, signal }); } catch {
      signal.throwIfAborted();
      throw Object.assign(new Error(`${operation} request failed`), { code: 'media_network' });
    }
    if (response.ok || (allowRedirect && [301, 302, 303, 307, 308].includes(response.status))) return response;
    const { status } = response;
    const upstream = await readUpstreamError(response, { redact });
    const error = await describeError?.(upstream, status, init.method) ?? httpFailure(operation, status, upstream);
    error.status = status;
    error.retryAfterMs = parseRetryAfter(response.headers);
    if (upstream.code) error.upstreamCode = upstream.code;
    throw error;
  }

  const request = (path, data, extraHeaders) => {
    const multipart = data instanceof FormData;
    if (data !== undefined && referenceFields) {
      for (const [name, value] of referenceFields) {
        if (multipart) data.set(name, typeof value === 'string' ? value : JSON.stringify(value));
        else setReferenceField(data, name, value);
      }
      referenceFields = undefined;
    }
    const { length, ...payload } = multipart ? { body: data } : jsonMediaInit(data);
    return send(authenticatedUrl(`${root}${path}`, connection), {
      method: data === undefined ? 'GET' : 'POST',
      headers: data === undefined || multipart ? { ...headers, ...extraHeaders }
        : { 'Content-Type': 'application/json', ...headers, ...extraHeaders, ...(length !== undefined && { 'Content-Length': String(length) }) },
      // 腾讯 TC3 签名覆盖请求体与 Content-Type，两者都按签名时的值发送。
      ...payload, redirect: 'error'
    }, 'Media provider', { describeError: httpError });
  };

  async function parseJson(response, limit) {
    const bytes = await readBytes(response, limit);
    try { return JSON.parse(bytes.toString('utf8')); } catch {
      throw Object.assign(new Error('Media provider returned invalid JSON'), {
        code: !bytes.length && [202, 204].includes(response.status) ? 'media_no_status' : 'media_invalid_json',
        retryAfterMs: parseRetryAfter(response.headers)
      });
    }
  }

  const json = async (path, data, extraHeaders, limit = MIB) => parseJson(await request(path, data, extraHeaders), limit);
  const base64Limit = kind ? 4 * Math.ceil(MEDIA_OUTPUT_LIMITS[kind] / 3) + MIB : MIB;
  const jsonLimit = type => ['minimax-speech', 'minimax-music', 'hex'].includes(type) || (type === 'detect' && kind === 'audio') ? 2 * AUDIO_LIMIT + MIB
    : ['base64', 'detect', 'text-base64', 'chat-link', 'chat-audio', 'gemini-audio', 'google-speech', 'google-video', 'doubao-scene-audio',
        'tencent-tts', 'doubao-tts', 'iflytek-tts'].includes(type) ? base64Limit : MIB;
  const jobJson = (path, data, extraHeaders, limit = MIB) => json(path, data, extraHeaders,
    Math.max(jsonLimit(output?.responseType === 'filtered-json' ? output.resultType : output?.responseType), limit));
  const binary = (response, extension) => binaryMedia(response, extension, streamOutput);

  let jobReady = false;
  async function waitForJob(id, read, spec) {
    // Only expose a plain task identifier to the tool, never a signed URL or credentials.
    const taskId = /^[a-zA-Z0-9_-]{1,200}$/.test(id) && redact(id) === id ? id : undefined;
    onJob?.({ taskId, phase: 'poll' });
    const onRetry = (attempt, limit) => onJob?.({ taskId, phase: 'poll', attempt, limit });
    const result = await pollMediaJob(read, { ...spec, signal, pollIntervalMs, redact, onRetry });
    jobReady = true;
    onJob?.({ taskId, phase: 'download' });
    return result;
  }

  function download(target, extension, options) {
    const read = () => downloadOnce(target, extension, options);
    return jobReady ? retryMediaRead(read, signal, pollIntervalMs, 'download') : read();
  }

  async function downloadOnce(target, extension, { authenticated = false, detect = false } = {}) {
    if (typeof target !== 'string' || !target.trim()) throw new Error('Media provider returned no download URL');
    let url = httpUrl(target, `${root}/`);
    const originalUrl = url;
    for (let redirects = 0; redirects < 6; redirects++) {
      const trusted = authenticated && url.origin === base.origin;
      const response = await send(trusted ? authenticatedUrl(url, connection) : url, {
        method: 'GET', redirect: 'manual',
        headers: trusted ? headers : {}
      }, 'Media download', { allowRedirect: true });
      if (response.ok) {
        if (jobReady && [202, 204].includes(response.status)) {
          await response.body?.cancel().catch(() => {});
          throw Object.assign(new Error('Media download is not ready'), {
            status: response.status, retryAfterMs: parseRetryAfter(response.headers)
          });
        }
        if (detect) return detectedMedia(response, kind, streamOutput, url, extension, originalUrl, Boolean(detection));
        return extension ? binary(response, extension) : doubaoMusicDownload(response, streamOutput);
      }
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => {});
      if (!location) throw new Error('Media download returned an invalid redirect');
      url = httpUrl(location, url);
      if (trusted && url.origin !== base.origin && connection.auth.mode === 'query') {
        url.searchParams.delete(connection.auth.name);
      }
    }
    throw new Error('Media download returned too many redirects');
  }

  const getMedia = (url, format) => download(url, format, { authenticated: true, detect: true });
  // Only the validated reader configuration can escape this request. The
  // result must also finish saving before the settings store will accept it.
  const remember = (responseType, fields) => {
    detection.output = normalizeMediaOutput({ responseType, ...fields }, kind, detection.formats);
    return detection.output;
  };
  function readDetectedJson(result, spec, location, nativeReader) {
    detection.inspected = true;
    const submitUrl = spec.submitPath && root + spec.submitPath;
    const match = detectMediaJson(result, kind, submitUrl, location);
    // An ambiguous field can still produce a result without pinning a guess.
    if (match?.transient) return readMediaPayload(result, kind, spec, getMedia);
    if (nativeReader && (!match || match.preset === detection.native || !detection.formats.includes(match.preset))) {
      remember(detection.native);
      return nativeReader(result);
    }
    if (!match) throw new Error('No reliable ' + kind + ' output format matched. Auto-detection remains enabled.');
    const { preset, task, ...fields } = match;
    const detected = remember(preset, fields);
    const selected = { ...detected, format: spec.format, submitPath: spec.submitPath };
    return task ? readTask(result, selected, location) : parseOutput(result, selected);
  }
  const parseOutput = (result, spec) => {
    const { responseType, responsePath, format } = spec;
    if (Object.hasOwn(jsonOutputs, responseType)) return jsonOutputs[responseType](result,
      getMedia, format,
      { json, download, waitForJob });
    if (['chat-audio', 'gemini-audio'].includes(responseType)) return readMediaPayload(result, kind, spec, getMedia);
    if (responseType === 'text-base64') {
      if (typeof result !== 'string') throw new Error('Expected a Base64 string or media data URL.');
      return detectedBase64(result.trim(), kind, format);
    }
    if (responseType === 'text-url' || responseType === 'chat-link') {
      assertRelayResult(result);
      const url = responseType === 'text-url' ? mediaResultLink(result, kind) : chatMediaLink(result, kind);
      if (!url) throw new Error('No ' + kind + ' download link found in the response.');
      return /^data:/i.test(url) ? detectedBase64(url, kind, format) : getMedia(url, format);
    }
    if (responseType === 'filtered-json') {
      assertRelayResult(result);
      const ready = new Set(spec.successStatus.split(',').map(jobStatus));
      const items = mediaValue(result, spec.listPath, Array.isArray);
      for (const item of items || []) {
        const state = mediaValue(item, spec.statusPath, value => ['boolean', 'string', 'number'].includes(typeof value));
        if (!ready.has(jobStatus(String(state ?? ''))) || item?.error || item?.success === false) continue;
        const value = mediaValue(item, responsePath);
        if (!value) continue;
        if (spec.resultType === 'url') {
          const link = mediaResultLink(value, kind);
          if (!link || /^data:/i.test(link)) continue;
          return getMedia(link, format);
        }
        return spec.resultType === 'hex' ? detectedHex(value, kind, format) : detectedBase64(value, kind, format);
      }
      throw new Error('No completed ' + kind + ' item matched the configured list fields.');
    }
    const value = mediaValue(result, responsePath);
    if (responseType === 'base64') return detectedBase64(value, kind, format);
    if (responseType === 'hex') return detectedHex(value, kind, format);
    return getMedia(value, format);
  };

  // A task may be represented by an ID, a Location header, or a status URL.
  // Status and result JSON stay on the configured origin. Only the media file
  // can live on an external CDN, through the existing download/redirect policy.
  function taskUrl(path) {
    const url = httpUrl(path, root + '/');
    if (url.origin !== base.origin || url.hash) throw new Error('Media task URL must use the provider origin.');
    return url;
  }
  async function readTask(initial, spec, location) {
    const id = relayTaskId(initial, spec);
    const { responseType, format, responsePath, resultType = 'auto' } = spec;
    const template = taskTemplate(spec);
    const expand = path => {
      if (!id) throw new Error('Media provider returned no valid task ID.');
      return root + path.replaceAll('{taskId}', encodeURIComponent(id));
    };
    const statusUrl = !template || responseType === 'task-videos' ? mediaValue(initial, mediaTaskPaths.poll) || location : undefined;
    const limit = jsonLimit(resultType === 'auto' ? 'detect' : resultType);
    const read = async target => {
      const response = await send(authenticatedUrl(taskUrl(target), connection),
        { method: 'GET', headers, redirect: 'error' }, 'Media task');
      return parseJson(response, limit);
    };
    const state = relayTaskState(spec);
    if (!template && !statusUrl && !['completed', 'failed'].includes(state(initial))) {
      throw new Error('Media task needs a polling URL or a configured path containing {taskId}.');
    }
    const job = await waitForJob(id, () => read(statusUrl || expand(template)), {
      initial, state, ready: 'completed', pending: RELAY_PENDING
    });
    if (resultType === 'content') return getMedia(expand(spec.contentPath), format);
    const via = mediaValue(job, mediaTaskPaths.via) || mediaValue(initial, mediaTaskPaths.via);
    const payload = via && !relayMediaLink(job, kind)
      ? await retryMediaRead(() => read(via), signal, pollIntervalMs, 'download') : job;
    // A second response can fail even after the queue has completed.
    if (payload !== job) assertRelayResult(payload);
    if (resultType !== 'auto') return parseOutput(payload, { responseType: resultType, responsePath, format });
    if (detection && !relayMediaLink(payload, kind) && !relayEncoded(payload, kind)) {
      const custom = customMediaField(payload, kind);
      if (custom) {
        // A dynamic status link stays dynamic. Only a reusable route
        // template from a known submission can be written as pollPath.
        remember('task-json', { pollPath: statusUrl ? undefined : template, resultType: custom.preset, responsePath: custom.responsePath });
        return parseOutput(payload, { responseType: custom.preset, responsePath: custom.responsePath, format });
      }
    }
    if (kind === 'video' && responseType === 'task-videos' &&
        !relayMediaLink(payload, kind) && !relayEncoded(payload, kind)) {
      const explicit = statusUrl && taskUrl(statusUrl);
      if (explicit && /\/videos\/[\w.:-]+\/?$/.test(explicit.pathname)) {
        explicit.pathname = explicit.pathname.replace(/\/$/, '') + '/content';
        return getMedia(explicit.href, 'mp4');
      }
      if (template) return getMedia(expand(template + '/content'), 'mp4');
    }
    const result = responsePath ? mediaValue(payload, responsePath, value => typeof value === 'object' ||
      (typeof value === 'string' && value.trim())) : payload;
    return readMediaPayload(result, kind, { format }, getMedia);
  }
  async function readOutput(response, spec, nativeReader) {
    const { responseType } = spec;
    const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (spec.responseType === 'cosyvoice-speech') return cosyVoiceOutput(response, { sampleRate: 22050 });
    if (spec.responseType === 'doubao-tts-v3') return doubaoStreamOutput(response, { format: spec.format || 'mp3' }, signal, generationProtection);
    if (spec.responseType === 'binary' || binaryOutputs.has(spec.responseType)) {
      // A mislabeled file must prove its type with its own signature.
      // Neither a filename nor a default extension can turn an error page into media.
      if (textualMediaMime(mime)) {
        return mediaWithProbedHeader(response, MEDIA_OUTPUT_LIMITS[kind], streamOutput, MEDIA_HEADER_SIZE, header => {
          checkMediaHeader(header);
          return mediaExtension(kind, header);
        });
      }
      return detectedMedia(response, kind, streamOutput, response.url && new URL(response.url), spec.format);
    }
    const automatic = responseType === 'detect';
    if (automatic) detection.inspected = true;
    if (kind === 'audio' && (responseType === 'pcm16' || (automatic && MIME_EXTENSION.get(mime) === 'pcm'))) {
      if (mime && MIME_EXTENSION.get(mime) !== 'pcm' && mime !== 'application/octet-stream') {
        await response.body?.cancel().catch(() => {});
        throw new Error('Media provider did not return PCM audio.');
      }
      const contentType = response.headers.get('content-type');
      const data = await readBytes(response, AUDIO_LIMIT - 44);
      const bigEndian = automatic ? mime === 'audio/l16' : spec.byteOrder === 'be';
      const rate = pcmRate(contentType, spec.sampleRate, 0);
      if (automatic) {
        checkMediaHeader(data);
        remember('pcm16', { ...(bigEndian && { byteOrder: 'be' }), ...(rate && { sampleRate: rate }) });
      }
      // Only a standalone L16 response uses network byte order by default.
      if (bigEndian && !(data.length % 2)) data.swap16();
      return pcmWave(data, rate || 24000);
    }
    if (automatic && (mime?.startsWith(kind + '/') || mime === 'application/ogg' || mime === 'application/octet-stream')) {
      remember('binary');
      return detectedMedia(response, kind, streamOutput, response.url && new URL(response.url), spec.format, undefined, true);
    }
    const location = response.headers.get('location');
    if (responseType.startsWith('task-')) {
      let initial;
      try { initial = await parseJson(response, jsonLimit(spec.resultType || 'detect')); }
      catch (error) {
        if (error.code !== 'media_no_status' || !location) throw error;
        initial = {};
      }
      return readTask(initial, spec, location);
    }
    if (responseType === 'text-url' || responseType === 'text-base64') {
      let text = (await readBytes(response, jsonLimit(responseType))).toString('utf8').trim();
      if (text.startsWith('"')) {
        try { text = JSON.parse(text); } catch { throw new Error('Invalid media response string.'); }
      }
      return parseOutput(text, spec);
    }
    if (automatic || ['chat-audio', 'gemini-audio', 'chat-link', 'hex'].includes(responseType)) {
      const bytes = await readBytes(response, jsonLimit(responseType), generationProtection && mime === 'text/event-stream');
      if (mime === 'text/event-stream' || mime === 'application/x-ndjson' || /^(?:data:\s*\{|event:)/i.test(bytes.toString('utf8', 0, 32).trimStart())) {
        if (automatic && kind === 'audio' && /"code"\s*:\s*20000000\b/.test(bytes.toString('utf8', 0, 1024))) {
          remember('doubao-tts-v3');
          return doubaoStreamOutput(new Response(bytes), { format: spec.format || 'mp3' }, signal, generationProtection);
        }
        const { result, audio, hex, complete, audioMime } = readMediaEvents(bytes.toString('utf8'), kind, generationProtection);
        signal.throwIfAborted();
        if (responseType === 'chat-link' || (!audio.length && !hex.length)) {
          return parseOutput(result, automatic ? { ...spec, ...remember('chat-link') } : spec);
        }
        if (automatic) {
          remember(hex.length ? 'hex' : audioMime ? 'gemini-audio' : 'chat-audio');
        }
        const file = hex.length ? detectedHex(hex.join(''), kind, spec.format) : chatAudio(audio, spec, audioMime);
        return complete ? file : { ...file, interrupted: new Error('Audio stream ended before completion.') };
      }
      const type = mediaHeaderExtension(bytes.subarray(0, MEDIA_HEADER_SIZE));
      if (automatic && type && mediaFormats[kind].includes(type)) {
        if (bytes.length > MEDIA_OUTPUT_LIMITS[kind]) throw oversizedResponse(MEDIA_OUTPUT_LIMITS[kind]);
        remember('binary');
        return mediaResult(bytes, type);
      }
      const text = bytes.toString('utf8').trim();
      let result;
      try { result = !text && automatic && location && response.status === 202 ? {} : JSON.parse(text); } catch {
        if ((!automatic && responseType !== 'chat-link') || !text || /^[{<]/.test(text) ||
            (text.startsWith('[') && !/^\[[^\]\r\n]*\]\(/.test(text))) {
          throw new Error('Media provider returned invalid JSON');
        }
        result = text;
      }
      if (automatic) return readDetectedJson(result, spec, response.status === 202 && location, nativeReader);
      return parseOutput(result, spec);
    }
    return parseOutput(await parseJson(response, jsonLimit(responseType === 'filtered-json' ? spec.resultType : responseType)), spec);
  }
  const finalRequest = async (path, data, parse, headers, limit) => output
    ? readOutput(await request(path, data, headers), output, parse) : parse(await json(path, data, headers, limit));
  const finalBinary = (response, extension) => output || !extension
    ? readOutput(response, { responseType: 'binary', format: extension, ...output }) : binary(response, extension);
  const finalJob = (result, parse) => {
    if (output?.responseType === 'detect') return readDetectedJson(result, output, undefined, parse);
    return output ? parseOutput(result, output) : parse();
  };
  return { request, json, jobJson, waitForJob, download, finalRequest, finalBinary, finalJob, readOutput };
}

function mediaResult(bytes, extension) {
  if (!bytes.length) throw new Error('Media provider returned no media');
  return { bytes, contentType: formats[extension], extension };
}

function oversizedResponse(limit) {
  return new Error(`Media provider response exceeds ${limit / MIB} MiB`);
}

async function responseBody(response, limit) {
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel().catch(() => {});
    throw oversizedResponse(limit);
  }
  return response.body;
}

async function readMediaChunk(reader) {
  try { return await reader.read(); } catch {
    throw Object.assign(new Error('Media provider response was interrupted'), { code: 'media_network' });
  }
}

async function readBytes(response, limit, keepPartial = false) {
  const body = await responseBody(response, limit);
  if (!body) return Buffer.alloc(0);
  const reader = body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const chunk = await readMediaChunk(reader);
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > limit) {
        await reader.cancel().catch(() => {});
        throw oversizedResponse(limit);
      }
      chunks.push(chunk.value);
    }
    return Buffer.concat(chunks, length);
  } catch (error) {
    if (keepPartial && error.code === 'media_network' && length) return Buffer.concat(chunks, length);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

async function boundedMediaStream(response, limit) {
  const body = await responseBody(response, limit);
  if (!body) throw new Error('Media provider returned no media');
  const reader = body.getReader();
  let length = 0;
  return new ReadableStream({
    async pull(controller) {
      const { done, value } = await readMediaChunk(reader);
      if (done) {
        if (!length) throw new Error('Media provider returned no media');
        controller.close();
        return;
      }
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel().catch(() => {});
        throw oversizedResponse(limit);
      }
      if (value.byteLength) controller.enqueue(value);
    },
    cancel(reason) { return reader.cancel(reason); }
  });
}


const MEDIA_HEADER_SIZE = 4096;
const MIME_EXTENSION = new Map(Object.entries(formats).map(([extension, mime]) => [mime, extension]));
for (const [mime, extension] of [
  ['audio/mp4', 'm4a'], ['audio/x-m4a', 'm4a'], ['audio/mp3', 'mp3'], ['audio/x-wav', 'wav'],
  ['audio/wave', 'wav'], ['audio/vnd.wave', 'wav'], ['audio/x-flac', 'flac'], ['audio/x-pcm', 'pcm'],
  ['audio/l16', 'pcm'], ['audio/aacp', 'aac'], ['application/ogg', 'ogg']
]) MIME_EXTENSION.set(mime, extension);

function mediaFileExtension(name) {
  return /\.([a-z0-9]+)$/i.exec(name || '')?.[1].toLowerCase();
}

function responseFilename(disposition) {
  const encoded = /(?:^|;)\s*filename\*=utf-8'[^']*'([^;]+)/i.exec(disposition || '')?.[1].trim();
  if (encoded) {
    try { return decodeURIComponent(encoded); } catch { /* use the plain filename */ }
  }
  const filename = /(?:^|;)\s*filename=(?:"([^"]+)"|([^;]+))/i.exec(disposition || '');
  return filename?.[1] || filename?.[2]?.trim();
}

function mediaHeaderExtension(bytes) {
  const at = (offset, value) => bytes.toString('latin1', offset, offset + value.length) === value;
  if ((at(0, 'RIFF') || at(0, 'RF64')) && at(8, 'WAVE')) return 'wav';
  if (at(0, 'fLaC')) return 'flac';
  if (at(0, 'OggS')) return bytes.includes('OpusHead', 27) ? 'opus' : 'ogg';
  if (at(0, 'ID3')) return 'mp3';
  if (bytes[0] === 0xff && bytes.length >= 3) {
    if ((bytes[1] & 0xf6) === 0xf0 && (bytes[2] & 0x3c) !== 0x3c) return 'aac';
    if ((bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x18) !== 0x08 &&
        (bytes[1] & 0x06) !== 0 && (bytes[2] & 0xf0) !== 0xf0 && (bytes[2] & 0x0c) !== 0x0c) return 'mp3';
  }
  if (bytes.length >= 4 && bytes.readUInt32BE(0) === 0x1a45dfa3 && bytes.includes('webm', 4)) return 'webm';
  if (at(4, 'ftyp')) {
    if (at(8, 'qt  ')) return 'mov';
    if (at(8, 'M4A ') || at(8, 'M4B ')) return 'm4a';
    if (/^(?:iso[0-9m]|mp4[0-9]|avc1|M4V |dash)/.test(bytes.toString('latin1', 8, 12))) return 'mp4';
  }
  return undefined;
}

function mediaExtension(kind, bytes, { mime, filename, url, fallback, originalUrl } = {}) {
  const allowed = mediaFormats[kind];
  const hints = [mediaFileExtension(filename), MIME_EXTENSION.get(mime), mediaFileExtension(url?.pathname),
    mediaFileExtension(originalUrl?.pathname)];
  const declared = hints.find((extension) => allowed.includes(extension));
  const signature = mediaHeaderExtension(bytes);
  // MP4 audio can have a generic ISO container brand. ID3 can also precede AAC.
  if ((signature === 'mp4' && declared === 'm4a') || (signature === 'mp3' && declared === 'aac')) return declared;
  if (signature && allowed.includes(signature)) return signature;
  if (!signature && (declared || allowed.includes(fallback))) return declared || fallback;
  throw new Error('Could not identify a supported ' + kind + ' file in the response.');
}

function checkMediaHeader(bytes) {
  const start = bytes.toString('utf8', 0, MEDIA_HEADER_SIZE).trimStart();
  if (!bytes.length || /^(?:\{\s*["}]|\[\s*["{\]]|<(?:!doctype|html|\?xml|error)\b|event:|data:)/i.test(start)) {
    throw new Error('The media response contains an error or text instead of a file.');
  }
}

function textualMediaMime(mime) {
  return /^(?:text\/|application\/(?:json$|[^;]+\+json$|xml$))/.test(mime);
}

async function detectedMedia(response, kind, streamOutput, url, fallback, originalUrl, verify = false) {
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (mime && (textualMediaMime(mime)
      || (/^(audio|video|image)\//.test(mime) && !mime.startsWith(kind + '/')))) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Media provider did not return ' + kind + ' content');
  }
  const hints = { mime, url, fallback, originalUrl, filename: responseFilename(response.headers.get('content-disposition')) };
  return mediaWithProbedHeader(response, MEDIA_OUTPUT_LIMITS[kind], streamOutput, MEDIA_HEADER_SIZE, header => {
    if (verify) checkMediaHeader(header);
    return mediaExtension(kind, header, hints);
  });
}

async function readMediaHeader(reader, headerSize) {
  const header = Buffer.alloc(headerSize);
  let size = 0;
  while (size < header.length) {
    const { done, value } = await reader.read();
    if (done) break;
    const prefix = value.subarray(0, header.length - size);
    header.set(prefix, size);
    size += prefix.byteLength;
  }
  return header.subarray(0, size);
}

async function mediaWithProbedHeader(response, limit, streamOutput, headerSize, detect) {
  if (!streamOutput) {
    const bytes = await readBytes(response, limit);
    return mediaResult(bytes, detect(bytes.subarray(0, headerSize)));
  }
  const [probe, stream] = (await boundedMediaStream(response, limit)).tee();
  const reader = probe.getReader();
  try {
    const extension = detect(await readMediaHeader(reader, headerSize));
    return { stream, extension, contentType: formats[extension] };
  } catch (error) {
    void stream.cancel().catch(() => {});
    throw error;
  } finally {
    // A tee branch's cancellation settles after the other branch finishes.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function detectedBase64(data, kind, fallback) {
  if (typeof data === 'string' && /[\r\n]/.test(data)) data = data.replace(/[\r\n]/g, '');
  const prefix = typeof data === 'string' ? /^data:([a-z0-9.+/-]+);base64,/i.exec(data) : null;
  const bytes = decodeMedia(prefix ? data.slice(prefix[0].length) : data, 'base64', MEDIA_OUTPUT_LIMITS[kind]);
  checkMediaHeader(bytes);
  return mediaResult(bytes, mediaExtension(kind, bytes.subarray(0, MEDIA_HEADER_SIZE), {
    mime: prefix?.[1].toLowerCase(), fallback
  }));
}

function detectedHex(data, kind, fallback) {
  const bytes = decodeMedia(data, 'hex', MEDIA_OUTPUT_LIMITS[kind]);
  checkMediaHeader(bytes);
  return mediaResult(bytes, mediaExtension(kind, bytes.subarray(0, MEDIA_HEADER_SIZE), { fallback }));
}

function pcmRate(mime, override, fallback = 24000) {
  const channels = /\bchannels\s*=\s*"?(\d+)/i.exec(mime)?.[1];
  if (channels && Number(channels) !== 1) throw new Error('Only mono PCM16 audio is supported.');
  const rate = Number(/\b(?:sample_?)?rate\s*=\s*"?(\d+)/i.exec(mime)?.[1]);
  return override || (rate >= 8000 && rate <= 192000 ? rate : fallback);
}

function chatAudio(chunks, { format, sampleRate } = {}, mime) {
  // Some services split one Base64 string mid-quartet, others encode
  // independent chunks (and therefore include internal padding).
  let remaining = AUDIO_LIMIT;
  const decode = value => {
    const bytes = decodeMedia(value, 'base64', remaining);
    remaining -= bytes.length;
    return bytes;
  };
  const data = chunks.slice(0, -1).some(value => value.endsWith('='))
    ? Buffer.concat(chunks.map(decode)) : decode(chunks.join(''));
  const type = mediaHeaderExtension(data.subarray(0, MEDIA_HEADER_SIZE));
  format = MIME_EXTENSION.get(mime?.split(';')[0].trim().toLowerCase()) || format;
  if (format === 'pcm' || (!type && !format)) return pcmWave(data, pcmRate(mime, sampleRate));
  return mediaResult(data, mediaExtension('audio', data.subarray(0, MEDIA_HEADER_SIZE), { fallback: format }));
}

function relayEncoded(result, kind) {
  return typeof result === 'string' ? result : mediaValue(result, [
    'data[].b64_json', 'data.b64_json', 'b64_json', 'base64', 'data.base64', kind + '_base64',
    'data.' + kind + '_base64', kind + '.data', 'data.' + kind + '.data', kind + 'Content', kind + '[].data', 'data.' + kind + '[].data',
    'output.' + kind + '.data', 'response.videos[].bytesBase64Encoded', 'data.' + kind, kind,
    ...(kind === 'audio' ? ['run.output.data'] : [])
  ]);
}

function assertRelayResult(result) {
  const status = relayTaskState({})(result);
  if (['failed', 'canceled', 'cancelled', 'aborted', 'expired', 'rejected'].includes(status) ||
      ['content_filter', 'length'].includes(result?.choices?.[0]?.finish_reason) || result?.promptFeedback?.blockReason) {
    throw new Error('Media provider reported an error.');
  }
  if (RELAY_PENDING.includes(status)) throw new Error('Media task is still pending. Choose an asynchronous output format.');
}

function readMediaPayload(result, kind, spec, get) {
  const { responseType, format } = spec;
  assertRelayResult(result);
  if (kind === 'audio' && responseType !== 'gemini-audio') {
    const data = mediaValue(result, ['choices.0.message.audio.data', 'choices.0.delta.audio.data', 'output[].content[].audio.data']);
    if (data) return chatAudio([data], spec);
  }
  if (kind === 'audio' && responseType !== 'chat-audio') {
    const parts = result?.candidates?.[0]?.content?.parts;
    for (const part of Array.isArray(parts) ? parts : []) {
      if (part?.thought) continue;
      const file = part?.fileData || part?.file_data;
      const url = mediaLink(file?.fileUri ?? file?.file_uri, kind);
      if (url && /^audio\//i.test(file.mimeType ?? file.mime_type ?? 'audio/')) return get(url, format);
      const item = part?.inlineData || part?.inline_data;
      const mime = item?.mimeType ?? item?.mime_type;
      if (!item?.data || (mime && !/^audio\//i.test(mime))) continue;
      return chatAudio([item.data], spec, mime);
    }
  }
  if (responseType === 'chat-audio' || responseType === 'gemini-audio') throw new Error('Media provider returned no encoded audio.');
  const url = relayMediaLink(result, kind);
  if (url) return /^data:/i.test(url) ? detectedBase64(url, kind, format) : get(url, format);
  const data = relayEncoded(result, kind);
  if (data) {
    if (kind === 'audio' && result?.data?.audio === data && /^[\da-f]+$/i.test(data) && data.length % 2 === 0) {
      return detectedHex(data, kind, format);
    }
    return detectedBase64(data, kind, format);
  }
  throw new Error('No ' + kind + ' result found. For a task ID, choose an asynchronous output format.');
}

function relayTaskId(initial, spec) {
  const scalar = value => (typeof value === 'string' && value.trim()) || Number.isSafeInteger(value);
  const raw = mediaValue(initial, spec.taskIdPath || mediaTaskPaths.id, scalar)
    ?? (!spec.taskIdPath && scalar(initial?.data) ? initial.data : undefined);
  const id = String(raw ?? '').trim();
  // Some query APIs include a model namespace (e.g. uuid:vendor/model)
  // in the ID. Encode the entire value once, never allow dot segments.
  const opaque = spec.responseType === 'task-json';
  return id.length <= 256 && (opaque || !id.includes('/')) && id.split('/').every(part => /^[\w-][\w.:-]*$/.test(part)) ? id : '';
}

function taskTemplate(spec) {
  const path = spec.submitPath?.split('?')[0].replace(/\/+$/, '');
  if (spec.responseType === 'task-videos') return path + '/{taskId}';
  if (spec.responseType === 'task-suno') return /\/submit\/[^/]+$/.test(path)
    ? path.replace(/\/submit\/[^/]+$/, '/fetch/{taskId}') : '/suno/fetch/{taskId}';
  if (spec.responseType === 'task-kie') return /\/createTask$/i.test(path)
    ? path.replace(/\/createTask$/i, '/recordInfo?taskId={taskId}') : '/api/v1/jobs/recordInfo?taskId={taskId}';
  return spec.pollPath;
}

const RELAY_PENDING = ['in_queue', 'queueing', 'queuing', 'queued', 'waiting', 'created', 'not_start', 'submitted',
  'generating', 'rendering', 'staging', 'pending', 'processing', 'running', 'starting', 'in_progress',
  'text_success', 'first_success', 'streaming'];

function relayTaskState(spec) {
  const words = (list, fallback) => new Set((list || fallback).split(',').map(jobStatus));
  const success = words(spec.successStatus, 'succeeded,succeed,success,successful,complete,completed,finished,done,ready,true');
  const failure = words(spec.failureStatus, 'failed,failure,fail,error,moderated,create_task_failed,generate_audio_failed,sensitive_word_error');
  const pending = words(spec.pendingStatus, '');
  return result => {
    const state = mediaValue(result, spec.statusPath || mediaTaskPaths.status, value =>
      ['boolean', 'number', 'string'].includes(typeof value) && value !== '');
    const name = jobStatus(String(state ?? ''));
    if (result?.error || result?.data?.error || result?.success === false || result?.errors?.length ||
        result?.base_resp?.status_code > 0) return 'failed';
    if (name && pending.has(name)) return 'pending';
    if (failure.has(name)) return 'failed';
    if (success.has(name)) return 'completed';
    if (state === false && result?.done === false) return 'pending';
    return name === 'completed' ? 'unconfirmed' : name;
  };
}

async function binaryMedia(response, extension, streamOutput) {
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const type = formats[extension].split('/')[0];
  if (mime && mime !== 'application/octet-stream' && !mime.startsWith(`${type}/`)
      && !(extension === 'opus' && mime === 'application/ogg')) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`Media provider did not return ${type} content`);
  }
  const limit = MEDIA_OUTPUT_LIMITS[type];
  if (!streamOutput) return mediaResult(await readBytes(response, limit), extension);
  return { stream: await boundedMediaStream(response, limit), contentType: formats[extension], extension };
}

function decodeMedia(data, encoding, limit) {
  if (typeof data !== 'string' || !data) throw new Error('Media provider returned no encoded media');
  const hex = encoding === 'hex';
  if (data.length > (hex ? 2 * limit : 4 * Math.ceil(limit / 3))) {
    throw new Error(`Generated media exceeds ${limit / MIB} MiB`);
  }
  const valid = hex
    ? data.length % 2 === 0 && !/[^0-9a-f]/i.test(data)
    : data.length % 4 !== 1 && /^[a-zA-Z0-9+/]+={0,2}$/.test(data);
  if (!valid) throw new Error('Media provider returned invalid encoded media');
  const bytes = Buffer.from(data, encoding);
  if (bytes.length > limit) throw new Error(`Generated media exceeds ${limit / MIB} MiB`);
  return bytes;
}

function encodedMedia(data, encoding, extension) {
  const limit = mediaFormats.video.includes(extension) ? VIDEO_LIMIT : AUDIO_LIMIT;
  return mediaResult(decodeMedia(data, encoding, limit), extension);
}

// Some APIs return HTTP 200 with an error code. A malformed response or a failed
// status query cannot establish that the original submission was rejected.
function submissionError(message, rejected = true) {
  const error = new Error(message);
  if (rejected) error.submissionState = 'rejected';
  return error;
}

function taskFailed(message) {
  return Object.assign(new Error(message), { submissionState: 'accepted', code: 'task_failed' });
}

function miniMaxAudio(result, extension) {
  const code = result?.base_resp?.status_code;
  if (Number.isInteger(code) && code !== 0) throw submissionError(`MiniMax generation failed (code ${code})`);
  return encodedMedia(result?.data?.audio, 'hex', extension);
}

// Only wrap a status query (which may itself be a signed POST) or a result GET.
// Never retry the creation request, even when it uses the same URL as the query.
function retryMediaRead(read, signal, pollIntervalMs, phase, onRetry) {
  const limit = phase === 'poll' ? MAX_POLL_RETRIES : MAX_DOWNLOAD_RETRIES;
  let retries = 0;
  async function retry(error) {
    signal.throwIfAborted();
    const transient = error.code === 'media_network' || [408, 429, 500, 502, 503, 504].includes(error.status)
      || (phase === 'poll' && ['media_invalid_json', 'media_unknown_status'].includes(error.code))
      || (phase === 'download' && [202, 204, 404].includes(error.status));
    if (!transient || retries >= limit) {
      if (retries && phase === 'poll') error.message += ` · 轮询重试 (${retries}/${limit})`;
      throw error;
    }
    retries++;
    onRetry?.(retries, limit);
    const wait = pollIntervalMs ?? retryDelayMs(retries, { baseMs: 2000, maxMs: 8000 });
    await delay(Math.max(wait, error.retryAfterMs || 0), undefined, { signal });
    return run();
  }
  async function run() {
    signal.throwIfAborted();
    try {
      const result = await read();
      if (retries) onRetry?.(0, limit);
      // A streaming download can still break while writing the temporary file.
      // Reopening it shares the same retry budget as obtaining the headers.
      if (phase === 'download' && result.stream) result.retryDownload = retry;
      return result;
    } catch (error) { return retry(error); }
  }
  return run();
}

function jobStatus(value) {
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim().toLowerCase() : '';
}

async function pollMediaJob(read, { ready, pending, state, failed, interval = 5000, signal, pollIntervalMs, redact, initial, onRetry }) {
  // Gateways sometimes translate the provider's in-progress states. Keep polling
  // those at the normal interval, while requiring the protocol's own success state.
  const waiting = new Set([...pending.map(jobStatus), 'submitted', 'queued', 'waiting', 'pending', 'starting', 'running', 'processing', 'in_progress']);
  function isReady(result, submitted = false) {
    const raw = state(result);
    const status = jobStatus(raw);
    if (status === jobStatus(ready)) return true;
    if (waiting.has(status)) return false;
    const name = /^[a-z0-9_]{1,40}$/.test(status) ? ` (${redact(String(raw).trim())})` : '';
    const detail = upstreamErrorDetail(upstreamErrorOf(result, redact)).slice(0, 600);
    const reason = name + (detail ? ': ' + detail : '');
    if (/^(failed|failure|fail|error)$/.test(status) || (failed !== undefined && status === jobStatus(failed))) {
      throw taskFailed('Media provider job failed' + reason);
    }
    if (/^(canceled|cancelled|aborted|expired|rejected)$/.test(status)) {
      throw Object.assign(new Error('Media provider job stopped' + reason), { code: 'task_stopped', submissionState: 'accepted' });
    }
    if (submitted) return false;
    const error = new Error('Media provider job status unconfirmed' + reason);
    if (!result?.error && !result?.errors?.length) error.code = 'media_unknown_status';
    throw error;
  }

  // A submission may only provide an ID. It is not a failed status query.
  if (initial && isReady(initial, true)) return initial;
  let wait = initial ? pollIntervalMs ?? interval : undefined;
  while (true) {
    if (wait !== undefined) await delay(wait, undefined, { signal });
    wait = pollIntervalMs ?? interval;
    const result = await retryMediaRead(async () => {
      try {
        const value = await read();
        return isReady(value) ? value : undefined;
      } catch (error) {
        // An empty HTTP 202/204 is a progress response, even on long-running jobs.
        if (error.code !== 'media_no_status') throw error;
        wait = Math.max(wait, error.retryAfterMs);
      }
    }, signal, pollIntervalMs, 'poll', onRetry);
    if (result !== undefined) return result;
  }
}

async function elevenLabsSpeech({ client, model, prompt, options }) {
  const voiceId = pathId(options.voice, 'ElevenLabs voice ID');
  const query = new URLSearchParams({ output_format: options.format });
  const response = await client.request(GENERATE_PATHS.elevenlabs.replace('{voice}', voiceId) + '?' + query, { text: prompt, model_id: model });
  return client.finalBinary(response, 'mp3');
}

async function elevenLabsMusic({ client, model, prompt, options }) {
  const response = await client.request(GENERATE_PATHS['elevenlabs-music'], {
    model_id: model, prompt, force_instrumental: options.instrumental,
    music_length_ms: options.duration === undefined ? undefined : options.duration * 1000
  });
  return client.finalBinary(response, 'mp3');
}

async function elevenLabsSoundEffects({ client, model, prompt, options }) {
  const query = new URLSearchParams({ output_format: options.format });
  const response = await client.request(GENERATE_PATHS['elevenlabs-sound-effects'] + '?' + query, {
    text: prompt, model_id: model, duration_seconds: options.duration, loop: options.loop,
    prompt_influence: options.promptInfluence
  });
  return client.finalBinary(response, 'mp3');
}

async function miniMaxSpeech({ client, model, prompt, options }) {
  return client.finalRequest(GENERATE_PATHS['minimax-speech'], {
    model, text: prompt, stream: false, output_format: 'hex', language_boost: 'auto',
    voice_setting: { voice_id: options.voice, speed: options.speed, emotion: options.emotion },
    audio_setting: { format: options.format }
  }, (result) => miniMaxAudio(result, options.format), undefined, 2 * AUDIO_LIMIT + MIB);
}

async function miniMaxMusic({ client, model, prompt, options }) {
  const lyrics = options.lyrics?.trim() || undefined;
  const { instrumental } = options;
  if (lyrics && instrumental) throw new Error('Lyrics require instrumental to be disabled');
  return client.finalRequest(GENERATE_PATHS['minimax-music'], {
    model, prompt, lyrics, stream: false, output_format: 'hex', is_instrumental: instrumental,
    lyrics_optimizer: !instrumental && !lyrics, audio_setting: { format: options.format }
  }, (result) => miniMaxAudio(result, options.format), undefined, 2 * AUDIO_LIMIT + MIB);
}

async function compatibleSpeech({ client, model, prompt, options }) {
  const response = await client.request(GENERATE_PATHS['openai-compatible-speech'], {
    model, input: prompt, voice: options.voice, response_format: options.format,
    instructions: options.instructions, speed: options.speed, task_type: options.taskType, ref_text: options.referenceText
  });
  return client.finalBinary(response, options.format);
}

async function gptSoVitsSpeech({ client, prompt, options }) {
  const referencePath = options.referencePath?.trim();
  if (!referencePath) throw new Error('Set the GPT-SoVITS reference audio path on the server in Model Options.');
  const response = await client.request(GENERATE_PATHS['gpt-sovits-speech'], {
    text: prompt, text_lang: options.language, ref_audio_path: referencePath,
    prompt_lang: options.referenceLanguage, prompt_text: options.referenceText || '',
    speed_factor: options.speed, media_type: 'wav', streaming_mode: false
  });
  return client.finalBinary(response, 'wav');
}

async function cosyVoiceSpeech({ client, prompt, options }) {
  const form = new FormData();
  form.set('tts_text', prompt);
  form.set('spk_id', options.voice);
  const response = await client.request(GENERATE_PATHS['cosyvoice-speech'], form);
  return cosyVoiceOutput(response, options);
}

async function cosyVoiceOutput(response, options) {
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (mime && mime !== 'application/octet-stream' && mime !== 'audio/pcm') {
    await response.body?.cancel().catch(() => {});
    throw new Error('CosyVoice did not return raw PCM audio.');
  }
  const pcm = await readBytes(response, AUDIO_LIMIT);
  if (!pcm.length || pcm.length % 2) throw new Error('CosyVoice returned invalid 16-bit PCM audio.');
  return pcmWave(pcm, options.sampleRate);
}

function pcmWave(pcm, sampleRate) {
  if (!pcm.length || pcm.length % 2) throw new Error('Invalid 16-bit PCM audio.');
  const headerSize = 44;
  if (pcm.length + headerSize > AUDIO_LIMIT) throw oversizedResponse(AUDIO_LIMIT);
  // The FastAPI endpoint emits mono signed 16-bit PCM without a container.
  const wav = Buffer.alloc(headerSize + pcm.length);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM encoding.
  wav.writeUInt16LE(1, 22); // Mono.
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(pcm.length, 40);
  pcm.copy(wav, headerSize);
  return mediaResult(wav, 'wav');
}

function aceStepData(response, redact, submitting = false) {
  if (response?.code === 200) return response.data;
  throw submissionError('ACE-Step request failed' + (typeof response?.error === 'string' ? ': ' + redact(response.error).slice(0, 600) : '.'),
    submitting && Number.isInteger(response?.code));
}

async function aceStepMusic({ client, model, prompt, options, redact }) {
  const created = aceStepData(await client.json(GENERATE_PATHS['ace-step-music'], {
    model, prompt, lyrics: options.lyrics, audio_duration: options.duration, audio_format: options.format, batch_size: 1
  }), redact, true);
  const id = pathId(created?.task_id, 'ACE-Step task ID');
  const job = await client.waitForJob(id, async () => {
    const results = aceStepData(await client.jobJson('/query_result', { task_id_list: [id] }), redact);
    if (!Array.isArray(results)) throw new Error('ACE-Step returned an invalid task list.');
    const result = results.find((entry) => entry?.task_id === id);
    if (jobStatus(result?.status) === '2' && typeof result.result === 'string') return { ...result, error: result.result };
    return result;
  }, { ready: 1, failed: 2, pending: [0], state: (result) => result?.status });
  let tracks;
  try { tracks = JSON.parse(job.result); } catch { throw new Error('ACE-Step returned invalid audio results.'); }
  if (!Array.isArray(tracks)) throw new Error('ACE-Step returned invalid audio results.');
  return client.finalJob({ ...job, result: tracks }, () => {
    const file = tracks.find((track) => jobStatus(track?.status) === '1' && typeof track.file === 'string' && track.file.trim())?.file;
    return client.download(file, options.format, { authenticated: true, detect: true });
  });
}

async function localAiSound({ client, model, prompt, options }) {
  if (options.lyrics && options.instrumental) throw new Error('Lyrics require instrumental to be disabled');
  const response = await client.request(GENERATE_PATHS['localai-sound-effects'], {
    model_id: model, text: prompt, caption: options.lyrics ? prompt : undefined,
    duration_seconds: options.duration, lyrics: options.lyrics, instrumental: options.instrumental
  });
  return client.finalBinary(response);
}

async function vllmOmniAudio({ client, model, prompt, options }) {
  return client.finalBinary(await client.request(GENERATE_PATHS['vllm-omni-audio'], {
    model, input: prompt, audio_length: options.duration, response_format: options.format
  }), options.format);
}

function localVideoDimensions(size) {
  if (size === undefined) return {};
  const match = /^([1-9]\d{0,4})\s*[x×]\s*([1-9]\d{0,4})$/i.exec(size.trim());
  if (!match) throw new Error('Enter a video size in WIDTHxHEIGHT format, for example 1280x720.');
  return { width: Number(match[1]), height: Number(match[2]) };
}

async function localAiVideo({ client, model, prompt, images, options }) {
  const result = await client.jobJson(GENERATE_PATHS['localai-video'], {
    model, prompt, ...localVideoDimensions(options.size), num_frames: options.frames, fps: options.fps, seed: options.seed,
    ...(images[0]?.buffer && { start_image: new InlineMedia(images[0].buffer, `data:${images[0].contentType};base64,`) })
  });
  return client.finalJob(result, () => client.download(result?.data?.[0]?.url, 'mp4', { authenticated: true, detect: true }));
}

async function openaiVideos({ client, model, prompt, options }) {
  const path = GENERATE_PATHS['openai-videos'];
  const { width, height } = localVideoDimensions(options.size);
  const initial = await client.json(path, {
    model, prompt, seconds: String(options.duration), ...(width && { size: width + 'x' + height })
  });
  return finishVideoJob(client, path, initial);
}

async function videoApiJob({ client, model, prompt, images, options, providerId }) {
  const { width, height } = localVideoDimensions(options.size);
  const form = new FormData();
  const fields = { model, prompt, num_frames: options.frames, fps: options.fps, seed: options.seed,
    ...(width && { size: `${width}x${height}` }) };
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) form.set(key, String(value));
  }
  const image = images[0];
  if (image?.buffer) {
    form.set('input_reference', new Blob([image.buffer], { type: image.contentType }), `reference.${image.contentType.split('/')[1]}`);
  }
  const path = GENERATE_PATHS[providerId];
  const initial = await client.json(path, form);
  return finishVideoJob(client, path, initial);
}

async function finishVideoJob(client, path, initial) {
  const id = relayTaskId(initial, {});
  if (!id) throw new Error('Invalid or missing video job ID');
  const jobPath = `${path}/${id}`;
  const job = await client.waitForJob(id, () => client.jobJson(jobPath), {
    initial, ready: 'completed', pending: RELAY_PENDING, state: relayTaskState({})
  });
  return client.finalJob(job, () => {
    const url = relayMediaLink(job, 'video');
    if (/^data:/i.test(url)) return detectedBase64(url, 'video', 'mp4');
    if (!url && relayEncoded(job, 'video')) return detectedBase64(relayEncoded(job, 'video'), 'video', 'mp4');
    return client.download(url || `${jobPath.slice(1)}/content`, 'mp4', { authenticated: !job.video_url, detect: true });
  });
}

function googleOutput(result, type) {
  return result?.steps?.filter((step) => step.type === 'model_output')
    .flatMap((step) => step.content ?? []).findLast((entry) => entry.type === type);
}

async function googleSpeech({ client, model, prompt, options }) {
  const content = { type: 'text', text: prompt };
  if (options.style) content.annotations = [{ type: 'speech_metadata', style: options.style }];
  return client.finalRequest(GENERATE_PATHS['google-speech'], {
    model, input: [{ type: 'user_input', content: [content] }],
    response_format: { type: 'audio' }, generation_config: { speech_config: [{ voice: options.voice }] }
  }, (result) => encodedMedia(googleOutput(result, 'audio')?.data, 'base64', 'wav'), undefined, 4 * Math.ceil(AUDIO_LIMIT / 3) + MIB);
}

async function runwayVideo({ client, model, prompt, options, images, imageMode, videos = [], referenceFields }) {
  const payload = { model, promptText: prompt, ...options };
  if (videos.length) {
    setReferenceField(payload, 'referenceVideos', videos.map(({ url, buffer, contentType }) => ({
      type: 'video', uri: url || `data:${contentType};base64,${buffer.toString('base64')}`
    })), referenceFields.video?.name);
  }
  let endpoint = GENERATE_PATHS.runway;
  if (imageMode === 'reference') {
    setReferenceField(payload, 'references', images.map((image) => ({ uri: imageDataUri(image) })), referenceFields.image?.name);
  } else if (images.length) {
    endpoint = '/image_to_video';
    setReferenceField(payload, 'promptImage', images.length === 1 ? imageDataUri(images[0])
      : images.map((image, index) => ({ uri: imageDataUri(image), position: index === 0 ? 'first' : 'last' })), referenceFields.image?.name);
  }
  const task = await client.json(endpoint, payload);
  const id = pathId(task.id, 'Runway task ID');
  const result = await client.waitForJob(id, () => client.jobJson(`/tasks/${id}`), {
    state: (value) => value?.status, ready: 'SUCCEEDED', pending: ['PENDING', 'RUNNING', 'THROTTLED']
  });
  return client.finalJob(result, () => jsonOutputs['runway'](result, client.download));
}

async function dashScopeVideo({ client, model, prompt, options, images, imageMode, videos = [], audios = [], referenceFields }) {
  const { negativePrompt, ...parameters } = options;
  const input = { prompt, negative_prompt: negativePrompt };
  if (videos.length && parameters.duration > 30 - videos.length) {
    throw new Error('万相 3.0 的参考视频与输出视频总时长不能超过 30 秒，请缩短生成时长。');
  }
  if (images.length || videos.length || audios.length) {
    input.media = [
      ...images.map((image, index) => setReferenceField({ type: videoImageRole(imageMode, index) }, 'url', imageDataUri(image), referenceFields.image?.name)),
      ...videos.map(({ url }) => setReferenceField({ type: 'reference_video' }, 'url', url, referenceFields.video?.name)),
      ...audios.map(url => ({ type: 'reference_audio', url }))
    ];
  }
  const task = await client.json(GENERATE_PATHS['dashscope-video'], {
    model, input, parameters
  }, { 'X-DashScope-Async': 'enable' });
  const id = pathId(task.output?.task_id, 'DashScope task ID');
  const result = await client.waitForJob(id, () => client.jobJson(`/tasks/${id}`), {
    interval: 15000, state: (value) => value?.output?.task_status,
    ready: 'SUCCEEDED', pending: ['PENDING', 'RUNNING']
  });
  return client.finalJob(result, () => jsonOutputs['dashscope-video'](result, client.download));
}

function inlineReferenceBytes(images, videos) {
  return [...images, ...videos].reduce((total, { buffer }) => total + (buffer?.length ?? 0), 0);
}

async function googleVideoOutput(result, client) {
  const output = googleOutput(result, 'video');
  if (output?.data) return encodedMedia(output.data, 'base64', 'mp4');
  const match = output?.uri?.match(/(?:^|\/)files\/([a-zA-Z0-9_-]+)(?=[:?#/]|$)/);
  const id = pathId(match?.[1], 'Google video file ID');
  await client.waitForJob(id, () => client.json(`/files/${id}`), {
    state: (value) => value?.state, ready: 'ACTIVE', pending: ['PROCESSING', 'STATE_UNSPECIFIED']
  });
  return client.download(`files/${id}:download?alt=media`, 'mp4', { authenticated: true });
}

async function googleVideo({ client, model, prompt, options, images, imageMode, videos = [], referenceFields }) {
  if (imageMode === 'first_last_frames' && options.duration > 10) {
    throw new Error('Gemini Omni 首尾帧生成最长 10 秒，请调整时长后重试。');
  }
  if (options.duration > 10 && videos.length > 1) {
    throw new Error('Gemini Omni 生成超过 10 秒的视频时只支持 1 段参考视频。');
  }
  if (videos.length && inlineReferenceBytes(images, videos) > 70 * MIB) {
    throw new Error('Gemini Omni 内联参考图和视频合计不能超过 70 MiB，请减小文件或改用 HTTPS 视频链接。');
  }
  const input = images.length || videos.length ? [
    ...images.map(({ buffer, contentType }) => setReferenceField({ type: 'image', mime_type: contentType },
      'data', new InlineMedia(buffer), referenceFields.image?.name)),
    ...videos.map(({ url, buffer, contentType }) => url
      ? setReferenceField({ type: 'video' }, 'uri', url, referenceFields.video?.name)
      : setReferenceField({ type: 'video', mime_type: contentType }, 'data', new InlineMedia(buffer), referenceFields.video?.name)),
    { type: 'text', text: prompt }
  ] : prompt;
  const task = videos.length || imageMode === 'reference' ? 'reference_to_video' : imageMode ? 'image_to_video' : undefined;
  return client.finalRequest(GENERATE_PATHS['google-speech'], {
    model, input, background: false, store: false, stream: false,
    ...(task && { generation_config: { video_config: { task } } }),
    response_format: { type: 'video', delivery: 'uri', aspect_ratio: options.ratio, duration: `${options.duration}s` }
  }, result => googleVideoOutput(result, client), undefined, 4 * Math.ceil(VIDEO_LIMIT / 3) + MIB);
}

function arkVideoHttpError(upstream, status, method) {
  if (status !== 404) return;
  const submitting = method === 'POST';
  const stage = submitting ? 'Seedance 任务提交' : 'Seedance 任务查询';
  const message = `${stage}失败（HTTP ${status}）`;
  switch (upstream.code) {
    case 'ModelNotOpen':
      return new Error(message + '。方舟错误码 ModelNotOpen，当前账号尚未开通该模型。');
    case 'InvalidEndpointOrModel.NotFound':
      return new Error(message + '。方舟错误码 InvalidEndpointOrModel.NotFound，模型或推理接入点不存在，或当前账号无权访问。');
    case 'InvalidEndpointOrModel.ModelIDAccessDisabled':
      return new Error(message + '。方舟错误码 InvalidEndpointOrModel.ModelIDAccessDisabled，当前账号需使用有权限的推理接入点 ID（ep- 开头）。');
    default:
      if (upstreamErrorDetail(upstream)) return;
      return new Error(message + (submitting
        ? '。重试前请核对 API 地址、模型开通状态和接入权限。'
        : '。请确认当前 API Key 能访问该任务，且任务 ID 仍有效。'));
  }
}

async function seedanceVideo({ client, model, canonicalModel, prompt, options, images, imageMode, videos = [], audios = [], referenceFields }) {
  const { audio, ...parameters } = options;
  if (images.length && imageMode !== 'reference') parameters.ratio = 'adaptive';
  if ((videos.length || audios.length) && canonicalModel === 'doubao-seedance-2-5-260628') parameters.omni_reference_task_type = 'reference';
  const content = [
    { type: 'text', text: prompt },
    ...imageUrlContent(images, imageMode, undefined, referenceFields.image?.name),
    ...videos.map(({ url }) => setReferenceField({ type: 'video_url', role: 'reference_video' }, 'video_url', { url }, referenceFields.video?.name)),
    ...audioUrlContent(audios)
  ];
  const task = await client.json(GENERATE_PATHS['seedance-ark'], {
    model, content, ...parameters, generate_audio: audio
  });
  const id = pathId(task.id, 'Seedance task ID');
  const result = await client.waitForJob(id, () => client.jobJson(`${GENERATE_PATHS['seedance-ark']}/${id}`), {
    interval: 10000, state: (value) => value?.status,
    ready: 'succeeded', pending: ['queued', 'running']
  });
  return client.finalJob(result, () => jsonOutputs['seedance-ark'](result, client.download));
}

async function klingVideo({ client, model, canonicalModel, prompt, options, images, imageMode, videos = [], referenceFields }) {
  const { ratio, ...settings } = options;
  const name = canonicalModel === model ? pathSegment(model, 'Kling model') : encodeURIComponent(model);
  let endpoint = GENERATE_PATHS.kling.replace('{model}', name);
  let payload = { prompt, settings: { aspect_ratio: ratio, ...settings } };
  if (videos.length && canonicalModel === 'kling-2.6') {
    if (images.length !== 1) throw new Error('可灵 2.6 动作控制需要提供 1 张角色参考图和 1 段动作参考视频。');
    endpoint = `/motion-control/${name}`;
    payload = {
      contents: [
        { type: 'prompt', text: prompt },
        setReferenceField({ type: 'image' }, 'url', images[0].buffer.toString('base64'), referenceFields.image?.name),
        setReferenceField({ type: 'video' }, 'url', videos[0].url, referenceFields.video?.name)
      ],
      settings: { character_orientation: 'video', audio: 'off', resolution: settings.resolution }
    };
  } else if (images.length || videos.length) {
    const reference = imageMode === 'reference' || videos.length > 0;
    if (imageMode === 'first_last_frames' && canonicalModel !== 'kling-4.0' && settings.resolution !== '1080p') {
      throw new Error('此可灵模型的首尾帧生成需要 1080p，请调整分辨率后重试。');
    }
    endpoint = `/${reference ? 'omni-video' : 'image-to-video'}/${name}`;
    const contents = images.map((image, index) => setReferenceField({
      type: reference ? 'refer_image' : videoImageRole(imageMode, index),
      ...(canonicalModel === 'kling-4.0' && { id: `Image${index + 1}` })
    }, 'url', image.buffer.toString('base64'), referenceFields.image?.name));
    contents.push(...videos.map(({ url }, index) => setReferenceField({ type: 'feature_video', id: `Video${index + 1}` }, 'url', url, referenceFields.video?.name)));
    payload = { contents: [{ type: 'prompt', text: prompt }, ...contents],
      settings: reference ? { aspect_ratio: ratio, ...settings } : settings };
  }
  const task = await client.json(endpoint, payload);
  const code = task?.code;
  if (Number.isInteger(code) && code !== 0) throw submissionError(`Kling generation failed (code ${code})`);
  const id = pathId(task?.data?.id, 'Kling task ID');
  const result = await client.waitForJob(id, () => client.jobJson('/tasks?' + new URLSearchParams({ task_ids: id })), {
    interval: 10000, state: (value) => value?.data?.[0]?.status,
    ready: 'succeeded', pending: ['submitted', 'processing']
  });
  return client.finalJob(result, () => jsonOutputs.kling(result, client.download));
}

async function zhipuVideo({ client, model, prompt, options, images, referenceFields }) {
  const frames = images.map(imageDataUri);
  const payload = {
    model, prompt, size: options.size, duration: options.duration, fps: options.fps,
    quality: options.quality, with_audio: options.withAudio, watermark_enabled: options.watermark,
    aspect_ratio: options.ratio, style: options.style, movement_amplitude: options.movementAmplitude
  };
  if (frames.length) setReferenceField(payload, 'image_url', frames.length > 1 ? frames : frames[0], referenceFields.image?.name);
  const task = await client.json(GENERATE_PATHS['zhipu-video'], payload);
  const id = pathId(task?.id, 'BigModel task ID');
  const result = await client.waitForJob(id, () => client.jobJson('/async-result/' + id), {
    interval: 10000, state: (value) => value?.task_status, ready: 'SUCCESS', pending: ['PROCESSING']
  });
  return client.finalJob(result, () => jsonOutputs['zhipu-video'](result, client.download));
}

async function miniMaxVideo({ client, model, canonicalModel, prompt, options, images, imageMode, videos = [], audios = [], referenceFields }) {
  const references = videos.length > 0 || audios.length > 0 || imageMode === 'reference';
  let ratio = options.ratio;
  if (imageMode && !references) ratio = 'adaptive';
  if (references && canonicalModel === 'MiniMax-H3-Lite') ratio ??= '16:9';
  if (videos.length && inlineReferenceBytes(images, videos) > VIDEO_IMAGE_TOTAL_BYTES) {
    throw new Error('MiniMax 内联参考图和视频合计不能超过 45 MiB，请改用公网链接或 mm_file:// 文件地址。');
  }
  const content = [
    { type: 'text', text: prompt },
    ...imageUrlContent(images, imageMode, ({ buffer, contentType }) => new InlineMedia(buffer, `data:${contentType};base64,`), referenceFields.image?.name),
    ...videos.map(({ url, buffer }) => {
      const encoded = url || new InlineMedia(buffer, 'data:video/mp4;base64,');
      return setReferenceField({ type: 'video_url', role: 'reference_video' }, 'video_url', { url: encoded }, referenceFields.video?.name);
    }),
    ...audioUrlContent(audios)
  ];
  const task = await client.json(GENERATE_PATHS['minimax-video'], {
    model, content, resolution: options.resolution,
    duration: options.duration, ratio, aigc_watermark: false
  });
  const code = task?.base_resp?.status_code;
  if (Number.isInteger(code) && code !== 0) throw submissionError(`MiniMax generation failed (code ${code})`);
  const id = pathId(task?.task_id, 'MiniMax task ID');
  const result = await client.waitForJob(id, () => client.jobJson(`/v2/query/video_generation/${id}`), {
    interval: 10000, state: (value) => value?.task?.status,
    ready: 'succeeded', pending: ['queued', 'running']
  });
  return client.finalJob(result, () => jsonOutputs['minimax-video'](result, client.download));
}

async function bailianSpeech({ client, model, prompt, options }) {
  return client.finalRequest(GENERATE_PATHS['bailian-tts'], {
    model, input: { text: prompt, voice: options.voice, language_type: options.language }
  }, (result) => client.download(result?.output?.audio?.url, 'wav'));
}

async function bailianMusic({ client, model, canonicalModel, prompt, options }) {
  const lyrics = options.lyrics?.trim() || undefined;
  if (lyrics && options.instrumental) throw new Error('Lyrics require instrumental to be disabled');
  return client.finalRequest(GENERATE_PATHS['bailian-music'], {
    model,
    input: {
      prompt, lyrics, format: options.format, is_instrumental: options.instrumental,
      gender: !options.instrumental && canonicalModel !== 'fun-music-preview' ? options.gender : undefined
    }
  }, (result) => client.download(result?.output?.audio?.url, options.format));
}

async function bailianSceneAudio({ client, model, prompt, options, sceneReferences }) {
  return client.finalRequest(GENERATE_PATHS['bailian-scene-audio'], {
    model,
    input: { text_prompt: prompt, format: options.format, sample_rate: options.sampleRate, channels: options.channels,
      ...(sceneReferences && { references: sceneReferences }) }
  }, (result) => client.download(result?.output?.audio?.url, options.format));
}

async function klingSoundEffects({ client, prompt, options }) {
  if (Math.round(options.duration * 10) / 10 !== options.duration) {
    throw new Error('Kling duration accepts at most one decimal place');
  }
  const path = GENERATE_PATHS['kling-audio'];
  const taskData = (result, submitting = false) => {
    if (result?.code !== 0) throw submissionError(`Kling audio generation failed (code ${result?.code ?? 'unknown'})`,
      submitting && Number.isInteger(result?.code));
    return result.data;
  };
  const task = taskData(await client.json(path, { prompt, duration: options.duration }), true);
  const id = pathId(task?.task_id, 'Kling audio task ID');
  const result = await client.waitForJob(id, () => client.jobJson(`${path}/${id}`), {
    state: (value) => taskData(value)?.task_status, ready: 'succeed', pending: ['submitted', 'processing']
  });
  return client.finalJob(result, () => client.download(result.data?.task_result?.audios?.[0]?.['url_' + options.format], options.format));
}

async function siliconFlowSpeech({ client, model, prompt, options }) {
  const response = await client.request(GENERATE_PATHS['siliconflow-speech'], {
    model, input: prompt, voice: `${model}:${options.voice}`, response_format: options.format, speed: options.speed
  });
  return client.finalBinary(response, options.format);
}

async function zhipuSpeech({ client, model, prompt, options }) {
  const response = await client.request(GENERATE_PATHS['zhipu-speech'], {
    model, input: prompt, voice: options.voice, response_format: 'wav', speed: options.speed,
    volume: options.volume, stream: false
  });
  return client.finalBinary(response, 'wav');
}

async function doubaoSpeech({ client, model, prompt, options, credentials }) {
  const appId = typeof credentials?.appId === 'string' ? credentials.appId.trim() : '';
  if (!appId) throw new Error('Doubao speech needs the App ID from the Volcengine console');
  // app.token 官方写明是「无实际鉴权作用的 fake token」，真正鉴权在 Authorization 头里。
  return client.finalRequest(GENERATE_PATHS['doubao-tts'], {
    app: { appid: appId, token: 'access_token', cluster: 'volcano_tts' },
    user: { uid: 'mo-anything' },
    audio: {
      voice_type: options.voice, encoding: options.format, rate: options.rate,
      speed_ratio: options.speed, loudness_ratio: options.volume
    },
    request: { reqid: randomUUID(), text: prompt, operation: 'query', model }
  }, (result) => doubaoSpeechOutput(result, options.format));
}

function doubaoSpeechOutput(result, format) {
  const code = Number(result?.code);
  if (code !== 3000) throw submissionError(`Doubao speech failed (code ${Number.isFinite(code) ? code : 'unknown'})`, Number.isFinite(code));
  return encodedMedia(result?.data, 'base64', format);
}

function signedTencentRequest(read, connection, { service, version, action }, input) {
  // 签名覆盖的是最终发送的请求体，序列化一次后交给请求层原样发送。
  const body = JSON.stringify(input);
  const headers = tc3Headers({
    secretId: connection.credentials?.secretId?.trim(), secretKey: connection.apiKey?.trim(),
    host: service + '.tencentcloudapi.com', body, service, action, version
  });
  return read('/', body, headers);
}

function tencentResponse(result, operation) {
  const response = result?.Response;
  if (response?.Error) {
    throw submissionError(`Tencent Cloud ${operation} failed (${response.Error.Code || 'unknown'})`, operation !== 'DescribeTaskDetail');
  }
  return response;
}

async function tencentSpeech({ client, prompt, options, apiKey, credentials }) {
  const read = (path, body, headers) => client.finalRequest(path, body,
    (result) => encodedMedia(tencentResponse(result, 'speech')?.Audio, 'base64', options.codec), headers,
    4 * Math.ceil(AUDIO_LIMIT / 3) + MIB);
  return signedTencentRequest(read, { apiKey, credentials }, {
    service: 'tts', action: 'TextToVoice', version: '2019-08-23'
  }, {
    Text: prompt, SessionId: randomUUID(), VoiceType: Number(options.voice),
    Codec: options.codec, SampleRate: options.sampleRate, Speed: options.speed, Volume: options.volume,
    EmotionCategory: options.emotion
  });
}

async function tencentMurekaMusic({ client, model, prompt, options }) {
  const lyrics = options.lyrics?.trim() || undefined;
  if (lyrics && options.instrumental) throw new Error('Lyrics require instrumental to be disabled');
  if ((lyrics || options.instrumental) && prompt.length > 1024) {
    throw new Error('Mureka accepts up to 1024 prompt characters for lyrics or instrumental generation');
  }
  const defaultPath = GENERATE_PATHS['tencent-mureka'];
  const path = options.instrumental ? defaultPath.replace('easy-generation', 'instrumental-generation')
    : lyrics ? defaultPath.replace('easy-generation', 'generation') : defaultPath;
  return client.finalRequest(path, { model, prompt, lyrics, n: 1 }, (result) => {
    if (result?.status !== 'succeeded') throw submissionError('Tencent Cloud Mureka generation did not succeed', result?.status === 'failed');
    return client.download(result.choices?.[0]?.url, 'mp3');
  });
}

async function tencentVodAudio(sceneType, { client, model, prompt, options, apiKey, credentials }) {
  const application = credentials?.subAppId;
  const subAppId = application ? Number(application) : undefined;
  if (application && (!/^\d+$/.test(application) || !Number.isSafeInteger(subAppId) || subAppId <= 0)) {
    throw new Error('Tencent Cloud VOD application ID must be a positive integer');
  }
  const send = (read, action, body) => signedTencentRequest(read, { apiKey, credentials },
    { service: 'vod', version: '2018-07-17', action }, { ...body, SubAppId: subAppId });
  const lyrics = options.lyrics?.trim();
  const task = tencentResponse(await send(client.json, 'CreateAigcAudioTask', {
    ModelName: model, SceneType: sceneType, Prompt: prompt,
    OutputConfig: { StorageMode: 'Temporary', OutputAudioFormat: options.format },
    AdditionalParameters: lyrics ? JSON.stringify({ lyrics }) : undefined
  }), 'CreateAigcAudioTask');
  const taskId = pathId(task?.TaskId, 'Tencent Cloud VOD audio task ID');
  const taskOf = (result) => tencentResponse(result, 'DescribeTaskDetail')?.AigcAudioTask;
  const result = await client.waitForJob(taskId, () => send(client.jobJson, 'DescribeTaskDetail', { TaskId: taskId }), {
    state: (value) => taskOf(value)?.Status, ready: 'FINISH', pending: ['WAITING', 'PROCESSING']
  });
  const completed = taskOf(result);
  if (completed.ErrCode || completed.ErrCodeExt) throw taskFailed('Tencent Cloud VOD audio generation failed (' + (completed.ErrCodeExt || completed.ErrCode) + ')');
  return client.finalJob(result, () => client.download(completed.Output?.AudioInfos?.[0]?.FileUrl, options.format));
}

async function iflytekSpeech({ prompt, options, apiKey, credentials, baseUrl, signal, webSocket }) {
  const appId = typeof credentials?.appId === 'string' ? credentials.appId.trim() : '';
  const apiSecret = typeof credentials?.apiSecret === 'string' ? credentials.apiSecret.trim() : '';
  if (!appId) throw new Error('iFlytek speech needs the App ID from the xfyun console');
  const Ws = webSocket || globalThis.WebSocket;
  if (typeof Ws !== 'function') throw new Error('This Node.js runtime provides no WebSocket client');
  const url = xfyunSignedUrl({
    url: webSocketUrl(baseUrl || 'https://tts-api.xfyun.cn', GENERATE_PATHS['iflytek-tts']), apiKey, apiSecret
  });
  const frame = {
    common: { app_id: appId },
    business: {
      aue: options.format === 'mp3' ? 'lame' : 'raw', sfl: options.format === 'mp3' ? 1 : 0,
      ...(options.format === 'pcm' && { auf: 'audio/L16;rate=16000' }),
      vcn: options.voice, speed: options.speed, volume: options.volume, pitch: options.pitch, tte: 'UTF8'
    },
    data: { status: 2, text: Buffer.from(prompt, 'utf8').toString('base64') }
  };
  try {
    return mediaResult(await collectFrames(Ws, url, frame, signal), options.format);
  } catch (error) {
    // WebSocket submissions do not pass through the HTTP POST tracker.
    if (!error.submissionState) error.submissionState = 'unknown';
    throw error;
  }
}

/** 讯飞一次握手发一帧、回多帧 base64 分片，`data.status === 2` 收尾。 */
function collectFrames(Ws, url, frame, signal) {
  return new Promise((resolve, reject) => {
    const socket = new Ws(url);
    let settled = false;
    let output = Buffer.alloc(0);
    let length = 0;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener?.('abort', onAbort);
      try { socket.close?.(); } catch { /* the socket may already be closed */ }
      if (error) reject(error); else resolve(output.subarray(0, length));
    };
    const onAbort = () => finish(signal?.reason || new Error('Media generation aborted'));
    const listen = (event, handler) => socket.addEventListener?.(event, handler);
    listen('open', () => {
      try { socket.send(JSON.stringify(frame)); }
      catch { finish(new Error('Could not send the iFlytek synthesis request')); }
    });
    listen('message', (event) => {
      if (settled) return;
      const frameLength = typeof event.data === 'string' ? event.data.length : event.data?.byteLength;
      if (frameLength > 4 * Math.ceil(AUDIO_LIMIT / 3) + 64 * 1024) {
        finish(oversizedResponse(AUDIO_LIMIT)); return;
      }
      let payload;
      try { payload = JSON.parse(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8')); }
      catch { finish(new Error('iFlytek returned an invalid message')); return; }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        finish(new Error('iFlytek returned an invalid message')); return;
      }
      if (payload.code !== undefined && payload.code !== 0) {
        finish(submissionError(`iFlytek synthesis failed (code ${payload.code})`, Number.isInteger(payload.code))); return;
      }
      const audio = payload?.data?.audio;
      if (typeof audio === 'string' && audio) {
        const remaining = AUDIO_LIMIT - length;
        if (audio.length > 4 * Math.ceil(remaining / 3)) {
          finish(oversizedResponse(AUDIO_LIMIT)); return;
        }
        const bytes = Buffer.from(audio, 'base64');
        if (bytes.length > remaining) {
          finish(oversizedResponse(AUDIO_LIMIT)); return;
        }
        if (!bytes.length) {
          finish(new Error('iFlytek returned invalid audio data')); return;
        }
        const total = length + bytes.length;
        // Grow geometrically to keep the work linear even if the provider sends many tiny frames.
        if (total > output.length) {
          const expanded = Buffer.allocUnsafe(Math.min(AUDIO_LIMIT, Math.max(total, output.length * 2)));
          output.copy(expanded, 0, 0, length);
          output = expanded;
        }
        bytes.copy(output, length);
        length = total;
      }
      if (payload.data?.status === 2) finish();
    });
    listen('error', () => finish(new Error('The iFlytek connection failed')));
    listen('close', () => finish(new Error('The iFlytek connection closed before synthesis completed')));
    if (signal?.aborted) finish(signal.reason || new Error('Media generation aborted'));
    else signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

/**
 * 豆包 V3 单向流式（SSE）：一次 POST 拿一串 `data: {...}`，音频分片是 base64，
 * 结尾是 code 20000000。这里把整段响应读完再拼——反正音频本来就要落盘。
 */
async function doubaoSpeechV3({ client, model, prompt, options, signal, generationProtection }) {
  const ogg = options.format === 'ogg_opus';
  const sampleRate = options.sampleRate ?? (ogg ? 48000 : 24000);
  if (ogg && sampleRate !== 48000) throw new Error('Ogg Opus requires a sample rate of 48000 Hz.');
  const response = await client.request(GENERATE_PATHS['doubao-tts-v3'], {
    user: { uid: 'mo-anything' },
    namespace: 'BidirectionalTTS',
    req_params: {
      text: prompt,
      speaker: options.voice,
      ...(options.style?.trim() && {
        additions: JSON.stringify({ context_texts: [options.style] })
      }),
      audio_params: {
        format: options.format, sample_rate: sampleRate,
        speech_rate: options.speed, loudness_rate: options.volume
      }
    }
  }, {
    Accept: 'text/event-stream',
    // 版本与音色家族绑在一起，所以拿 model 当资源 ID 用。
    'X-Api-Resource-Id': model,
    'X-Api-Request-Id': randomUUID()
  });
  return doubaoStreamOutput(response, options, signal, generationProtection);
}

async function doubaoStreamOutput(response, options, signal, generationProtection) {
  const chunks = [];
  let completed = false;
  let size = 0;
  const bytes = await readBytes(response, 4 * Math.ceil(AUDIO_LIMIT / 3) + MIB, generationProtection);
  for (const line of bytes.toString('utf8').split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    let frame;
    try { frame = JSON.parse(line.slice(5).trim()); } catch { continue; }
    const code = Number(frame?.code);
    if (code === 20000000) {
      completed = true;
      break;
    }
    if (code !== 0) throw submissionError(`Doubao speech failed (code ${Number.isFinite(code) ? code : 'unknown'})`, Number.isFinite(code));
    if (typeof frame.data !== 'string' || !frame.data) continue;
    const audio = Buffer.from(frame.data, 'base64');
    size += audio.length;
    if (size > AUDIO_LIMIT) throw new Error('Doubao speech exceeds the audio size limit');
    chunks.push(audio);
  }
  signal?.throwIfAborted();
  if (!completed) {
    const error = new Error('Doubao speech stream ended before completion');
    if (!generationProtection || !size) throw error;
    return { ...mediaResult(Buffer.concat(chunks, size), options.format === 'ogg_opus' ? 'ogg' : options.format || 'mp3'), interrupted: error };
  }
  return mediaResult(Buffer.concat(chunks, size), options.format === 'ogg_opus' ? 'ogg' : options.format);
}

/**
 * 讯飞长文本：POST 建任务（dts_create）→ 轮询（dts_query）→ 下载。
 * 两个请求都要现签 query（date 会变），所以每次轮询都重新签。
 */
async function doubaoSceneAudio({ client, model, prompt, options, sceneReferences }) {
  return client.finalRequest(GENERATE_PATHS['doubao-scene-audio'], {
    model, text_prompt: prompt, audio_config: { format: options.format },
    ...(sceneReferences && { references: sceneReferences })
  }, (result) => doubaoSceneOutput(result, client.download, options.format),
    { 'X-Api-Request-Id': randomUUID() }, 4 * Math.ceil(AUDIO_LIMIT / 3) + MIB);
}

function doubaoSceneOutput(result, get, format) {
  if (result?.code && result.code !== 20000000) {
    throw submissionError('Doubao audio generation failed (code ' + result.code + ')');
  }
  const extension = format === 'ogg_opus' ? 'ogg' : format;
  return result?.url ? get(result.url, extension) : encodedMedia(result?.audio, 'base64', extension);
}

function doubaoMusicExtension(bytes) {
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE') {
    return 'wav';
  }
  if (bytes.toString('ascii', 0, 3) === 'ID3' || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) {
    return 'mp3';
  }
  throw new Error('Doubao music returned an unrecognized audio format');
}

function doubaoMusicDownload(response, streamOutput) {
  return mediaWithProbedHeader(response, AUDIO_LIMIT, streamOutput, 12, doubaoMusicExtension);
}

async function doubaoMusic({ client, model, canonicalModel, prompt, options, apiKey, credentials, baseUrl }) {
  const base = new URL(baseUrl);
  const path = GENERATE_PATHS['doubao-music'];
  const send = async (read, action, data) => {
    const query = new URLSearchParams({ Action: action, Version: '2024-08-12' }).toString();
    const body = JSON.stringify(data);
    const headers = volcengineHeaders({
      accessKey: credentials?.accessKeyId, secretKey: apiKey, host: base.host,
      pathname: base.pathname.replace(/\/+$/, '') + path, query, body, service: 'imagination', region: 'cn-beijing'
    });
    const result = await read(path + '?' + query, body, headers);
    if (result?.Code !== 0 || result.ResponseMetadata?.Error) {
      const code = result?.ResponseMetadata?.Error?.Code || result?.Code;
      throw submissionError(`Doubao music request failed (code ${code || 'unknown'})`, action !== 'QuerySong' && Boolean(code));
    }
    return result;
  };
  const bgm = canonicalModel === 'doubao-music-bgm';
  const action = bgm ? (options.prepaid ? 'GenBGM' : 'GenBGMForTime')
    : (options.prepaid ? 'GenSongV4' : 'GenSongForTime');
  const task = await send(client.json, action, bgm
    ? { Text: prompt, Version: 'v5.0', Duration: options.duration }
    : { Prompt: prompt, Lyrics: options.lyrics?.trim() || undefined, ModelVersion: 'v5.0',
      Duration: options.duration, VodFormat: options.format });
  const taskId = pathId(task.Result?.TaskID, 'Doubao music task ID');
  const result = await client.waitForJob(taskId, () => send(client.jobJson, 'QuerySong', { TaskID: taskId }), {
    state: (value) => value?.Result?.Status, ready: 2, pending: [0, 1]
  });
  return client.finalJob(result, () => client.download(result.Result?.SongDetail?.AudioUrl, options.format));
}

async function iflytekLongSpeech({ client, prompt, options, apiKey, credentials, baseUrl }) {
  const appId = typeof credentials?.appId === 'string' ? credentials.appId.trim() : '';
  const apiSecret = typeof credentials?.apiSecret === 'string' ? credentials.apiSecret.trim() : '';
  if (!appId) throw new Error('iFlytek speech needs the App ID from the xfyun console');
  const root = (baseUrl || 'https://api-dx.xf-yun.com').replace(/\/+$/, '');
  const signedPath = (path) => {
    const signed = new URL(xfyunSignedUrl({ url: `${root}${path}`, apiKey, apiSecret, method: 'POST' }));
    return `${path}${signed.search}`;
  };
  const created = await client.json(signedPath(GENERATE_PATHS['iflytek-long-tts']), {
    header: { app_id: appId },
    parameter: {
      dts: {
        vcn: options.voice, language: 'zh',
        speed: options.speed, volume: options.volume, pitch: options.pitch,
        audio: {
          encoding: options.format === 'mp3' ? 'lame' : 'raw',
          sample_rate: options.sampleRate, channels: 1, bit_depth: 16
        },
        pybuf: { encoding: 'utf8', compress: 'raw', format: 'plain' }
      }
    },
    payload: { text: { encoding: 'utf8', compress: 'raw', format: 'plain', text: Buffer.from(prompt, 'utf8').toString('base64') } }
  });
  const code = Number(created?.header?.code);
  if (code !== 0) throw submissionError(`iFlytek speech failed (code ${Number.isFinite(code) ? code : 'unknown'})`, Number.isFinite(code));
  const taskId = created?.header?.task_id;
  if (!taskId) throw new Error('iFlytek speech returned no task ID');
  const result = await client.waitForJob(taskId,
    () => client.jobJson(signedPath(GENERATE_PATHS['iflytek-long-tts-query']), { header: { app_id: appId, task_id: taskId } }),
    {
      state: (value) => String(value?.header?.task_status ?? ''),
      ready: '5', failed: '4', pending: ['1', '3'], interval: 10000
    }
  );
  return client.finalJob(result, () => {
    // payload.audio.audio 是「下载链接再 base64 一次」，不是音频本身。
    const encoded = result?.payload?.audio?.audio;
    if (typeof encoded !== 'string' || !encoded) throw new Error('iFlytek speech returned no audio link');
    return client.download(Buffer.from(encoded, 'base64').toString('utf8').trim(), options.format);
  });
}

function comfyOutput(job, client, kind, workflowFormat) {
  let candidate;
  for (const node of Object.values(job.outputs || {})) {
    for (const files of Object.values(node || {})) {
      if (!Array.isArray(files)) continue;
      for (const file of files) {
        const filename = file?.filename;
        const extension = typeof filename === 'string' && mediaFileExtension(filename);
        if (!mediaFormats[kind].includes(extension) || file.type !== 'output') continue;
        const query = new URLSearchParams({ filename, subfolder: file.subfolder || '', type: 'output' });
        const download = () => client.download('view?' + query, extension, { authenticated: true });
        if (!workflowFormat || extension === workflowFormat) return download();
        candidate ||= download;
      }
    }
  }
  if (candidate) return candidate();
  throw new Error('The ComfyUI workflow did not save a supported ' + kind + ' file.');
}

async function comfyMedia(kind, { client, model, prompt, workflow, workflowFormat, inputOverrides }) {
  if (workflowFormat && !mediaFormats[kind].includes(workflowFormat)) throw new Error('Unsupported ComfyUI output format.');
  const graph = parseMediaWorkflow(workflow);
  const inputs = fillMediaTemplate(graph, { model, prompt });
  for (const { node, key, value } of inputOverrides) {
    if (Object.hasOwn(inputs, node) && Object.hasOwn(inputs[node].inputs || {}, key)) {
      inputs[node].inputs[key] = value;
    }
  }
  const submitted = await client.json(GENERATE_PATHS.comfyui, { prompt: inputs });
  const id = pathId(submitted.prompt_id, 'ComfyUI prompt ID');
  const job = await client.waitForJob(id, async () => {
    const history = await client.jobJson('/history/' + id, undefined, undefined, 4 * MIB);
    return history && Object.hasOwn(history, id) ? history[id] : null;
  }, {
    interval: 1500, ready: 'done', pending: ['queued', 'pending', 'running'],
    state: (entry) => {
      if (!entry) return 'queued';
      const status = jobStatus(entry.status?.status_str);
      if (status && !['success', 'completed', 'done'].includes(status)) return status;
      return entry.status?.completed === false ? 'queued' : 'done';
    }
  });
  return client.finalJob(job, () => comfyOutput(job, client, kind, workflowFormat));
}

async function customMedia(kind, { client, model, prompt, request, images, imageInput, imageJson, frameInput, imageMode, videos, videoInput, videoJson, inputOverrides,
  audios, referenceFields }) {
  const { path, body, transport, ...output } = normalizeMediaRequest(request, kind);
  const imageFormat = kind === 'video' && imageInput !== 'none' && imageInput !== 'json' ? imageInput : undefined;
  const data = customMediaBody({ body, model, prompt, images, imageFormat, imageJson, frameInput, imageMode, videos, videoInput, videoJson, inputOverrides,
    audios, referenceFields, transport });
  if (path.includes('{model}') && (!model || model === '.' || model === '..')) throw new Error('Invalid model in API path.');
  const submitPath = path.replaceAll('{model}', encodeURIComponent(model));
  return client.readOutput(await client.request(submitPath, data), { ...output, submitPath });
}

async function bailianModelRows(client, path, kind) {
  const rows = [];
  const pageSize = 100;
  for (let page = 1; page <= 10; page++) {
    const query = new URLSearchParams({ page_no: page, page_size: pageSize });
    if (kind === 'video') query.set('capabilities', 'VG');
    const result = await client.json(path + '?' + query);
    if (result?.success === false || !Array.isArray(result?.output?.models)) {
      throw new Error('Bailian returned an invalid model catalog');
    }
    const output = result.output;
    rows.push(...output.models.map((model) => ({ id: model?.model, name: model?.name })));
    if (!output.models.length || output.total <= rows.length || (output.total == null && output.models.length < pageSize)) break;
  }
  return rows;
}

function looksLikeMediaModel(row, kind) {
  const output = row?.output_modalities ?? row?.architecture?.output_modalities;
  if (Array.isArray(output) && output.length) {
    return output.some((modality) => typeof modality === 'string' && modality.toLowerCase() === kind);
  }
  const name = [row?.id, row?.name].filter((value) => typeof value === 'string').join(' ');
  if (kind === 'audio') {
    return /(?:tts|text.to.speech|speech|music|sound.effects?|audio.gen|seed.audio|cosyvoice|lyria|mureka|音效|语音|音乐)/i.test(name)
      && !/(?:asr|stt|transcri|recognition|understanding|音频理解|识别)/i.test(name);
  }
  return /(?:video|seedance|kling|wan[\d.]|cogvideo|minimax.h[23]|veo|vidu|sora|视频)/i.test(name)
    && !/(?:caption|understanding|理解)/i.test(name);
}

function elevenLabsModelsError(status, code, message) {
  return localizedError(Object.assign(new Error(message), { status }), 'media.' + code);
}

function elevenLabsModelsHttpError({ body }, status) {
  const detail = body?.detail;
  if (detail?.code === 'workspace_not_found' || detail?.status === 'workspace_not_found') {
    return elevenLabsModelsError(status, 'elevenLabsWorkspace',
      'ElevenLabs did not find the workspace. Verify that the API key belongs to the workspace at this API address.');
  }
  if (status === 401 || status === 403) {
    return elevenLabsModelsError(status, 'elevenLabsKeyRejected',
      'ElevenLabs rejected the API key. Verify the key and its model-list permissions.');
  }
}

async function comfyModelRows(client, path) {
  let fullObjectInfo;
  const models = await comfyLoaderModels(async (node, field) => {
    let payload;
    try {
      payload = await client.json(path + '/' + node, undefined, undefined, 20 * MIB);
    } catch (error) {
      if (![404, 405].includes(error.status)) throw error;
      payload = await (fullObjectInfo ||= client.json(path, undefined, undefined, 40 * MIB));
    }
    return comfyNodeInputOptions(payload, node, field);
  });
  return models.map((id) => ({ id }));
}

function comfyModelsHttpError(upstream, status) {
  return httpFailure('ComfyUI model catalog', status, upstream);
}

// 未知网关只做同源 GET。OpenAPI 给出请求路径，模型表给出模型族，均不触发生成功能。
export async function probeMediaProtocols({ protocol, baseUrl, apiKey, auth, fetch, signal, probe }) {
  const adapter = MEDIA_PRESETS[protocol];
  const kind = adapter.kind;
  const candidates = Object.values(MEDIA_PRESETS).filter(item =>
    item.kind === kind && item.catalogVisible !== false && item.setup !== 'request');
  const url = httpUrl(baseUrl);
  const root = url.href.replace(/\/+$/, '').replace(kind === 'video' ? /\/(?:videos\/)?models$/ : /\/models$/, '');
  const versioned = /\/v\d+(beta)?$/i.test(root);
  const paths = ['/models', ...(!versioned ? ['/v1/models'] : []),
    ...(kind === 'video' ? ['/videos/models'] : []), '/object_info', '/openapi.json'];
  // Omitted probe keeps the one-request API for older clients. The editor asks
  // for a plan first, then one of these fixed paths per progress update.
  if (probe === '') {
    const first = adapter.setup === 'workflow' ? '/object_info' : adapter.modelsPath;
    const probes = paths.includes(first) ? [first, ...paths.filter(path => path !== first)] : paths;
    return { probes, baseUrl: root, credential: apiKey ? 'configured' : 'missing' };
  }
  if (probe !== undefined && !paths.includes(probe)) {
    throw Object.assign(new Error('Unknown media protocol probe.'), { status: 400 });
  }
  let issue;
  let compatible;
  let reached = false;
  let failure;
  for (const path of probe ? [probe] : paths) {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(2500);
    const client = requestClient({ baseUrl: root, fetch, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      connection: { key: apiKey, auth: auth || adapter.defaultAuth } });
    let body;
    try {
      body = await client.json(path, undefined, undefined, path === '/object_info' ? 16 * MIB : 4 * MIB);
      reached = true;
    } catch (error) {
      if (probe) {
        const reason = timeout.aborted ? 'timeout' : error.code === 'media_network' ? 'network' : 'invalid';
        return { protocols: [], probe, status: error.status || 0, reason };
      }
      if (timeout.aborted) failure = 'timeout';
      else if (error.code === 'media_network') failure ||= 'network';
      else reached = true;
      if ([401, 403].includes(error.status)) issue ||= { status: error.status, probe: path, noKey: !apiKey };
      continue;
    }
    const answer = (protocols, base = root) => ({
      protocols, baseUrl: base, probe: path,
      ...(probe && { shape: Array.isArray(body) ? 'array' : Array.isArray(body?.data) ? 'openai-data'
        : Array.isArray(body?.models) ? 'gemini-models' : 'object' })
    });
    if (path === '/object_info') {
      if (body?.CheckpointLoaderSimple?.input || body?.KSampler?.input ||
          Object.values(body || {}).some(node => node?.input?.required && Array.isArray(node.output))) {
        return answer(['comfyui-' + kind]);
      }
      continue;
    }
    if (path === '/openapi.json') {
      const routes = Object.entries(body?.paths || {}).filter(([, spec]) => spec?.post).map(([route]) => route);
      const hits = candidates.filter(item => [item.generatePath, ...Object.values(item.audioTypes || {}).map(x => x.generatePath)]
        .some(route => route && route !== '/' && routes.includes(route)));
      const named = hits.filter(item => String(body?.info?.title || '').toLowerCase().replace(/\W/g, '')
        .includes(item.id.split('-')[0].toLowerCase()));
      if (hits.length) return answer((named.length ? named : hits).map(item => item.id));
      continue;
    }
    const base = path === '/v1/models' ? root + '/v1' : root;
    if (kind === 'audio' && Array.isArray(body) && body.some(row => row?.model_id && row.can_do_text_to_speech)) {
      return answer(['elevenlabs'], base);
    }
    if (kind === 'audio' && body?.code === 200 && Array.isArray(body.data?.models)) {
      return answer(['ace-step-music'], base.replace(/\/v1$/, ''));
    }
    const rows = Array.isArray(body?.data) ? body.data : body?.output?.models ?? body?.models;
    if (!Array.isArray(rows)) continue;
    if (kind === 'video' && rows.some(row => typeof row?.id === 'string'
        && (row.object === 'video_model' || path === '/videos/models' || /^sora-2(?:-|$)/.test(row.id)))) {
      return answer(['openai-videos'], base);
    }
    const ids = rows.slice(0, 4096).map(row => row?.id || row?.model || row?.name)
      .filter(id => typeof id === 'string' && id.length <= 256);
    const hits = candidates.filter(item => ids.some(id => mediaModelIdOf(item, id)));
    if (hits.length) return answer(hits.map(item => item.id), base);
    if (kind === 'video' && rows.some(row => Array.isArray(row?.supported_task_types)
      && row.supported_task_types.some(type => /2v[a-z]*$/i.test(type)))) {
      return answer(['sglang-video'], base);
    }
    if (kind === 'audio' && Array.isArray(body.data) && (ids.length || body.object === 'list')) {
      compatible ||= answer(['openai-compatible-speech'], base);
    }
  }
  if (probe) return compatible ? { ...compatible, fallback: true } : { protocols: [], probe };
  return compatible || { protocols: [], ...issue, ...(!reached && { failure }) };
}

export async function listMediaModels({ protocol, baseUrl, apiKey, auth, modelsPath, fetch, signal }) {
  const adapter = MEDIA_PRESETS[protocol];
  const provider = providers[protocol];
  const path = modelsPath || adapter.modelsPath;
  if (!validMediaPath(path)) throw new Error('No model-list endpoint is configured for this protocol.');
  const format = modelsPath && modelsPath !== adapter.modelsPath ? undefined : provider.catalogFormat;
  const base = httpUrl(baseUrl);
  const officialElevenLabs = format === 'elevenlabs' && (
    base.hostname === 'api.elevenlabs.io' || /^api\.(?:eu|in|sg)\.residency\.elevenlabs\.io$/.test(base.hostname));
  const credentials = { key: apiKey, auth: auth || adapter.defaultAuth };
  if (officialElevenLabs) {
    if (!apiKey || credentials.auth.mode === 'none') {
      throw elevenLabsModelsError(400, 'elevenLabsKeyRequired', 'Enter an ElevenLabs API key to fetch the model list.');
    }
    if (base.pathname === '/') base.pathname = '/v1';
  }
  const client = requestClient({ baseUrl: base.href, connection: credentials, fetch, signal,
    httpError: officialElevenLabs ? elevenLabsModelsHttpError : format === 'comfyui' ? comfyModelsHttpError : undefined });
  let rows;
  if (format === 'bailian') {
    rows = await bailianModelRows(client, path, adapter.kind);
  } else if (format === 'comfyui') {
    rows = await comfyModelRows(client, path);
  } else {
    let payload;
    try {
      payload = await client.json(path);
    } catch (error) {
      // 部分兼容服务只公开视频目录。显式设置的路径和鉴权失败不做回退。
      if (protocol !== 'openai-videos' || modelsPath || ![404, 405].includes(error.status)) throw error;
      payload = await client.json('/videos/models');
    }
    rows = payload?.data;
    if (format === 'elevenlabs' && Array.isArray(payload)) {
      rows = payload.filter((row) => row?.can_do_text_to_speech === true).map((row) => ({ id: row.model_id, name: row.name }));
    } else if (format === 'ace-step') {
      rows = aceStepData(payload, (value) => credentialText(value, credentials))?.models;
      if (Array.isArray(rows)) rows = rows.map((row) => ({ id: row?.name }));
    }
  }
  if (!Array.isArray(rows)) throw new Error('Media provider returned an invalid model catalog');
  const matches = rows.filter((row) => {
    if (typeof row?.id !== 'string') return false;
    if (protocol === 'openai-videos' && row.object === 'video_model') return !/audio/i.test(row.id);
    if (['elevenlabs', 'comfyui', 'ace-step', 'served-model'].includes(format)) return true;
    if (format === 'sglang-video') {
      const tasks = Array.isArray(row.supported_task_types) && row.supported_task_types.length
        ? row.supported_task_types : row.task_type ? [row.task_type] : [];
      if (tasks.length) return tasks.some((task) => typeof task === 'string' && /2v[a-z]*$/i.test(task));
    }
    if (!modelsPath && provider.catalogFamily) return Boolean(mediaModelIdOf(adapter, row.id)) || provider.catalogFamily.test(row.id.trim());
    return looksLikeMediaModel(row, adapter.kind);
  });
  const matched = new Set(matches.map(({ id }) => id.trim()));
  const entries = new Map();
  // Put compatible candidates first so a large mixed catalog cannot crowd them out.
  for (const row of matches.concat(rows)) {
    if (entries.size >= 256) break;
    const id = typeof row?.id === 'string' ? row.id.trim() : '';
    if (id && id.length <= 256 && !entries.has(id)) {
      const name = [row.display_name, row.displayName, row.name].find((value) =>
        typeof value === 'string' && value.trim() && value.trim() !== id);
      const canonical = mediaModelIdOf(adapter, id);
      entries.set(id, name?.trim().slice(0, 100) || (Object.hasOwn(adapter.catalogNames, canonical) ? adapter.catalogNames[canonical] : ''));
    }
  }
  const allModels = [...entries.keys()];
  const models = allModels.filter((id) => matched.has(id));
  return { models, allModels, filteredCount: allModels.length - models.length, names: Object.fromEntries(entries) };
}

// Only infer a custom path if an existing output reader can consume it.
// Both paths and encodings are validated again before saving.
function customMediaField(result, kind) {
  const clips = result?.clips ?? result?.data?.clips;
  const guarded = Array.isArray(clips) && clips.some(clip =>
    clip?.state != null || clip?.status != null || clip?.error || clip?.success === false);
  const field = findOutputField(result, (value, path) => {
    if (!validMediaOutputPath(path)) return;
    // A failed or unfinished clip must not bypass the status filter via a
    // generic fallback that would pin its array index as an output field.
    if (guarded && /^(?:data\.)?clips\.\d+\./.test(path)) return;
    const link = mediaResultLink(value, kind);
    if (link && !/^data:/i.test(link)) {
      const file = link.split(/[?#]/, 1)[0];
      if (mediaFormats[kind].includes(mediaFileExtension(file)) ||
          (!/\.[a-z0-9]{2,5}$/i.test(file) && /(?:audio|video|asset|file|url|uri|link|download|render|result|output|final|src)/i.test(path))) return 'url';
      return;
    }
    if (value.length < 4) return;
    try {
      if (kind === 'audio' && /^[\da-f]+$/i.test(value)) {
        detectedHex(value, kind);
        return 'hex';
      }
      detectedBase64(value, kind);
      return 'base64';
    } catch { /* Unrelated string. */ }
  });
  if (field) return { preset: field.as, responsePath: field.path };
}

// A known envelope may have yielded a value from nested or stringified JSON.
// Save a field only if the ordinary path reader would return that exact value.
function detectedMediaField(result, value, preset, kind) {
  if (typeof result === 'string') {
    if (preset === 'base64') return { preset: 'text-base64' };
    if (result.trim() !== value) return { preset: 'chat-link' };
    return { preset: 'text-url' };
  }
  if (chatMediaLink(result, kind) === value) return { preset: 'chat-link' };
  const clip = mediaClipResult(result, kind);
  if (clip?.fields && clip.url === value) {
    return { preset: 'filtered-json', resultType: preset, ...clip.fields };
  }
  const field = findOutputField(result, (item, path) => {
    if (item !== value || !validMediaOutputPath(path)) return;
    return preset;
  });
  const path = field?.path || knownMediaPath(result, kind, value);
  return path && mediaValue(result, path)?.trim() === value
    ? { preset, responsePath: path } : { transient: true };
}

function detectMediaJson(result, kind, submitUrl, location) {
  const state = relayTaskState({})(result);
  if (['failed', 'canceled', 'cancelled', 'aborted', 'expired', 'rejected'].includes(state) ||
      result?.data?.success === false || result?.data?.errors?.length ||
      [result?.code, result?.status, state].some(value => /^[45]\d\d$/.test(value)) ||
      result?.Response?.Error || result?.promptFeedback?.blockReason ||
      ['content_filter', 'length'].includes(result?.choices?.[0]?.finish_reason)) {
    throw new Error('Media provider reported an error.');
  }
  // Only custom submissions can declare a poll route. Built-in protocols
  // call this function with the final payload after their own polling loop.
  const path = submitUrl && new URL(submitUrl).pathname.replace(/\/+$/, '');
  const id = relayTaskId(result, {});
  let task;
  if (id && /\/jobs\/createTask$/i.test(path)) task = 'task-kie';
  if (id && kind === 'audio' && /\/suno\/submit\/[^/]+$/i.test(path)) task = 'task-suno';
  if (id && kind === 'video' && /\/videos$/i.test(path)) task = 'task-videos';
  const poll = mediaValue(result, mediaTaskPaths.poll) || location;
  // A synchronous gateway can include a request ID alongside the final file.
  // Prefer that file over guessing a status endpoint from the submit path.
  if (task && (poll || RELAY_PENDING.includes(state) || state === 'completed')) return { preset: task, task: true };
  if (submitUrl && poll) {
    const target = httpUrl(poll, submitUrl);
    if (target.origin !== new URL(submitUrl).origin || target.hash) throw new Error('Media task URL must use the provider origin.');
    if (kind === 'video' && /\/videos\/[\w.:-]+\/?$/.test(target.pathname)) return { preset: 'task-videos', task: true };
    return { preset: 'task-json', task: true };
  }
  if (RELAY_PENDING.includes(state)) throw new Error('Media task needs a polling URL or a configured path containing {taskId}.');
  if (result?.outputs && !Array.isArray(result.outputs)) {
    const preset = 'comfyui-' + kind;
    // Check the existing workflow output selector without fetching /view.
    try {
      if (jsonOutputs[preset](result, null, undefined, { download: () => true })) return { preset };
    } catch { /* No saved file of this type. */ }
  }
  if (kind === 'audio') {
    for (const preset of ['chat-audio', 'gemini-audio']) {
      try {
        if (readMediaPayload(result, kind, { responseType: preset }, url => url)) return { preset };
      } catch { /* Not this codec or message shape. */ }
    }
    if (result?.code === 20000000 && (result.audio || mediaLink(result.url, kind))) return { preset: 'doubao-scene-audio' };
    if (result?.base_resp?.status_code === 0 && typeof result.data?.audio === 'string' &&
        /^[\da-f]+$/i.test(result.data.audio)) return { preset: 'minimax-speech' };
    const encodedUrl = result?.payload?.audio?.audio;
    if (typeof encodedUrl === 'string' && encodedUrl.length <= 22000 &&
        /^https?:\/\//i.test(mediaLink(Buffer.from(encodedUrl, 'base64').toString(), kind))) return { preset: 'iflytek-long-tts' };
    if (Array.isArray(result?.result) || (typeof result?.result === 'string' &&
        result.result.length <= 1024 * 1024 && /^\s*\[/.test(result.result))) {
      try {
        const track = jsonOutputs['ace-step-music'](result, url => relayMediaLink(url, kind));
        if (track && !/^data:/i.test(track)) return { preset: 'ace-step-music' };
      } catch { /* Not an ACE-Step track list. */ }
    }
    const last = Array.isArray(result) ? result.at(-1) : result;
    const encoded = Number(result?.code) === 3000 && result.data ? 'doubao-tts'
      : result?.Response?.Audio ? 'tencent-tts'
        : last?.data?.status === 2 && (Array.isArray(result) || (last.data.audio && !/^[\da-f]+$/i.test(last.data.audio))) ? 'iflytek-tts' : '';
    if (encoded) {
      // These readers validate the envelope and encoding without fetching a file.
      jsonOutputs[encoded](result);
      return { preset: encoded };
    }
  } else if (Array.isArray(result?.data?.[0]?.outputs)) {
    const video = result.data[0].outputs.find(item => item?.type === 'video');
    if (relayMediaLink(video?.url, kind)) return { preset: 'kling' };
  }
  const google = googleOutput(result, kind);
  if (google?.data || (kind === 'video' && /(?:^|\/)files\/[a-zA-Z0-9_-]+(?=[:?#/]|$)/.test(google?.uri))) {
    if (google.data) encodedMedia(google.data, 'base64', kind === 'audio' ? 'wav' : 'mp4');
    return { preset: kind === 'audio' ? 'google-speech' : 'google-video' };
  }
  const paths = kind === 'audio' ? {
    'bailian-tts': 'output.audio.url', 'doubao-music': 'Result.SongDetail.AudioUrl',
    'tencent-mureka': 'choices.0.url', 'tencent-vod-music': 'Response.AigcAudioTask.Output.AudioInfos.0.FileUrl',
    'kling-audio': 'data.task_result.audios.0.url_mp3 | data.task_result.audios.0.url_wav'
  } : {
    'seedance-ark': 'content.video_url', 'dashscope-video': 'output.results.0.video_url | output.video_url',
    'zhipu-video': 'video_result.0.url', 'minimax-video': 'task.content.url', runway: 'output.0'
  };
  for (const [preset, field] of Object.entries(paths)) {
    const url = relayMediaLink(mediaValue(result, field), kind);
    if (url && !/^data:/i.test(url)) return { preset };
  }
  const link = relayMediaLink(result, kind);
  if (link) {
    const dataUrl = /^data:/i.test(link);
    if (dataUrl) detectedBase64(link, kind);
    return detectedMediaField(result, link, dataUrl ? 'base64' : 'url', kind);
  }
  const data = relayEncoded(result, kind);
  if (data) {
    const hex = kind === 'audio' && data === result?.data?.audio && /^[\da-f]+$/i.test(data);
    try {
      if (hex) detectedHex(data, kind);
      else detectedBase64(data, kind);
    } catch { return customMediaField(result, kind); }
    if (hex) return { preset: 'hex', responsePath: 'data.audio' };
    return detectedMediaField(result, data, 'base64', kind);
  }
  return customMediaField(result, kind) || (task ? { preset: task, task: true } : undefined);
}

export async function generateMedia({ providerId, model, schemaModel = model, audioType, prompt, baseUrl, apiKey, auth, credentials = {}, options, optionMappings, speechDelivery, workflow, workflowFormat, request, output, inputOverrides = [],
  images = [], imageMode: requestedImageMode, imageInput: customImageInput, imageInputJson, imageRoles, frameInput: savedFrames, referenceEnabled,
  videos = [], videoInput, videoInputJson, audios = [], referenceFields: savedReferenceFields, sceneLimit = 0, canvasVideo,
  fetch = globalThis.fetch, webSocket = globalThis.WebSocket, signal = AbortSignal.timeout(15 * 60 * 1000), pollIntervalMs, generationProtection = false, streamOutput = false, onJob }) {
  if (!Object.hasOwn(providers, providerId)) throw new Error('Unknown media provider preset');
  const preset = MEDIA_PRESETS[providerId];
  const type = mediaAudioType(preset, model, audioType);
  const generatorId = mediaGeneratorId(providerId, type);
  const provider = providers[generatorId];
  if (typeof model !== 'string' || !model.trim()) {
    throw new Error('Media generation requires a model');
  }
  const canonicalModel = mediaModelIdOf(preset, schemaModel) || model;
  validateMediaPrompt(prompt, generatorId, canonicalModel);
  const referenceFields = normalizeReferenceFields(savedReferenceFields);
  for (const key of Object.keys(referenceFields)) if (referenceEnabled?.[key] === false) delete referenceFields[key];
  if (referenceEnabled?.image === false) customImageInput = 'none';
  if (referenceEnabled?.video === false) videoInput = 'none';
  const frameInput = providerId === 'custom-video' ? normalizeFrameInput(savedFrames) : undefined;
  const roles = { frameInput, imageRoles };
  const nativeImages = videoImageInput(providerId, schemaModel);
  const imageInput = providerId === 'custom-video' && VIDEO_IMAGE_INPUTS.includes(customImageInput)
    ? customImageInput : customImageInput === 'none' ? 'none' : nativeImages !== 'none' ? nativeImages : referenceFields.image ? 'url' : 'none';
  const imageJson = imageInput === 'json' ? normalizeVideoImageJson(imageInputJson) : undefined;
  const videoJson = providerId === 'custom-video' && videoInput === 'json' ? normalizeVideoReferenceJson(videoInputJson) : undefined;
  const videoReference = videoReferenceCapability(preset, schemaModel, videoInput, request, videoJson, referenceFields.video);
  validateVideoReferences(videos, videoReference, model);
  const nativeAudio = referenceEnabled?.audio === true && preset.kind === 'video' && videoAudioCapability(providerId, schemaModel);
  const preferredMode = requestedImageMode ?? (nativeAudio && audios.length && images.length ? 'reference' : undefined);
  const requestedMode = videos.length ? videoReferenceImageMode(videoReference,
    videoImageModes(providerId, schemaModel, imageInput, request, imageJson, referenceFields.image, roles), images.length, preferredMode) : preferredMode;
  let imageMode = resolveVideoImageMode(providerId, schemaModel, images.length, requestedMode, imageInput, request, imageJson, referenceFields.image, canvasVideo?.tail, roles);
  const source = videoImageSource({ frameInput, imageJson, imageInput }, imageMode);
  images.forEach((image, index) => validateVideoImage(providerId, image, index, source));
  const audioField = referenceFields.audio;
  const scene = !audioField && sceneLimit > 0 && ['bailian-scene-audio','doubao-scene-audio'].includes(generatorId);
  const audioCount = scene ? Math.min(3, sceneLimit) : audioField ? audioField.multiple ? MAX_AUDIO_REFERENCES : 1 : 0;
  const film = nativeAudio || (referenceEnabled?.audio !== false && canvasVideo?.audios > 0
    && ['seedance-ark','dashscope-wan3','minimax-video','minimax-video-fast'].includes(generatorId));
  const acceptsAudio = film ? audios.length <= (canvasVideo?.audios || nativeAudio.maxCount) && (!images.length || imageMode === 'reference')
    && (!nativeAudio?.needsVisual || images.length || videos.length)
    && (!nativeAudio?.maxReferences || images.length + videos.length + audios.length <= nativeAudio.maxReferences)
    : (preset.setup === 'request' || (preset.kind === 'audio' && configurableAudioProtocol(provider))) && audios.length <= audioCount;
  if (audios.length && !acceptsAudio) {
    throw new Error('当前模型未启用参考音频或音频数量超出上限。');
  }
  audios = audios.map((url) => httpUrl(url).href);
  const extraFields = [];
  if (preset.setup !== 'request') {
    if (audios.length && !scene && !film) extraFields.push([audioField.name, referenceValue(audioField, audios)]);
    if (images.length && nativeImages === 'none' && referenceFields.image) {
      extraFields.push([referenceFields.image.name, referenceValue(referenceFields.image, images.map(({ url }) => url))]);
      images = [];
      imageMode = undefined;
    }
    if (videos.length && !Object.hasOwn(preset.videoReferences || {}, canonicalModel) && referenceFields.video) {
      extraFields.push([referenceFields.video.name, referenceValue(referenceFields.video, videos.map(({ url }) => url))]);
      videos = [];
    }
  }
  const connection = { key: apiKey, auth: auth || preset.defaultAuth };
  const redact = (value) => Object.values(credentials || {}).reduce((message, key) => credentialText(message, { key }),
    credentialText(value, connection));
  // 同一返回格式选回原生读取器时，保留当前模型的编码、提交时的任务 ID 等上下文。
  const nativeOutput = output?.responseType === providerId || output?.responseType === generatorId ||
    (output?.responseType !== 'binary' && output?.responseType === outputIdOf(generatorId));
  const formats = preset.audioTypes?.[type]?.returnFormats ?? preset.returnFormats;
  const detection = (preset.setup === 'request' ? request : output)?.responseType === 'detect'
    ? { formats, native: outputIdOf(generatorId) } : undefined;
  const client = requestClient({ generationProtection, baseUrl: baseUrl || preset.baseUrl, headers: provider.headers, connection, fetch, signal, redact,
    httpError: provider.httpError, streamOutput, pollIntervalMs, onJob, detection, kind: preset.kind, referenceFields: extraFields.length ? extraFields : undefined,
    output: output && !nativeOutput
      ? normalizeMediaOutput(output, preset.kind, formats) : undefined });
  const normalized = normalizeOptions(mappedMediaOptionSpec(mediaOptionSpec(preset, schemaModel, type), optionMappings), options);
  if (type === 'speech' && preset.speechDelivery?.option) {
    const delivery = mediaSpeechDelivery(preset, model, speechDelivery);
    if ((speechDelivery && delivery.mode === 'none') || (delivery.voices && !delivery.voices.includes(normalized.voice))) {
      delete normalized[delivery.option];
    }
  }
  const result = await provider.generate({ generationProtection, client, providerId, model, canonicalModel, prompt, images, imageMode, imageInput, imageJson, frameInput, videos, videoInput, videoJson, audios, referenceFields,
    sceneReferences: scene && audios.length ? audios.map(audio_url => ({ audio_url })) : undefined,
    options: normalized,
    workflow, workflowFormat, request, inputOverrides, apiKey, credentials, webSocket, baseUrl: baseUrl || preset.baseUrl, signal, redact });
  if (!detection || result.interrupted) return result;
  // Dedicated native transports (e.g. WebSocket) decode their own frames.
  // Reuse that successful reader instead of sending a second request.
  const detectedOutput = detection.output || (!detection.inspected && formats.includes(detection.native) && { responseType: detection.native });
  return detectedOutput ? { ...result, detectedOutput } : result;
}
