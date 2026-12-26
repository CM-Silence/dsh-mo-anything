import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { normalizeCanvasCapabilities } from './canvas-capabilities.js';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { normalizeAuthSpec } from './adapter-kit.js';
import { MEDIA_PRESETS, mediaAudioType, mediaModelIdOf, mediaOptionSpec, mappedMediaOptionSpec, normalizeMediaOutput, normalizeMediaRequest, normalizeVideoImageJson, parseMediaWorkflow, validMediaOption, validMediaPath,
  videoAudioCapability, videoImageInput, videoImageModes, VIDEO_IMAGE_INPUTS, VIDEO_IMAGE_MODES } from './media-providers.js';

import { indexMediaInputFields, mediaInputBindings } from './media-input-fields.js';
import { mediaSpeechDelivery, mediaVoiceIds } from './media-model-contract.js';
import { speechDeliveryForSettings } from './media-prompt-profiles.js';
import { normalizeVideoReferenceJson, videoReferenceCapability, VIDEO_REFERENCE_INPUTS } from './video-references.js';
import { MEDIA_REFERENCE_TYPES, normalizeFrameInput, normalizeReferenceFields } from './media-reference-fields.js';

const MEDIA_BOX_LOCKS = ['input', 'output', 'common', 'model', 'size', 'quality', 'speech-delivery', 'request', 'frames', ...MEDIA_REFERENCE_TYPES];

export const MEDIA_KINDS = Object.freeze(['audio', 'video']);
const KEY_REF = /^MO_ANYTHING_[A-F0-9]{32}$/;
const PROVIDER_ID = /^[a-z\d][a-z\d_.-]{0,63}$/i;
const compiledBindings = new WeakMap();

function emptySelection() {
  return { providers: [], active: { providerId: '', model: '' }, outputLimit: true };
}

function emptyConfig() {
  return { version: 1, audio: emptySelection(), video: emptySelection() };
}

function badConfig(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function text(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function record(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

function filterOptions(options, spec, allowAuto = false) {
  return Object.fromEntries(Object.entries(options || {}).filter(([key, option]) =>
    Object.hasOwn(spec, key) && (allowAuto && option === null || validMediaOption(option, spec[key]))));
}

export function mediaOptions(value, spec = {}, allowAuto = false) {
  if (value === undefined) return {};
  if (!record(value)) throw badConfig('Options must be an object.');
  const entries = Object.entries(value).map(([key, option]) => {
    const field = Object.hasOwn(spec, key) && spec[key];
    if (!field) throw badConfig('Unsupported option: ' + key.slice(0, 64));
    if (!(allowAuto && option === null) && !validMediaOption(option, field)) throw badConfig('Invalid value for ' + key);
    return [key, option];
  });
  return Object.fromEntries(entries);
}

function baseUrlOf(value) {
  let url;
  try { url = new URL(text(value, 2048)); } catch { /* reported below */ }
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw badConfig('API base URL must use HTTP or HTTPS, with no credentials, query, or fragment.');
  }
  return url.href.replace(/\/+$/, '');
}

function mediaConnection(kind, raw) {
  const protocol = text(raw.protocol ?? raw.presetId, 64);
  const adapter = Object.hasOwn(MEDIA_PRESETS, protocol) && MEDIA_PRESETS[protocol];
  if (!adapter || adapter.kind !== kind) throw badConfig('Choose a supported ' + kind + ' protocol.');
  const sourceId = text(raw.presetId, 64);
  if (sourceId && sourceId !== protocol) throw badConfig('The provider preset must match its protocol.');
  const presetId = adapter.source === 'custom' ? '' : sourceId;
  const baseUrl = baseUrlOf(raw.baseUrl || (presetId && adapter.baseUrl));
  const auth = normalizeAuthSpec(raw.auth);
  if (raw.auth?.mode && !auth) throw badConfig('Invalid API authentication settings.');
  const modelsPath = !presetId && adapter.setup !== 'workflow' ? text(raw.modelsPath, 2049) : '';
  if (modelsPath && !validMediaPath(modelsPath)) throw badConfig('Enter a model-list path beginning with a single slash.');
  return { protocol, presetId, baseUrl, ...(auth && { auth }), ...(modelsPath && { modelsPath }) };
}

function sameCredentialScope(previous, next) {
  return previous?.protocol === next.protocol && new URL(previous.baseUrl).origin === new URL(next.baseUrl).origin;
}

function apiKeyOf(value) {
  if (typeof value !== 'string' || value.length > 8192 || /[\r\n]/.test(value)) throw badConfig('Invalid API key.');
  return value.trim();
}

// 除 Key 之外还要的字段（appid、SecretId…）：名字来自 preset，值整包存进凭据库。
function credentialNames(adapter) {
  return (adapter?.credentials || []).map((entry) => entry.name);
}

function credentialFields(adapter, value) {
  if (!record(value)) return {};
  const entries = [];
  for (const name of credentialNames(adapter)) {
    if (!Object.hasOwn(value, name)) continue;
    const field = apiKeyOf(value[name]);
    if (field) entries.push([name, field]);
  }
  return Object.fromEntries(entries);
}

function workflowOf(value, workflows) {
  const workflow = typeof value === 'string' ? value.trim() : '';
  if (workflow.length > 256 * 1024) throw new Error('The workflow must be at most 256 KiB.');
  if (workflow && !workflows.has(workflow)) workflows.set(workflow, { graph: parseMediaWorkflow(workflow) });
  return workflow;
}

function mediaOptionMappings(value, spec) {
  if (!record(value)) return {};
  const result = [];
  for (const [key, rows] of Object.entries(value)) {
    const field = Object.hasOwn(spec, key) && spec[key];
    if (!field || (!field.voice && !field.choices?.length) || !Array.isArray(rows)) continue;
    const mappings = new Map();
    for (const row of rows.slice(0, 64)) {
      if (!record(row) || row.value === '' || !validMediaOption(row.value, field)) continue;
      mappings.set(row.value, { value: row.value, label: text(row.label, 160), ...(row.hidden === true && { hidden: true }) });
    }
    const rowsForField = [...mappings.values()];
    const visible = mappedMediaOptionSpec({ [key]: field }, { [key]: rowsForField })[key];
    if ((field.choices && !visible.choices.length) || (field.voice && field.default && visible.default === undefined)) {
      throw new Error('Keep at least one option for ' + key + '.');
    }
    if (rowsForField.length) result.push([key, rowsForField]);
  }
  return Object.fromEntries(result);
}

function mediaParamNames(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((name) => typeof name === 'string' && name.trim() && name.length <= 256))].slice(0, 256);
}

function storedMediaInputBindings(keys, { request, workflow, imageJson, videoJson, frameInput, referenceFields }, indexes) {
  if (!Array.isArray(keys) || !keys.length) return {};
  if (request) {
    const special = new Set(Object.values(referenceFields || {}).map(field => field.name));
    if (frameInput && frameInput.enabled !== false) {
      if (frameInput.style === 'fields') {
        special.add(frameInput.first.split('.')[0]);
        special.add(frameInput.last.split('.')[0]);
      } else special.add(frameInput.style === 'role' ? 'content' : frameInput.style);
    }
    keys = keys.filter(key => !special.has(key));
  }
  let index;
  if (request && indexes) {
    const { requests } = indexes;
    if (!requests.has(request.body)) requests.set(request.body, indexMediaInputFields({ request }));
    index = requests.get(request.body);
  } else if (workflow && indexes) {
    const source = indexes.workflows.get(workflow);
    index = source.index ??= indexMediaInputFields({ graph: source.graph });
    source.graph = null;
  }
  return mediaInputBindings(keys, { request, graph: !index && workflow && parseMediaWorkflow(workflow), imageJson, videoJson, index });
}

export function mediaModelOptions(provider, model, schemaModel = model) {
  const entry = Object.hasOwn(provider.modelOptions || {}, model) ? provider.modelOptions[model] : undefined;
  const adapter = MEDIA_PRESETS[provider.protocol];
  const audioType = mediaAudioType(adapter, model, entry?.audioType);
  const optionSpec = mappedMediaOptionSpec(mediaOptionSpec(adapter, schemaModel, audioType), entry?.optionMappings);
  const hiddenParams = new Set(entry?.hiddenParams);
  const overrides = filterOptions(entry?.options, optionSpec, true);
  for (const key of hiddenParams) delete overrides[key];
  const request = provider.request && {
    ...(entry?.output || provider.request), path: provider.request.path, body: provider.request.body, ...entry?.request,
    ...(provider.request.transport && { transport: provider.request.transport })
  };
  const output = adapter.setup !== 'request' ? (entry?.output?.responseType ? entry.output : provider.output) : undefined;
  const referenceFields = Object.fromEntries(Object.entries(entry?.referenceFields || {}).filter(([key]) => entry.referenceEnabled?.[key] !== false));
  const nativeImageInput = videoImageInput(provider.protocol, schemaModel);
  const imageInput = entry?.referenceEnabled?.image === false ? 'none' : provider.protocol === 'custom-video' ? entry?.imageInput ?? 'none'
    : nativeImageInput !== 'none' ? nativeImageInput : referenceFields.image ? 'url' : 'none';
  const imageInputJson = imageInput === 'json' ? entry.imageInputJson : undefined;
  const imageJson = imageInputJson === undefined ? undefined : normalizeVideoImageJson(imageInputJson);
  const frameInput = provider.protocol === 'custom-video' ? normalizeFrameInput(entry?.frameInput) : undefined;
  const imageRoles = entry?.imageRoles;
  const videoInput = entry?.referenceEnabled?.video === false ? 'none' : entry?.videoInput ?? (referenceFields.video ? 'url' : undefined);
  const videoInputJson = videoInput === 'json' ? entry.videoInputJson : undefined;
  const videoJson = videoInputJson === undefined ? undefined : normalizeVideoReferenceJson(videoInputJson);
  const videoReference = videoReferenceCapability(adapter, schemaModel, videoInput, request, videoJson, referenceFields.video);
  const workflow = entry?.workflow || provider.workflow;
  const options = {
    ...(audioType === adapter.defaultAudioType ? filterOptions(provider.options, optionSpec) : {}),
    ...Object.fromEntries(Object.entries(overrides).filter(([, value]) => value !== null))
  };
  const autoSpec = Object.fromEntries(Object.entries(optionSpec).filter(([key]) => overrides[key] === null));
  const promptOptimization = entry?.promptOptimization !== false;
  const speech = audioType === 'speech' ? speechDeliveryForSettings(mediaSpeechDelivery(adapter, model, entry?.speechDelivery),
    { autoSpec, options, optionSpec, hiddenParams }) : undefined;
  return {
    inputBindings: compiledBindings.get(entry) ?? storedMediaInputBindings(
      entry?.exposedParams?.filter((key) => !hiddenParams.has(key)), { request, workflow, imageJson, videoJson, frameInput, referenceFields }),
    audioType,
    optionSpec,
    autoSpec: speech?.autoSpec ?? autoSpec,
    ...(speech && { speechDelivery: speech.delivery }),
    options,
    promptOptimization,
    workflow,
    ...(adapter.setup === 'workflow' && entry?.output?.format && { workflowFormat: entry.output.format }),
    request,
    output,
    referenceFields,
    ...(adapter.kind === 'video' && {
      imageInput, imageInputJson, imageJson, frameInput, imageRoles, referenceEnabled: entry?.referenceEnabled,
      videoAudio: entry?.referenceEnabled?.audio === true ? videoAudioCapability(provider.protocol, schemaModel) : undefined,
      imageModes: videoImageModes(provider.protocol, schemaModel, imageInput, request, imageJson, referenceFields.image, { frameInput, imageRoles }),
      videoInput: videoReference ? videoInput || 'url' : 'none', videoInputJson, videoReference
    })
  };
}

function normalizeSelection(kind, incoming, { persisted = false, defaultOutputLimit = true } = {}) {
  if (!MEDIA_KINDS.includes(kind)) throw badConfig('Choose audio or video.');
  if (!record(incoming) || !Array.isArray(incoming.providers) || incoming.providers.length > 100) {
    throw badConfig('Provide a model configuration with up to 100 providers.');
  }
  const ids = new Set();
  const providers = incoming.providers.map((raw) => {
    if (!record(raw)) throw badConfig('Invalid provider.');
    const id = text(raw.id, 65);
    if (!PROVIDER_ID.test(id) || ids.has(id)) throw badConfig('Provider IDs must be unique.');
    ids.add(id);
    const connection = mediaConnection(kind, raw);
    const adapter = MEDIA_PRESETS[connection.protocol];
    const models = raw.models ?? (connection.presetId ? adapter.models : []);
    if (!Array.isArray(models) || models.length > 256 || models.some((model) => !text(model, 257) || text(model, 257).length > 256)) {
      throw badConfig('Provide up to 256 nonempty model IDs per provider.');
    }
    const provider = {
      id, name: text(raw.name, 100) || adapter.label, ...connection,
      // The picker reserves the exact ID "auto" for provider-scoped model selection.
      models: [...new Set(models.map((model) => model.trim()).filter((model) => model !== 'auto'))],
      options: mediaOptions(raw.options, adapter.options)
    };
    const speechOption = adapter.speechDelivery?.option;
    const inheritedDeliveryValue = speechOption && provider.options[speechOption];
    if (speechOption) delete provider.options[speechOption];
    try {
      const indexes = { workflows: new Map(), requests: new Map() };
      if (adapter.setup === 'request') provider.request = normalizeMediaRequest(raw.request, kind, { optionalPath: kind === 'audio' });
      else if (raw.output?.responseType) provider.output = normalizeMediaOutput(raw.output, kind, adapter.returnFormats);
      if (adapter.setup === 'workflow' && raw.workflow) provider.workflow = workflowOf(raw.workflow, indexes.workflows);
      const names = [];
      const modelOptions = [];
      for (const model of provider.models) {
        const name = text(record(raw.names) && Object.hasOwn(raw.names, model) ? raw.names[model] : '', 100);
        if (name) names.push([model, name]);
        const entry = record(raw.modelOptions) && Object.hasOwn(raw.modelOptions, model) ? raw.modelOptions[model] : null;
        const audioType = mediaAudioType(adapter, model, entry?.audioType);
        const baseSpec = mediaOptionSpec(adapter, model, audioType);
        const mappings = mediaOptionMappings(entry?.optionMappings, baseSpec);
        const spec = mappedMediaOptionSpec(baseSpec, mappings);
        const options = persisted && Object.hasOwn(adapter.modelOptionOverrides || {}, mediaModelIdOf(adapter, model))
          ? filterOptions(entry?.options, spec, true) : mediaOptions(entry?.options, spec, true);
        const deliveryOption = audioType === 'speech' ? speechOption : undefined;
        if (deliveryOption && audioType === adapter.defaultAudioType && !Object.hasOwn(options, deliveryOption)
          && validMediaOption(inheritedDeliveryValue, spec[deliveryOption])) {
          options[deliveryOption] = inheritedDeliveryValue;
        }
        const next = {};
        const canvas = normalizeCanvasCapabilities(kind, entry?.canvasCapabilities);
        if (canvas) next.canvasCapabilities = canvas;
        if (audioType && entry?.audioType) next.audioType = audioType;
        if (Object.keys(options).length) next.options = options;
        if (Object.keys(mappings).length) next.optionMappings = mappings;
        if (typeof entry?.promptPresetId === 'string' && entry.promptPresetId) next.promptPresetId = entry.promptPresetId;
        if (typeof entry?.promptOptimization === 'boolean') next.promptOptimization = entry.promptOptimization;
        const enumLocks = Object.keys(baseSpec).filter((key) => baseSpec[key].choices?.length || baseSpec[key].voice).map((key) => 'enum:' + key);
        const locks = Object.fromEntries([...MEDIA_BOX_LOCKS, ...enumLocks].filter((key) => typeof entry?.locked?.[key] === 'boolean')
          .map((key) => [key, entry.locked[key]]));
        if (Object.keys(locks).length) next.locked = locks;
        const referenceEnabled = Object.fromEntries(MEDIA_REFERENCE_TYPES.filter((key) => entry?.referenceEnabled?.[key] === false).map((key) => [key, false]));
        if (kind === 'video') {
          const roles = Object.fromEntries(VIDEO_IMAGE_MODES.filter(key => typeof entry?.imageRoles?.[key] === 'boolean')
            .map(key => [key, entry.imageRoles[key]]));
          if (Object.keys(roles).length) next.imageRoles = roles;
          if (entry?.frameInput && connection.protocol === 'custom-video') next.frameInput = normalizeFrameInput(entry.frameInput);
          if (entry?.referenceEnabled?.audio === true && videoAudioCapability(connection.protocol, model)) referenceEnabled.audio = true;
        }
        if (Object.keys(referenceEnabled).length) next.referenceEnabled = referenceEnabled;
        const referenceFields = normalizeReferenceFields(entry?.referenceFields);
        if (referenceFields.audio && adapter.setup !== 'request' && (kind !== 'audio' || !adapter.audioTypes?.[audioType]?.audioReferenceField)) {
          throw new Error('This protocol cannot send a reference audio field.');
        }
        if ((referenceFields.image || referenceFields.video) && (kind !== 'video' || adapter.setup === 'workflow')) {
          throw new Error('This protocol cannot send a reference image or video field.');
        }
        if (Object.keys(referenceFields).length) next.referenceFields = referenceFields;
        const rowLocks = mediaParamNames(entry?.lockedParams);
        if (rowLocks.length) next.lockedParams = rowLocks;
        const hidden = mediaParamNames(entry?.hiddenParams).filter((name) => adapter.setup === 'workflow'
          || (Object.hasOwn(spec, name) && !spec[name].choices && !spec[name].voice));
        const hiddenOptions = hidden.filter((key) => key !== deliveryOption);
        if (hiddenOptions.length) next.hiddenParams = hiddenOptions;
        let speechDelivery = entry?.speechDelivery;
        if (!speechDelivery && hidden.includes(deliveryOption)) speechDelivery = { mode: 'none' };
        if (!speechDelivery && deliveryOption && adapter.speechDelivery.manual && options[deliveryOption]
          && mediaSpeechDelivery(adapter, model).defaultMode === 'none') {
          speechDelivery = { mode: adapter.speechDelivery.mode };
        }
        if (audioType === 'speech' && speechDelivery) {
          const { mode, voices, modes } = mediaSpeechDelivery(adapter, model, speechDelivery);
          if (modes.includes(speechDelivery.mode)) {
            const checked = new Set(voices);
            next.speechDelivery = { mode, ...(voices && {
              voices: mediaVoiceIds(spec.voice, options.voice, provider.options.voice).filter((voice) => checked.has(voice))
            }) };
          }
        }
        if (adapter.setup === 'workflow') {
          const workflow = workflowOf(entry?.workflow, indexes.workflows);
          if (workflow) next.workflow = workflow;
          if (entry?.output?.format) {
            if (!adapter.formats.includes(entry.output.format)) throw new Error('Unsupported ComfyUI output format.');
            next.output = { format: entry.output.format };
          }
          if (!next.workflow && !provider.workflow) throw new Error('Add a ComfyUI workflow for ' + model + '.');
        }
        let imageJson;
        if (adapter.setup !== 'request' && entry?.output?.responseType) {
          next.output = { ...next.output, ...normalizeMediaOutput(entry.output, kind,
            adapter.audioTypes?.[audioType]?.returnFormats ?? adapter.returnFormats) };
        }
        if (adapter.setup === 'request') {
          const overrideInput = record(entry?.request);
          if (overrideInput || entry?.output || !provider.request.path) {
            const { path, body, transport: _transport, ...output } = normalizeMediaRequest({
              ...(entry?.output || provider.request),
              path: overrideInput ? entry.request.path : provider.request.path,
              body: overrideInput ? entry.request.body : provider.request.body
            }, kind);
            if (overrideInput) next.request = { path, body };
            if (entry?.output) next.output = output;
          }
          if (connection.protocol === 'custom-video' && entry?.imageInput !== undefined) {
            if (!VIDEO_IMAGE_INPUTS.includes(entry.imageInput)) throw new Error('Choose a supported reference image input format.');
            if (entry.imageInput === 'json') {
              if (referenceEnabled.image !== false) imageJson = normalizeVideoImageJson(entry.imageInputJson);
              next.imageInputJson = text(entry.imageInputJson, 32 * 1024);
            } else if (entry.imageInput !== 'none' && referenceEnabled.image !== false) {
              const request = { ...provider.request, ...next.request };
              if (!Object.keys(videoImageModes(connection.protocol, model, entry.imageInput, request, undefined, referenceFields.image)).length) {
                throw new Error('Add {{image}} or a standalone {{images}} value to the JSON request body for ' + model + '.');
              }
            }
            next.imageInput = entry.imageInput;
          }
        }
        let videoJson;
        if (kind === 'video' && entry?.videoInput !== undefined) {
          const input = entry.videoInput;
          if (!VIDEO_REFERENCE_INPUTS.includes(input) || (!['url', 'none'].includes(input) && connection.protocol !== 'custom-video')) {
            throw new Error('Choose a supported reference video input format.');
          }
          if (input === 'json') {
            if (referenceEnabled.video !== false) videoJson = normalizeVideoReferenceJson(entry.videoInputJson);
            next.videoInputJson = text(entry.videoInputJson, 32 * 1024);
          }
          const request = provider.request && { ...provider.request, ...next.request };
          if (input !== 'none' && referenceEnabled.video !== false && !videoReferenceCapability(adapter, model, input, request, videoJson, referenceFields.video)) {
            throw new Error(connection.protocol === 'custom-video'
              ? 'Add {{video}} or a standalone {{videos}} value to the JSON request body for ' + model + '.'
              : 'Reference video is unavailable for ' + model + '.');
          }
          next.videoInput = input;
        }
        if (connection.protocol === 'custom-video' && provider.request.transport !== 'multipart' &&
          ((next.frameInput?.enabled !== false && next.frameInput?.format === 'multipart') ||
           (referenceEnabled.image !== false && next.imageInput === 'multipart') ||
           (referenceEnabled.video !== false && next.videoInput === 'multipart'))) {
          throw new Error('上传文件需要在 API 协议中选择 multipart/form-data。');
        }
        const exposureKeys = Array.isArray(entry?.exposedParams) ? entry.exposedParams.filter((key) => !hidden.includes(key)) : [];
        const exposure = storedMediaInputBindings(exposureKeys, {
          request: provider.request && { ...provider.request, ...next.request },
          workflow: next.workflow || provider.workflow,
          imageJson, videoJson, frameInput: next.frameInput, referenceFields
        }, indexes);
        const exposedParams = Object.keys(exposure);
        if (exposedParams.length) {
          next.exposedParams = exposedParams;
          compiledBindings.set(next, exposure);
        }
        if (Object.keys(next).length) modelOptions.push([model, next]);
      }
      if (names.length) provider.names = Object.fromEntries(names);
      if (modelOptions.length) provider.modelOptions = Object.fromEntries(modelOptions);
    } catch (error) {
      throw badConfig(error.message);
    }
    if (persisted && typeof raw.keyRef === 'string' && KEY_REF.test(raw.keyRef)) provider.keyRef = raw.keyRef;
    if (persisted && typeof raw.extraRef === 'string' && KEY_REF.test(raw.extraRef)) provider.extraRef = raw.extraRef;
    return provider;
  });
  const providerId = text(incoming.active?.providerId, 64);
  const model = text(incoming.active?.model, 256);
  const provider = providers.find((item) => item.id === providerId);
  const validSelection = model === 'auto' ? Boolean(provider?.models.length) : Boolean(provider?.models.includes(model));
  const active = validSelection ? { providerId, model } : emptySelection().active;
  const outputLimit = typeof incoming.outputLimit === 'boolean' ? incoming.outputLimit : defaultOutputLimit;
  return { providers, active, outputLimit };
}

export function activeMediaProvider(config, kind) {
  const { providers, active } = config[kind];
  return providers.find((provider) => provider.id === active.providerId);
}

export function createMediaConfigStore({ directory, credentials, log }) {
  const file = path.join(directory, 'config.json');
  let queue = Promise.resolve();
  let cached;
  let revision = 0;

  const serialize = (action) => {
    const result = queue.then(action);
    queue = result.catch(() => {});
    return result;
  };

  async function fileStamp() {
    const { dev, ino, size, mtimeNs, ctimeNs } = await stat(file, { bigint: true });
    return [dev, ino, size, mtimeNs, ctimeNs].join(':');
  }

  async function read() {
    let raw;
    let stamp;
    try {
      stamp = await fileStamp();
      if (cached?.stamp === stamp) return cached.config;
      raw = JSON.parse(await readFile(file, 'utf8'));
    } catch (error) {
      cached = undefined;
      if (error.code === 'ENOENT') return emptyConfig();
      throw new Error('Could not read audio/video configuration.');
    }
    if (!record(raw) || raw.version !== 1) throw new Error('Unknown audio/video configuration version.');
    const config = emptyConfig();
    for (const kind of MEDIA_KINDS) {
      if (raw[kind] !== undefined) config[kind] = normalizeSelection(kind, raw[kind], { persisted: true });
    }
    cached = { stamp, config };
    return config;
  }

  async function publicView(config) {
    const service = credentials();
    const output = {};
    for (const kind of MEDIA_KINDS) {
      const { active, providers, outputLimit } = config[kind];
      output[kind] = {
        active, outputLimit,
        providers: await Promise.all(providers.map(async ({ keyRef, extraRef, ...provider }) => {
          let keyConfigured = false;
          if (keyRef && typeof service?.describe === 'function') {
            try { keyConfigured = Boolean((await service.describe(keyRef))?.configured); }
            catch { log('could not check a media credential'); }
          }
          // 只报告「哪些字段有值」，值本身永远不出宿主。
          const stored = await storedCredentials(extraRef);
          const credentials = Object.fromEntries(credentialNames(MEDIA_PRESETS[provider.protocol])
            .map((name) => [name, typeof stored[name] === 'string' && stored[name] !== '']));
          return { ...provider, keyConfigured, credentials };
        }))
      };
    }
    return structuredClone(output);
  }

  const snapshot = () => serialize(async () => ({ config: await read(), revision }));

  async function viewOfSnapshot({ config, revision: observedRevision }) {
    // Credential descriptions for unrelated providers should not hold the write/selection queue.
    const view = await publicView(config);
    if (observedRevision === revision) return view;
    // A concurrent save may have removed credential refs in the snapshot we just rendered.
    return publicView((await snapshot()).config);
  }

  async function storedCredentials(ref) {
    if (!ref) return {};
    try {
      const raw = (await credentials()?.resolve?.(ref))?.value;
      const parsed = raw ? JSON.parse(raw) : null;
      return record(parsed) ? parsed : {};
    } catch {
      log('could not read a media credential');
      return {};
    }
  }

  async function removeCredential(service, ref) {
    try { await service?.unset?.(ref); }
    catch { log('could not remove an unused media credential'); }
  }

  async function resolveCredential(provider) {
    if (!provider?.keyRef || (provider.auth?.mode === 'none' && !MEDIA_PRESETS[provider.protocol]?.keyRequired)) return '';
    try { return (await credentials()?.resolve?.(provider.keyRef))?.value || ''; }
    catch { throw new Error('Could not resolve the provider’s API key.'); }
  }

  /** preset 声明的额外字段（appid、SecretId…），只回有值的。 */
  async function resolveCredentials(provider) {
    const names = credentialNames(MEDIA_PRESETS[provider?.protocol]);
    if (!names.length || !provider?.extraRef) return {};
    const stored = await storedCredentials(provider.extraRef);
    return Object.fromEntries(names
      .filter((name) => typeof stored[name] === 'string' && stored[name] !== '')
      .map((name) => [name, stored[name]]));
  }

  async function selectedMedia(config, kind) {
    const provider = activeMediaProvider(config, kind);
    const { active: { model }, outputLimit } = config[kind];
    if (!provider) return { outputLimit, issue: `Choose an active ${kind} model in DSH settings.` };
    const selection = { provider, model, outputLimit };
    const preset = MEDIA_PRESETS[provider.protocol];
    let apiKey;
    try { apiKey = await resolveCredential(provider); }
    catch (error) { return { ...selection, issue: error.message }; }
    if (!apiKey && !preset.optionalKey && (provider.auth?.mode !== 'none' || preset.keyRequired)) {
      return { ...selection, issue: `Add an API key for the active ${kind} provider in DSH settings.` };
    }
    const credentials = await resolveCredentials(provider);
    const missing = preset.credentials.filter((entry) => entry.required && !credentials[entry.name]).map((entry) => entry.name);
    if (missing.length) {
      return { ...selection, issue: `Add the ${missing.join(', ')} credential for the active ${kind} provider in DSH settings.` };
    }
    return { ...selection, apiKey, credentials };
  }

  async function write(next, expectedStamp) {
    const temporary = file + '.' + randomUUID() + '.tmp';
    try {
      await mkdir(directory, { recursive: true });
      await writeFile(temporary, JSON.stringify(next, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      if (expectedStamp && await fileStamp() !== expectedStamp) return;
      await rename(temporary, file);
      cached = undefined;
      revision += 1;
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }

  // Patch only the output that opted in. The provider may have been edited
  // while a job was running. Never rotate or copy credentials here.
  async function rememberOutput(kind, original, model, output) {
    const current = await read();
    const provider = current[kind].providers.find(item => item.id === original.id);
    const binding = entry => [entry.protocol, entry.baseUrl, entry.keyRef, entry.extraRef, entry.auth,
      entry.request, entry.output, entry.modelOptions?.[model]];
    if (!provider?.models.includes(model) || !isDeepStrictEqual(binding(original), binding(provider))) return;
    const local = provider.modelOptions?.[model]?.output?.responseType;
    const key = local || !provider.request ? 'output' : 'request';
    const stamp = cached.stamp;
    const raw = JSON.parse(await readFile(file, 'utf8'));
    const target = raw[kind].providers.find(item => item.id === provider.id);
    const slot = (local ? target?.modelOptions?.[model] : target)?.[key];
    if (slot?.responseType !== 'detect') return;
    Object.assign(slot, output);
    normalizeSelection(kind, raw[kind], { persisted: true });
    await write(raw, stamp);
  }

  async function save(kind, raw) {
    const current = await read();
    const selection = normalizeSelection(kind, raw, { defaultOutputLimit: current[kind].outputLimit });
    const next = { ...current, [kind]: selection };
    const previous = new Map(current[kind].providers.map((provider) => [provider.id, provider]));
    const incoming = new Map(raw.providers.map((provider) => [provider.id.trim(), provider]));
    const service = credentials();
    const newRefs = [];
    try {
      for (const provider of selection.providers) {
        const draft = incoming.get(provider.id);
        const old = previous.get(provider.id);
        const adapter = MEDIA_PRESETS[provider.protocol];
        if (provider.auth?.mode === 'none' && !adapter.keyRequired) continue;
        if (!Object.hasOwn(draft, 'apiKey')) {
          if (old?.keyRef && sameCredentialScope(old, provider)) provider.keyRef = old.keyRef;
        } else {
          const key = apiKeyOf(draft.apiKey);
          if (key) {
            if (typeof service?.set !== 'function') {
              throw Object.assign(new Error('DSH credential storage is unavailable.'), { status: 503 });
            }
            const ref = 'MO_ANYTHING_' + randomUUID().replaceAll('-', '').toUpperCase();
            newRefs.push(ref);
            try { await service.set(ref, key); }
            catch { throw Object.assign(new Error('Could not save the API key in DSH credential storage.'), { status: 503 }); }
            provider.keyRef = ref;
          }
        }
        // 额外字段（appid、SecretId…）作为一个 JSON 整体进出凭据库，配置文件里只留 ref。
        const names = credentialNames(adapter);
        if (!names.length) continue;
        if (!record(draft.credentials) && !draft.clearCredentials) {
          if (old?.extraRef && sameCredentialScope(old, provider)) provider.extraRef = old.extraRef;
          continue;
        }
        const fresh = record(draft.credentials) ? credentialFields(adapter, draft.credentials) : {};
        const carried = !draft.clearCredentials && old?.extraRef && sameCredentialScope(old, provider)
          ? await storedCredentials(old.extraRef) : {};
        // 只改其中一个字段时不能把另一个弄丢：没填的从旧值继承。
        const merged = { ...carried, ...fresh };
        const values = names.filter((entry) => typeof merged[entry] === 'string' && merged[entry] !== '');
        if (!values.length) continue;
        if (typeof service?.set !== 'function') {
          throw Object.assign(new Error('DSH credential storage is unavailable.'), { status: 503 });
        }
        const extraRef = 'MO_ANYTHING_' + randomUUID().replaceAll('-', '').toUpperCase();
        newRefs.push(extraRef);
        try {
          await service.set(extraRef, JSON.stringify(Object.fromEntries(values.map((entry) => [entry, merged[entry]]))));
        } catch {
          throw Object.assign(new Error('Could not save the provider credentials in DSH credential storage.'), { status: 503 });
        }
        provider.extraRef = extraRef;
      }
      await write(next);
    } catch (error) {
      for (const ref of newRefs) await removeCredential(service, ref);
      throw error;
    }
    const heldRefs = new Set(selection.providers.flatMap((provider) => [provider.keyRef, provider.extraRef]).filter(Boolean));
    for (const { keyRef, extraRef } of previous.values()) {
      if (keyRef && !heldRefs.has(keyRef)) await removeCredential(service, keyRef);
      if (extraRef && !heldRefs.has(extraRef)) await removeCredential(service, extraRef);
    }
    return { config: next, revision };
  }

  return {
    get: () => snapshot().then(viewOfSnapshot),
    // A host editor only needs the model schemas. Do not resolve credentials
    // for every provider each time a canvas opens or refreshes its catalog.
    catalog: async () => {
      const { config } = await snapshot();
      return Object.fromEntries(MEDIA_KINDS.map(kind => [kind, {
        active: config[kind].active,
        providers: config[kind].providers.map(({ keyRef, extraRef, ...provider }) => provider)
      }]));
    },
    save: (kind, raw) => serialize(() => save(kind, raw)).then(viewOfSnapshot),
    rememberOutput: (kind, original, model, output) => serialize(() => rememberOutput(kind, original, model, output))
      .catch(() => log?.('Could not save the detected media output format.')),
    connection: (kind, raw) => serialize(async () => {
      const connection = mediaConnection(kind, raw || {});
      const adapter = MEDIA_PRESETS[connection.protocol];
      const old = (await read())[kind].providers.find((provider) => provider.id === raw?.id);
      const scoped = Boolean(old && sameCredentialScope(old, connection));
      const credentials = {
        ...(scoped && !raw?.clearCredentials ? await resolveCredentials(old) : {}),
        ...(record(raw?.credentials) ? credentialFields(adapter, raw.credentials) : {})
      };
      if (connection.auth?.mode === 'none' && !adapter.keyRequired) {
        return { ...connection, credentials };
      }
      if (Object.hasOwn(raw || {}, 'apiKey')) return { ...connection, apiKey: apiKeyOf(raw.apiKey), credentials };
      return { ...connection, apiKey: scoped ? await resolveCredential(old) : '', credentials };
    }),
    selections: (kinds) => serialize(async () => {
      const config = await read();
      return Promise.all(kinds.map((kind) => selectedMedia(config, kind)));
    }),
    // A trusted host consumer can address a saved model, without switching the chat picker.
    selectModel: (kind, providerId, model) => serialize(async () => {
      const config = await read();
      const section = config[kind];
      const provider = section?.providers.find((item) => item.id === providerId);
      if (!provider?.models.includes(model) || model === 'auto') throw new Error('Unknown media model.');
      return selectedMedia({ [kind]: { ...section, active: { providerId, model } } }, kind);
    }),
    selection: (kind) => serialize(async () => {
      const selection = await selectedMedia(await read(), kind);
      if (selection.issue) throw new Error(selection.issue);
      return selection;
    })
  };
}
