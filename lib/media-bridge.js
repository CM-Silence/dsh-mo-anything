// Owner-facing host integration for media editors. This is deliberately separate
// from the agent tools, which remain pinned to the user's chat selection.
import { adapterSupportsKind, operationFieldsFor, resolveAdapter, selectedProtocolOf, sizeSpecFor } from './adapters.js';
import { forCanvas, validateCanvasRequest } from './canvas-bridge.js';
import { modelImageState } from './config-store.js';
import { canEditModel, comfyReferencePlan, MAX_REFS } from './status.js';
import { resolvePromptProfile, settingsPayload } from './prompt-profiles.js';
import { presetTemplate, selectedPromptPreset } from './prompt-presets.js';

const kinds = ['image', 'audio', 'video'];
const textInput = { max: 1 };
function failure(code) {
  throw Object.assign(new Error(code), { code, status: 400 });
}

function safeOptions(options) {
  return Object.fromEntries(Object.entries(options || {}).map(([key, field]) => {
    const { type, choices, options, min, max, step, maxLength, label, labelZh, labels, integer, description } = field;
    return [key, { type, choices: choices || options, min, max, step, maxLength, label, labelZh, labels, integer, description }];
  }));
}

function imageInfo(provider, model, defaults, takesUrl) {
  const entry = provider.modelOptions?.[model];
  const adapter = resolveAdapter(provider, model);
  const canEdit = canEditModel(provider, model, adapter) && entry?.fields?.image !== null
    && entry?.fields?.image !== false;
  const state = modelImageState(provider, model, { ...defaults, auto: true, quality: 'auto' }, canEdit);
  const payload = settingsPayload(state);
  const inputs = { text: textInput };
  if (canEdit) {
    const plan = adapter.id === 'comfyui' && comfyReferencePlan(entry);
    const field = operationFieldsFor(adapter, provider, model, 'edit').image;
    inputs.image = {
      max: plan?.count || Math.min(MAX_REFS, adapter.operations?.edit?.maxImages || MAX_REFS),
      local: !takesUrl(adapter, field),
      ...(plan && { exact: plan.count, slots: plan.slots.map(({ purpose }) => purpose) })
    };
  }
  const options = Object.fromEntries((payload.params || []).map((field) => [field.name, field]));
  const size = sizeSpecFor(provider, model, adapter);
  const fields = operationFieldsFor(adapter, provider, model, 'generate');
  const hasSize = size.mode !== 'none' && size.style !== 'none';
  const aspectPicker = hasSize && size.control === 'aspect' && size.aspects.length > 0;
  // Match Anything's picker. Named presets are a closed set unless the
  // resolved policy explicitly exposes a custom option. Ratio/tier pickers
  // have their own fields and must not also accept arbitrary dimensions.
  const customSize = hasSize && !aspectPicker && (size.control === 'preset'
    ? size.custom === true : ['wh', 'prompt'].includes(size.control));
  return forCanvas({
    inputs, canGenerate: adapterSupportsKind(adapter, 'generate'),
    options: safeOptions(options), sizes: hasSize && !aspectPicker ? state.sizeOptions : undefined,
    quality: payload.qualityOptions, customSize,
    aspects: aspectPicker ? size.aspects : undefined,
    tiers: aspectPicker ? size.tiers.map(tier => tier.value) : undefined,
    negative: Boolean(fields.negative) || adapter.id === 'a1111' || !!entry?.mapping?.negative,
    guide: resolvePromptProfile(model, adapter).rules?.join('\n') || ''
  }, provider, model, 'image', adapter, { negative: fields.negative });
}

function mediaInfo(media, provider, model, defaults, kind) {
  const { current: { payload }, resolved } = media.describe({
    provider, model, promptDefaults: defaults, promptSelection: {}, canvas: true
  });
  const { imageModes, imageRequiresUrl, imageRequiresUrlModes, audioReference, videoReference } = payload;
  const inputs = { text: textInput };
  if (imageModes && Object.keys(imageModes).length) {
    inputs.image = { max: Math.max(...Object.values(imageModes)), local: !imageRequiresUrl, modes: imageModes,
      ...(imageRequiresUrlModes && { urlOnlyModes: imageRequiresUrlModes }) };
  }
  if (audioReference) inputs.audio = { max: audioReference.maxCount, local: false };
  if (videoReference) inputs.video = {
    ...videoReference, max: videoReference.maxCount, local: !!videoReference.supportsLocal
  };
  // The editor is directly controlled by the owner. Expose picker choices as
  // well as fields delegated to the agent, excluding explicitly hidden rows.
  const hidden = new Set(provider.modelOptions?.[model]?.hiddenParams);
  const options = Object.fromEntries(Object.entries(resolved.optionSpec).filter(([key]) =>
    !hidden.has(key) && (key !== resolved.speechDelivery?.option || resolved.speechDelivery.mode !== 'none')));
  for (const [key, binding] of Object.entries(resolved.inputBindings)) options[key] = binding.spec;
  return forCanvas({
    inputs, canGenerate: true, audioType: payload.audioType, name: payload.modelName || model,
    options: safeOptions(options), guide: payload.promptGuide
  }, provider, model, kind, null, resolved);
}

function modelInfo(media, kind, provider, model, defaults, takesUrl) {
  const base = { kind, providerId: provider.id, providerName: provider.name || provider.id, model,
    name: provider.names?.[model] || model };
  try {
    if (kind === 'image' && !selectedProtocolOf(provider)) throw new Error('No protocol');
    const info = kind === 'image' ? imageInfo(provider, model, defaults, takesUrl)
      : mediaInfo(media, provider, model, defaults, kind);
    const selection = kind === 'image' ? defaults : provider.modelOptions?.[model] || {};
    return { ...base, ...info, presetId: selectedPromptPreset(defaults, selection, kind)?.id || '' };
  } catch {
    // One incomplete provider must not break the rest of the catalog.
    return { ...base, unavailable: true, inputs: {}, canGenerate: false, options: {} };
  }
}

function inputArgs(request, description, defaults) {
  const { kind, presetId, prompt, options, size, quality, imageMode, aspect, tier } = request;
  const preset = selectedPromptPreset(defaults, { promptPresetId: presetId }, kind);
  if (presetId && !preset) failure('presetMissing');
  if ((!preset || presetTemplate(preset)) && (typeof prompt !== 'string' || !prompt.trim())) failure('emptyPrompt');
  const args = { prompt, output_count: 1, output_index: 1 };
  for (const type of kinds) {
    const values = request[type + 's'];
    if (values === undefined) continue;
    if (!Array.isArray(values) || !values.length || values.some(v => typeof v !== 'string' || !v.trim())) failure('badReference');
    const input = description.inputs[type];
    if (!input) failure('unsupported');
    const count = values.length + (type === 'image' && input.exact && request.region ? 1 : 0);
    if (count > input.max || (input.exact && count !== input.exact)) failure('badCount');
    if (!input.local && type !== 'video' && values.some(v => !/^https?:\/\//i.test(v))) failure('urlOnly');
    args[type + 's'] = values;
  }
  if (!description.canGenerate && !args.images && !args.audios && !args.videos) failure('referenceRequired');
  if (imageMode) {
    if (!args.images || !Object.hasOwn(description.inputs.image.modes || {}, imageMode)) failure('badMode');
    args.image_mode = imageMode;
  }
  if (options !== undefined) {
    if (!options || Array.isArray(options) || typeof options !== 'object') failure('badOption');
    const checked = [];
    for (const [key, value] of Object.entries(options)) {
      if (!Object.hasOwn(description.options, key) || ['__proto__', 'prototype', 'constructor'].includes(key)
          || !['string', 'number', 'boolean'].includes(typeof value)) failure('badOption');
      const spec = description.options[key];
      const type = String(spec.type).toLowerCase();
      if (Array.isArray(spec.choices) && !spec.choices.includes(value)) failure('badOption');
      if (['number','int','float'].includes(type) && (!Number.isFinite(value) || value < spec.min || value > spec.max
          || ((type === 'int' || spec.integer) && !Number.isInteger(value)))) failure('badOption');
      if (['bool','boolean'].includes(type) && typeof value !== 'boolean') failure('badOption');
      if (['text','enum','string'].includes(type) && (typeof value !== 'string' || value.length > spec.maxLength)) failure('badOption');
      if (['json','array','object'].includes(type)) {
        let parsed;
        try { parsed = JSON.parse(value); } catch { failure('badOption'); }
        if (type === 'array' && !Array.isArray(parsed)) failure('badOption');
        if (type === 'object' && (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))) failure('badOption');
        checked.push([key, kind === 'image' ? value : parsed]);
      } else checked.push([key, value]);
    }
    args[kind === 'image' ? 'params' : 'options'] = Object.fromEntries(checked);
  }
  if (aspect && !description.aspects?.includes(aspect) || tier && !description.tiers?.includes(tier)) failure('badOption');
  if (size) {
    if (aspect || tier || !description.sizes?.includes(size) &&
        !(description.customSize && /^[1-9]\d{0,3}[x:][1-9]\d{0,3}$/.test(size))) failure('badOption');
    args.size = size;
  }
  if (quality) {
    if (!description.quality?.includes(quality)) failure('badOption');
    args.quality = quality;
  }
  if (request.negative) {
    if (preset || !description.negative || typeof request.negative !== 'string') failure('badOption');
    args.negative_prompt = request.negative;
  }
  validateCanvasRequest(request, description, args);
  if (args.images && description.inputs.image.urlOnlyModes?.includes(args.image_mode)
      && args.images.some(value => !/^https?:\/\//i.test(value))) failure('urlOnly');
  return args;
}

export function createMediaBridge({ readImages, media, runImage, takesUrl }) {
  async function lookup({ kind, providerId, model }) {
    if (!kinds.includes(kind) || !model || model === 'auto') failure('modelMissing');
    const image = await readImages();
    const section = kind === 'image' ? image : (await media.catalog())[kind];
    const provider = section.providers.find(p => p.id === providerId && p.models.includes(model));
    if (!provider) failure('modelMissing');
    const info = modelInfo(media, kind, provider, model, image.defaults, takesUrl);
    if (info.unavailable) failure('modelMissing');
    return { info, image };
  }
  return {
    contract: 1,
    canvasContract: 1,
    async catalog() {
      const [image, other] = await Promise.all([readImages(), media.catalog()]);
      const sections = { image, ...other };
      const models = kinds.flatMap(kind => sections[kind].providers.flatMap(provider =>
        provider.models.filter(model => model !== 'auto').map(model => {
          const { guide, ...info } = modelInfo(media, kind, provider, model, image.defaults, takesUrl);
          return info;
        })));
      return structuredClone({ models, presets: image.defaults.promptPresets,
        active: Object.fromEntries(kinds.map(kind => [kind, sections[kind].active])) });
    },
    async promptContext(request) {
      const { info, image } = await lookup(request);
      const preset = selectedPromptPreset(image.defaults, { promptPresetId: request.presetId }, request.kind);
      if (request.presetId && !preset) failure('presetMissing');
      if (preset && !presetTemplate(preset)) failure('fixedPreset');
      return { guide: info.guide, template: presetTemplate(preset), audioType: info.audioType };
    },
    async generate(request, { cwd, signal, callId }) {
      const { kind, providerId, model, presetId } = request;
      const { info, image } = await lookup(request);
      const args = inputArgs(request, info, image.defaults);
      const exec = { signal, callId };
      const promptSelection = { promptPresetId: presetId || '' };
      signal?.throwIfAborted();
      if (kind !== 'image') {
        if (kind === 'video' && info.capabilities) {
          exec.canvasVideo = {
            audios: info.inputs.audio?.max || 0,
            tail: !!info.inputs.image?.modes?.last_frame
          };
        }
        return media.generate(kind, providerId, model, args, exec, { cwd, defaults: image.defaults, promptSelection });
      }
      const defaults = { ...image.defaults, ...promptSelection,
        ...(args.size && { auto: true }), ...(args.quality && { quality: 'auto' }),
        ...(request.aspect && { auto: false, aspect: request.aspect }),
        ...(request.tier && { auto: false, tier: request.tier }) };
      if (info.capabilities) exec.canvasImages = info.inputs.image?.max;
      if (request.region) exec.canvasRegion = { ...request.region };
      return runImage({ ...image, active: { providerId, model }, defaults }, args, exec, cwd);
    }
  };
}
