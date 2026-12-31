import { canvasVideoTransport, matchCanvasCapabilities, normalizeCanvasCapabilities } from './canvas-capabilities.js';
import { imageMaskInput, MAX_REFS, supportsCameraEdit } from './status.js';

const videoProfiles = new WeakMap();
// Resolve the schema only. Requests always keep the owner's actual deployment
// ID. The regular chat tool never asks for a canvas schema.
export function canvasVideoSchema(provider, model, preset) {
  if (preset.kind !== 'video' || !provider.modelOptions?.[model]?.canvasCapabilities) return model;
  const hit = matchCanvasCapabilities('video', model, provider.names?.[model], provider.protocol);
  if (!hit) return model;
  let profiles = videoProfiles.get(preset);
  if (!profiles) {
    profiles = new Map();
    for (const id of preset.models || []) {
      const profile = matchCanvasCapabilities('video', id, '', provider.protocol)?.profile;
      if (profile) profiles.set(profile, profiles.has(profile) ? null : id);
    }
    videoProfiles.set(preset, profiles);
  }
  // Flash uses the same Ark payload as 2.5 with lower counts.
  if (provider.protocol === 'seedance-ark' && hit.profile === 'Seedance 2.5 Flash')
    return profiles.get('Seedance 2.5') || model;
  return profiles.get(hit.profile) || model;
}

// These two APIs use arrays of objects inside their own envelopes. Do not
// substitute an owner's explicit reference field or enable it for chat.
export function canvasSceneLimit(provider, model, generatorId) {
  const entry = provider.modelOptions?.[model];
  if (entry?.referenceEnabled?.audio === false || entry?.referenceFields?.audio) return 0;
  const settings = normalizeCanvasCapabilities('audio', entry?.canvasCapabilities);
  if (!settings) return 0;
  const match = matchCanvasCapabilities('audio', model, provider.names?.[model], provider.protocol);
  if (!(generatorId === 'bailian-scene-audio' && match?.profile === 'Qwen Audio 3.1 TTS Next'
     || generatorId === 'doubao-scene-audio' && match?.profile === 'Seed Audio 1.0')) return 0;
  return settings.mode === 'manual' ? Math.min(settings.audios, match.audios) : match.audios;
}

// The model describes what the owner wants. The bridge can only narrow
// the resolved transport, including URL requirements and exact workflow slots.
function restrict(input, limit) {
  if (!input || !limit || input.exact > limit) return;
  const max = Math.min(input.max, limit);
  return { ...input, max, ...(input.maxCount && { maxCount: max }) };
}

function videoImages(input, config, native) {
  if (!input?.modes) return;
  const modes = {};
  if (config.firstFrame && input.modes.first_frame === 1) modes.first_frame = 1;
  if (config.tailFrame && (input.modes.last_frame === 1 || (native?.tailFrame && input.modes.first_frame === 1))) modes.last_frame = 1;
  if (config.lastFrame && input.modes.first_last_frames === 2) modes.first_last_frames = 2;
  if (config.images && input.modes.reference) modes.reference = Math.min(config.images, input.modes.reference);
  if (Object.keys(modes).length) return { ...input, modes, max: Math.max(...Object.values(modes)) };
}

// Keep these bounds aligned with the concrete request builders. An
// oversized request should be rejected before a provider drops references.
function imageLimit(adapter, model) {
  if (adapter.maxEditImages) return adapter.maxEditImages;
  if (['a1111', 'recraft'].includes(adapter.id)) return 1;
  if (adapter.id === 'modelscope') return 10;
  if (adapter.id === 'bfl') return /^flux-3/i.test(model) ? 10 : /kontext|ultra/i.test(model) ? 4 : 8;
  if (adapter.id === 'dashscope-qwen-image') return /^qwen-image-2[.-]1(?:-|$)/i.test(model) ? 10 : 3;
  return 16;
}

function limitsFor(provider, config, resolved, model) {
  const defaults = resolved.options || {};
  const spec = resolved.optionSpec || {};
  const limits = {};
  const set = (key, value) => {
    if (value) limits[key] = Math.min(limits[key] ?? Infinity, value);
  };
  for (const key of ['duration', 'frameDuration', 'multiVideoDuration']) set(key, config[key]);
  if (provider.protocol === 'google-video') {
    set('frameDuration', 10);
    set('multiVideoDuration', 10);
  }
  if (provider.protocol === 'dashscope-wan3') limits.videoBudget = 30;
  if (provider.protocol === 'kling' && ['Kling 2.6', 'Kling 2.5 Turbo'].includes(
    matchCanvasCapabilities('video', model, provider.names?.[model], provider.protocol)?.profile)) {
    limits.frameResolution = '1080p';
  }
  // Only share public, finite picker values needed by preflight, never
  // the provider's options object or arbitrary user-defined parameter values.
  const duration = defaults.duration ?? spec.duration?.default;
  const resolution = defaults.resolution ?? spec.resolution?.default;
  if (Number.isFinite(duration)) limits.defaultDuration = duration;
  if (limits.frameResolution && typeof resolution === 'string' && /^\d{3,4}p$/i.test(resolution))
    limits.defaultResolution = resolution;
  return limits;
}

// Both editors send local pixels. Direct tool calls with a caller-supplied
// mask still require an explicit mask field and can use URL-only transports.
function regionEditorOptions(provider, model, adapter) {
  const entry = provider.modelOptions?.[model];
  const saved = normalizeCanvasCapabilities('image', entry?.canvasCapabilities);
  const input = imageMaskInput(provider, model, adapter, true);
  if (!input) return;
  // With no override, allow an explicit mask field or a known native
  // model/transport pair. Unknown models never inherit a guessed mask.
  if (!saved && entry?.mask?.enabled) return { modes: ['inpaint', 'outpaint'], format: input.format };
  const config = saved?.mode === 'manual' ? saved
    : matchCanvasCapabilities('image', model, provider.names?.[model], adapter.id, provider.baseUrl);
  if (!config?.images || (adapter.id === 'comfyui' && config.images < 2)) return;
  const modes = [];
  if (config.mask) modes.push('inpaint');
  if (config.outpaint) modes.push('outpaint');
  if (modes.length) return { modes, format: input.format };
}

// These chat editors use ordinary image edits. The canvas layout feature
// is a separate MOSS text-to-image contract.
export function imageEditorOptions(provider, model, adapter) {
  const region = regionEditorOptions(provider, model, adapter);
  const saved = normalizeCanvasCapabilities('image', provider.modelOptions?.[model]?.canvasCapabilities);
  const limits = saved?.mode === 'auto'
    ? matchCanvasCapabilities('image', model, provider.names?.[model], adapter.id, provider.baseUrl) : saved;
  if (limits?.images === 0 || !supportsCameraEdit(provider, model, adapter)) return region;
  const modes = [...(region?.modes || []), 'camera'];
  const known = limits || matchCanvasCapabilities('image', model, provider.names?.[model], adapter.id, provider.baseUrl);
  const ceiling = adapter.operations?.edit?.maxImages;
  const maxRefs = adapter.id === 'comfyui' ? 1
    : Math.min(MAX_REFS, imageLimit(adapter, model), ceiling ?? MAX_REFS, known?.images ?? MAX_REFS);
  if (maxRefs < 1) return { ...region, modes };
  return { ...region, modes: [...modes, 'layout'], maxRefs };
}

export function forCanvas(info, provider, model, kind, adapter, resolved) {
  const saved = normalizeCanvasCapabilities(kind, provider.modelOptions?.[model]?.canvasCapabilities);
  if (!saved) return info; // Legacy installs keep the exact contract 1 shape.
  const auto = saved.mode === 'auto';
  const config = auto ? matchCanvasCapabilities(kind, model, provider.names?.[model], adapter?.id || provider.protocol, provider.baseUrl) : saved;
  if (!config) return { ...info, inputs: {}, unavailable: true, canGenerate: false };
  const inputs = { text: info.inputs.text };
  const canGenerate = !!(info.canGenerate && config.generate);
  const capabilities = { version: 1, ...(auto && { profile: config.profile }) };
  const features = canGenerate ? ['generate'] : [];
  if (kind === 'image') {
    if (config.layout && canGenerate && (info.sizes?.length || info.customSize)) features.push('layout');
    if (config.negative === false) info = { ...info, negative: false };
    // Some adapters express an exclusion as prose in the main prompt.
    // Report only the delivery mode, never the owner's template or prefix.
    if (info.negative && (resolved?.negative?.inPrompt === true || typeof resolved?.negative?.appendToPrompt === 'string'))
      capabilities.negativeMode = 'prompt';
    const refs = restrict(info.inputs.image, Math.min(config.images, imageLimit(adapter, model)));
    if (refs) {
      inputs.image = refs;
      features.push('edit');
      if (refs.max > 1) features.push('multi_image');
      const editor = refs.local && regionEditorOptions(provider, model, adapter);
      if (editor) {
        capabilities.maskFormat = editor.format;
        features.push(...editor.modes);
      }
    }
  } else if (kind === 'video') {
    const match = auto ? config : matchCanvasCapabilities(kind, model, provider.names?.[model], provider.protocol);
    const native = canvasVideoTransport(provider.protocol, match?.profile) ? match : undefined;
    const refs = videoImages(info.inputs.image, resolved?.imageRoles?.last_frame === false ? { ...config, tailFrame: false } : config, native);
    const videos = restrict(info.inputs.video, config.videos);
    if (refs) {
      inputs.image = refs;
      features.push(...Object.keys(refs.modes));
    }
    if (videos && (!videos.requiredImages || videos.imageModes?.some(mode => refs?.modes[mode] >= videos.requiredImages))) {
      inputs.video = videos;
      features.push('video');
    }
    capabilities.limits = limitsFor(provider, config, resolved, model);
    if (native?.maxReferences) capabilities.limits.maxReferences = native.maxReferences;
    if (provider.protocol === 'custom-video' && info.inputs.audio && config.audios) {
      inputs.audio = restrict(info.inputs.audio, config.audios);
      features.push('audio');
    } else if (native?.audios && config.audios && provider.modelOptions?.[model]?.referenceEnabled?.audio !== false
        && (!native.audioNeedsVisual || refs?.modes.reference || inputs.video)) {
      inputs.audio = { max: Math.min(config.audios, native.audios), local: false };
      if (native.audioNeedsVisual) capabilities.limits.audioNeedsVisual = true;
      features.push('audio');
    }
  } else if (kind === 'audio') {
    const audio = restrict(info.inputs.audio, config.audios);
    if (audio) { inputs.audio = audio; features.push('audio'); }
  }
  capabilities.features = features;
  return { ...info, canGenerate, inputs, capabilities, ...(!features.length && { unavailable: true }) };
}

const fail = code => { throw Object.assign(new Error(code), { code, status: 400 }); };
export function validateCanvasRequest(request, info, args) {
  const { capabilities, inputs } = info;
  if (request.region !== undefined) {
    const region = request.region;
    if (request.kind !== 'image' || !['inpaint', 'outpaint'].includes(region?.mode)
        || !capabilities?.features.includes(region.mode) || capabilities.maskFormat !== region.format)
      fail('canvasModeChanged');
    if (args.images?.length !== 1 || !region.mask || typeof region.mask !== 'string') fail('badReference');
  }
  if (!capabilities || request.kind !== 'video') return;
  const count = args.images?.length || 0;
  const videos = args.videos?.length || 0;
  const audios = args.audios?.length || 0;
  const limits = capabilities.limits;
  if (audios && limits.audioNeedsVisual && !count && !videos) fail('canvasAudioVisual');
  if (count + videos + audios > limits.maxReferences) fail('badCount');
  const modes = inputs.image?.modes;
  if (count) {
    const mode = args.image_mode || ((audios || videos && inputs.video.imageModes?.includes('reference')) && modes.reference
      ? 'reference' : count === 1 && modes.first_frame ? 'first_frame' : modes.reference ? 'reference'
        : count === 1 && modes.last_frame ? 'last_frame' : 'first_last_frames');
    if (!Object.hasOwn(modes, mode) || videos && !inputs.video.imageModes?.includes(mode) || audios && mode !== 'reference') fail('badMode');
    if (count > modes[mode] || mode !== 'reference' && count !== modes[mode]) fail('badCount');
    args.image_mode = mode;
  }
  if (videos && inputs.video.requiredImages && count !== inputs.video.requiredImages) fail('badCount');
  const duration = args.options?.duration ?? limits.defaultDuration;
  if (duration > limits.duration || videos && duration + videos > limits.videoBudget) fail('canvasDuration');
  if (args.image_mode === 'first_last_frames') {
    if (duration > limits.frameDuration) fail('canvasFrameDuration');
    if (limits.frameResolution && (args.options?.resolution ?? limits.defaultResolution) !== limits.frameResolution)
      fail('canvasFrameResolution');
  }
  if (videos > 1 && duration > limits.multiVideoDuration) fail('canvasVideoDuration');
}
