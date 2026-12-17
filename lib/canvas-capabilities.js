// Rules for the owner-facing editor only. The client embeds this pure factory.
// Sources and the meaning of each limit are listed in CANVAS-CAPABILITIES.md.
// Keep dissimilar variants separate. A profile can restrict a transport, never
// teach it a new operation, infer credentials, or change a chat tool's request.
export function createCanvasContract() {
  const image = (images, generate = true, mask = false) => ({ generate, images, mask, outpaint: mask });
  const video = (images = 0, videos = 0, limits = {}) =>
    ({ generate: true, firstFrame: true, lastFrame: true, images, videos, ...limits });
  const first = { ...video(), lastFrame: false };
  const speech = { generate: true, audios: 0 };
  const rules = {
    image: [
      ['GPT Image', /(?:gpt-?image-?(?:1(?:-mini|-5)?|2(?:-(?:5|6)-(?:sunburst|flare))?)|chatgpt-image-latest)/, image(16, true, true)],
      ['Gemini 2.5 Flash Image', /(?:gemini-?2-5-?flash-?image|nano-?banana)/, image(3)],
      ['Gemini 3 Pro Image', /(?:gemini-?3(?:-0)?-?pro-?image|nano-?banana-?pro)/, image(14)],
      ['Gemini 3.1 Flash Image', /(?:gemini-?3-1-?flash-?image|nano-?banana-?2)/, image(14)],
      ['Gemini 3.1 Flash Lite Image', /(?:gemini-?3-1-?flash-?lite-?image|nano-?banana-?2-?lite)/, image(1)],
      ['Nano Banana 2.1 / 3', /(?:gemini-?)?nano-?banana-?(?:2-1|3)/, image(14)],
      ['Qwen Image 3.0', /(?:qwen|千问)-?(?:image|图像)-?3-0(?:-pro)?/, image(3)],
      ['Qwen Image 2.1', /(?:qwen|千问)-?(?:image|图像)-?2-1(?:-pro|-turbo)?/, image(10)],
      ['Qwen Image 2.0', /(?:qwen|千问)-?(?:image|图像)-?2-0(?:-pro)?/, image(3)],
      ['Qwen Image Edit Plus / Max', /qwen-?image-?edit-?(?:plus|max|2509|2511)/, image(3, false)],
      ['Qwen Image Edit', /qwen-?image-?edit/, image(1, false)],
      ['Qwen Image', /qwen-?image(?:-plus|-max|-2512)?/, image(0)],
      ['Seedream 4 / 5 Lite', /(?:seedream|即梦)-?(?:4-(?:0|5)|5-0-lite)/, image(14)],
      ['Seedream 5 Pro / Flash / 5.5', /(?:seedream|即梦)-?(?:5-0-(?:pro|flash)|5-5)/, image(10)],
      ['MiniMax H3 Image', /(?:mini-?max-?)?h3-?image(?:-highspeed)?/, image(16)],
      ['Wan T2I', /wan(?:-?2-6-?t2i|x-?2-1-?t2i-(?:turbo|plus))/, image(0)],
      ['Wan 2.7 Image', /(?:wan|万相)-?2-7-?image(?:-pro)?/, image(9)],
      ['Hunyuan Image 3.5', /(?:hy|hunyuan)-?image-?v?3-5/, image(16)],
      ['MOSS Image', /moss-?image-?(?:sft|base)(?:-1-0)?/, { ...image(0), layout: true }],
      ['Z-Image Turbo', /z-?image-?turbo/, { ...image(0), negative: false }],
      ['Z-Image', /z-?image(?:-base)?/, image(0)],
      ['Wan 2.6 Image', /wan-?2-6-?image/, image(4, false)],
      ['FLUX.1 Schnell / Dev', /flux-?1-?(?:schnell|dev)(?:-fp8)?/, image(0)],
      ['FLUX 3 Image', /flux-?3-?image/, image(10)],
      ['Grok Imagine Image 2.0', /grok-?imagine-?image-?2-0/, image(5)],
      ['FLUX.2 Pro / Max / Flex', /flux-?2-?(?:pro|max|flex)/, image(8)],
      ['FLUX.2 Klein', /flux-?2-?klein(?:-4b|-9b)?/, image(4)],
      ['FLUX.1 Kontext', /flux-?(?:(?:1|pro)-?)?kontext(?:-pro|-max|-dev)?/, image(1)],
      ['Stable Diffusion 3 / 3.5', /(?:sd|stable-diffusion)-?3(?:-5)?-(?:large(?:-turbo)?|medium|flash)/, image(1)],
      ['Recraft V3 / V4 / V4.1', /recraft-?v(?:3|4(?:-1)?)/, image(1)],
      ['Recraft V2', /recraft-?v2/, image(0)],
      ['Ideogram 3 / 4', /ideogram-?(?:3|4(?:-transparent)?)/, image(0)],
      ['Ideogram 4.6', /ideogram-?4-6/, image(5, true, true)],
      ['Ideogram 4.5', /ideogram-?4-5/, image(5, true, true)]
    ],
    video: [
      ['Seedance 2.5 Flash', /(?:seedance|即梦)-?2-5-?flash/, video(10, 5, { duration: 30, audios: 5 })],
      ['Seedance 2.5', /(?:seedance|即梦)-?2-5/, video(30, 10, { duration: 30, audios: 10 })],
      ['Seedance 2.0', /(?:seedance|即梦)-?2-0(?:-fast)?/, video(9, 3, { duration: 15, audios: 3, audioNeedsVisual: true })],
      ['Wan 3.0 Video', /(?:wan|万相)-?3-0-?video(?:-prime)?/, video(10, 5, { duration: 30, audios: 5 })],
      ['Wan 2.7 I2V', /wan-?2-7-?i2v/, video(0, 0, { generate: false, duration: 15 })],
      ['Wan 2.7 T2V', /wan-?2-7-?t2v/, { ...first, firstFrame: false, duration: 15 }],
      ['Wan I2V', /wan-?2-(?:1|2)-i2v-(?:a?14b)(?:-480p|-720p)?(?:-diffusers)?/, { ...first, generate: false }],
      ['Wan 2.2 TI2V', /wan-?2-2-ti2v-5b(?:-diffusers)?/, first],
      ['MiniMax H3', /mini-?max-?h3(?:-highspeed|-lite|-max)?/, video(9, 3, { duration: 15, audios: 3, tailFrame: true, maxReferences: 12 })],
      ['Gemini Omni 1.2 Flash', /(?:gemini-?)?omni-?1-2-?flash/, video(6, 3, { duration: 15, frameDuration: 10, multiVideoDuration: 10 })],
      ['Kling 4.0', /(?:kling|可灵)-?v?4-0/, video(10, 5)],
      ['Kling 2.6', /(?:kling|可灵)-?v?2-6/, video(0, 1)],
      ['Kling 2.5 Turbo', /(?:kling|可灵)-?v?2-5-?turbo/, video()],
      ['CogVideoX 3', /cog-?video-?x-?3/, video()],
      ['CogVideoX 2 / Flash', /cog-?video-?x-?(?:2|flash)/, first],
      ['Runway Gen 4.5', /gen-?4-5/, first],
      ['Vidu Q1 Text', /vidu-?q1-?text/, { ...first, firstFrame: false }]
    ],
    audio: [
      ['OpenAI Speech', /(?:gpt-?4o-mini-tts|tts-1(?:-hd)?)/, speech],
      ['CosyVoice', /cosy-?voice-?v?(?:2|3(?:-5)?)(?:-flash|-plus)?/, speech],
      ['Gemini TTS', /gemini-?(?:2-5|3-1|3-8)-(?:flash(?:-lite)?|pro)-(?:preview-)?tts/, speech],
      ['ElevenLabs Speech', /eleven-?(?:v3|v4(?:-turbo)?|multilingual-v2|flash-v2-5)/, speech],
      ['ElevenLabs Sound Effects', /eleven-?(?:text-to-sound|sound-effects)-v(?:2|3)/, speech],
      ['ElevenLabs Music', /music-v2(?:-5)?/, speech],
      ['MiniMax Speech', /(?:mini-?max-?)?speech-?2-8-(?:hd|turbo)/, speech],
      ['MiniMax Music', /(?:mini-?max-?)?music-?(?:2-6|3-0)/, speech],
      ['Fun Music', /fun-?music-?v1/, speech],
      ['Mureka Music', /mureka-?music-?v9(?:-5)?/, speech],
      ['Kling Text to Audio', /kling-?text-?to-?audio/, speech],
      ['CosyVoice 2 0.5B', /cosy-?voice-?2-0-5b/, speech],
      ['CosyVoice 300M SFT', /cosy-?voice-?300m-?sft/, speech],
      ['GLM TTS', /glm-?tts/, speech],
      ['Seed TTS', /seed-?tts-?(?:1-1|2-0)/, speech],
      ['Doubao Music', /doubao-?music-?(?:song|bgm)/, speech],
      ['GPT SoVITS', /gpt-?sovits/, speech],
      ['Qwen TTS', /qwen-?3-?tts-?flash/, speech],
      ['Seed Audio 1.0', /seed-?audio-?1-0/, { generate: true, audios: 3 }],
      ['Qwen Audio 3.1 TTS Next', /qwen-?audio-?3-1-?tts-?next/, { generate: true, audios: 3 }]
    ]
  };
  const families = /(?:^|-)(?:gpt-?image|chatgpt-image|nano-?banana|gemini|qwen|seedream|seedance|wan(?=-?\d)|flux|grok-?imagine|ideogram|recraft|mini-?max|cog-?video|kling|cosy-?voice|seed-?audio|eleven|moss-?image|z-?image|vidu|即梦|千问|万相|可灵)/g;
  // Separators, case, dated snapshots and common relay decorations are
  // interchangeable. Never strip an arbitrary version or a feature suffix.
  const canonical = value => String(value || '').slice(0, 512).normalize('NFKC').toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-').replace(/^-|-$/g, '')
    .replace(/(?:-(?:preview|latest-preview|official|官方|官转|直连|中转|国内|国际|国内版|国际版|(?:1|2|4|8)k|20\d\d-\d\d-\d\d|(?:20)?\d{6}))+$/, '');
  for (const rows of Object.values(rules)) {
    for (const row of rows) row[1] = new RegExp('(?:^|-)(?:' + row[1].source + ')$');
  }

  function identify(kind, value) {
    const key = canonical(value)
      .replace(/(?:^|-)(qwen|flux|gemini|mini-?max|seedream|seedance|ideogram|kling)-(?=\1(?:-|$))/g, '-')
      .replace(/(?:^|-)(?:可灵-?(?=kling)|即梦-?(?=seedream|seedance)|千问-?(?=qwen)|万相-?(?=wan))/g, '-');
    if (!key) return;
    const names = key.match(families) || [];
    // "Gemini Nano Banana" is a single product name.
    if (names.length > 1 && !(names.length === 2 && /gemini-nano-?banana/.test(key))) return null;
    const matches = rules[kind].filter(([, pattern]) => pattern.test(key));
    if (matches.length !== 1) return names.length ? null : undefined;
    const [profile, , options] = matches[0];
    return { profile, ...options };
  }

  // Generic service labels are only meaningful in their own protocol.
  // They indicate support for a text prompt on the configured route.
  const routes = new Map([
    ['tencent-tts:texttovoice', 'Tencent TextToVoice'],
    ['tencent-vod-music:minimaxmusic', 'Tencent VOD · MiniMax Music'],
    ['tencent-vod-music:kling', 'Tencent VOD · Kling'],
    ['tencent-vod-sfx:kling', 'Tencent VOD · Kling'],
    ['iflytek-tts:online-tts', 'iFLYTEK Online TTS'],
    ['iflytek-long-tts:long-text-tts', 'iFLYTEK Long Text TTS'],
    ['kokoro-speech:kokoro', 'Kokoro Speech'],
    ['bailian-music:fun-music', 'Fun Music']
  ]);
  // Display names may omit a task suffix. Accept that abbreviation only
  // when a specific model ID has already identified the operation.
  const shortLabels = new Map([
    ['GPT Image', /^gpt-?image$/],
    ['Wan 2.7 T2V', /^wan-?2-7$/],
    ['Wan 3.0 Video', /^wan-?3-0(?:-prime)?$/],
    ['Vidu Q1 Text', /^vidu-?q1$/]
  ]);

  // Only confirmed shutdowns on the actual first-party host. A third-party
  // gateway or a private deployment may continue to serve the same ID.
  function canvasRetiredOn(kind, model, baseUrl) {
    if (kind !== 'image' || !baseUrl) return;
    const endpoint = String(baseUrl).trim();
    if (/^https?:\/\/api\.openai\.com(?::\d+)?(?:\/|$)/i.test(endpoint)) {
      const key = canonical(model);
      if (/^gpt-?image-?1$/.test(key)) return '2026-10-23';
      if (/^(?:gpt-?image-?1-(?:mini|5)|chatgpt-image-latest)$/.test(key)) return '2026-12-01';
    }
    if (/^https?:\/\/generativelanguage\.googleapis\.com(?::\d+)?(?:\/|$)/i.test(endpoint)
        && /^(?:models\/)?gemini-(?:3-pro|3\.1-flash)-image-preview$/i.test(String(model).trim())) return '2026-06-25';
  }

  function matchCanvasCapabilities(kind, model, name, protocol, baseUrl) {
    if (!Object.hasOwn(rules, kind) || !String(model || '').trim() || canonical(model) === 'auto') return;
    if (canvasRetiredOn(kind, model, baseUrl)) return;
    // A workflow, not its checkpoint name, owns the input slots.
    if (protocol === 'comfyui' || protocol === 'comfyui-audio' || protocol === 'comfyui-video') return;
    const route = kind === 'audio' && routes.get(protocol + ':' + canonical(model));
    if (route) return { profile: route, ...speech };
    if (kind === 'image' && protocol === 'a1111') return { profile: 'A1111 · img2img', ...image(1, true, true) };
    if (kind === 'image' && protocol === 'stability' && canonical(model) === 'core') {
      return { profile: 'Stable Image Core', ...image(0) };
    }
    const byId = identify(kind, model);
    const alias = shortLabels.get(byId?.profile)?.test(canonical(name))
      ? undefined : identify(kind, name);
    if (byId === null || byId && (alias === null || alias && byId.profile !== alias.profile)) return;
    const result = byId || alias || undefined;
    if (!result) return;
    if (kind === 'image' && ['GPT Image', 'Seedream 4 / 5 Lite', 'Seedream 5 Pro / Flash / 5.5',
        'Qwen Image 2.1', 'MOSS Image'].includes(result.profile)) result.negative = false;
    if (kind === 'image' && protocol === 'fal' && result.profile === 'FLUX.2 Pro / Max / Flex'
      && /(?:^|-)flux-?2-?pro$/.test(canonical(model))) return { ...result, images: 9 };
    // The supported mask encoding depends on the actual API, not a relay alias.
    if (kind === 'image' && result.mask && !((protocol === 'openai-images' && result.profile === 'GPT Image')
      || (protocol === 'ideogram' && result.profile.startsWith('Ideogram ')))) {
      return { ...result, mask: false, outpaint: false };
    }
    return result;
  }

  const maxValues = {
    image: { images: 16 }, audio: { audios: 10 },
    video: { images: 30, videos: 10, audios: 10, duration: 3600, frameDuration: 3600, multiVideoDuration: 3600 }
  };
  const flags = { image: ['mask', 'outpaint'], video: ['firstFrame', 'lastFrame'], audio: [] };
  function normalizeCanvasCapabilities(kind, value) {
    if (!Object.hasOwn(rules, kind) || !value || typeof value !== 'object' || Array.isArray(value)) return;
    if (value.mode === 'auto') return { mode: 'auto' };
    if (value.mode !== 'manual') return;
    const out = { mode: 'manual', generate: value.generate !== false };
    if (kind === 'image' && value.layout === true) out.layout = true;
    if (kind === 'image' && value.negative === false) out.negative = false;
    if (kind === 'video' && value.tailFrame === true) out.tailFrame = true;
    for (const key of flags[kind]) out[key] = value[key] === true;
    for (const [key, upper] of Object.entries(maxValues[kind])) {
      const n = value[key];
      if (Number.isInteger(n) && n > 0) out[key] = Math.min(upper, n);
      else if (!/duration$/i.test(key)) out[key] = 0;
    }
    if (kind === 'image' && !out.images) out.outpaint = out.mask = false;
    return out;
  }

  function canvasVideoTransport(protocol, profile) {
    return protocol === 'seedance-ark' && profile?.startsWith('Seedance ')
      || protocol === 'dashscope-wan3' && profile === 'Wan 3.0 Video'
      || ['minimax-video','minimax-video-fast'].includes(protocol) && profile === 'MiniMax H3';
  }

  // Existing manual edits are independent of the protocol parameter locks.
  function matchCanvasBatch(kind, draft) {
    const updates = [];
    let skipped = 0, unmatched = 0;
    for (const model of new Set(draft.models)) {
      if (typeof model !== 'string' || !model.trim() || canonical(model) === 'auto') continue;
      const entry = Object.hasOwn(draft.modelOptions || {}, model) ? draft.modelOptions[model] : {};
      if (entry?.canvasCapabilities?.mode === 'manual') { skipped++; continue; }
      const match = matchCanvasCapabilities(kind, model, draft.names?.[model], kind === 'image' ? draft.adapter : draft.protocol, draft.baseUrl);
      if (!match) { unmatched++; continue; }
      updates.push([model, { ...entry, canvasCapabilities: { mode: 'auto' } }]);
    }
    return { updates: Object.fromEntries(updates), count: updates.length, skipped, unmatched };
  }
  return { matchCanvasCapabilities, normalizeCanvasCapabilities, matchCanvasBatch, canvasVideoTransport, canvasRetiredOn, canvasMaxValues: maxValues };
}
export const { matchCanvasCapabilities, normalizeCanvasCapabilities, matchCanvasBatch, canvasVideoTransport, canvasRetiredOn, canvasMaxValues } = createCanvasContract();
