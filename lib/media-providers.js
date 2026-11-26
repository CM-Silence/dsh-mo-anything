import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { authenticatedUrl, authHeaders } from './adapter-kit.js';
import { parseWorkflow, workflowInputPlaceholders } from './comfy-workflow.js';
import { tc3Headers, webSocketUrl, xfyunSignedUrl } from './media-signers.js';

const formats = {
  mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', pcm: 'audio/pcm',
  opus: 'audio/ogg', ogg: 'audio/ogg', aac: 'audio/aac', m4a: 'audio/mp4',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime'
};
const mediaFormats = {
  audio: ['mp3', 'wav', 'flac', 'opus', 'ogg', 'aac', 'm4a'],
  video: ['mp4', 'webm', 'mov']
};
const MIB = 1024 * 1024;
const AUDIO_LIMIT = 32 * MIB;
const VIDEO_LIMIT = 128 * MIB;
const RUNWAY_BASE_URL = 'https://api.dev.runwayml.com/v1';
const RUNWAY_HEADERS = { 'X-Runway-Version': '2024-11-06' };
const BAILIAN_VIDEO_WORKSPACE_URL = 'https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api/v1';
const GENERATE_PATHS = {
  elevenlabs: '/text-to-speech/{voice}',
  'elevenlabs-music': '/music',
  'elevenlabs-sound-effects': '/sound-generation',
  'minimax-speech': '/t2a_v2',
  'minimax-music': '/music_generation',
  'google-speech': '/interactions',
  'openai-compatible-speech': '/audio/speech',
  runway: '/text_to_video',
  'dashscope-video': '/services/aigc/video-generation/video-synthesis',
  'seedance-ark': '/contents/generations/tasks',
  kling: '/text-to-video/{model}',
  'zhipu-video': '/videos/generations',
  'minimax-video': '/v2/video_generation',
  'bailian-tts': '/api/v1/services/aigc/multimodal-generation/generation',
  'siliconflow-speech': '/v1/audio/speech',
  'zhipu-speech': '/audio/speech',
  'doubao-tts': '/api/v1/tts',
  'doubao-tts-v3': '/api/v3/tts/unidirectional/sse',
  'tencent-tts': '/',
  'iflytek-tts': '/v2/tts',
  'iflytek-long-tts': '/v1/private/dts_create',
  'iflytek-long-tts-query': '/v1/private/dts_query',
  comfyui: '/prompt'
};

const voice = (value) => ({ label: 'Voice', labelZh: '音色', type: 'string', default: value });
const format = (...choices) => ({ label: 'Format', labelZh: '格式', type: 'string', default: choices[0], choices });
const duration = (value, min, max) => ({
  label: 'Duration (seconds)', labelZh: '时长（秒）', type: 'number', default: value, min, max, integer: true
});
const aspectRatio = (...choices) => ({
  label: 'Aspect ratio', labelZh: '宽高比', type: 'string', default: choices[0], choices
});
const resolution = (...choices) => ({
  label: 'Resolution', labelZh: '分辨率', type: 'string', default: choices[0], choices
});
const voices = (...choices) => ({ label: 'Voice', labelZh: '音色', type: 'string', default: choices[0], choices });
// 音色 ID 直接给用户看没意义（`zh_female_qingxinnvsheng_moon_bigtts`），所以允许带显示名：
// choices 仍是提交的值，labels 只影响下拉里显示的文字。
const voiceChoices = (pairs) => ({
  label: 'Voice', labelZh: '音色', type: 'string', default: pairs[0][0],
  choices: pairs.map(([value]) => value), labels: Object.fromEntries(pairs)
});
const legacyCogVideoOptions = {
  size: { ...resolution('720x480', '1024x1024', '1280x960', '960x1280', '1920x1080', '1080x1920', '2048x1080', '3840x2160'),
    default: undefined },
  duration: null
};

const providers = {
  elevenlabs: {
    kind: 'audio', label: 'ElevenLabs', baseUrl: 'https://api.elevenlabs.io/v1',
    website: 'https://elevenlabs.io/app/settings/api-keys',
    models: ['eleven_v4', 'eleven_multilingual_v2', 'eleven_flash_v2_5', 'eleven_v3'],
    promptLimit: { eleven_v4: 100000, eleven_multilingual_v2: 10000, eleven_flash_v2_5: 40000, eleven_v3: 5000 },
    options: { voice: voice('JBFqnCBsd6RMkjVDRZzb'), format: format('mp3_44100_128', 'mp3_44100_64') },
    auth: 'xi-api-key', generate: elevenLabsSpeech
  },
  'elevenlabs-music': {
    kind: 'audio', label: 'ElevenLabs · Music', baseUrl: 'https://api.elevenlabs.io/v1',
    website: 'https://elevenlabs.io/app/settings/api-keys',
    models: ['music_v2_5', 'music_v2'], promptLimit: 4100,
    options: {
      duration: duration(undefined, 3, 600),
      instrumental: { label: 'Instrumental', labelZh: '纯音乐', type: 'boolean', default: false }
    },
    auth: 'xi-api-key', generate: elevenLabsMusic
  },
  'elevenlabs-sound-effects': {
    kind: 'audio', label: 'ElevenLabs · Sound effects', baseUrl: 'https://api.elevenlabs.io/v1',
    website: 'https://elevenlabs.io/app/settings/api-keys', models: ['eleven_text_to_sound_v3', 'eleven_text_to_sound_v2'],
    options: {
      duration: { ...duration(undefined, 0.5, 30), integer: false },
      loop: { label: 'Loop', labelZh: '循环', type: 'boolean', default: false },
      promptInfluence: { label: 'Prompt influence', labelZh: '提示词影响', type: 'number', min: 0, max: 1, default: 0.3 },
      format: format('mp3_44100_128', 'mp3_44100_64')
    },
    auth: 'xi-api-key', generate: elevenLabsSoundEffects
  },
  'minimax-speech': {
    kind: 'audio', label: 'MiniMax', labelZh: 'MiniMax · 语音', baseUrl: 'https://api.minimax.io/v1',
    website: 'https://platform.minimax.io/user-center/basic-information/interface-key',
    models: ['speech-2.8-hd', 'speech-2.8-turbo'], promptLimit: 9999,
    options: {
      voice: voice('English_expressive_narrator'), format: format('mp3', 'wav', 'flac'),
      speed: { label: 'Speed', labelZh: '语速', type: 'number', default: 1, min: 0.5, max: 2 }
    },
    generate: miniMaxSpeech
  },
  'minimax-music': {
    kind: 'audio', label: 'MiniMax · Music', labelZh: 'MiniMax · 音乐', baseUrl: 'https://api.minimax.io/v1',
    website: 'https://platform.minimax.io/user-center/basic-information/interface-key',
    models: ['music-3.0', 'music-2.6'], promptLimit: 2000,
    options: {
      lyrics: { label: 'Lyrics', labelZh: '歌词', type: 'string', maxLength: 3500 },
      instrumental: { label: 'Instrumental', labelZh: '纯音乐', type: 'boolean' },
      format: format('mp3', 'wav')
    },
    generate: miniMaxMusic
  },
  'google-speech': {
    kind: 'audio', label: 'Google Gemini · Speech', baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    website: 'https://aistudio.google.com/apikey',
    models: ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts'],
    options: {
      voice: voice('Kore'), style: { label: 'Speech style', labelZh: '说话风格', type: 'string' }
    },
    auth: 'x-goog-api-key', generate: googleSpeech
  },
  'openai-compatible-speech': {
    kind: 'audio', source: 'custom', label: 'OpenAI-compatible · Speech', baseUrl: '', models: [], optionalKey: true,
    modelsPath: '/models',
    options: {
      voice: voice('alloy'), format: format('mp3', 'wav', 'flac', 'opus', 'aac'),
      instructions: { label: 'Speech instructions', labelZh: '说话要求', type: 'string', maxLength: 4096 },
      speed: { label: 'Speed', labelZh: '语速', type: 'number', min: 0.25, max: 4 }
    },
    generate: compatibleSpeech
  },
  runway: {
    kind: 'video', label: 'Runway · Gen-4.5', baseUrl: RUNWAY_BASE_URL,
    website: 'https://dev.runway.com/',
    models: ['gen4.5'], promptLimit: { 'gen4.5': 1000 },
    options: { ratio: aspectRatio('1280:720', '720:1280'), duration: duration(5, 2, 10) },
    headers: RUNWAY_HEADERS, generate: runwayVideo
  },
  'runway-seedance': {
    kind: 'video', label: 'Runway · Seedance 2.5', baseUrl: RUNWAY_BASE_URL,
    website: 'https://dev.runway.com/',
    models: ['seedance2_5', 'seedance2_5_flash'],
    options: { ratio: aspectRatio('1280:720', '720:1280'), duration: duration(5, 4, 30) },
    headers: RUNWAY_HEADERS, generate: runwayVideo
  },
  'dashscope-video': {
    kind: 'video', label: 'Alibaba Cloud · Wan', labelZh: '阿里云百炼 · 通义万相', baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    baseUrlPlaceholder: BAILIAN_VIDEO_WORKSPACE_URL,
    website: 'https://bailian.console.aliyun.com/?tab=model#/api-key',
    models: ['wan2.7-t2v', 'wan2.7-t2v-2026-06-12'], promptLimit: 5000,
    options: {
      ratio: aspectRatio('16:9', '9:16', '1:1', '4:3', '3:4'),
      resolution: resolution('720P', '1080P'),
      duration: duration(5, 2, 15),
      negativePrompt: { label: 'Negative prompt', labelZh: '反向提示词', type: 'string', maxLength: 500 }
    },
    generate: dashScopeVideo
  },
  'dashscope-wan3': {
    kind: 'video', label: 'Alibaba Cloud · Wan 3.0', labelZh: '阿里云百炼 · Wan 3.0', baseUrl: '',
    baseUrlPlaceholder: BAILIAN_VIDEO_WORKSPACE_URL,
    website: 'https://bailian.console.aliyun.com/?tab=model#/api-key',
    models: ['wan3.0-video', 'wan3.0-video-prime'],
    options: {
      ratio: aspectRatio('adaptive', '16:9', '9:16', '1:1', '4:3', '3:4', '21:9'),
      resolution: resolution('720P', '480P', '1080P'),
      duration: duration(5, 2, 30),
      audio: { label: 'Include audio', labelZh: '包含声音', type: 'boolean', default: true }
    },
    generate: dashScopeVideo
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
    options: {
      resolution: resolution('720p', '480p', '1080p', '4k'),
      ratio: aspectRatio('adaptive', '16:9', '9:16', '1:1', '4:3', '3:4', '21:9'),
      duration: duration(5, 4, 30),
      audio: { label: 'Generate audio', labelZh: '生成配音', type: 'boolean', default: true }
    },
    modelOptionOverrides: { 'doubao-seedance-2-0-260128': { duration: duration(5, 4, 15) } },
    generate: seedanceVideo
  },
  kling: {
    kind: 'video', label: 'Kling', labelZh: '可灵 Kling', baseUrl: 'https://api-beijing.klingai.com',
    website: 'https://kling.ai/dev/api-key',
    models: ['kling-4.0', 'kling-2.6', 'kling-2.5-turbo'],
    promptLimit: { 'kling-4.0': 11000, 'kling-2.6': 2500, 'kling-2.5-turbo': 2500 },
    options: {
      // 取各代模型的交集：4.0 支持 4k/21:9/3-30 秒，2.6 只有 720p|1080p、16:9|9:16|1:1、5|10 秒。
      resolution: resolution('1080p', '720p'),
      ratio: aspectRatio('16:9', '9:16', '1:1'),
      duration: { label: 'Duration (seconds)', labelZh: '时长（秒）', type: 'number', default: 5, choices: [5, 10] }
    },
    generate: klingVideo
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
      quality: { label: 'Quality', labelZh: '质量', type: 'string', default: 'speed', choices: ['speed', 'quality'] },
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
    generate: zhipuVideo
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
    generate: miniMaxVideo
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
    generate: miniMaxVideo
  },
  'bailian-tts': {
    kind: 'audio', label: 'Alibaba Cloud · Qwen TTS', labelZh: '阿里云百炼 · 千问语音', baseUrl: 'https://dashscope.aliyuncs.com',
    website: 'https://bailian.console.aliyun.com/?tab=model#/api-key', models: ['qwen3-tts-flash'], promptLimit: 600,
    options: {
      voice: voices('Cherry', 'Ethan', 'Nofish', 'Serena', 'Katerina'),
      language: {
        label: 'Language', labelZh: '语言', type: 'string', default: 'Auto',
        choices: ['Auto', 'Chinese', 'English', 'Japanese', 'Korean']
      }
    },
    generate: bailianSpeech
  },
  'siliconflow-speech': {
    kind: 'audio', label: 'SiliconFlow · Speech', labelZh: '硅基流动 · 语音', baseUrl: 'https://api.siliconflow.cn',
    website: 'https://cloud.siliconflow.cn/account/ak', models: ['FunAudioLLM/CosyVoice2-0.5B'], promptLimit: 128000,
    options: {
      voice: voices('alex', 'benjamin', 'charles', 'david', 'anna', 'bella', 'claire', 'dian'),
      format: format('mp3', 'wav', 'opus', 'pcm'),
      speed: { label: 'Speed', labelZh: '语速', type: 'number', default: 1, min: 0.25, max: 4 }
    },
    generate: siliconFlowSpeech
  },
  'zhipu-speech': {
    kind: 'audio', label: 'BigModel · GLM-TTS', labelZh: '智谱 · GLM-TTS', baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    website: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys',
    models: ['glm-tts'], promptLimit: 1024,
    options: {
      voice: voices('tongtong', 'chuichui', 'xiaochen', 'jam', 'kazi', 'douji', 'luodo'),
      speed: { label: 'Speed', labelZh: '语速', type: 'number', default: 1, min: 0.5, max: 2 },
      volume: { label: 'Volume', labelZh: '音量', type: 'number', default: 1, min: 0.1, max: 10 }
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
      speed: { label: 'Speed', labelZh: '语速', type: 'number', default: 1, min: 0.1, max: 2 },
      volume: { label: 'Volume', labelZh: '音量', type: 'number', default: 1, min: 0.5, max: 2 }
    },
    generate: doubaoSpeech
  },
  'doubao-tts-v3': {
    kind: 'audio', label: 'Volcengine · Doubao Speech V3', labelZh: '火山引擎 · 豆包语音 V3',
    baseUrl: 'https://openspeech.bytedance.com', website: 'https://console.volcengine.com/speech/new/setting/apikeys',
    // 只能配 uranus 音色：seed-tts-2.0 的资源 ID 与音色家族是一一对应的，混着放会一路报 45000000。
    models: ['seed-tts-2.0'],
    // V3 单向流式：新版控制台只要一个 API Key（放 X-Api-Key），版本由 X-Api-Resource-Id 选。
    auth: { mode: 'custom', header: 'X-Api-Key' },
    options: {
      voice: voiceChoices([
        ['zh_female_vv_uranus_bigtts', 'vivi 2.0'],
        ['zh_female_xiaohe_uranus_bigtts', '小何 2.0']
      ]),
      format: format('mp3', 'ogg_opus', 'pcm'),
      sampleRate: { label: 'Sample rate', labelZh: '采样率', type: 'number', default: 24000, choices: [8000, 16000, 22050, 24000, 32000, 44100, 48000] },
      speed: { label: 'Speed', labelZh: '语速', type: 'number', default: 0, min: -50, max: 100 },
      volume: { label: 'Volume', labelZh: '音量', type: 'number', default: 0, min: -50, max: 100 }
    },
    generate: doubaoSpeechV3
  },
  'tencent-tts': {
    kind: 'audio', label: 'Tencent Cloud · Speech', labelZh: '腾讯云 · 语音合成',
    baseUrl: 'https://tts.tencentcloudapi.com', website: 'https://console.cloud.tencent.com/cam/capi',
    models: ['TextToVoice'], promptLimit: 150, signer: 'tc3',
    credentials: [{ name: 'secretId', label: 'Secret ID', labelZh: 'SecretId', required: true, docs: 'https://console.cloud.tencent.com/cam/capi' }],
    options: {
      voice: voiceChoices([
        ['101001', '智瑜（情感女声）'],
        ['101004', '智云（通用男声）'],
        ['501000', '智斌（阅读男声）'],
        ['601008', '爱小豪（聊天男声）'],
        ['402000', '云晓芙（超自然女声）']
      ]),
      codec: format('wav', 'mp3', 'pcm'),
      sampleRate: { label: 'Sample rate', labelZh: '采样率', type: 'number', default: 16000, choices: [16000, 8000, 24000] },
      speed: { label: 'Speed', labelZh: '语速', type: 'number', default: 0, min: -2, max: 6 },
      volume: { label: 'Volume', labelZh: '音量', type: 'number', default: 0, min: -10, max: 10 }
    },
    generate: tencentSpeech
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
      speed: { label: 'Speed', labelZh: '语速', type: 'number', default: 50, min: 0, max: 100 },
      volume: { label: 'Volume', labelZh: '音量', type: 'number', default: 50, min: 0, max: 100 },
      pitch: { label: 'Pitch', labelZh: '音高', type: 'number', default: 50, min: 0, max: 100 }
    },
    generate: iflytekSpeech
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
      speed: { label: 'Speed', labelZh: '语速', type: 'number', default: 50, min: 0, max: 100, integer: true },
      volume: { label: 'Volume', labelZh: '音量', type: 'number', default: 50, min: 0, max: 100, integer: true },
      pitch: { label: 'Pitch', labelZh: '音高', type: 'number', default: 50, min: 0, max: 100, integer: true }
    },
    generate: iflytekLongSpeech
  },
  ...Object.fromEntries(Object.keys(mediaFormats).flatMap((kind) => [
    ['comfyui-' + kind, {
      kind, source: 'local', label: 'ComfyUI', website: 'https://www.comfy.org/',
      baseUrl: 'http://127.0.0.1:8188', optionalKey: true, models: [], options: {},
      setup: 'workflow', generate: (args) => comfyMedia(kind, args)
    }],
    ['custom-' + kind, {
      kind, source: 'custom', label: 'Custom JSON', labelKey: 'media.customJson',
      baseUrl: '', optionalKey: true, models: [], options: {},
      setup: 'request', formats: mediaFormats[kind], generate: (args) => customMedia(kind, args)
    }]
  ]))
};

const ELEVENLABS_AUDIO = { speech: 'elevenlabs', music: 'elevenlabs-music', 'sound-effects': 'elevenlabs-sound-effects' };
const MINIMAX_AUDIO = { speech: 'minimax-speech', music: 'minimax-music' };
const AUDIO_GENERATORS = {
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
  'doubao-tts-v3': { speech: 'doubao-tts-v3' },
  'tencent-tts': { speech: 'tencent-tts' },
  'iflytek-tts': { speech: 'iflytek-tts' },
  'iflytek-long-tts': { speech: 'iflytek-long-tts' },
  'openai-compatible-speech': { speech: 'openai-compatible-speech' },
  'comfyui-audio': { speech: 'comfyui-audio', music: 'comfyui-audio', 'sound-effects': 'comfyui-audio' },
  'custom-audio': { speech: 'custom-audio', music: 'custom-audio', 'sound-effects': 'custom-audio' }
};
const AUDIO_VARIANT_PRESETS = new Set(['elevenlabs-music', 'elevenlabs-sound-effects', 'minimax-music']);

export const MEDIA_PRESETS = Object.fromEntries(Object.entries(providers).map(([id, provider]) => {
  const { kind, label, labelZh, labelKey, website, baseUrl, baseUrlPlaceholder,
    models, options, modelOptionOverrides, optionalKey, setup, formats, source = 'catalog' } = provider;
  const defaultAuth = typeof provider.auth === 'string' ? { mode: 'custom', header: provider.auth }
    : provider.auth || { mode: 'bearer' };
  // 除 Key 之外还要的凭据（appid、SecretId…）。只把字段名和显示名发给客户端，值永远不出宿主。
  const credentials = (provider.credentials || []).map((entry) => ({
    name: entry.name, label: entry.label || entry.name, labelZh: entry.labelZh || entry.label || entry.name,
    secret: entry.secret === true, docs: entry.docs
  }));
  const pathKey = {
    'runway-seedance': 'runway', 'dashscope-wan3': 'dashscope-video', 'google-video': 'google-speech',
    'minimax-video-fast': 'minimax-video'
  }[id] || id;
  const generatePath = setup === 'workflow' ? GENERATE_PATHS.comfyui : GENERATE_PATHS[pathKey];
  const generators = Object.entries(AUDIO_GENERATORS[id] || {});
  const audio = kind === 'audio' ? {
    defaultAudioType: generators.find(([, generator]) => generator === id)?.[0],
    audioTypes: Object.fromEntries(generators.map(([type, generator]) => [type, {
      models: providers[generator].models, options: providers[generator].options,
      generatePath: GENERATE_PATHS[generator] || generatePath
    }])),
    catalogVisible: !AUDIO_VARIANT_PRESETS.has(id),
    catalogModels: [...new Set(generators.flatMap(([, generator]) => providers[generator].models))]
  } : {};
  return [id, { id, kind, label, labelZh, labelKey, website, baseUrl, baseUrlPlaceholder, models, options, modelOptionOverrides,
    optionalKey, setup, formats, source,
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
  return Object.keys(adapter.audioTypes).find((type) => adapter.audioTypes[type].models.includes(model))
    || adapter.defaultAudioType;
}

export function mediaOptionSpec(adapter, model, audioType) {
  const options = adapter.audioTypes?.[audioType]?.options || adapter.options;
  if (!Object.hasOwn(adapter.modelOptionOverrides || {}, model)) return options;
  return Object.fromEntries(Object.entries({ ...options, ...adapter.modelOptionOverrides[model] })
    .filter(([, field]) => field !== null));
}

export function validMediaPath(value) {
  return typeof value === 'string' && value.length <= 2048 && /^\/(?!\/)[^\\\s#]+$/.test(value);
}

export function parseMediaWorkflow(value) {
  const parsed = parseWorkflow(value);
  if (parsed.format !== 'api' || !workflowInputPlaceholders(parsed.graph).has('prompt')) {
    throw new Error('Export a ComfyUI API-format workflow and put {{prompt}} in a text input.');
  }
  return parsed.graph;
}

export function normalizeMediaRequest(value, kind, { optionalPath = false } = {}) {
  const { path, body, responseType, responsePath, format } = value || {};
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
  if (!['binary', 'url', 'base64'].includes(responseType) || !mediaFormats[kind].includes(format)) {
    throw new Error('Choose a response type and a supported output file format.');
  }
  if (responseType !== 'binary' && (typeof responsePath !== 'string' || responsePath.length > 256 ||
    !/^[\w-]+(?:\.[\w-]+)*$/.test(responsePath))) {
    throw new Error('Enter the JSON response field path, for example data.0.url.');
  }
  return { path, body, responseType, ...(responseType !== 'binary' && { responsePath }), format };
}

function fillMediaTemplate(value, variables) {
  if (typeof value === 'string') return value.replace(/\{\{\s*(prompt|model)\s*\}\}/g, (_, key) => variables[key]);
  if (Array.isArray(value)) return value.map((item) => fillMediaTemplate(item, variables));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fillMediaTemplate(item, variables)]));
  }
  return value;
}

function httpUrl(value, base) {
  let url;
  try { url = new URL(value, base); } catch { throw new Error('Invalid media endpoint URL'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Invalid media endpoint URL');
  }
  return url;
}

function normalizeOptions(specs, supplied) {
  const options = {};
  for (const [key, spec] of Object.entries(specs)) {
    const value = supplied?.[key] ?? spec.default;
    if (value === undefined) continue;
    if (typeof value !== spec.type || (spec.choices && !spec.choices.includes(value))
        || (spec.maxLength !== undefined && value.length > spec.maxLength)) {
      throw new Error(`Invalid media option: ${key}`);
    }
    if (spec.type === 'number' && (!Number.isFinite(value) || value < spec.min || value > spec.max
        || (spec.integer && !Number.isInteger(value)))) {
      throw new Error(`Invalid media option: ${key} (${spec.min}–${spec.max})`);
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

function requestClient({ baseUrl, headers: extraHeaders, connection, fetch, signal }) {
  const base = httpUrl(baseUrl);
  if (base.search || base.hash) throw new Error('Media base URL must not contain a query string or fragment');
  const root = base.href.replace(/\/+$/, '');
  // 显式传入的头优先：腾讯的 TC3 签名要覆盖掉通用的 Authorization。
  const headers = { ...authHeaders(connection), ...extraHeaders };

  async function send(url, init, operation, allowRedirect = false) {
    signal.throwIfAborted();
    let response;
    try { response = await fetch(String(url), { ...init, signal }); } catch {
      signal.throwIfAborted();
      throw new Error(`${operation} request failed`);
    }
    if (response.ok || (allowRedirect && [301, 302, 303, 307, 308].includes(response.status))) return response;
    await response.body?.cancel().catch(() => {});
    throw new Error(`${operation} failed (HTTP ${response.status})`);
  }

  const request = (path, data, extraHeaders) => send(authenticatedUrl(`${root}${path}`, connection), {
    method: data === undefined ? 'GET' : 'POST',
    headers: data === undefined ? { ...headers, ...extraHeaders }
      : { 'Content-Type': 'application/json', ...headers, ...extraHeaders },
    // 腾讯 TC3 签名覆盖请求体与 Content-Type，两者都按签名时的值发送。
    body: data === undefined ? undefined : typeof data === 'string' ? data : JSON.stringify(data),
    redirect: 'error'
  }, 'Media provider');

  async function json(path, data, extraHeaders, limit = MIB) {
    const response = await request(path, data, extraHeaders);
    const bytes = await readBytes(response, limit);
    try { return JSON.parse(bytes.toString('utf8')); } catch {
      throw new Error('Media provider returned invalid JSON');
    }
  }

  async function download(target, extension, { authenticated = false } = {}) {
    if (typeof target !== 'string' || !target.trim()) throw new Error('Media provider returned no download URL');
    let url = httpUrl(target, `${root}/`);
    for (let redirects = 0; redirects < 6; redirects++) {
      const trusted = authenticated && url.origin === base.origin;
      const response = await send(trusted ? authenticatedUrl(url, connection) : url, {
        method: 'GET', redirect: 'manual',
        headers: trusted ? headers : {}
      }, 'Media download', true);
      if (response.ok) return binary(response, extension);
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

  return { request, json, download };
}

function mediaResult(bytes, extension) {
  if (!bytes.length) throw new Error('Media provider returned no media');
  return { bytes, contentType: formats[extension], extension };
}

async function readBytes(response, limit) {
  const tooLarge = () => new Error(`Media provider response exceeds ${limit / MIB} MiB`);
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!response.body) return Buffer.alloc(0);

  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      let chunk;
      try { chunk = await reader.read(); } catch { throw new Error('Media provider response was interrupted'); }
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > limit) {
        await reader.cancel().catch(() => {});
        throw tooLarge();
      }
      chunks.push(chunk.value);
    }
    return Buffer.concat(chunks, length);
  } finally {
    reader.releaseLock();
  }
}

async function binary(response, extension) {
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const type = formats[extension].split('/')[0];
  if (mime && mime !== 'application/octet-stream' && !mime.startsWith(`${type}/`)
      && !(extension === 'opus' && mime === 'application/ogg')) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`Media provider did not return ${type} content`);
  }
  return mediaResult(await readBytes(response, type === 'video' ? VIDEO_LIMIT : AUDIO_LIMIT), extension);
}

function encodedMedia(data, encoding, extension) {
  const limit = mediaFormats.video.includes(extension) ? VIDEO_LIMIT : AUDIO_LIMIT;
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
  return mediaResult(bytes, extension);
}

function miniMaxAudio(result, extension) {
  const code = result?.base_resp?.status_code;
  if (Number.isInteger(code) && code !== 0) throw new Error(`MiniMax generation failed (code ${code})`);
  return encodedMedia(result?.data?.audio, 'hex', extension);
}

async function waitForJob(read, { ready, pending, state, interval = 5000, signal, pollIntervalMs }) {
  while (true) {
    const result = await read();
    const status = state(result);
    if (status === ready) return result;
    if (!pending.includes(status)) {
      // 报错里带上状态码，数字状态（讯飞 task_status 就是 1/3/5）也要能看见。
      const name = /^[a-zA-Z0-9_]{1,40}$/.test(status || '') ? ` (${status})` : '';
      throw new Error(`Media provider job failed${name}`);
    }
    await delay(pollIntervalMs ?? interval, undefined, { signal });
  }
}

async function elevenLabsSpeech({ client, model, prompt, options }) {
  const voiceId = pathId(options.voice, 'ElevenLabs voice ID');
  const query = new URLSearchParams({ output_format: options.format });
  const response = await client.request(GENERATE_PATHS.elevenlabs.replace('{voice}', voiceId) + '?' + query, { text: prompt, model_id: model });
  return binary(response, 'mp3');
}

async function elevenLabsMusic({ client, model, prompt, options }) {
  const response = await client.request(GENERATE_PATHS['elevenlabs-music'], {
    model_id: model, prompt, force_instrumental: options.instrumental,
    music_length_ms: options.duration === undefined ? undefined : options.duration * 1000
  });
  return binary(response, 'mp3');
}

async function elevenLabsSoundEffects({ client, model, prompt, options }) {
  const query = new URLSearchParams({ output_format: options.format });
  const response = await client.request(GENERATE_PATHS['elevenlabs-sound-effects'] + '?' + query, {
    text: prompt, model_id: model, duration_seconds: options.duration, loop: options.loop,
    prompt_influence: options.promptInfluence
  });
  return binary(response, 'mp3');
}

async function miniMaxSpeech({ client, model, prompt, options }) {
  const result = await client.json(GENERATE_PATHS['minimax-speech'], {
    model, text: prompt, stream: false, output_format: 'hex', language_boost: 'auto',
    voice_setting: { voice_id: options.voice, speed: options.speed },
    audio_setting: { format: options.format }
  }, undefined, 2 * AUDIO_LIMIT + MIB);
  return miniMaxAudio(result, options.format);
}

async function miniMaxMusic({ client, model, prompt, options }) {
  const lyrics = options.lyrics?.trim() || undefined;
  const instrumental = options.instrumental ?? !lyrics;
  if (lyrics && instrumental) throw new Error('Lyrics require instrumental to be disabled');
  const result = await client.json(GENERATE_PATHS['minimax-music'], {
    model, prompt, lyrics, stream: false, output_format: 'hex', is_instrumental: instrumental,
    lyrics_optimizer: !instrumental && !lyrics, audio_setting: { format: options.format }
  }, undefined, 2 * AUDIO_LIMIT + MIB);
  return miniMaxAudio(result, options.format);
}

async function compatibleSpeech({ client, model, prompt, options }) {
  const response = await client.request(GENERATE_PATHS['openai-compatible-speech'], {
    model, input: prompt, voice: options.voice, response_format: options.format,
    instructions: options.instructions, speed: options.speed
  });
  return binary(response, options.format);
}

function googleOutput(result, type) {
  return result?.steps?.filter((step) => step.type === 'model_output')
    .flatMap((step) => step.content ?? []).findLast((entry) => entry.type === type);
}

async function googleSpeech({ client, model, prompt, options }) {
  const content = { type: 'text', text: prompt };
  if (options.style) content.annotations = [{ type: 'speech_metadata', style: options.style }];
  const result = await client.json(GENERATE_PATHS['google-speech'], {
    model, input: [{ type: 'user_input', content: [content] }],
    response_format: { type: 'audio' }, generation_config: { speech_config: [{ voice: options.voice }] }
  }, undefined, 4 * Math.ceil(AUDIO_LIMIT / 3) + MIB);
  return encodedMedia(googleOutput(result, 'audio')?.data, 'base64', 'wav');
}

async function runwayVideo({ client, model, prompt, options, ...poll }) {
  const task = await client.json(GENERATE_PATHS.runway, { model, promptText: prompt, ...options });
  const id = pathId(task.id, 'Runway task ID');
  const result = await waitForJob(() => client.json(`/tasks/${id}`), {
    ...poll, state: (value) => value.status, ready: 'SUCCEEDED', pending: ['PENDING', 'RUNNING', 'THROTTLED']
  });
  return client.download(result.output?.[0], 'mp4');
}

async function dashScopeVideo({ client, model, prompt, options, ...poll }) {
  const { negativePrompt, ...parameters } = options;
  const task = await client.json(GENERATE_PATHS['dashscope-video'], {
    model, input: { prompt, negative_prompt: negativePrompt }, parameters
  }, { 'X-DashScope-Async': 'enable' });
  const id = pathId(task.output?.task_id, 'DashScope task ID');
  const result = await waitForJob(() => client.json(`/tasks/${id}`), {
    ...poll, interval: 15000, state: (value) => value.output?.task_status,
    ready: 'SUCCEEDED', pending: ['PENDING', 'RUNNING']
  });
  return client.download(result.output?.results?.[0]?.video_url ?? result.output?.video_url, 'mp4');
}

async function googleVideo({ client, model, prompt, options, ...poll }) {
  const result = await client.json(GENERATE_PATHS['google-speech'], {
    model, input: prompt, background: false, store: false, stream: false,
    response_format: { type: 'video', delivery: 'uri', aspect_ratio: options.ratio, duration: `${options.duration}s` }
  }, undefined, 4 * Math.ceil(VIDEO_LIMIT / 3) + MIB);
  const output = googleOutput(result, 'video');
  if (output?.data) return encodedMedia(output.data, 'base64', 'mp4');
  const match = output?.uri?.match(/(?:^|\/)files\/([a-zA-Z0-9_-]+)(?=[:?#/]|$)/);
  const id = pathId(match?.[1], 'Google video file ID');
  await waitForJob(() => client.json(`/files/${id}`), {
    ...poll, state: (value) => value.state, ready: 'ACTIVE', pending: ['PROCESSING', 'STATE_UNSPECIFIED']
  });
  return client.download(`files/${id}:download?alt=media`, 'mp4', { authenticated: true });
}

async function seedanceVideo({ client, model, prompt, options, ...poll }) {
  const { audio, ...parameters } = options;
  const task = await client.json(GENERATE_PATHS['seedance-ark'], {
    model, content: [{ type: 'text', text: prompt }], ...parameters, generate_audio: audio
  });
  const id = pathId(task.id, 'Seedance task ID');
  const result = await waitForJob(() => client.json(`${GENERATE_PATHS['seedance-ark']}/${id}`), {
    ...poll, interval: 10000, state: (value) => value.status,
    ready: 'succeeded', pending: ['queued', 'running']
  });
  return client.download(result.content?.video_url, 'mp4');
}

async function klingVideo({ client, model, prompt, options, ...poll }) {
  const { ratio, ...settings } = options;
  const task = await client.json(GENERATE_PATHS.kling.replace('{model}', pathSegment(model, 'Kling model')), {
    prompt, settings: { aspect_ratio: ratio, ...settings }
  });
  const code = task?.code;
  if (Number.isInteger(code) && code !== 0) throw new Error(`Kling generation failed (code ${code})`);
  const id = pathId(task?.data?.id, 'Kling task ID');
  const result = await waitForJob(() => client.json('/tasks?' + new URLSearchParams({ task_ids: id })), {
    ...poll, interval: 10000, state: (value) => value?.data?.[0]?.status,
    ready: 'succeeded', pending: ['submitted', 'processing']
  });
  const video = (result?.data?.[0]?.outputs || []).find((output) => output?.type === 'video');
  return client.download(video?.url, 'mp4');
}

async function zhipuVideo({ client, model, prompt, options, ...poll }) {
  const task = await client.json(GENERATE_PATHS['zhipu-video'], {
    model, prompt, size: options.size, duration: options.duration, fps: options.fps,
    quality: options.quality, with_audio: options.withAudio, watermark_enabled: options.watermark,
    aspect_ratio: options.ratio, style: options.style, movement_amplitude: options.movementAmplitude
  });
  const id = pathId(task?.id, 'BigModel task ID');
  const result = await waitForJob(() => client.json('/async-result/' + id), {
    ...poll, interval: 10000, state: (value) => value?.task_status, ready: 'SUCCESS', pending: ['PROCESSING']
  });
  return client.download(result?.video_result?.[0]?.url, 'mp4');
}

async function miniMaxVideo({ client, model, prompt, options, ...poll }) {
  const task = await client.json(GENERATE_PATHS['minimax-video'], {
    model, content: [{ type: 'text', text: prompt }], resolution: options.resolution,
    duration: options.duration, ratio: options.ratio, aigc_watermark: false
  });
  const code = task?.base_resp?.status_code;
  if (Number.isInteger(code) && code !== 0) throw new Error(`MiniMax generation failed (code ${code})`);
  const id = pathId(task?.task_id, 'MiniMax task ID');
  const result = await waitForJob(() => client.json(`/v2/query/video_generation/${id}`), {
    ...poll, interval: 10000, state: (value) => value?.task?.status,
    ready: 'succeeded', pending: ['queued', 'running']
  });
  return client.download(result?.task?.content?.url, 'mp4');
}

async function bailianSpeech({ client, model, prompt, options }) {
  const result = await client.json(GENERATE_PATHS['bailian-tts'], {
    model, input: { text: prompt, voice: options.voice, language_type: options.language }
  });
  return client.download(result?.output?.audio?.url, 'wav');
}

async function siliconFlowSpeech({ client, model, prompt, options }) {
  const response = await client.request(GENERATE_PATHS['siliconflow-speech'], {
    model, input: prompt, voice: `${model}:${options.voice}`, response_format: options.format, speed: options.speed
  });
  return binary(response, options.format);
}

async function zhipuSpeech({ client, model, prompt, options }) {
  const response = await client.request(GENERATE_PATHS['zhipu-speech'], {
    model, input: prompt, voice: options.voice, response_format: 'wav', speed: options.speed,
    volume: options.volume, stream: false
  });
  return binary(response, 'wav');
}

async function doubaoSpeech({ client, model, prompt, options, credentials }) {
  const appId = typeof credentials?.appId === 'string' ? credentials.appId.trim() : '';
  if (!appId) throw new Error('Doubao speech needs the App ID from the Volcengine console');
  // app.token 官方写明是「无实际鉴权作用的 fake token」，真正鉴权在 Authorization 头里。
  const result = await client.json(GENERATE_PATHS['doubao-tts'], {
    app: { appid: appId, token: 'access_token', cluster: 'volcano_tts' },
    user: { uid: 'mo-anything' },
    audio: {
      voice_type: options.voice, encoding: options.format, rate: options.rate,
      speed_ratio: options.speed, loudness_ratio: options.volume
    },
    request: { reqid: randomUUID(), text: prompt, operation: 'query', model }
  });
  const code = Number(result?.code);
  if (code !== 3000) throw new Error(`Doubao speech failed (code ${Number.isFinite(code) ? code : 'unknown'})`);
  return encodedMedia(result?.data, 'base64', options.format);
}

async function tencentSpeech({ client, prompt, options, apiKey, credentials }) {
  const secretId = typeof credentials?.secretId === 'string' ? credentials.secretId.trim() : '';
  const body = JSON.stringify({
    Text: prompt, SessionId: randomUUID(), VoiceType: Number(options.voice),
    Codec: options.codec, SampleRate: options.sampleRate, Speed: options.speed, Volume: options.volume
  });
  // 签名覆盖的必须是真正发出去的那串字节，所以这里把 body 序列化好再交给请求层原样发送。
  const headers = tc3Headers({
    secretId, secretKey: typeof apiKey === 'string' ? apiKey.trim() : '', host: 'tts.tencentcloudapi.com',
    body, service: 'tts', action: 'TextToVoice', version: '2019-08-23'
  });
  const result = await client.json(GENERATE_PATHS['tencent-tts'], body, headers);
  const error = result?.Response?.Error;
  if (error?.Code || error?.Message) throw new Error(`Tencent Cloud speech failed (${error.Code || 'unknown'})`);
  return encodedMedia(result?.Response?.Audio, 'base64', options.codec);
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
  return mediaResult(Buffer.concat(await collectFrames(Ws, url, frame, signal)), options.format);
}

/** 讯飞一次握手发一帧、回多帧 base64 分片，`data.status === 2` 收尾。 */
function collectFrames(Ws, url, frame, signal) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const socket = new Ws(url);
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener?.('abort', onAbort);
      try { socket.close?.(); } catch { /* the socket may already be closed */ }
      if (error) reject(error); else resolve(chunks);
    };
    const onAbort = () => finish(signal?.reason || new Error('Media generation aborted'));
    const listen = (event, handler) => socket.addEventListener?.(event, handler);
    listen('open', () => {
      try { socket.send(JSON.stringify(frame)); }
      catch { finish(new Error('Could not send the iFlytek synthesis request')); }
    });
    listen('message', (event) => {
      let payload;
      try { payload = JSON.parse(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8')); }
      catch { finish(new Error('iFlytek returned an invalid message')); return; }
      if (payload.code !== undefined && payload.code !== 0) {
        finish(new Error(`iFlytek synthesis failed (code ${payload.code})`)); return;
      }
      if (typeof payload.data?.audio === 'string' && payload.data.audio) chunks.push(Buffer.from(payload.data.audio, 'base64'));
      if (payload.data?.status === 2) finish();
    });
    listen('error', () => finish(new Error('The iFlytek connection failed')));
    listen('close', () => finish(chunks.length ? undefined : new Error('The iFlytek connection closed before any audio arrived')));
    if (signal?.aborted) finish(signal.reason || new Error('Media generation aborted'));
    else signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

/**
 * 豆包 V3 单向流式（SSE）：一次 POST 拿一串 `data: {...}`，音频分片是 base64，
 * 结尾是 code 20000000。这里把整段响应读完再拼——反正音频本来就要落盘。
 */
async function doubaoSpeechV3({ client, model, prompt, options, signal }) {
  const response = await client.request(GENERATE_PATHS['doubao-tts-v3'], {
    user: { uid: 'mo-anything' },
    namespace: 'BidirectionalTTS',
    req_params: {
      text: prompt,
      speaker: options.voice,
      audio_params: {
        format: options.format, sample_rate: options.sampleRate,
        speech_rate: options.speed, loudness_rate: options.volume
      }
    }
  }, {
    Accept: 'text/event-stream',
    // 版本与音色家族绑在一起，所以拿 model 当资源 ID 用。
    'X-Api-Resource-Id': model,
    'X-Api-Request-Id': randomUUID()
  });
  const chunks = [];
  let completed = false;
  let size = 0;
  const bytes = await readBytes(response, 4 * Math.ceil(AUDIO_LIMIT / 3) + MIB);
  for (const line of bytes.toString('utf8').split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    let frame;
    try { frame = JSON.parse(line.slice(5).trim()); } catch { continue; }
    const code = Number(frame?.code);
    if (code === 20000000) {
      completed = true;
      break;
    }
    if (code !== 0) throw new Error(`Doubao speech failed (code ${Number.isFinite(code) ? code : 'unknown'})`);
    if (typeof frame.data !== 'string' || !frame.data) continue;
    const audio = Buffer.from(frame.data, 'base64');
    size += audio.length;
    if (size > AUDIO_LIMIT) throw new Error('Doubao speech exceeds the audio size limit');
    chunks.push(audio);
  }
  signal?.throwIfAborted();
  if (!completed) throw new Error('Doubao speech stream ended before completion');
  return mediaResult(Buffer.concat(chunks, size), options.format === 'ogg_opus' ? 'ogg' : options.format);
}

/**
 * 讯飞长文本：POST 建任务（dts_create）→ 轮询（dts_query）→ 下载。
 * 两个请求都要现签 query（date 会变），所以每次轮询都重新签。
 */
async function iflytekLongSpeech({ client, prompt, options, apiKey, credentials, baseUrl, signal, pollIntervalMs }) {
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
  if (code !== 0) throw new Error(`iFlytek speech failed (code ${Number.isFinite(code) ? code : 'unknown'})`);
  const taskId = created?.header?.task_id;
  if (!taskId) throw new Error('iFlytek speech returned no task ID');
  const result = await waitForJob(
    () => client.json(signedPath(GENERATE_PATHS['iflytek-long-tts-query']), { header: { app_id: appId, task_id: taskId } }),
    {
      state: (value) => String(value?.header?.task_status ?? ''),
      ready: '5', pending: ['1', '3'], interval: 10000, signal, pollIntervalMs
    }
  );
  // payload.audio.audio 是「下载链接再 base64 一次」，不是音频本身。
  const encoded = result?.payload?.audio?.audio;
  if (typeof encoded !== 'string' || !encoded) throw new Error('iFlytek speech returned no audio link');
  return client.download(Buffer.from(encoded, 'base64').toString('utf8').trim(), options.format);
}

async function comfyMedia(kind, { client, model, prompt, workflow, ...poll }) {
  const graph = parseMediaWorkflow(workflow);
  const submitted = await client.json(GENERATE_PATHS.comfyui, { prompt: fillMediaTemplate(graph, { model, prompt }) });
  const id = pathId(submitted.prompt_id, 'ComfyUI prompt ID');
  const job = await waitForJob(async () => {
    const history = await client.json('/history/' + id, undefined, undefined, 4 * MIB);
    return Object.hasOwn(history, id) ? history[id] : null;
  }, {
    ...poll, interval: 1500, ready: 'done', pending: ['queued'],
    state: (entry) => !entry ? 'queued' : entry.status?.status_str === 'error' ? 'error' : 'done'
  });
  for (const node of Object.values(job.outputs || {})) {
    for (const files of Object.values(node || {})) {
      if (!Array.isArray(files)) continue;
      for (const file of files) {
        const filename = file?.filename;
        const extension = typeof filename === 'string' && filename.split('.').pop()?.toLowerCase();
        if (!mediaFormats[kind].includes(extension) || file.type !== 'output') continue;
        const query = new URLSearchParams({ filename, subfolder: file.subfolder || '', type: 'output' });
        return client.download('view?' + query, extension, { authenticated: true });
      }
    }
  }
  throw new Error('The ComfyUI workflow did not save a supported ' + kind + ' file.');
}

async function customMedia(kind, { client, model, prompt, request }) {
  const { path, body, responseType, responsePath, format } = normalizeMediaRequest(request, kind);
  const data = fillMediaTemplate(JSON.parse(body), { model, prompt });
  if (responseType === 'binary') return binary(await client.request(path, data), format);
  const limit = kind === 'video' ? VIDEO_LIMIT : AUDIO_LIMIT;
  const result = await client.json(path, data, undefined,
    responseType === 'base64' ? 4 * Math.ceil(limit / 3) + MIB : MIB);
  const value = responsePath.split('.').reduce((entry, key) =>
    entry && typeof entry === 'object' && Object.hasOwn(entry, key) ? entry[key] : undefined, result);
  if (responseType === 'base64') return encodedMedia(value, 'base64', format);
  return client.download(value, format, { authenticated: true });
}

export async function listMediaModels({ protocol, baseUrl, apiKey, auth, modelsPath, fetch, signal }) {
  const adapter = MEDIA_PRESETS[protocol];
  const path = adapter.modelsPath || (adapter.setup === 'request' ? modelsPath : '');
  if (!validMediaPath(path)) throw new Error('No model-list endpoint is configured for this protocol.');
  const client = requestClient({ baseUrl, connection: { key: apiKey, auth: auth || adapter.defaultAuth }, fetch, signal });
  const result = await client.json(path);
  const rows = Array.isArray(result?.data) ? result.data : [];
  const entries = new Map();
  for (const row of rows) {
    const id = typeof row?.id === 'string' ? row.id.trim() : '';
    if (id && id.length <= 256 && !entries.has(id)) {
      entries.set(id, typeof row.name === 'string' ? row.name.trim().slice(0, 100) : '');
    }
  }
  return { models: [...entries.keys()], names: Object.fromEntries(entries) };
}

export async function generateMedia({ providerId, model, audioType, prompt, baseUrl, apiKey, auth, credentials = {}, options, workflow, request,
  fetch = globalThis.fetch, webSocket = globalThis.WebSocket, signal = AbortSignal.timeout(15 * 60 * 1000), pollIntervalMs }) {
  if (!Object.hasOwn(providers, providerId)) throw new Error('Unknown media provider preset');
  const preset = MEDIA_PRESETS[providerId];
  const type = mediaAudioType(preset, model, audioType);
  const provider = providers[type ? AUDIO_GENERATORS[providerId][type] : providerId];
  if (typeof model !== 'string' || !model.trim() || typeof prompt !== 'string' || !prompt.trim()) {
    throw new Error('Media generation requires a model and prompt');
  }
  const promptLimit = typeof provider.promptLimit === 'number' ? provider.promptLimit : provider.promptLimit?.[model];
  if (Number.isInteger(promptLimit) && prompt.length > promptLimit) {
    throw new Error(`The selected media model accepts prompts of up to ${promptLimit} characters`);
  }
  const connection = { key: apiKey, auth: auth || preset.defaultAuth };
  const client = requestClient({ baseUrl: baseUrl || preset.baseUrl, headers: provider.headers, connection, fetch, signal });
  return provider.generate({ client, model, prompt, options: normalizeOptions(mediaOptionSpec(preset, model, type), options),
    workflow, request, apiKey, credentials, webSocket, baseUrl: baseUrl || preset.baseUrl, signal, pollIntervalMs });
}
