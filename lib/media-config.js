import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { normalizeAuthSpec } from './adapter-kit.js';
import { MEDIA_PRESETS, mediaAudioType, mediaOptionSpec, normalizeMediaRequest, parseMediaWorkflow, validMediaPath } from './media-providers.js';

export const MEDIA_KINDS = Object.freeze(['audio', 'video']);
const KEY_REF = /^MO_ANYTHING_[A-F0-9]{32}$/;
const PROVIDER_ID = /^[a-z\d][a-z\d_.-]{0,63}$/i;

function emptySelection() {
  return { providers: [], active: { providerId: '', model: '' } };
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

function validOption(option, field) {
  return !!field && typeof option === field.type
    && (typeof option !== 'number' || (Number.isFinite(option) && !(option < field.min || option > field.max)
      && (!field.integer || Number.isInteger(option))))
    && (typeof option !== 'string' || option.length <= (field.maxLength ?? 2048))
    && (!field.choices || field.choices.includes(option));
}

function filterOptions(options, spec) {
  return Object.fromEntries(Object.entries(options || {}).filter(([key, option]) =>
    Object.hasOwn(spec, key) && validOption(option, spec[key])));
}

export function mediaOptions(value, spec = {}) {
  if (value === undefined) return {};
  if (!record(value)) throw badConfig('Options must be an object.');
  const entries = Object.entries(value).map(([key, option]) => {
    const field = Object.hasOwn(spec, key) && spec[key];
    if (!field) throw badConfig('Unsupported option: ' + key.slice(0, 64));
    if (!validOption(option, field)) throw badConfig('Invalid value for ' + key);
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
  const modelsPath = adapter.setup === 'request' ? text(raw.modelsPath, 2049) : '';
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

function workflowOf(value) {
  const workflow = typeof value === 'string' ? value.trim() : '';
  if (workflow.length > 256 * 1024) throw new Error('The workflow must be at most 256 KiB.');
  if (workflow) parseMediaWorkflow(workflow);
  return workflow;
}

export function mediaModelOptions(provider, model) {
  const entry = Object.hasOwn(provider.modelOptions || {}, model) ? provider.modelOptions[model] : undefined;
  const adapter = MEDIA_PRESETS[provider.protocol];
  const audioType = mediaAudioType(adapter, model, entry?.audioType);
  const optionSpec = mediaOptionSpec(adapter, model, audioType);
  return {
    audioType,
    optionSpec,
    options: { ...(audioType === adapter.defaultAudioType ? filterOptions(provider.options, optionSpec) : {}), ...entry?.options },
    workflow: entry?.workflow || provider.workflow,
    request: provider.request && { ...provider.request, ...entry?.request, ...entry?.output }
  };
}

function normalizeSelection(kind, incoming, { persisted = false } = {}) {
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
      models: [...new Set(models.map((model) => model.trim()))],
      options: mediaOptions(raw.options, adapter.options)
    };
    try {
      if (adapter.setup === 'request') provider.request = normalizeMediaRequest(raw.request, kind, { optionalPath: kind === 'audio' });
      if (adapter.setup === 'workflow' && raw.workflow) provider.workflow = workflowOf(raw.workflow);
      const names = [];
      const modelOptions = [];
      for (const model of provider.models) {
        const name = text(record(raw.names) && Object.hasOwn(raw.names, model) ? raw.names[model] : '', 100);
        if (name) names.push([model, name]);
        const entry = record(raw.modelOptions) && Object.hasOwn(raw.modelOptions, model) ? raw.modelOptions[model] : null;
        const audioType = mediaAudioType(adapter, model, entry?.audioType);
        const spec = mediaOptionSpec(adapter, model, audioType);
        const options = persisted && Object.hasOwn(adapter.modelOptionOverrides || {}, model)
          ? filterOptions(entry?.options, spec) : mediaOptions(entry?.options, spec);
        const next = {};
        if (audioType && entry?.audioType) next.audioType = audioType;
        if (Object.keys(options).length) next.options = options;
        if (adapter.setup === 'workflow') {
          const workflow = workflowOf(entry?.workflow);
          if (workflow) next.workflow = workflow;
          if (!next.workflow && !provider.workflow) throw new Error('Add a ComfyUI workflow for ' + model + '.');
        }
        if (adapter.setup === 'request') {
          const overrideInput = kind === 'audio' && record(entry?.request);
          if (overrideInput || entry?.output || !provider.request.path) {
            const { path, body, responseType, responsePath, format } = normalizeMediaRequest({
              ...provider.request,
              ...(entry?.output && { responseType: entry.output.responseType, responsePath: entry.output.responsePath, format: entry.output.format }),
              ...(overrideInput && { path: entry.request.path, body: entry.request.body })
            }, kind);
            if (overrideInput) next.request = { path, body };
            if (entry?.output) next.output = { responseType, ...(responsePath && { responsePath }), format };
          }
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
  const active = provider?.models.includes(model) ? { providerId, model } : emptySelection().active;
  return { providers, active };
}

export function activeMediaProvider(config, kind) {
  const { providers, active } = config[kind];
  return providers.find((provider) => provider.id === active.providerId);
}

export function createMediaConfigStore({ directory, credentials, log }) {
  const file = path.join(directory, 'config.json');
  let queue = Promise.resolve();

  const serialize = (action) => {
    const result = queue.then(action);
    queue = result.catch(() => {});
    return result;
  };

  async function read() {
    let raw;
    try { raw = JSON.parse(await readFile(file, 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT') return emptyConfig();
      throw new Error('Could not read audio/video configuration.');
    }
    if (!record(raw) || raw.version !== 1) throw new Error('Unknown audio/video configuration version.');
    const config = emptyConfig();
    for (const kind of MEDIA_KINDS) {
      if (raw[kind] !== undefined) config[kind] = normalizeSelection(kind, raw[kind], { persisted: true });
    }
    return config;
  }

  async function publicView(config) {
    const service = credentials();
    const output = {};
    for (const kind of MEDIA_KINDS) {
      const { active, providers } = config[kind];
      output[kind] = {
        active,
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
    return output;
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
    if (!provider?.keyRef || provider.auth?.mode === 'none') return '';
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

  async function save(kind, raw) {
    const selection = normalizeSelection(kind, raw);
    const current = await read();
    const previous = new Map(current[kind].providers.map((provider) => [provider.id, provider]));
    const incoming = new Map(raw.providers.map((provider) => [provider.id.trim(), provider]));
    const service = credentials();
    const newRefs = [];
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      for (const provider of selection.providers) {
        const draft = incoming.get(provider.id);
        const old = previous.get(provider.id);
        if (provider.auth?.mode === 'none') continue;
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
        const adapter = MEDIA_PRESETS[provider.protocol];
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
      current[kind] = selection;
      await mkdir(directory, { recursive: true });
      await writeFile(temporary, JSON.stringify(current, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      await rename(temporary, file);
    } catch (error) {
      await unlink(temporary).catch(() => {});
      for (const ref of newRefs) await removeCredential(service, ref);
      throw error;
    }
    const heldRefs = new Set(selection.providers.flatMap((provider) => [provider.keyRef, provider.extraRef]).filter(Boolean));
    for (const { keyRef, extraRef } of previous.values()) {
      if (keyRef && !heldRefs.has(keyRef)) await removeCredential(service, keyRef);
      if (extraRef && !heldRefs.has(extraRef)) await removeCredential(service, extraRef);
    }
    return publicView(current);
  }

  return {
    get: () => serialize(async () => publicView(await read())),
    save: (kind, raw) => serialize(() => save(kind, raw)),
    connection: (kind, raw) => serialize(async () => {
      const connection = mediaConnection(kind, raw || {});
      const adapter = MEDIA_PRESETS[connection.protocol];
      const old = (await read())[kind].providers.find((provider) => provider.id === raw?.id);
      const scoped = Boolean(old && sameCredentialScope(old, connection));
      const credentials = record(raw?.credentials)
        ? credentialFields(adapter, raw.credentials)
        : (scoped ? await resolveCredentials(old) : {});
      if (connection.auth?.mode === 'none') return { ...connection, credentials };
      if (Object.hasOwn(raw || {}, 'apiKey')) return { ...connection, apiKey: apiKeyOf(raw.apiKey), credentials };
      return { ...connection, apiKey: scoped ? await resolveCredential(old) : '', credentials };
    }),
    selection: (kind) => serialize(async () => {
      const config = await read();
      const provider = activeMediaProvider(config, kind);
      if (!provider) throw new Error(`Choose an active ${kind} model in DSH settings.`);
      const apiKey = await resolveCredential(provider);
      const preset = MEDIA_PRESETS[provider.protocol];
      // keyRequired：鉴权靠签名而不是请求头（讯飞长文本），auth.mode 是 none，但 Key 仍然必须有。
      if (!apiKey && !preset.optionalKey && (provider.auth?.mode !== 'none' || preset.keyRequired)) {
        throw new Error(`Add an API key for the active ${kind} provider in DSH settings.`);
      }
      const credentials = await resolveCredentials(provider);
      const missing = credentialNames(MEDIA_PRESETS[provider.protocol]).filter((name) => !credentials[name]);
      if (missing.length) {
        throw new Error(`Add the ${missing.join(', ')} credential for the active ${kind} provider in DSH settings.`);
      }
      return { provider, model: config[kind].active.model, apiKey, credentials };
    })
  };
}
