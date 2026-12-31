import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createConfigStore, publicConfig, readConfig, saveConfigWithCredentials } from '../lib/config-store.js';
import { createMediaConfigStore } from '../lib/media-config.js';
import { MEDIA_PRESETS } from '../lib/media-providers.js';
import { withMediaModelContract } from '../scripts/build-client-contract.mjs';

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
const image = {
  providers: [{ id: 'image1', name: 'Image provider', baseUrl: 'https://image.test/v1', models: ['example-image'], names: { 'example-image': 'Example image' } }],
  active: { providerId: 'image1', model: 'example-image' },
  defaults: { quality: 'high', auto: false, width: 1024, height: 1024, preset: '2K', promptOptimization: true }
};
const audio = {
  providers: [{ id: 'audio1', name: 'Audio provider', presetId: 'speech', baseUrl: 'https://audio.test/v1', models: ['audio-1', 'audio-2'], keyConfigured: true, options: {} }],
  active: { providerId: 'audio1', model: 'audio-1' }
};
const video = {
  providers: [{ id: 'video1', name: 'Video provider', presetId: 'movies', models: ['video-1'], options: { duration: 8 } }],
  active: { providerId: 'video1', model: 'video-1' }
};
const presets = {
  ...MEDIA_PRESETS,
  speech: {
    id: 'speech', kind: 'audio', label: 'Speech preset', baseUrl: 'https://audio.test/v1', models: ['narrator-1'],
    website: 'https://audio.test/',
    options: {
      voice: { type: 'string', label: 'Voice', labelZh: '音色', default: 'narrator' },
      speed: { type: 'number', label: 'Speed', labelZh: '语速', default: 1, min: 0.5, max: 2 }
    }
  },
  movies: {
    id: 'movies', kind: 'video', label: 'Movies preset', baseUrl: 'https://video.test/v1', models: ['movie-1'],
    options: {
      ratio: { type: 'string', label: 'Aspect ratio', labelZh: '宽高比', default: '16:9', choices: ['16:9', '9:16'] },
      resolution: { type: 'string', label: 'Resolution', labelZh: '分辨率', default: '720P', choices: ['720P', '1080P'] },
      duration: { type: 'number', label: 'Duration', labelZh: '时长（秒）', default: 5, min: 2, max: 15, integer: true }
    }
  }
};

function loadClient({ imageConfig = image, audioConfig = audio, videoConfig = video, codexSelector = false,
  catalogs = presets, islandForm, failFirstConfig, onConfigWrite, onModels, onConfigure, services, close } = {}) {
  let definition;
  let current;
  const frames = new Map();
  const mounted = new Set();
  const effects = [];
  const registrations = [];
  const writes = [];
  const discoveries = [];
  const workflows = [];
  const portals = [];
  let config = structuredClone({ audio: audioConfig, video: videoConfig });
  const React = {
    createElement(type, props, ...children) { return { type, props: props || {}, children }; },
    useState(initial) {
      const frame = current;
      const index = frame.index++;
      if (!(index in frame.state)) frame.state[index] = typeof initial === 'function' ? initial() : initial;
      return [
        frame.state[index],
        (next) => { frame.state[index] = typeof next === 'function' ? next(frame.state[index]) : next; }
      ];
    },
    useEffect(fn, deps) {
      const frame = current;
      const index = frame.index++;
      const prev = frame.effects[index];
      if (!prev || deps.some((dep, at) => dep !== prev.deps[at])) {
        effects.push(() => {
          prev?.cleanup?.();
          frame.effects[index] = { deps, cleanup: fn() };
        });
      }
    },
    useLayoutEffect() { current.index++; },
    useMemo(fn) { current.index++; return fn(); },
    useCallback(fn) { current.index++; return fn; },
    useRef(value) { return React.useState(() => ({ current: value }))[0]; }
  };
  async function fetch(url, options) {
    if (onConfigure && /\/(detect-model-rule|workflow|comfy\/analyze)$/.test(url)) return onConfigure(JSON.parse(options.body));
    if (onModels && (url.endsWith('/models') || url.endsWith('/detect-protocol'))) return onModels(JSON.parse(options.body));
    if (onConfigWrite && url.endsWith('/config') && ['POST', 'PUT'].includes(options.method)) {
      const response = await onConfigWrite(JSON.parse(options.body));
      if (response) return response;
    }
    if (url === failFirstConfig && !options.method) {
      failFirstConfig = undefined;
      return Response.json({ error: 'Settings unavailable' }, { status: 503 });
    }
    if (url === '/api/mo-anything/config') {
      if (options.method === 'PUT') {
        const change = JSON.parse(options.body);
        writes.push(change);
        config = { ...config, [change.kind]: change.config };
      }
      return Response.json({ config, presets: catalogs });
    }
    if (url === '/api/mo-anything/workflow') {
      const { workflow } = JSON.parse(options.body);
      workflows.push(workflow);
      return Response.json({ graph: JSON.parse(workflow) });
    }
    if (url === '/api/mo-anything/models') {
      discoveries.push(JSON.parse(options.body));
      return Response.json({ models: ['local-voice'], allModels: ['local-voice', 'second-voice'],
        filteredCount: 1, names: { 'local-voice': 'Local voice' } });
    }
    if (url === '/api/mo-image/config' && options.method === 'POST') imageConfig = JSON.parse(options.body).config;
    return Response.json({ config: imageConfig, adapters: [{ id: 'openai-images', label: 'OpenAI', supportsModels: true }],
      providerPresets: ['one', 'two'].map((id) => ({ id, name: id, baseUrl: 'https://example.test', adapter: 'openai-images' })) });
  }
  const listeners = new Map();
  const window = {
    __ModuleLoader__: { load(module) { definition = module; } },
    ...(codexSelector && { __DSH_BOOT__: { entries: [{ id: 'dsh-codex-selector' }] } }),
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) { listeners.get(type)?.delete(listener); },
    dispatchEvent(event) { for (const listener of listeners.get(event.type) || []) listener(event); }
  };
  const documentListeners = new Map();
  const document = {
    documentElement: { getAttribute(name) { return name === 'data-dsh-go-island-form' ? islandForm : null; } },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener(type, listener) { documentListeners.set(type, listener); },
    removeEventListener(type, listener) {
      if (documentListeners.get(type) === listener) documentListeners.delete(type);
    },
    body: {}, styleSheets: [], adoptedStyleSheets: []
  };
  vm.runInNewContext(source, {
    window, document, fetch, AbortSignal, URL,
    Event: class Event { constructor(type) { this.type = type; } },
    CustomEvent: class CustomEvent {
      constructor(type, { detail } = {}) { this.type = type; this.detail = detail; }
    },
    setTimeout: () => 0,
    clearTimeout() {}
  });
  const client = definition.factory((name) => name === 'react' ? React
    : name === 'react-dom' ? { createPortal(node) { portals.push(node); return node; } }
    : name === '@deepseek-ai/dsh-client-ui-primitives' ? { IconChevronDownOutlineRegular: 'NativeChevronDown' } : {});
  client.apply({
    get: name => services?.[name],
    effect() {},
    slots: {
      inject(_name, register) { register(); },
      register(slot, component) { registrations.push({ slot, component }); },
      entries(name) { return registrations.filter(({ slot }) => slot.name === name).map(({ slot }) => ({ options: slot })); }
    }
  });
  function expand(node, path = '') {
    if (Array.isArray(node)) return node.map((child, index) => expand(child, path + '/' + (child?.props?.key || index)));
    if (node == null || typeof node !== 'object') return node;
    if (typeof node.type === 'function') {
      const key = path + '/' + node.type.name;
      mounted.add(key);
      if (!frames.has(key)) frames.set(key, { state: [], effects: [] });
      current = frames.get(key);
      current.index = 0;
      const props = node.children.length ? { ...node.props, children: node.children } : node.props;
      return expand(node.type(props), key);
    }
    return { ...node, children: expand(node.children, path) };
  }
  function render(id, slotType) {
    const registration = registrations.find(({ slot }) => slot.id === id && slot.name === slotType);
    mounted.clear();
    const tree = expand(React.createElement(registration.component, { ...registration.slot.inject(), close }), id);
    // A closed editor unmounts. Reopening it must start from the saved provider.
    for (const [key, frame] of frames) {
      if (!key.startsWith(id + '/') || mounted.has(key)) continue;
      for (const effect of frame.effects) effect?.cleanup?.();
      frames.delete(key);
    }
    for (const effect of effects.splice(0)) effect();
    return tree;
  }
  return {
    registrations, writes, discoveries, workflows, portals, client: client.__test,
    clickOutside(target = document.body, point = {}) {
      const path = [];
      for (let node = target; node; node = node.parentElement) path.push(node);
      if (!path.includes(document.body)) path.push(document.body);
      documentListeners.get('pointerdown')?.({
        target, button: 0, ...point, composedPath: () => [...path, document, window],
        preventDefault() { assert.fail('The outside pointer must keep its default action'); },
        stopPropagation() { assert.fail('The outside pointer must reach its target'); }
      });
    },
    pressEscape() { window.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} }); },
    seat: () => render('mo-anything-model-seat', 'conversation.input.right'),
    settings: (kind) => render(kind === 'image' ? 'mo-anything-image-models' : 'mo-' + kind + '-models', 'settings.section'),
    setHostMedia(kind, next) { config[kind] = structuredClone(next); }
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('the shipped client embeds the current media model contract', () => {
  assert.equal(withMediaModelContract(source), source, 'Run node scripts/build-client-contract.mjs');
});

function list(node, match) {
  if (Array.isArray(node)) return node.flatMap((child) => list(child, match));
  if (node && typeof node === 'object' && node.props.inert === undefined) {
    return [...(match(node) ? [node] : []), ...list(node.children, match)];
  }
  return [];
}

function text(node) {
  if (Array.isArray(node)) return node.map(text).join(' ');
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return node ? text(node.children) : '';
}

function button(tree, label) {
  const result = list(tree, (node) => node.type === 'button' && text(node).includes(label))[0];
  assert.ok(result, 'expected button ' + label);
  return result;
}

async function settingsHarness(kind, options = {}) {
  const provider = {
    id: 'first', name: 'First', baseUrl: 'https://test.example/v1', models: ['model-1'],
    ...(kind === 'image' ? { adapter: 'openai-images' } :
      { protocol: kind === 'audio' ? 'openai-compatible-speech' : 'openai-videos' }),
    ...options.provider
  };
  const config = {
    providers: [provider, { ...provider, id: 'second', name: 'Second', models: ['model-2'] }],
    active: { providerId: provider.id, model: options.active || provider.models[0] }
  };
  const changes = [];
  const { settings } = loadClient({
    [kind + 'Config']: config, ...options,
    onConfigWrite(change) {
      changes.push(change.config);
      return options.onConfigWrite?.(change);
    }
  });
  const view = () => settings(kind);
  const find = (match) => list(view(), match)[0];
  const field = (label) => find((node) => node.props['aria-label'] === label);
  const remove = (id) => find((node) => node.props['data-mo-image-delete-provider'] === id);
  const confirmDelete = (id) => {
    remove(id).props.onClick();
    const dialog = find((node) => 'data-mo-image-delete-dialog' in node.props);
    return list(dialog, (node) => node.type === 'button').at(-1).props.onClick();
  };
  const edit = () => button(view(), '编辑').props.onClick();
  const save = () => button(view(), '保存').props.onClick();
  const alerts = () => list(view(), (node) => node.props.role === 'alert').map(text);
  view();
  await tick();
  return { view, find, field, remove, confirmDelete, edit, save, alerts, changes };
}

for (const kind of ['image', 'audio', 'video']) {
  test(kind + ' remembers provider choices, clears keys and explains missing protocol or URL', async () => {
    const { view, field, find, save, changes, alerts } = await settingsHarness(kind);
    button(view(), '添加模型提供商').props.onClick();
    const id = { image: 'two', audio: 'speech', video: 'movies' }[kind];
    field('提供商').props.onChange({ target: { value: id } });
    const key = () => find((node) => node.props.type === 'password');
    key().props.onChange({ target: { value: 'draft-key' } });
    button(view(), '自定义模型 API').props.onClick();
    assert.equal(key().props.value, '');
    const detect = button(view(), '识别协议');
    assert.ok(!detect.props.disabled);
    await detect.props.onClick();
    assert.match(text(view()), /先填写 API 地址/);
    assert.ok(!button(view(), '保存').props.disabled);
    await save();
    assert.match(alerts().join(), /还没有选择 API 协议/);
    pickMediaProtocol(view, { image: 'openai-images', audio: 'openai-compatible-speech', video: 'openai-videos' }[kind]);
    await save();
    assert.match(alerts().join(), /请填写 API 地址/);
    assert.equal(changes.length, 0);
    button(view(), '第三方模型提供商').props.onClick();
    assert.equal(field('提供商').props.value, id);
    assert.equal(key().props.value, '');
    assert.deepEqual(alerts(), []);
  });

  test(kind + ' confirms preset conversion in the draft and only commits it on save', async () => {
    const presetId = { image: 'one', audio: 'openai-compatible-speech', video: 'openai-videos' }[kind];
    const { view, edit, find, field, save, changes } = await settingsHarness(kind, { provider: { presetId } });
    const step = (value) => find((node) => node.props['data-mo-image-convert-step'] === value);
    const notice = () => find((node) => 'data-mo-image-converted' in node.props);
    edit();
    step('idle').props.onClick();
    assert.ok(step('confirm'));
    step('cancel').props.onClick();
    assert.equal(field('API 协议'), undefined);
    assert.equal(notice(), undefined);
    step('idle').props.onClick();
    step('confirm').props.onClick();
    assert.match(text(notice()), /保存后生效/);
    assert.ok(field('API 协议'));
    assert.equal(field('模型 ID 1').props.value, 'model-1');
    assert.equal(changes.length, 0);
    button(view(), '取消').props.onClick();
    edit();
    assert.ok(step('idle'));
    assert.equal(changes.length, 0);
    step('idle').props.onClick();
    step('confirm').props.onClick();
    await save();
    const saved = changes[0].providers[0];
    assert.equal(saved.presetId, '');
    assert.equal(saved.baseUrl, 'https://test.example/v1');
    assert.deepEqual(saved.models, ['model-1']);
  });

  test(kind + ' shows actual probe progress, ignores stale results and ranks authentication above missing endpoints', async () => {
    const calls = [];
    let release;
    const { view, find, edit, field } = await settingsHarness(kind, {
      onModels: ({ probe }) => {
        calls.push(probe);
        if (!probe) return Response.json({ probes: ['/models', '/object_info'], credential: 'missing' });
        if (calls.length === 2) return new Promise((done) => { release = done; });
        return Response.json({ probe, protocols: [], status: probe === '/models' ? 401 : 404 });
      }
    });
    edit();
    const detect = () => find((node) => 'data-mo-image-detect-protocol' in node.props);
    const first = detect().props.onClick();
    await tick();
    assert.equal(detect().props.disabled, true);
    assert.equal(button(view(), '保存').props.disabled, true);
    assert.match(text(view()), /正在尝试访问 \/models/);
    const url = find((node) => node.type === 'input' && node.props.value === 'https://test.example/v1');
    url.props.onChange({ target: { value: 'https://another.example/v1' } });
    assert.ok(!detect().props.disabled);
    assert.ok(!button(view(), '保存').props.disabled);
    release(Response.json({ protocols: [], status: 404 }));
    await first;
    assert.equal(calls.length, 2);
    assert.doesNotMatch(text(view()), /正在尝试访问|该接口/);
    const selected = field('API 协议').props.value;
    await detect().props.onClick();
    assert.equal(field('API 协议').props.value, selected);
    assert.match(text(view()), /没有可用的 API Key/);
    assert.deepEqual(calls.slice(-2), ['/models', '/object_info']);
  });

  test(kind + ' falls back to editable custom routes only when no concrete protocol was selected', async () => {
    const { view, edit, field, find } = await settingsHarness(kind, {
      provider: { protocol: '', adapter: '' },
      onModels: ({ probe }) => Response.json(probe ? { protocols: [], status: 404 } : { probes: ['/models'] })
    });
    edit();
    await button(view(), '识别协议').props.onClick();
    assert.equal(field('API 协议').props.value, kind === 'image' ? 'custom' : 'custom-' + kind);
    assert.equal(find((node) => node.props.name === 'route-models').props.value, '/models');
    assert.match(text(view()), /404/);
    assert.match(text(view()), /已切到自定义/);
  });

  test(kind + ' keeps explicit authentication and drops obsolete response settings on successful detection', async () => {
    const protocol = { image: 'openai-images', audio: 'openai-compatible-speech', video: 'openai-videos' }[kind];
    const custom = kind === 'image' ? 'custom' : 'custom-' + kind;
    const legacyOutput = kind === 'image' ? { operations: { generate: { path: '/old', output: 'binary' } } }
      : { output: { responseType: 'binary' } };
    const { view, edit, save, field, changes } = await settingsHarness(kind, {
      provider: { adapter: custom, protocol: custom, presetId: '', auth: { mode: 'basic' },
        ...legacyOutput, modelOptions: { 'model-1': legacyOutput } },
      onModels: () => Response.json(kind === 'image' ? { done: true, protocol } : { protocols: [protocol] })
    });
    edit();
    await button(view(), '识别协议').props.onClick();
    assert.equal(field('API 协议').props.value, protocol);
    await save();
    const saved = changes[0].providers[0];
    assert.equal(saved.protocol, protocol);
    assert.equal(saved.auth?.mode, 'basic');
    for (const item of [saved, saved.modelOptions['model-1']]) {
      assert.equal(item?.output, undefined);
      assert.equal(item?.operations, undefined);
    }
  });

  test(kind + ' configures and locks only newly adopted models, keeping named rows intact', async () => {
    const { view, edit, field, save, changes } = await settingsHarness(kind, {
      provider: { names: { 'model-1': 'Original' }, modelOptions: { 'model-1': { locked: { input: true } } } },
      onModels: () => Response.json({
        models: ['model-1', 'extra'], names: { 'model-1': 'Remote', extra: 'Extra model' },
        detectedSnapshots: { extra: { matched: true, fields: { prompt: { path: 'prompt' } } } }
      })
    });
    edit();
    assert.equal(button(view(), '一键配置所有模型').props.disabled, true);
    await button(view(), '获取可用模型').props.onClick();
    const dialog = list(view(), (node) => node.props.role === 'dialog')[0];
    list(dialog, (node) => node.props.type === 'checkbox' && !node.props.checked)[0].props.onChange();
    button(view(), '更新列表').props.onClick();
    field('模型选项 2').props.onClick({ currentTarget: { focus() {} } });
    const input = list(view(), (node) => 'data-mo-image-input-settings' in node.props)[0];
    assert.equal(button(input, '一键配置').props.disabled, true);
    assert.equal(button(view(), '一键配置所有模型').props.disabled, true);
    await save();
    const saved = changes[0].providers[0];
    assert.deepEqual(saved.names, { 'model-1': 'Original', extra: 'Extra model' });
    assert.deepEqual(saved.modelOptions['model-1'].locked, { input: true });
    const extra = saved.modelOptions.extra;
    if (kind === 'image') assert.equal(extra.fields.prompt.path, 'prompt');
    else {
      assert.equal(extra.locked.input, true);
      if (kind === 'audio') assert.equal(extra.options.voice, 'alloy');
      else assert.equal(extra.options.duration, 4);
    }
  });

  test(kind + ' blocks early saves while parsing and ignores workflow replies after model rename', async () => {
    let finish;
    const protocol = kind === 'image' ? 'comfyui' : 'comfyui-' + kind;
    const workflow = '{"1":{"class_type":"Text","inputs":{"text":"{{prompt}}","volume":0.75}}}';
    const { view, edit, field, find, alerts, save, changes } = await settingsHarness(kind, {
      provider: { protocol, adapter: protocol, presetId: '', modelOptions: { 'model-1': { workflow } } },
      onConfigure: () => new Promise((done) => { finish = done; })
    });
    edit();
    const expand = () => field('模型选项 1').props.onClick({ currentTarget: { focus() {} } });
    expand();
    const pending = button(view(), '解析工作流').props.onClick();
    assert.equal(button(view(), '保存').props.disabled, true);
    await find((node) => node.type === 'form').props.onSubmit({ preventDefault() {} });
    assert.equal(changes.length, 0);
    assert.ok(!field('模型 ID 1').props.disabled);
    field('模型 ID 1').props.onChange({ target: { value: 'renamed' } });
    expand();
    assert.ok(!button(view(), '保存').props.disabled);
    assert.ok(!button(view(), '解析工作流').props.disabled);
    finish(Response.json({ error: 'stale workflow' }, { status: 500 }));
    await pending;
    assert.doesNotMatch(text(view()), /stale workflow/);
    await save();
    assert.deepEqual(alerts(), []);
    assert.equal(changes[0].providers[0].modelOptions.renamed.workflow, workflow);
  });

  test(kind + ' keeps model settings through an empty ID, a temporary collision and a reorder', async () => {
    const entry = { locked: { input: true }, canvasCapabilities: { mode: 'auto' } };
    const { field, edit, save, changes } = await settingsHarness(kind, { provider: {
      models: ['first-id', 'other'], names: { 'first-id': 'Model A', other: 'Model B' },
      modelOptions: { 'first-id': entry, other: { locked: { output: true } } }
    } });
    edit();
    const rename = (row, value) => field('模型 ID ' + row).props.onChange({ target: { value } });
    field('模型选项 1').props.onClick({ currentTarget: { focus() {} } });
    rename(1, 'other');
    assert.equal(field('模型选项 1').props['aria-expanded'], false);
    rename(1, '');
    rename(2, '');
    field('调整模型顺序 2').props.onKeyDown({ key: 'ArrowUp', preventDefault() {}, stopPropagation() {} });
    rename(1, 'renamed-b');
    rename(2, 'renamed-a');
    await save();
    const saved = changes[0].providers[0];
    assert.deepEqual(saved.models, ['renamed-b', 'renamed-a']);
    assert.deepEqual(saved.names, { 'renamed-b': 'Model B', 'renamed-a': 'Model A' });
    assert.deepEqual(saved.modelOptions['renamed-a'].locked, entry.locked);
    assert.deepEqual(saved.modelOptions['renamed-a'].canvasCapabilities, entry.canvasCapabilities);
    assert.deepEqual(saved.modelOptions['renamed-b'].locked, { output: true });
  });

  test(kind + ' keeps model settings across protocol changes and clears response overrides', async () => {
    const entry = {
      locked: { input: true }, canvasCapabilities: { mode: 'auto' },
      ...(kind === 'image' ? { operations: { generate: { output: 'openai-images' } } } :
        { promptOptimization: false, output: { responseType: 'binary' } })
    };
    const { view, edit, save, changes } = await settingsHarness(kind, { provider: { modelOptions: { 'model-1': entry } } });
    edit();
    pickMediaProtocol(view, kind === 'image' ? 'custom' : 'custom-' + kind);
    pickMediaProtocol(view, { image: 'openai-images', audio: 'openai-compatible-speech', video: 'openai-videos' }[kind]);
    await save();
    const saved = changes[0].providers[0].modelOptions['model-1'];
    assert.deepEqual(saved?.locked, entry.locked);
    assert.deepEqual(saved.canvasCapabilities, entry.canvasCapabilities);
    assert.equal(saved.promptOptimization, entry.promptOptimization);
    assert.equal(saved.operations, undefined);
    assert.equal(saved.output, undefined);
  });

  test(kind + ' reopens saved model inputs, locks and credentials through the host config store', async (t) => {
    const directory = await mkdtemp(path.join(tmpdir(), 'mo-settings-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const secrets = new Map();
    const credentials = () => ({
      set: (ref, value) => secrets.set(ref, value),
      resolve: (ref) => ({ value: secrets.get(ref) }),
      describe: (ref) => ({ configured: secrets.has(ref), source: 'store' })
    });
    const openStore = () => kind === 'image'
      ? createConfigStore({ configFile: path.join(directory, 'image.json'), ensureDirs() {}, logHost() {}, credentialsAccessor: credentials })
      : createMediaConfigStore({ directory, credentials, log() {} });
    const onConfigWrite = async ({ config }) => {
      const store = openStore();
      const saved = kind === 'image' ? await publicConfig(store, await saveConfigWithCredentials(store, config))
        : await store.save(kind, config);
      return Response.json({ config: saved });
    };
    const read = async () => {
      const store = openStore();
      return kind === 'image' ? publicConfig(store, await readConfig(store)) : (await store.get())[kind];
    };
    const inputs = { image: { fields: { prompt: { path: 'caption' } } }, audio: { options: { speed: 1.25 } },
      video: { options: { duration: 8 } } }[kind];
    const entry = { ...inputs, locked: { quality: true }, canvasCapabilities: { mode: 'auto' } };
    const first = await settingsHarness(kind, { active: 'auto', onConfigWrite, provider: { modelOptions: { 'model-1': entry } } });
    first.edit();
    pickMediaProtocol(first.view, kind === 'image' ? 'custom' : 'custom-' + kind);
    first.field('模型 ID 1').props.onChange({ target: { value: '  new-id  ' } });
    first.field('显示名称 1').props.onChange({ target: { value: 'New model' } });
    pickMediaProtocol(first.view, { image: 'openai-images', audio: 'openai-compatible-speech', video: 'openai-videos' }[kind]);
    first.find((node) => node.props.type === 'password').props.onChange({ target: { value: 'temporary-test-key' } });
    await first.save();
    assert.deepEqual(first.alerts(), []);
    const saved = await read();
    assert.deepEqual(saved.active, { providerId: 'first', model: 'auto' });
    assert.deepEqual(saved.providers[0].modelOptions, { 'new-id': entry });
    assert.doesNotMatch(JSON.stringify(saved), /temporary-test-key/);
    const reopened = await settingsHarness(kind, { [kind + 'Config']: saved, onConfigWrite });
    reopened.edit();
    assert.equal(reopened.field('模型 ID 1').props.value, 'new-id');
    assert.equal(reopened.field('显示名称 1').props.value, 'New model');
    const key = reopened.find((node) => node.props.type === 'password');
    assert.equal(key.props.value, '');
    assert.match(key.props.placeholder, /已保存/);
    await reopened.save();
    assert.deepEqual(reopened.alerts(), []);
    assert.doesNotMatch(JSON.stringify(reopened.changes), /temporary-test-key/);
    assert.deepEqual(await read(), saved);
  });

  test(kind + ' keeps Auto only while the selected provider has models', async () => {
    const { field, edit, save, changes } = await settingsHarness(kind, { active: 'auto' });
    edit();
    field('模型 ID 1').props.onChange({ target: { value: '  ' } });
    await save();
    assert.deepEqual(changes[0].active, { providerId: 'second', model: 'model-2' });
  });

  test(kind + ' settings wait for confirmation, keep drafts on failure and report each error once', async () => {
    let resolve;
    const pending = () => new Promise((done) => { resolve = done; });
    const { view, edit, save, field, remove, confirmDelete, alerts, changes } =
      await settingsHarness(kind, { onConfigWrite: pending });
    const failure = () => Response.json({ error: 'Write failed' }, { status: 503 });
    edit();
    field('模型 ID 1').props.onChange({ target: { value: 'edited' } });
    const firstSave = button(view(), '保存').props.onClick;
    firstSave();
    firstSave();
    await tick();
    assert.equal(changes.length, 1);
    assert.equal(remove('second').props.disabled, true);
    assert.equal(button(view(), '编辑').props.disabled, true);
    assert.equal(button(view(), '添加模型提供商').props.disabled, true);
    resolve(failure());
    await tick();
    assert.deepEqual(alerts(), ['Write failed']);
    assert.equal(field('模型 ID 1').props.value, 'edited');

    confirmDelete('second');
    await tick();
    assert.equal(remove('second').props.disabled, true);
    resolve(failure());
    await tick();
    assert.ok(remove('second'));
    assert.deepEqual(alerts(), ['Write failed']);
    assert.equal(field('模型 ID 1').props.value, 'edited');

    confirmDelete('second');
    await tick();
    resolve();
    await tick();
    assert.equal(remove('second'), undefined);
    assert.deepEqual(alerts(), []);
    assert.equal(field('模型 ID 1').props.value, 'edited');
    save();
    await tick();
    resolve();
    await tick();
    assert.equal(field('模型 ID 1'), undefined);
    assert.deepEqual(changes.at(-1).providers.map((item) => item.models), [['edited']]);
  });
}

test('image model adoption waits for pending rule configuration before saving', async () => {
  let finish;
  const { view, edit, save, changes } = await settingsHarness('image', {
    onModels: () => Response.json({ models: ['extra'] }),
    onConfigure: () => new Promise((done) => { finish = done; })
  });
  edit();
  await button(view(), '获取可用模型').props.onClick();
  list(view(), (node) => node.props.type === 'checkbox' && !node.props.checked)[0].props.onChange();
  button(view(), '更新列表').props.onClick();
  assert.equal(button(view(), '保存').props.disabled, true);
  await save();
  assert.equal(changes.length, 0);
  finish(Response.json({ rules: { extra: {} }, fields: { extra: { prompt: { path: 'caption' } } } }));
  await tick();
  await save();
  assert.equal(changes[0].providers[0].modelOptions.extra.fields.prompt.path, 'caption');
});

test('switching an image provider away from a legacy custom protocol persists the new choice', async () => {
  const { view, edit, save, changes } = await settingsHarness('image', {
    provider: { protocol: 'custom', adapter: 'custom', presetId: '' }
  });
  edit();
  pickMediaProtocol(view, 'openai-images');
  await save();
  const provider = changes[0].providers[0];
  assert.equal(provider.adapter, 'openai-images');
  assert.equal(provider.protocol, 'openai-images');
});

for (const [kind, protocol] of [['audio', 'elevenlabs'], ['video', 'runway']]) {
  test(kind + ' discards previous protocol candidates after the model list changes', async () => {
    const { find, view, edit, field } = await settingsHarness(kind, {
      onModels: () => Response.json({ protocols: [protocol], baseUrl: 'https://other.example' })
    });
    edit();
    const selected = field('API 协议').props.value;
    await button(view(), '识别协议').props.onClick();
    const choice = () => find((node) => node.props['data-media-candidate'] === protocol);
    const stale = choice();
    assert.ok(stale);
    field('模型 ID 1').props.onChange({ target: { value: 'updated-model' } });
    assert.equal(choice(), undefined);
    stale.props.onClick();
    assert.equal(field('API 协议').props.value, selected);
    assert.equal(field('模型 ID 1').props.value, 'updated-model');
    assert.equal(find((node) => node.props.type === 'url').props.value, 'https://test.example/v1');
  });
}

test('provider status includes required extra credentials even when the primary key is present', async () => {
  const preset = MEDIA_PRESETS['tencent-tts'];
  for (const configured of [false, true]) {
    const { find } = await settingsHarness('audio', { provider: {
      protocol: preset.id, presetId: preset.id, models: preset.models, baseUrl: preset.baseUrl,
      keyConfigured: true, credentials: { secretId: configured }
    } });
    const dot = find((node) => node.props.className?.includes('credentialDot'));
    assert.equal(dot.props['aria-label'] === '可用', configured);
    if (!configured) assert.match(dot.props['aria-label'], /Secret ?ID/i);
  }
});

test('saved key and extra credential hints follow the same provider origin', async () => {
  const preset = MEDIA_PRESETS['tencent-tts'];
  const { edit, find } = await settingsHarness('audio', { provider: {
    protocol: preset.id, presetId: preset.id, models: preset.models, baseUrl: preset.baseUrl,
    keyConfigured: true, credentials: { secretId: true }
  } });
  edit();
  const savedHints = () => [
    find((node) => node.props.type === 'password'),
    list(find((node) => node.props['data-mo-image-credential'] === 'secretId'), (node) => node.type === 'input')[0]
  ].map((node) => node.props.placeholder.includes('已保存'));
  const setUrl = (value) => find((node) => node.props.type === 'url').props.onChange({ target: { value } });
  assert.deepEqual(savedHints(), [true, true]);
  setUrl('https://another.example/v1');
  assert.deepEqual(savedHints(), [false, false]);
  setUrl(preset.baseUrl + '/other');
  assert.deepEqual(savedHints(), [true, true]);
});

function trigger(tree) {
  return list(tree, (node) => node.type === 'button' && 'data-mo-media-trigger' in node.props)[0];
}

function codexSettingsButton(tree) {
  return list(tree, (node) => node.type === 'button' && node.props['aria-label'] === '设置')[0];
}

function promptOptimization(tree) {
  return list(tree, (node) => node.props.type === 'checkbox' && node.props['aria-label'] === 'AI 提示词优化')[0];
}

test('all three editors occupy separate Settings rows with their original labels and icons', () => {
  const { registrations } = loadClient();
  const sections = registrations.filter(({ slot }) => slot.name === 'settings.section');
  assert.deepEqual(sections.map(({ slot }) => slot.label()), ['生图模型', '音频模型', '视频模型']);
  assert.equal(new Set(sections.map(({ slot }) => slot.id)).size, 3);
  for (const { slot } of sections) {
    const icon = registrations.find((entry) => entry.slot.name === 'settings.section.icon' && entry.slot.id === slot.id);
    assert.equal(icon.component({ size: 20 }).props.width, 20);
  }
});

function setupChatHarness(kind, { send, input, failCreate, listPresets } = {}) {
  const events = [];
  const conversation = { send: send || (prompt => events.push(prompt)), input };
  const services = {
    'remote.agentPresets': listPresets && { list: listPresets },
    sessions: {
      list: { getSnapshot: () => ({ byId: { old: { id: 'old', retainedBy: { mainView: 1 } } } }) },
      async create(opts) {
        events.push(['create', { ...opts }]);
        if (failCreate) throw new Error('offline');
        return 'new';
      },
      async using(id, options, callback) {
        events.push(['using', id]);
        return callback({ binding: { sessionId: id, ctx: { get: name => name === 'conversation' && conversation } } });
      }
    },
    workspaces: { list: { getSnapshot: () => ({ items: [{ workspaceId: 'current', sessionIds: ['old'] }] }) } },
    uiWorkspace: { openSession: id => events.push(['open', id]) }
  };
  const harness = loadClient({ services, close: () => events.push('close') });
  const view = () => harness.settings(kind);
  const dialog = () => list(view(), node => node.type === 'dialog')[0];
  const field = () => list(dialog(), node => node.type === 'input')[0];
  const fill = value => field().props.onChange({ target: { value } });
  const confirm = () => button(dialog(), '确认');
  return { ...harness, view, dialog, field, fill, confirm, events };
}

for (const [kind, title] of [['image', '生图模型'], ['audio', '音频模型'], ['video', '视频模型']]) {
  test(kind + ' setup assistant opens a fresh conversation and invokes the skill once', async () => {
    const { view, dialog, field, fill, confirm, events, writes } = setupChatHarness(kind);
    view();
    await tick();
    const header = list(view(), node => 'data-mo-image-update-header' in node.props)[0];
    const [heading, controls] = header.children;
    assert.equal(text(heading), title);
    const [assistant, help] = controls.children;
    assert.equal(assistant.props.className, button(view(), '编辑').props.className);
    assert.equal(assistant.children[0].type, 'svg');
    assert.equal(assistant.children[1], 'AI配置助手');
    assert.match(help.props.className, /helpButton/);
    assert.equal(help.children[0], '?');
    help.props.ref.current = { getBoundingClientRect: () => ({ left: 10, top: 25, bottom: 41 }) };
    help.props.onPointerEnter();
    const tip = list(view(), node => node.props.role === 'tooltip')[0];
    assert.equal(text(tip), 'AI配置助手可以指导小白快速配置模型，但需要消耗对话模型的额度');
    help.props.onPointerLeave();
    assistant.props.onClick();
    assert.match(text(dialog()), /提供商名称或网址/);
    assert.equal(confirm().props.disabled, true);
    const provider = kind === 'video' ? 'https://bridge.example/docs/clip' : 'MiniMax';
    fill('  ' + provider + '  ');
    field().props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: true } });
    assert.deepEqual(events, []);
    const click = confirm().props.onClick;
    await Promise.all([click(), click()]);
    assert.equal(dialog(), undefined);
    assert.deepEqual(events.slice(0, 4), [['create', { workspaceId: 'current' }], ['using', 'new'], ['open', 'new'], 'close']);
    assert.equal(events.length, 5);
    assert.ok(events[4].startsWith('/mo-model-setup '));
    assert.ok(events[4].includes(title) && events[4].includes(JSON.stringify(provider)));
    assert.match(events[4], /请勿替我跳转、读取或修改设置/);
    assert.deepEqual(writes, []);
  });
}

for (const [label, roster, expected] of [
  ['selectable', { presets: [{ id: 'ptc', isDefault: true }, { id: 'standard' }] }, 'standard'],
  ['hidden legacy', { presets: [{ id: 'ptc' }], legacyIds: ['standard'], unavailable: { standard: { id: 'standard' } } }, 'standard'],
  ['missing', { presets: [{ id: 'ptc' }] }, undefined],
  ['broken', { presets: [{ id: 'standard', broken: 'unavailable' }] }, undefined],
  ['offline', null, undefined]
]) {
  test(`setup uses a direct-tool session when standard is available (${label})`, async () => {
    const { view, fill, confirm, events } = setupChatHarness('image', {
      async listPresets() {
        if (!roster) throw new Error('offline');
        return { ok: true, value: roster };
      }
    });
    button(view(), 'AI配置助手').props.onClick();
    fill('Example Provider');
    await confirm().props.onClick();
    assert.deepEqual(events[0], ['create', { workspaceId: 'current', ...(expected && { agentPreset: expected }) }]);
    assert.equal(events.length, 5);
    assert.match(events[4], /^\/mo-model-setup /);
  });
}

test('setup cancels cleanly and keeps input on create failure', async () => {
  const { view, dialog, field, fill, confirm, events } = setupChatHarness('image', { failCreate: true });
  button(view(), 'AI配置助手').props.onClick();
  for (const value of ['  ', 'sk-example', 'https://relay.example/?api_key=private', 'example /mo-video-read now']) {
    fill(value);
    assert.equal(confirm().props.disabled, true);
    await confirm().props.onClick();
  }
  button(dialog(), '取消').props.onClick();
  assert.equal(dialog(), undefined);
  assert.deepEqual(events, []);
  button(view(), 'AI配置助手').props.onClick();
  assert.equal(field().props.value, '');
  fill('OpenAI');
  await confirm().props.onClick();
  assert.equal(field().props.value, 'OpenAI');
  assert.equal(confirm().props.disabled, false);
  assert.match(text(dialog()), /未能启动配置助手/);
  assert.equal(events.length, 1);
});

test('setup send failure keeps a retry draft only in the new conversation', async () => {
  let draft;
  const { view, field, fill, client } = setupChatHarness('audio', {
    send: async () => { throw new Error('offline'); },
    input: { requestDraftInitialization(binding, options) {
      draft = { id: binding.sessionId, ...options };
      return 'applied';
    } }
  });
  button(view(), 'AI配置助手').props.onClick();
  fill('ElevenLabs');
  field().props.onKeyDown({ key: 'Enter', preventDefault() {} });
  await tick();
  assert.equal(draft.id, 'new');
  assert.equal(draft.whenDraftExists, 'keep');
  assert.match(draft.prompt, /^\/mo-model-setup .*音频模型.*ElevenLabs/);
  assert.match(client.toastQueue.current().text, /点击发送/);
});

test('DSH Go can identify the Anything image settings and picker when the old image plugin registers its slots', () => {
  const { registrations } = loadClient();
  const imageRow = registrations.find(({ slot }) => slot.name === 'settings.section' && slot.inject().kind === 'image').slot;
  const picker = registrations.find(({ slot }) => slot.name === 'conversation.input.right').slot;
  const legacyRow = { name: 'settings.section', id: 'mo-image-models', label: () => '生图模型' };
  registrations.push({ slot: legacyRow });
  assert.notEqual(imageRow.id, legacyRow.id);
  assert.equal(imageRow.label(), '生图模型 · Anything');
  assert.equal(picker.id, 'mo-anything-model-seat');
  assert.equal(picker.label(), '多媒体模型');
});

test('DSH Go settings show loading again during retry and then reach each editor', async () => {
  for (const kind of ['image', 'audio', 'video']) {
    const failFirstConfig = kind === 'image' ? '/api/mo-image/config' : '/api/mo-anything/config';
    const { settings } = loadClient({ islandForm: 'page', failFirstConfig });
    const page = () => settings(kind);
    assert.match(text(page()), /正在加载模型/);
    await tick();
    assert.match(text(page()), /Settings unavailable/);
    button(page(), '重试').props.onClick();
    assert.match(text(page()), /正在加载模型/);
    assert.doesNotMatch(text(page()), /Settings unavailable/);
    await tick();
    assert.equal(page().props['data-mo-media-settings'], kind);
    assert.match(text(page()), new RegExp(kind + ' provider', 'i'));
  }
  const { settings } = loadClient({ islandForm: 'page' });
  assert.equal(settings('audio').props['data-mo-media-settings'], 'audio');
  await tick();
  assert.match(text(settings('audio')), /Audio provider/);
  assert.equal(settings('video').props['data-mo-media-settings'], 'video');
  assert.match(text(settings('video')), /Video provider/);
  button(settings('video'), '编辑').props.onClick();
  assert.equal(list(settings('video'), (node) => node.type === 'form').length, 1);
});

test('DSH Go chat panel shows the picker in the panel and saves a model added in another view', async () => {
  const { seat, portals, writes, setHostMedia } = loadClient({ islandForm: 'panel', codexSelector: true });
  const initial = seat();
  assert.equal(text(trigger(initial)).trim(), '多媒体模型');
  assert.equal(portals.length, 0);
  await tick();
  setHostMedia('audio', { ...audio, providers: [{ ...audio.providers[0], models: ['audio-1', 'audio-2', 'audio-3'] }] });
  trigger(seat()).props.onClick();
  const menu = () => list(seat(), (node) => node.props['data-mo-media-inline-menu'] === '')[0];
  assert.match(text(menu()), /正在加载模型/);
  assert.equal(portals.length, 0);
  await tick();
  button(menu(), '音频').props.onClick();
  button(menu(), '模型').props.onClick();
  assert.ok(button(menu(), 'Audio 3'));
  button(menu(), 'Audio 3').props.onClick();
  await tick();
  assert.deepEqual(writes[0].config.active, { providerId: 'audio1', model: 'audio-3' });
  assert.equal(menu(), undefined);
});

test('the icon opens categories, then settings, then the searchable model list', async () => {
  const audioConfig = { ...audio, providers: [{ ...audio.providers[0], credentials: { appId: true, apiSecret: false } }] };
  const { seat, writes } = loadClient({ audioConfig });
  let tree = seat();
  const iconButton = trigger(tree);
  assert.equal(iconButton.props['aria-label'], '多媒体模型');
  assert.equal(text(iconButton).trim(), '');
  const glyph = list(iconButton, (node) => node.type === 'svg' && 'data-mo-media-icon' in node.props)[0];
  assert.ok(glyph);
  assert.match(list(glyph, (node) => node.type === 'rect')[0].props.transform, /^rotate\(45 /);
  const arrow = (button) => list(button, (node) => node.type === 'NativeChevronDown')[0];
  assert.match(arrow(iconButton).props.className, /_chevron$/);
  assert.equal(arrow(iconButton).props['aria-hidden'], 'true');
  await tick();
  iconButton.props.onClick();
  tree = seat();
  assert.match(arrow(trigger(tree)).props.className, /_chevronOpen$/);
  assert.equal(list(tree, (node) => node.props.role === 'searchbox').length, 0);
  assert.deepEqual(list(tree, (node) => node.props.role === 'menuitem').map((node) => node.children.slice(0, 2).map(text)),
    [['图像', 'Example image'], ['音频', 'Audio 1'], ['视频', 'Video 1']]);
  button(tree, '视频').props.onClick();
  tree = seat();
  assert.equal(list(tree, (node) => node.props.role === 'searchbox' || node.props.role === 'menuitemradio').length, 0);
  assert.ok(button(tree, '视频配置'));
  assert.doesNotMatch(text(tree), /尺寸|时长/);
  button(tree, '模型').props.onClick();
  tree = seat();
  assert.ok(button(tree, 'Video 1').props['aria-checked']);
  assert.doesNotMatch(text(tree), /Audio 2/);
  const modelBack = button(tree, '返回');
  assert.equal(modelBack.props.style.flexShrink, 0);
  modelBack.props.onClick();
  button(seat(), '视频配置').props.onClick();
  assert.ok(button(seat(), '尺寸'));
  assert.ok(button(seat(), '时长（秒）'));
  assert.equal(list(seat(), (node) => 'data-mo-media-setting' in node.props).length, 0);
  button(seat(), '返回').props.onClick();
  button(seat(), '返回').props.onClick();
  button(seat(), '音频').props.onClick();
  tree = seat();
  assert.ok(button(tree, '音频配置'));
  button(tree, '模型').props.onClick();
  tree = seat();
  assert.equal(button(tree, 'Audio 2').props['aria-checked'], false);
  const search = list(tree, (node) => node.props.role === 'searchbox')[0];
  search.props.onChange({ target: { value: 'audio-2' } });
  tree = seat();
  assert.doesNotMatch(text(tree), /Audio 1/);
  button(tree, 'Audio 2').props.onClick();
  await tick();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].kind, 'audio');
  assert.deepEqual(writes[0].config.active, { providerId: 'audio1', model: 'audio-2' });
  assert.equal(Object.hasOwn(writes[0].config.providers[0], 'credentials'), false);
  assert.equal(Object.hasOwn(writes[0].config.providers[0], 'keyConfigured'), false);
  assert.equal(trigger(seat()).props['aria-expanded'], false);
  trigger(seat()).props.onClick();
  assert.equal(text(button(seat(), '音频').children[1]), 'Audio 2');
});

test('category summaries distinguish image Auto from empty or stale model selections', async () => {
  const { seat } = loadClient({
    imageConfig: { ...image, active: { ...image.active, model: 'auto' } },
    audioConfig: { ...audio, active: { providerId: '', model: '' } },
    videoConfig: { ...video, active: { ...video.active, model: 'deleted-video' } }
  });
  seat();
  await tick();
  trigger(seat()).props.onClick();
  const tree = seat();
  assert.deepEqual(list(tree, (node) => node.props.role === 'menuitem').map((node) => text(node.children[1])),
    ['自动', '未配置', '未配置']);
});

test('a media save sends explicit credential edits only for the edited provider', async () => {
  const preset = MEDIA_PRESETS['tencent-tts'];
  const audioConfig = {
    ...audio,
    providers: ['tts-one', 'tts-two'].map((id) => ({
      id, name: id, presetId: preset.id, protocol: preset.id, baseUrl: preset.baseUrl, models: preset.models,
      keyConfigured: true, credentials: { secretId: true }, options: {}
    }))
  };
  const { settings, writes } = loadClient({ audioConfig });
  settings('audio');
  await tick();
  button(settings('audio'), '编辑').props.onClick();

  const field = list(settings('audio'), (node) => node.props['data-mo-image-credential'] === 'secretId')[0];
  const input = list(field, (node) => node.type === 'input')[0];
  input.props.onChange({ target: { value: 'updated-secret-id' } });
  await list(settings('audio'), (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });

  const [edited, untouched] = writes[0].config.providers;
  assert.deepEqual(edited.credentials, { secretId: 'updated-secret-id' });
  assert.equal(Object.hasOwn(untouched, 'credentials'), false);
});

test('media options save on selection or input confirmation and can reset to provider defaults', async () => {
  const { seat, writes } = loadClient();
  seat();
  await tick();
  trigger(seat()).props.onClick();
  button(seat(), '视频').props.onClick();
  button(seat(), '视频配置').props.onClick();
  button(seat(), '尺寸').props.onClick();
  const options = () => list(seat(), (node) => 'data-mo-media-setting' in node.props)[0];
  const selects = () => list(options(), (node) => node.type === 'select');
  const back = () => button(seat(), '返回').props.onClick();
  assert.equal(selects().length, 2);
  assert.deepEqual(selects().map((control) => control.props.value), ['16:9', '720P']);
  assert.ok(selects().every((control) => !list(control, (node) => node.type === 'option' && node.props.value === '').length));
  assert.ok(!list(options(), (node) => node.type === 'button' && node.props.type === 'submit').length);
  await selects()[0].props.onChange({ target: { value: '9:16' } });
  assert.equal(writes[0].kind, 'video');
  assert.deepEqual(writes[0].config.providers[0].options, { duration: 8 });
  assert.deepEqual(writes[0].config.providers[0].modelOptions['video-1'].options, { ratio: '9:16' });
  await selects()[1].props.onChange({ target: { value: '1080P' } });
  const size = { ratio: '9:16', resolution: '1080P' };
  assert.deepEqual(writes[1].config.providers[0].modelOptions['video-1'].options, size);
  assert.deepEqual(writes[1].config.active, { providerId: 'video1', model: 'video-1' });
  back();
  assert.match(text(button(seat(), '尺寸')), /9:16 · 1080P/);

  button(seat(), '时长（秒）').props.onClick();
  const numberInput = () => list(options(), (node) => node.type === 'input' && node.props.type === 'number')[0];
  const input = numberInput();
  assert.equal(input.props.value, 8);
  assert.equal(input.props.step, 1);
  const editNumber = (value) => numberInput().props.onChange({ target: { value } });
  const confirmNumber = (value, valid = true) => numberInput().props.onBlur({
    currentTarget: { value, valueAsNumber: Number(value), validity: { valid } }
  });
  editNumber('16');
  await confirmNumber('16', false);
  assert.equal(writes.length, 2);
  editNumber('11');
  await tick();
  assert.equal(writes.length, 2);
  await confirmNumber('11');
  assert.deepEqual(writes[2].config.providers[0].modelOptions['video-1'].options, { ...size, duration: 11 });
  back();
  assert.match(text(button(seat(), '时长（秒）')), /11/);

  button(seat(), '时长（秒）').props.onClick();
  editNumber('');
  await confirmNumber('');
  assert.deepEqual(writes[3].config.providers[0].modelOptions['video-1'].options, size);
  back();
  assert.match(text(button(seat(), '时长（秒）')), /8/);

  back();
  back();
  button(seat(), '音频').props.onClick();
  assert.doesNotMatch(text(seat()), /音色|语速/);
  button(seat(), '音频配置').props.onClick();
  assert.equal(options(), undefined);
  assert.ok(button(seat(), '音色'));
  button(seat(), '语速').props.onClick();
  assert.equal(options().props['aria-label'], '语速');
  assert.doesNotMatch(text(options()), /音色/);
  assert.equal(numberInput().props.min, 0.5);
  editNumber('1.25');
  await confirmNumber('1.25');
  assert.equal(writes[4].kind, 'audio');
  assert.deepEqual(writes[4].config.providers[0].modelOptions['audio-1'].options, { speed: 1.25 });
  back();
  assert.match(text(button(seat(), '语速')), /1.25/);

  button(seat(), '音色').props.onClick();
  const voiceAuto = list(options(), (node) => node.props['aria-label'] === '自动选择音色')[0];
  await voiceAuto.props.onChange({ target: { checked: true } });
  assert.deepEqual(writes[5].config.providers[0].modelOptions['audio-1'].options, { speed: 1.25, voice: null });
  back();
  assert.match(text(button(seat(), '音色')), /自动/);
  back();
  assert.ok(button(seat(), '音频配置'));
});

test('the picker delegates both video size fields together and saves other options independently', async () => {
  const { seat, writes } = loadClient();
  seat();
  await tick();
  trigger(seat()).props.onClick();
  button(seat(), '视频').props.onClick();
  button(seat(), '视频配置').props.onClick();
  const options = () => list(seat(), (node) => 'data-mo-media-setting' in node.props)[0];
  const back = () => button(seat(), '返回').props.onClick();
  const control = (label) => list(options(), (node) => node.props['aria-label'] === label
    && ['select', 'input'].includes(node.type))[0];
  const setAuto = (label, checked) => control('自动选择' + label).props.onChange({ target: { checked } });
  const setSizeAuto = (checked) => control('自动尺寸').props.onChange({ target: { checked } });

  button(seat(), '尺寸').props.onClick();
  assert.deepEqual(list(options(), (node) => node.props.type === 'checkbox').map((node) => node.props['aria-label']), ['自动尺寸']);
  await control('宽高比').props.onChange({ target: { value: '9:16' } });
  await control('分辨率').props.onChange({ target: { value: '1080P' } });
  await setSizeAuto(true);
  assert.deepEqual(writes[2].config.providers[0].modelOptions['video-1'].options, { ratio: null, resolution: null });
  assert.equal(control('宽高比').props.disabled, true);
  assert.equal(control('分辨率').props.disabled, true);
  await setSizeAuto(false);
  assert.equal(control('宽高比').props.disabled, false);
  assert.equal(control('分辨率').props.disabled, false);
  assert.equal(control('宽高比').props.value, '9:16');
  assert.equal(control('分辨率').props.value, '1080P');
  await setSizeAuto(true);
  back();
  assert.equal(text(button(seat(), '尺寸').children[1]), '自动');
  button(seat(), '时长（秒）').props.onClick();
  await setAuto('时长（秒）', true);
  assert.equal(control('时长（秒）').props.disabled, true);
  back();
  assert.match(text(button(seat(), '时长（秒）')), /自动/);
  back();
  button(seat(), '提示词设置').props.onClick();
  await promptOptimization(seat()).props.onChange({ target: { checked: false } });

  const provider = writes.at(-1).config.providers[0];
  assert.deepEqual(provider.options, { duration: 8 });
  assert.deepEqual(provider.modelOptions['video-1'], {
    options: { ratio: null, resolution: null, duration: null }, promptOptimization: false
  });
});

test('saved mixed video size options show a mixed checkbox until the user chooses a shared setting', async () => {
  const videoConfig = {
    ...video,
    providers: [{
      ...video.providers[0],
      modelOptions: { 'video-1': { options: { ratio: null, resolution: '1080P' } } }
    }]
  };
  const { seat, writes } = loadClient({ videoConfig });
  seat();
  await tick();
  trigger(seat()).props.onClick();
  button(seat(), '视频').props.onClick();
  button(seat(), '视频配置').props.onClick();
  button(seat(), '尺寸').props.onClick();
  const auto = list(seat(), (node) => node.props['aria-label'] === '自动尺寸')[0];
  assert.equal(auto.props['aria-checked'], 'mixed');
  const input = {};
  auto.props.ref(input);
  assert.equal(input.indeterminate, true);
  assert.equal(writes.length, 0);

  await auto.props.onChange({ target: { checked: true } });
  assert.deepEqual(writes[0].config.providers[0].modelOptions['video-1'].options, { ratio: null, resolution: null });
});

test('a video protocol that uses size for resolution shares the same automatic setting', async () => {
  const model = 'viduq1-text';
  const videoConfig = {
    providers: [{ id: 'vidu', name: 'Vidu', presetId: 'zhipu-video', models: [model], options: {} }],
    active: { providerId: 'vidu', model }
  };
  const { seat, writes } = loadClient({ videoConfig });
  seat();
  await tick();
  trigger(seat()).props.onClick();
  button(seat(), '视频').props.onClick();
  button(seat(), '视频配置').props.onClick();
  assert.doesNotMatch(text(seat()), /分辨率/);
  button(seat(), '尺寸').props.onClick();
  assert.deepEqual(list(seat(), (node) => node.type === 'select').map((node) => node.props['aria-label']), ['分辨率', '宽高比']);
  await list(seat(), (node) => node.props['aria-label'] === '自动尺寸')[0].props.onChange({ target: { checked: true } });
  assert.deepEqual(writes[0].config.providers[0].modelOptions[model].options, { size: null, ratio: null });
});

function pickMediaProtocol(tree, value) {
  const select = () => list(tree(), (node) => node.type === 'select' && 'data-mo-image-protocol' in node.props)[0];
  const has = (id) => list(select(), (node) => node.type === 'option' && node.props.value === id).length > 0;
  const pick = (id) => select().props.onChange({ target: { value: id }, currentTarget: { value: id } });
  if (!has(value)) {
    assert.ok(has('__more__'), 'missing More protocols entry for ' + value);
    pick('__more__');
  }
  assert.ok(has(value), 'protocol available in the dropdown: ' + value);
  pick(value);
}

test('audio provider setup loads its preset catalog and leaves a saved key out of edit payloads', async () => {
  const { settings, writes } = loadClient();
  settings('audio');
  await tick();
  button(settings('audio'), '编辑').props.onClick();
  let tree = settings('audio');
  const form = list(tree, (element) => element.type === 'form')[0];
  assert.doesNotMatch(text(form), /API 协议|Movies preset/);
  assert.equal(list(form, (element) => element.type === 'a' && element.props.href === 'https://audio.test/').length, 0);
  const secret = list(form, (element) => element.type === 'input' && element.props.type === 'password')[0];
  assert.equal(secret.props.value, '');
  assert.doesNotMatch(text(form), /清除已保存的 API 密钥/);
  form.props.onSubmit({ preventDefault() {} });
  await tick();
  assert.equal(writes.length, 1);
  assert.equal(Object.hasOwn(writes[0].config.providers[0], 'apiKey'), false);
  assert.equal(writes[0].config.providers[0].protocol, 'speech');
  button(settings('audio'), '添加模型提供商').props.onClick();
  tree = settings('audio');
  const select = list(tree, (element) => element.type === 'select')[0];
  select.props.onChange({ target: { value: 'speech' } });
  const draft = settings('audio');
  assert.doesNotMatch(text(draft), /API 协议/);
  const website = list(draft, (element) => element.type === 'a' && element.props.href === 'https://audio.test/')[0];
  assert.equal(text(website), '获取 API Key');
  const modelId = list(draft, (element) => element.props['aria-label'] === '模型 ID 1')[0];
  assert.equal(modelId.props.value, 'narrator-1');
});

test('audio and video expose their native API presets under local models', async () => {
  const { settings, writes } = loadClient();
  for (const [kind, expected] of [
    ['audio', ['comfyui-audio', 'kokoro-speech', 'gpt-sovits-speech', 'cosyvoice-speech', 'ace-step-music',
      'localai-speech', 'localai-music', 'localai-sound-effects', 'vllm-omni-speech', 'vllm-omni-audio']],
    ['video', ['comfyui-video', 'localai-video', 'vllm-omni-video', 'sglang-video']]
  ]) {
    settings(kind);
    await tick();
    button(settings(kind), '添加模型提供商').props.onClick();
    button(settings(kind), '本地模型').props.onClick();
    const form = () => list(settings(kind), (node) => node.type === 'form')[0];
    const selector = list(form(), (node) => node.type === 'select')[0];
    assert.deepEqual(list(selector, (node) => node.type === 'option').map((node) => node.props.value), expected);
    const id = kind === 'audio' ? 'kokoro-speech' : 'sglang-video';
    selector.props.onChange({ target: { value: id } });
    assert.equal(list(form(), (node) => node.type === 'input' && node.props.type === 'url')[0].props.value, MEDIA_PRESETS[id].baseUrl);
    assert.match(text(form()), /部署文档/);
    assert.doesNotMatch(text(form()), /解析工作流/);
    form().props.onSubmit({ preventDefault() {} });
    await tick();
    assert.equal(writes.at(-1).config.providers.at(-1).presetId, id);
  }
});

test('video setup exposes the local workflow and custom API editors through the shared add modes', async () => {
  const { settings, writes } = loadClient();
  settings('video');
  await tick();
  button(settings('video'), '添加模型提供商').props.onClick();
  button(settings('video'), '本地模型').props.onClick();
  const form = () => list(settings('video'), (node) => node.type === 'form')[0];
  const controls = (tag) => list(form(), (node) => node.type === tag);
  const change = (node, value) => node.props.onChange({ target: { value } });
  const labeled = (label) => list(form(), (node) => node.props['aria-label'] === label)[0];
  assert.equal(controls('select')[0].props.value, 'comfyui-video');
  assert.doesNotMatch(text(form()), /API 协议/);
  assert.equal(controls('input').find((node) => node.props.type === 'url').props.value, 'http://127.0.0.1:8188');
  const workflow = '{"1":{"class_type":"Text","inputs":{"text":"{{prompt}}","volume":0.75,"checkpoint":"{{model}}","width":1280,"quality":"draft"}}}';
  button(form(), '添加模型').props.onClick();
  change(labeled('模型 ID 1'), 'local-video');
  change(labeled('显示名称 1'), 'Local video');
  labeled('模型选项 1').props.onClick({ currentTarget: { focus() {} } });
  assert.match(text(form()), /\{\{prompt\}\}/);
  assert.equal(list(form(), (node) => 'data-mo-image-input-settings' in node.props).length, 1);
  assert.equal(controls('textarea')[0].props.disabled, true);
  list(form(), (node) => 'data-mo-image-params-lock' in node.props)[0].props.onClick();
  assert.equal(controls('textarea')[0].props.disabled, false);
  change(controls('textarea')[0], workflow);
  const inputSection = () => list(form(), (node) => 'data-mo-image-input-settings' in node.props)[0];
  await button(inputSection(), '解析工作流').props.onClick();
  const workflowTable = list(form(), (node) => node.props['data-param-table'] === 'common')[0];
  assert.deepEqual(list(workflowTable, (node) => node.type === 'input').map((node) => node.props.value),
    ['text', '{{prompt}}', '提示词', 'volume', '0.75', '1 · Text']);
  const workflowModel = list(inputSection(), (node) => node.props['data-param-box'] === 'model')[0];
  const workflowBinding = list(workflowModel, (node) => node.type === 'input' && 'data-media-model-binding' in node.props)[0];
  assert.match(workflowBinding.props.value, /checkpoint/);
  assert.equal(workflowBinding.props.readOnly, true);
  const workflowGroup = (group) => list(inputSection(), (node) => node.props['data-param-box'] === group)[0];
  const fieldIn = (group, role) => list(workflowGroup(group), (node) => node.props['data-param-field'] === role)[0];
  assert.equal(fieldIn('size', 'name').props.value, 'width');
  assert.equal(fieldIn('quality', 'name').props.value, 'quality');
  change(fieldIn('size', 'default'), '1920');
  const workflowField = (label) => list(list(inputSection(), (node) =>
    node.props['data-param-table'] === 'common')[0], (node) => node.props['aria-label'] === label)[0];
  assert.equal(workflowField('暴露 1').props['aria-pressed'], 'true');
  assert.equal(workflowField('暴露 1').props.disabled, true);
  assert.equal(workflowField('删除参数 1'), undefined);
  change(workflowField('默认值 2'), '0.5');
  workflowField('暴露 2').props.onClick();
  assert.equal(workflowField('暴露 2').props['aria-pressed'], 'true');
  workflowField('锁定该键 2').props.onClick();
  assert.equal(workflowField('锁定该键 2').props['aria-pressed'], 'true');
  assert.equal(labeled('返回格式').props.disabled, true);
  assert.equal(labeled('返回格式').props.value, '');
  const outputLock = list(form(), (node) => node.props['data-lock-key'] === 'operations')[0];
  outputLock.props.onClick();
  assert.equal(labeled('返回格式').props.disabled, false);
  change(labeled('返回格式'), 'url');
  change(labeled('JSON 响应字段路径'), 'outputs.2.video.0.url');
  await form().props.onSubmit({ preventDefault() {} });
  const local = writes[0].config.providers.at(-1);
  assert.equal(local.protocol, 'comfyui-video');
  assert.equal(local.presetId, 'comfyui-video');
  assert.deepEqual(JSON.parse(local.modelOptions['local-video'].workflow),
    { 1: { class_type: 'Text', inputs: { text: '{{prompt}}', volume: 0.5, checkpoint: '{{model}}', width: 1920, quality: 'draft' } } });
  assert.deepEqual(local.modelOptions['local-video'].output, { responseType: 'url', responsePath: 'outputs.2.video.0.url' });
  assert.deepEqual(local.modelOptions['local-video'].exposedParams, ['1.volume']);
  assert.deepEqual(local.modelOptions['local-video'].lockedParams, ['1.volume']);
  assert.deepEqual(local.modelOptions['local-video'].locked, { input: false, output: false });
  assert.equal(Object.hasOwn(local.modelOptions['local-video'], 'workflowParams'), false);
  assert.equal(local.names['local-video'], 'Local video');

  button(settings('video'), '添加模型提供商').props.onClick();
  button(settings('video'), '自定义模型 API').props.onClick();
  change(controls('input').find((node) => node.props.type === 'url'), 'https://custom.test/v1');
  pickMediaProtocol(form, 'runway');
  const protocolField = list(form(), (node) => 'data-mo-protocol-field' in node.props)[0];
  assert.equal(list(protocolField, (node) => node.type === 'a').length, 0);
  const routeHelp = list(protocolField, (node) => 'data-route-help' in node.props)[0];
  assert.match(routeHelp.props['aria-description'], /\/text_to_video/);
  assert.match(routeHelp.props['aria-description'], /请求地址/);
  assert.doesNotMatch(routeHelp.props['aria-description'], /文生图|图生图/);
  assert.equal(controls('input').some((node) => /^route-/.test(node.props.name || '')), false);

  pickMediaProtocol(form, 'custom-video');
  change(controls('input').find((node) => node.props.placeholder === '/generate'), '/clips');
  const isResponseType = (node) => node.type === 'select' && list(node, (option) =>
    option.type === 'option' && option.props.value === 'base64').length > 0;
  const responseType = () => list(form(), isResponseType)[0];
  const order = list(form(), () => true);
  const at = (predicate) => order.findIndex(predicate);
  const endpoints = [
    at((node) => node.props['aria-label'] === 'API 协议'),
    at((node) => node.props.placeholder === '/generate'),
    at((node) => node.props.name === 'route-models'),
    at(isResponseType),
    at((node) => /_modelCatalog$/.test(node.props.className || ''))
  ];
  assert.ok(endpoints.every((index, offset) => index >= 0 && (offset === 0 || index > endpoints[offset - 1])));
  assert.equal(responseType().props.value, '');
  await form().props.onSubmit({ preventDefault() {} });
  assert.equal(writes.length, 1);
  assert.match(text(form()), /请选择视频返回格式/);
  change(responseType(), 'base64');
  assert.ok(controls('input').some((node) => node.props.placeholder === 'data.0.b64_json'));
  change(responseType(), 'binary');
  button(form(), '添加模型').props.onClick();
  change(labeled('模型 ID 1'), 'custom-clip');
  labeled('模型选项 1').props.onClick({ currentTarget: { focus() {} } });
  assert.equal(list(form(), (node) => node.props['data-mo-image-output-settings'] === 'custom-clip').length, 1);
  const panel = () => list(form(), (node) => 'data-mo-image-input-settings' in node.props)[0];
  const reference = list(panel(), (node) => node.props['data-param-box'] === 'image')[0];
  assert.equal(reference.type, 'div');
  assert.equal(labeled('参考图输入'), undefined);
  labeled('支持参考图').props.onChange({ target: { checked: true } });
  assert.equal(labeled('参考图输入').props.value, 'data-url');
  const inherited = list(panel(), (node) => node.props['data-param-field'] === 'default')[0];
  assert.equal(inherited.props.disabled, true);
  await button(form(), '一键配置所有模型').props.onClick();
  assert.match(text(form()), /已填充 1 个模型的输入设置/);
  assert.equal(button(panel().children[0], '一键配置').props.disabled, true);
  list(panel().children[0], (node) => 'data-mo-image-params-lock' in node.props)[0].props.onClick();
  await button(panel().children[0], '一键配置').props.onClick();
  assert.match(text(list(form(), (node) => 'data-rule-notice' in node.props)[0]), /已保留当前输入设置/);
  const table = () => list(panel(), (node) => node.props['data-param-table'] === 'common')[0];
  const rowField = (label) => list(table(), (node) => node.props['aria-label'] === label)[0];
  const modelBox = () => list(panel(), (node) => node.props['data-param-box'] === 'model')[0];
  const modelBinding = () => list(modelBox(), (node) => node.type === 'input' && 'data-media-model-binding' in node.props)[0];
  assert.deepEqual(list(table(), (node) => node.type === 'input').map((node) => node.props.value),
    ['prompt', '{{prompt}}', '提示词']);
  assert.equal(modelBinding().props.value, 'model');
  assert.equal(modelBinding().props.disabled, false);
  change(modelBinding(), 'model_id');
  assert.doesNotMatch(text(table()), /自动尺寸|时长|分辨率/);
  const special = list(panel(), node => node.props['data-mo-special-inputs'] !== undefined);
  assert.equal(special.length, 1);
  assert.equal(list(special[0], node => node.props['data-mo-canvas-mode'] !== undefined).length, 1);
  assert.equal(list(special[0], node => node.props['data-param-table'] === 'common').length, 0);
  assert.equal(rowField('暴露 1').props['aria-pressed'], 'true');
  assert.equal(rowField('暴露 1').props.disabled, true);
  assert.equal(rowField('删除参数 1'), undefined);
  assert.equal(rowField('默认值 1').props.disabled, true);
  assert.equal(rowField('参数名 1').props.disabled, false);
  button(panel(), '添加参数').props.onClick();
  const rows = () => list(table(), (node) => node.props['data-param-grid'] === 'params:row');
  rowField('删除参数 2').props.onClick();
  assert.equal(rows().length, 2);
  rowField('确认删除？ 2').props.onClick();
  assert.equal(rows().length, 1);
  button(panel(), '添加参数').props.onClick();
  change(rowField('参数名 2'), 'prompt');
  await form().props.onSubmit({ preventDefault() {} });
  assert.equal(writes.length, 1);
  assert.match(text(form()), /参数名是否重复或为空/);
  change(rowField('参数名 2'), 'frame');
  change(rowField('类型 2'), 'json');
  change(rowField('默认值 2'), '{"image": "{{image}}", "duration": 5, "loop": false}');
  await button(panel().children[0], '一键配置').props.onClick();
  assert.match(text(list(form(), (node) => 'data-rule-notice' in node.props)[0]), /已保留当前输入设置/);
  button(panel(), 'JSON 请求体').props.onClick();
  const rawBody = list(panel(), (node) => node.props['aria-label'] === 'JSON 请求体')[0];
  const payload = JSON.parse(rawBody.props.value);
  assert.equal(payload.frame.image, '{{image}}');
  change(rawBody, JSON.stringify({ ...payload, width: 1280, quality: 'production', image: '{{image}}' }));
  button(panel(), '常规').props.onClick();
  assert.deepEqual(payload.frame, { image: '{{image}}', duration: 5, loop: false });
  assert.equal(rowField('默认值 2'), undefined);
  const fieldsFor = (name) => list(panel(), (node) => node.props['data-param-box'] === name)[0];
  assert.equal(list(fieldsFor('size'), (node) => node.props['data-param-field'] === 'name')[0].props.value, 'width');
  assert.equal(list(fieldsFor('quality'), (node) => node.props['data-param-field'] === 'name')[0].props.value, 'quality');
  const imageBindings = list(fieldsFor('image'), (node) => 'data-media-reference-binding' in node.props);
  assert.deepEqual(imageBindings.map(node => node.props.value), ['frame', 'image']);
  const imageBinding = imageBindings[1];
  assert.equal(imageBinding.props.value, 'image');
  change(imageBinding, 'source_image');
  assert.equal(rowField('暴露 2'), undefined);
  button(panel(), '添加参数').props.onClick();
  change(rowField('参数名 2'), 'n');
  change(rowField('类型 2'), 'number');
  change(rowField('默认值 2'), '1');
  rowField('暴露 2').props.onClick();
  rowField('锁定该键 2').props.onClick();
  change(rowField('参数名 2'), 'batch');
  assert.equal(rowField('锁定该键 2').props['aria-pressed'], 'true');
  assert.equal(rowField('暴露 2').props['aria-pressed'], 'true');
  await form().props.onSubmit({ preventDefault() {} });
  const custom = writes[1].config.providers.at(-1);
  assert.equal(custom.presetId, '');
  assert.equal(custom.protocol, 'custom-video');
  assert.equal(custom.request.path, '/clips');
  assert.equal(custom.request.responseType, 'binary');
  assert.equal(Object.hasOwn(custom.request, 'format'), false);
  assert.deepEqual(custom.models, ['custom-clip']);
  assert.equal(custom.modelOptions['custom-clip'].imageInput, 'data-url');
  assert.deepEqual(Object.keys(custom.modelOptions['custom-clip'].request).sort(), ['body', 'path']);
  assert.deepEqual(JSON.parse(custom.modelOptions['custom-clip'].request.body),
    { model_id: '{{model}}', prompt: '{{prompt}}', frame: { image: '{{image}}', duration: 5, loop: false },
      width: 1280, quality: 'production', source_image: '{{image}}', batch: 1 });
  assert.deepEqual(custom.modelOptions['custom-clip'].exposedParams, ['batch']);
  assert.deepEqual(custom.modelOptions['custom-clip'].lockedParams, ['batch']);
});

test('custom audio and video use one return format selector and keep parameters in model options', async () => {
  const body = '{"model":"{{model}}","prompt":"{{prompt}}","batch":2}';
  for (const kind of ['audio', 'video']) {
    const protocol = 'custom-' + kind;
    const provider = {
      id: protocol, name: protocol, protocol, baseUrl: 'https://custom.test/v1', models: ['sample'],
      request: { path: '/generate', body, responseType: 'binary' }
    };
    const config = { providers: [provider], active: { providerId: provider.id, model: 'sample' } };
    const { settings, writes } = loadClient({ [kind + 'Config']: config });
    const view = () => settings(kind);
    view();
    await tick();
    button(view(), '编辑').props.onClick();
    const form = () => list(view(), (node) => node.type === 'form')[0];
    const labeled = (tree, label) => list(tree, (node) => node.props['aria-label'] === label)[0];
    const change = (node, value) => node.props.onChange({ target: { value } });
    const returnFormat = (tree) => labeled(tree, '返回格式');
    const outputPath = (tree) => labeled(tree, 'JSON 响应字段路径');
    const common = (tree) => list(tree, (node) => node.props['data-param-table'] === 'common');
    assert.equal(common(form()).length, 0);
    assert.equal(labeled(form(), '输出文件格式'), undefined);
    assert.equal(returnFormat(form()).props.value, 'binary');
    assert.equal(text(returnFormat(form()).children[0][0]), '未选择');
    change(returnFormat(form()), 'base64');
    assert.equal(outputPath(form()).props.placeholder, 'data.0.b64_json');
    change(returnFormat(form()), 'binary');
    assert.equal(outputPath(form()), undefined);

    labeled(form(), '模型选项 1').props.onClick({ currentTarget: { focus() {} } });
    const input = list(form(), (node) => 'data-mo-image-input-settings' in node.props)[0];
    assert.equal(common(form()).length, 1);
    assert.equal(labeled(common(input)[0], '参数名 1').props.value, 'prompt');
    assert.equal(labeled(common(input)[0], '默认值 2').props.value, '2');
    const output = () => list(form(), (node) => node.props['data-mo-image-output-settings'] === 'sample')[0];
    const mode = () => labeled(output(), '输出设置');
    assert.deepEqual(list(mode(), (node) => node.type === 'option').map(text), ['继承提供商设置', '自定义']);
    assert.equal(returnFormat(output()), undefined);
    change(mode(), 'override');
    assert.equal(returnFormat(output()).props.value, 'binary');
    change(mode(), 'inherit');
    assert.equal(returnFormat(output()), undefined);
    change(mode(), 'override');
    change(returnFormat(output()), 'url');
    assert.equal(outputPath(output()).props.placeholder, 'data.0.url');
    change(outputPath(output()), 'result.url');
    await form().props.onSubmit({ preventDefault() {} });
    assert.equal(writes.length, 1, text(form()));
    const saved = writes[0].config.providers[0];
    assert.deepEqual(saved.request, provider.request);
    assert.deepEqual(saved.modelOptions.sample.output, { responseType: 'url', responsePath: 'result.url' });
  }
});

test('音视频协议地址能命中预设或可直接选择的同址候选，原生返回格式可显式选取', async () => {
  for (const kind of ['audio', 'video']) {
    const { settings, discoveries } = loadClient();
    const view = () => settings(kind);
    view();
    await tick();
    button(view(), '添加模型提供商').props.onClick();
    button(view(), '自定义模型 API').props.onClick();
    const find = key => list(view(), node => key in node.props)[0];
    const address = () => list(view(), node => node.props.type === 'url')[0];
    const detect = async value => {
      address().props.onChange({ target: { value } });
      await find('data-mo-image-detect-protocol').props.onClick();
    };
    for (const item of Object.values(MEDIA_PRESETS)) {
      if (item.kind !== kind || item.setup === 'request' || item.catalogVisible === false) continue;
      const url = item.baseUrl || item.baseUrlPlaceholder?.replace('{WorkspaceId}', 'test-space') || 'https://api.openai.com/v1';
      await detect(url + '/');
      const candidate = list(view(), node => {
        const key = node.props['data-media-candidate'];
        return key && (MEDIA_PRESETS[key]?.protocolId || key) === (item.protocolId || item.id);
      })[0];
      if (candidate) candidate.props.onClick();
      assert.equal(find('data-mo-image-protocol').props.value, item.protocolId || item.id, url);
      const format = list(view(), node => node.props['aria-label'] === '返回格式')[0];
      assert.equal(format.props.disabled, false, item.id);
      const values = list(format, node => node.type === 'option').map(node => node.props.value);
      assert.ok(values.includes(item.outputId), item.id);
      assert.equal(new Set(values).size, values.length);
    }
    assert.equal(discoveries.length, 0);
    if (kind === 'audio') {
      await detect('https://OPENSPEECH.bytedance.com:443/api/v3/tts/unidirectional/sse/');
      assert.notEqual(find('data-mo-image-protocol').props.value, 'doubao-tts-v3');
      find('data-media-candidate').props.onClick();
      assert.equal(find('data-mo-image-protocol').props.value, 'doubao-tts-v3');
      assert.equal(address().props.value, 'https://openspeech.bytedance.com');
    } else {
      await detect('http://localhost:8188/reverse/prompt');
      find('data-media-candidate').props.onClick();
      assert.equal(find('data-mo-image-protocol').props.value, 'comfyui-video');
      assert.equal(address().props.value, 'http://localhost:8188/reverse');
      await detect('https://api.openai.com/v1/videos');
      find('data-media-candidate').props.onClick();
      assert.equal(find('data-mo-image-protocol').props.value, 'openai-videos');
      assert.equal(address().props.value, 'https://api.openai.com/v1');
    }
  }
});

test('先选通用协议再输入模型或地址也能选用对应的提供商参数', async () => {
  for (const [kind, protocol, url, model, expected] of [
    ['video', 'runway', 'https://gateway.test', 'seedance2_5', 'runway-seedance'],
    ['video', 'minimax-video', 'https://gateway.test', 'MiniMax-H3-Lite', 'minimax-video-fast'],
    ['video', 'vllm-omni-video', 'http://localhost:30010/v1', 'clip', 'sglang-video'],
    ['audio', 'openai-compatible-speech', 'http://localhost:8880/v1', 'voice', 'kokoro-speech']
  ]) {
    const { settings, writes } = loadClient();
    const view = () => settings(kind);
    view();
    await tick();
    button(view(), '添加模型提供商').props.onClick();
    button(view(), '自定义模型 API').props.onClick();
    pickMediaProtocol(view, protocol);
    const change = (node, value) => node.props.onChange({ target: { value } });
    change(list(view(), node => node.props.type === 'url')[0], url);
    button(view(), '添加模型').props.onClick();
    change(list(view(), node => node.props['aria-label'] === '模型 ID 1')[0], model);
    assert.equal(list(view(), node => 'data-mo-image-protocol' in node.props)[0].props.value, protocol);
    await list(view(), node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
    assert.equal(writes[0].config.providers.at(-1).protocol, expected);
  }
});

test('提供商切换为自定义时使用共用协议与返回格式，保留原有地址、参数及旧格式 ID', async () => {
  for (const [id, protocol, format, options] of [
    ['kokoro-speech', 'openai-compatible-speech', 'binary', { voice: 'af_bella' }],
    ['sglang-video', 'vllm-omni-video', 'openai-videos', { fps: 24 }],
    ['minimax-video-fast', 'minimax-video', 'minimax-video', { resolution: '480P' }],
    ['runway-seedance', 'runway', 'runway', { duration: 20 }]
  ]) {
    const { kind, baseUrl, models } = MEDIA_PRESETS[id];
    const config = kind === 'audio' ? audio : video;
    const provider = { ...config.providers[0], protocol: id, presetId: id, baseUrl, options,
      models: models.length ? models : ['example'], output: { responseType: id } };
    const { settings, writes } = loadClient({ [kind + 'Config']: { ...config, providers: [provider] } });
    const view = () => settings(kind);
    view();
    await tick();
    button(view(), '编辑').props.onClick();
    for (const step of ['idle', 'confirm']) {
      list(view(), node => node.props['data-mo-image-convert-step'] === step)[0].props.onClick();
    }
    const select = list(view(), node => 'data-mo-image-protocol' in node.props)[0];
    assert.equal(select.props.value, protocol);
    const output = list(view(), node => node.props['aria-label'] === '返回格式')[0];
    assert.equal(output.props.value, format);
    assert.equal(list(output, node => node.type === 'option' && node.props.value === id).length, 0);
    await list(view(), node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
    const saved = writes[0].config.providers[0];
    assert.equal(saved.presetId, '');
    assert.equal(saved.protocol, id);
    assert.equal(saved.baseUrl, baseUrl);
    assert.deepEqual(saved.options, options);
    assert.deepEqual(saved.output, provider.output);
    assert.deepEqual(saved.models, provider.models);
  }
});

test('custom API forms show the live protocol routes and keep model output inherited by default', async () => {
  for (const [kind, protocol, generate, models] of [
    ['audio', 'openai-compatible-speech', '/audio/speech', '/models'],
    ['video', 'runway', '/text_to_video', '']
  ]) {
    const { settings, writes } = loadClient();
    const view = () => settings(kind);
    view();
    await tick();
    button(view(), '添加模型提供商').props.onClick();
    button(view(), '自定义模型 API').props.onClick();
    const field = (label) => list(view(), (node) => node.props['aria-label'] === label)[0];
    const format = () => field('返回格式');
    const options = () => list(format(), (node) => node.type === 'option').map(text);
    const routeHelp = () => {
      const label = list(view(), (node) => 'data-mo-image-protocol-label-row' in node.props)[0];
      const help = list(label, (node) => 'data-route-help' in node.props)[0];
      assert.equal(help.props['aria-label'], '协议地址说明');
      return help.props['aria-description'];
    };
    const change = (node, value) => node.props.onChange({ target: { value } });
    assert.equal(options()[0], '未选择');
    assert.equal(format().props.disabled, true);
    assert.equal(routeHelp(), '请求地址：未选择\n获取模型列表：未选择');

    const base = 'https://gateway.test/v1';
    change(list(view(), (node) => node.props.type === 'url')[0], base + '/');
    pickMediaProtocol(view, 'custom-' + kind);
    const routeInput = (name) => list(view(), (node) => node.props.name === 'route-' + name)[0];
    change(routeInput('generate'), '/custom-generate');
    change(routeInput('models'), '/custom-models?kind=' + kind);
    assert.equal(routeHelp(), '请求地址：' + base + '/custom-generate\n获取模型列表：' + base + '/custom-models?kind=' + kind);

    pickMediaProtocol(view, protocol);
    assert.equal(routeHelp(), '请求地址：' + base + generate + '\n获取模型列表：' + (models ? base + models : '不支持'));
    assert.equal(options()[0], kind === 'audio' ? '跟随协议（文件二进制）' : '跟随协议（Runway · output[0]）');
    assert.equal(format().props.value, '');
    assert.equal(format().props.disabled, false);
    assert.equal(list(format(), (node) => node.props.value === 'binary').length, kind === 'audio' ? 1 : 0);
    button(view(), '添加模型').props.onClick();
    change(field('模型 ID 1'), 'gateway-model');
    field('模型选项 1').props.onClick({ currentTarget: { focus() {} } });
    const output = () => list(view(), (node) => node.props['data-mo-image-output-settings'] === 'gateway-model')[0];
    const modelFormat = () => list(output(), (node) => node.props['aria-label'] === '返回格式')[0];
    assert.equal(modelFormat().props.value, '');
    const mode = MEDIA_PRESETS[protocol].outputId;
    change(modelFormat(), mode);
    assert.equal(modelFormat().props.value, mode);
    assert.equal(text(list(modelFormat(), (node) => node.type === 'option')[0]), '继承提供商设置');
    change(modelFormat(), 'base64');
    change(modelFormat(), '');
    assert.equal(list(output(), (node) => node.props['aria-label'] === 'JSON 响应字段路径').length, 0);

    change(format(), 'url');
    change(field('JSON 响应字段路径'), 'result.url');
    assert.equal(modelFormat().props.value, '');
    await list(view(), (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
    const saved = writes[0].config.providers.at(-1);
    assert.deepEqual(saved.output, { responseType: 'url', responsePath: 'result.url' });
    assert.equal(saved.modelOptions['gateway-model'].output, null);
  }
});

test('Wan 3.0 opens advanced settings for the workspace address and saves it from there', async () => {
  const { settings, writes } = loadClient();
  settings('video');
  await tick();
  button(settings('video'), '添加模型提供商').props.onClick();
  const form = () => list(settings('video'), (node) => node.type === 'form')[0];
  list(form(), (node) => node.type === 'select')[0].props.onChange({ target: { value: 'dashscope-wan3' } });
  const details = () => list(form(), (node) => node.type === 'details')[0];
  const addresses = (node) => list(node, (item) => item.type === 'input' && item.props.type === 'url');
  assert.equal(details().props.open, true);
  assert.equal(addresses(form()).length, 1);
  const workspace = addresses(details())[0];
  assert.equal(workspace.props.value, '');
  assert.match(workspace.props.placeholder, /\{WorkspaceId\}\.cn-beijing\.maas\.aliyuncs\.com\/api\/v1$/);
  details().props.onToggle({ currentTarget: { open: false } });
  await form().props.onSubmit({ preventDefault() {} });
  assert.equal(writes.length, 0);
  assert.equal(details().props.open, true);
  assert.match(text(form()), /请填写 API 地址/);
  const baseUrl = 'https://workspace.cn-beijing.maas.aliyuncs.com/api/v1';
  addresses(details())[0].props.onChange({ target: { value: baseUrl } });
  await form().props.onSubmit({ preventDefault() {} });
  assert.equal(writes[0].config.providers.at(-1).baseUrl, baseUrl);
});

test('a workspace audio preset accepts a Workspace ID and supplies its generated catalog URL', async () => {
  const { settings, discoveries, writes } = loadClient();
  settings('audio');
  await tick();
  button(settings('audio'), '添加模型提供商').props.onClick();
  const tree = () => settings('audio');
  const find = (predicate) => list(tree(), predicate)[0];
  const label = (name) => find((node) => node.props['aria-label'] === name);
  const change = (node, value) => node.props.onChange({ target: { value } });
  change(label('提供商'), 'bailian-music');
  const address = () => find((node) => node.props.type === 'url');
  assert.equal(address().props.value, '');
  assert.ok(label('Workspace ID'));
  await find((node) => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.equal(writes.length, 0);
  assert.match(text(tree()), /请填写有效的 Workspace ID/);
  change(label('Workspace ID'), 'llm-workspace-123');
  const expected = 'https://llm-workspace-123.cn-beijing.maas.aliyuncs.com/api/v1';
  assert.equal(address().props.value, expected);
  await button(tree(), '获取可用模型').props.onClick();
  assert.equal(discoveries[0].provider.baseUrl, expected);
  button(find((node) => node.props.role === 'dialog'), '取消').props.onClick();
  await find((node) => node.type === 'form').props.onSubmit({ preventDefault() {} });
  const saved = writes[0].config.providers.at(-1);
  assert.equal(saved.baseUrl, expected);
  assert.equal(Object.hasOwn(saved, 'workspaceId'), false);
  const providerRow = find((node) => /_rowCard$/.test(node.props.className || '') && /工作空间音频/.test(text(node)));
  button(providerRow, '编辑').props.onClick();
  assert.equal(label('Workspace ID').props.value, 'llm-workspace-123');
  const manual = 'https://llm-other.cn-beijing.maas.aliyuncs.com/api/v1';
  change(address(), manual);
  assert.equal(label('Workspace ID').props.value, 'llm-other');
});

test('preset models share the input/output sections and apply defaults without overriding configured values', async () => {
  const { settings, writes } = loadClient();
  settings('video');
  await tick();
  for (const [kind, value] of [['audio', 'elevenlabs'], ['video', 'movies']]) {
    button(settings(kind), '添加模型提供商').props.onClick();
    const find = (predicate) => list(settings(kind), predicate)[0];
    find((node) => node.type === 'select').props.onChange({ target: { value } });
    const modelId = find((node) => node.props['aria-label'] === '模型 ID 1').props.value;
    const options = find((node) => node.props['aria-label'] === '模型选项 1');
    assert.equal(options.props.disabled, false);
    options.props.onClick({ currentTarget: { focus() {} } });
    const input = () => find((node) => 'data-mo-image-input-settings' in node.props);
    const output = () => find((node) => 'data-mo-image-output-settings' in node.props);
    assert.equal(input().type, 'details');
    assert.equal(output().props['data-mo-image-output-settings'], modelId);
    const inputLock = () => list(input().children[0], (node) => 'data-mo-image-params-lock' in node.props)[0];
    const outputLock = () => list(output().children[0], (node) => node.props['data-lock-key'] === 'operations')[0];
    const inputBox = (name) => list(input(), (node) => node.props['data-param-box'] === name)[0];
    const boxLock = (name, key = name) => list(inputBox(name).children[0], (node) => node.props['data-lock-key'] === key)[0];
    for (const box of list(input(), (node) => node.props['data-param-box'])) {
      if (box.props['data-param-box'] === 'capabilities') {
        assert.equal(list(box, node => node.props['data-mo-canvas-mode'] === modelId)[0].props.disabled, false);
        continue;
      }
      const [lock] = list(box.children[0], (node) => node.props['data-lock-key']);
      assert.ok(lock, box.props['data-param-box']);
      assert.equal(lock.props['aria-pressed'], 'true');
      assert.equal(lock.props.disabled, true);
    }
    assert.equal(inputLock().props['aria-pressed'], 'true');
    assert.equal(outputLock().props['aria-pressed'], 'true');
    assert.equal(button(input().children[0], '一键配置').props.disabled, true);
    assert.equal(button(settings(kind), '一键配置所有模型').props.disabled, true);
    inputLock().props.onClick();
    assert.equal(button(settings(kind), '一键配置所有模型').props.disabled, false);
    outputLock().props.onClick();
    const commonRows = () => list(inputBox('common'), (node) => node.props['data-param-field'] === 'lock');
    assert.ok(commonRows().length);
    boxLock('common').props.onClick();
    assert.ok(commonRows().every(({ props }) => props['aria-pressed'] === 'true' && props.disabled));
    assert.equal(boxLock('model').props['aria-pressed'], 'false');
    assert.equal(boxLock('model').props.disabled, false);
    boxLock('common').props.onClick();
    assert.ok(commonRows().every(({ props }) => props['aria-pressed'] === 'false' && !props.disabled));
    const modelName = list(inputBox('model'), (node) => 'data-media-model-id' in node.props)[0];
    assert.ok(modelName);
    assert.equal(modelName.props.value ?? text(modelName), modelId);
    assert.ok(modelName.props.readOnly === true || modelName.type !== 'input');
    assert.equal(find((node) => 'data-mo-image-detect-protocol' in node.props), undefined);
    const format = () => inputBox('enum:format');
    assert.match(text(output()), /继承提供商设置/);
    if (kind === 'audio') {
      assert.doesNotMatch(text(output()), /\bmp3_44100_128\b/);
      assert.equal(inputBox('size'), undefined);
      assert.equal(inputBox('enum:quality'), undefined);
      const reference = inputBox('audio-reference');
      assert.match(text(reference), /参考音频/);
      const audioCheckbox = () => list(inputBox('audio-reference'), (node) => node.props['aria-label'] === '支持参考音频')[0];
      assert.equal(audioCheckbox().props.checked, false);
      assert.equal(audioCheckbox().props.disabled, false);
      assert.equal(list(reference, (node) => node.props['aria-label'] === '参数名').length, 0);
      boxLock('enum:format').props.onClick();
      assert.ok(list(format(), (node) => node.props.type === 'radio').every(({ props }) => props.disabled));
      assert.equal(boxLock('enum:voice').props['aria-pressed'], 'false');
      boxLock('enum:format').props.onClick();
      assert.equal(list(format(), (node) => node.props.type === 'radio')[0].props.checked, true);
      list(format(), (node) => node.props.type === 'radio')[1].props.onChange();
    } else {
      const size = inputBox('size');
      assert.ok(size);
      assert.equal(inputBox('enum:quality'), undefined);
      const ratio = list(size, (node) => node.props['data-param-box'] === 'enum:ratio')[0];
      assert.ok(list(size, (node) => node.props['data-param-box'] === 'enum:resolution')[0]);
      boxLock('size').props.onClick();
      assert.equal(boxLock('enum:ratio').props['aria-pressed'], 'true');
      assert.equal(boxLock('enum:ratio').props.disabled, true);
      assert.equal(boxLock('enum:resolution').props['aria-pressed'], 'true');
      boxLock('size').props.onClick();
      assert.equal(list(inputBox('image'), (node) => node.props['aria-label'] === '支持参考图')[0].props.checked, false);
      assert.equal(list(input(), (node) => node.props['data-param-box'] === 'enum:duration').length, 0);
      assert.equal(list(input(), (node) => node.props['aria-label'] === '时长（秒）')[0].props.type, 'number');
      list(ratio, (node) => node.props.type === 'radio')[1].props.onChange();
    }
    const section = { open: false };
    await button(input().children[0], '一键配置').props.onClick({ currentTarget: { closest: () => section } });
    assert.equal(section.open, false);
    const notice = () => list(settings(kind), (node) => 'data-rule-notice' in node.props)[0];
    assert.match(text(notice()), /已填充模型的输入设置/);
    assert.equal(inputLock().props['aria-pressed'], 'true');
    assert.equal(outputLock().props['aria-pressed'], 'false');
    assert.equal(button(input().children[0], '一键配置').props.disabled, true);
    assert.equal(button(settings(kind), '一键配置所有模型').props.disabled, true);
    inputLock().props.onClick();
    await button(input().children[0], '一键配置').props.onClick();
    assert.match(text(notice()), /已保留当前输入设置/);
    outputLock().props.onClick();
    const control = list(output(), (node) => node.type === 'select')[0];
    if (kind === 'audio') assert.equal(list(format(), (node) => node.props.type === 'radio')[0].props.disabled, false);
    assert.equal(control.props.disabled, true);
    await find((node) => node.type === 'form').props.onSubmit({ preventDefault() {} });
    const entrySaved = writes.at(-1).config.providers.at(-1).modelOptions[modelId];
    assert.deepEqual(entrySaved.locked, { input: false });
    const optionsSaved = entrySaved.options;
    assert.deepEqual(optionsSaved, kind === 'audio'
      ? { voice: 'JBFqnCBsd6RMkjVDRZzb', format: 'mp3_44100_64' }
      : { ratio: '9:16', resolution: '720P', duration: 5 });
  }
});

test('preset common rows share image actions and row locks survive one-click configuration', async () => {
  const model = 'gen4.5';
  const provider = { id: 'clip', name: 'Runway', protocol: 'runway', presetId: 'runway',
    baseUrl: 'https://api.dev.runwayml.com/v1', models: [model], modelOptions: { [model]: { locked: { input: false } } } };
  const { settings, writes } = loadClient({ videoConfig: { providers: [provider], active: { providerId: provider.id, model } } });
  const view = () => settings('video');
  view();
  await tick();
  button(view(), '编辑').props.onClick();
  list(view(), (node) => node.props['aria-label'] === '模型选项 1')[0].props.onClick({ currentTarget: { focus() {} } });
  const table = () => list(view(), (node) => node.props['data-param-table'] === 'common')[0];
  const find = (label) => list(table(), (node) => node.props['aria-label'] === label)[0];
  assert.equal(find('参数名 1').props.value, 'prompt');
  assert.equal(find('暴露 1').props['aria-pressed'], 'true');
  assert.equal(find('暴露 1').props.disabled, true);
  assert.equal(find('删除参数 1'), undefined);
  assert.equal(find('参数名 2').props.value, 'duration');
  find('锁定该键 2').props.onClick();
  const size = list(view(), (node) => node.props['data-param-box'] === 'size')[0];
  list(size, (node) => node.props['data-lock-key'] === 'size')[0].props.onClick();
  await button(view(), '一键配置所有模型').props.onClick();
  assert.equal(find('锁定该键 2').props['aria-pressed'], 'true');
  find('暴露 2').props.onClick();
  assert.equal(find('暴露 2').props['aria-pressed'], 'true');
  find('删除参数 2').props.onClick();
  assert.ok(find('参数名 2'));
  find('确认删除？ 2').props.onClick();
  assert.equal(find('参数名 2'), undefined);
  await list(view(), (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  const entry = writes[0].config.providers[0].modelOptions[model];
  assert.deepEqual(entry.hiddenParams, ['duration']);
  assert.deepEqual(entry.lockedParams, []);
  assert.deepEqual(entry.locked, { input: false, size: true });
  assert.equal(Object.hasOwn(entry.options, 'duration'), false);
  assert.equal(Object.hasOwn(entry.options, 'ratio'), false);
});

test('ComfyUI audio and video catalogs fetch live models and parse individual workflows', async () => {
  const workflow = '{"1":{"class_type":"Text","inputs":{"text":"{{prompt}}","volume":0.75}}}';
  for (const kind of ['audio', 'video']) {
    const protocol = 'comfyui-' + kind;
    const provider = {
      id: 'comfy', name: 'ComfyUI', protocol, presetId: protocol, baseUrl: 'http://127.0.0.1:8188',
      models: ['first', 'locked'], workflow, modelOptions: { locked: { locked: { input: true }, workflow } }
    };
    const config = { providers: [provider], active: { providerId: 'comfy', model: 'first' } };
    const { settings, discoveries, workflows } = loadClient({ [kind + 'Config']: config });
    const tree = () => settings(kind);
    tree();
    await tick();
    button(tree(), '编辑').props.onClick();
    const actions = list(tree(), (node) => 'data-mo-image-catalog-actions' in node.props)[0];
    assert.deepEqual(list(actions, (node) => node.type === 'button').map((node) => text(node)), ['获取可用模型']);
    await button(actions, '获取可用模型').props.onClick();
    assert.equal(discoveries[0].kind, kind);
    assert.equal(discoveries[0].provider.protocol, protocol);
    const dialog = list(tree(), (node) => node.props.role === 'dialog')[0];
    assert.match(text(dialog), /Local voice/);
    for (let index = 1; index <= 2; index++) {
      list(tree(), (node) => node.props['aria-label'] === '模型选项 ' + index)[0].props.onClick({ currentTarget: { focus() {} } });
      const input = () => list(tree(), (node) => 'data-mo-image-input-settings' in node.props)[0];
      assert.doesNotMatch(text(input()), /一键配置/);
      assert.equal(button(input(), '解析工作流').props.disabled, true);
      if (index === 1) {
        list(input(), (node) => 'data-mo-image-params-lock' in node.props)[0].props.onClick();
        const parse = button(input(), '解析工作流');
        assert.equal(parse.props.disabled, false);
        await parse.props.onClick();
        const parameter = list(tree(), (node) => node.props['aria-label'] === '默认值 2')[0];
        assert.equal(parameter.props.value, '0.75');
      }
    }
    assert.deepEqual(workflows, [workflow]);
  }
});

test('one audio preset shows all three types in model settings and tags them in the picker', async () => {
  const { settings, seat, writes } = loadClient();
  settings('audio');
  await tick();
  button(settings('audio'), '添加模型提供商').props.onClick();
  const form = () => list(settings('audio'), (node) => node.type === 'form')[0];
  const preset = list(form(), (node) => node.props['aria-label'] === '提供商')[0];
  assert.deepEqual(list(preset, (node) => node.type === 'option' && /^elevenlabs/.test(node.props.value || ''))
    .map((node) => node.props.value), ['elevenlabs']);
  preset.props.onChange({ target: { value: 'elevenlabs' } });
  assert.equal(button(form(), '选择预设模型').props.className, button(form(), '获取可用模型').props.className);
  assert.ok(list(form(), (node) => /_modelRow$/.test(node.props.className || '')).every((row) =>
    list(row, (node) => node.props['data-mo-image-model-options'] === 'available')[0]?.props.disabled === false));
  await form().props.onSubmit({ preventDefault() {} });
  assert.equal(writes[0].config.providers.at(-1).presetId, 'elevenlabs');
  assert.ok(writes[0].config.providers.at(-1).models.includes('music_v2'));
  assert.ok(writes[0].config.providers.at(-1).models.includes('eleven_text_to_sound_v3'));
  trigger(seat()).props.onClick();
  button(seat(), '音频').props.onClick();
  button(seat(), '模型').props.onClick();
  for (const [id, type, label] of [['eleven_v4', 'speech', '语音'], ['music_v2', 'music', '音乐'], ['eleven_text_to_sound_v3', 'sound-effects', '音效']]) {
    const row = button(seat(), presets.elevenlabs.catalogNames[id]);
    const tag = list(row, (node) => node.props['data-mo-audio-model-type'] === type)[0];
    assert.equal(text(tag), label);
    assert.equal(row.children[0].children[1], tag);
  }
});

test('media settings reuse the image catalog rows, selection dialog and reorder controls', async () => {
  const { settings, discoveries, writes } = loadClient();
  settings('image');
  settings('audio');
  await tick();
  button(settings('image'), '编辑').props.onClick();
  button(settings('audio'), '编辑').props.onClick();
  const rowClasses = (tree) => {
    const row = list(tree, (node) => /_modelRow$/.test(node.props.className || ''))[0];
    return row.children.filter(Boolean).map((node) => node.props.className);
  };
  assert.deepEqual(rowClasses(settings('image')), rowClasses(settings('audio')));
  const parameterTableStyle = (kind) => {
    const form = settings(kind);
    const options = list(form, (node) => node.props['aria-label'] === '模型选项 1')[0];
    options.props.onClick({ currentTarget: { focus() {} } });
    const table = list(settings(kind), (node) => node.props['data-param-table'] === 'common')[0];
    const head = list(table, (node) => node.props['data-param-grid'] === 'params:head')[0];
    const row = list(table, (node) => node.props['data-param-grid'] === 'params:row')[0];
    const cells = row.children.map((cell) => cell.props['data-param-cell']);
    const styles = row.children.slice(0, 4).map((cell) => list(cell, (node) => ['input', 'select'].includes(node.type))[0].props.style);
    return { frame: table.props.style, header: head.children.map(text), cells, grid: row.props.style, styles };
  };
  assert.deepEqual(parameterTableStyle('audio'), parameterTableStyle('image'));
  const detection = (tree) => list(tree, (node) => 'data-mo-image-detect-protocol' in node.props)[0];
  const protocolControl = (tree) => {
    const field = list(tree, (node) => 'data-mo-protocol-field' in node.props)[0];
    assert.ok(field);
    const row = list(field, (node) => 'data-mo-image-protocol-row' in node.props)[0];
    assert.ok(row);
    const select = list(row, (node) => 'data-mo-image-protocol' in node.props)[0];
    assert.equal(select.type, 'select');
    assert.equal(list(row, (node) => 'data-mo-image-detect-protocol' in node.props).length, 1);
    return select;
  };
  const imageDetect = detection(settings('image'));
  const imageSelect = protocolControl(settings('image'));
  assert.ok(imageDetect);
  for (const kind of ['audio', 'video']) {
    button(settings(kind), '添加模型提供商').props.onClick();
    button(settings(kind), '自定义模型 API').props.onClick();
    const tree = settings(kind);
    const detect = detection(tree);
    const select = protocolControl(tree);
    assert.equal(select.props.className, imageSelect.props.className);
    assert.deepEqual(select.props.style, imageSelect.props.style);
    assert.equal(detect.props.className, imageDetect.props.className);
    assert.deepEqual(detect.props.style, imageDetect.props.style);
    assert.doesNotMatch(text(tree), /获取预设模型|选择预设模型/);
  }

  const find = (match) => list(settings('audio'), match)[0];
  const change = (node, value) => node.props.onChange({ target: { value } });
  change(find((node) => node.props.type === 'url'), 'https://tts.test/v1');
  pickMediaProtocol(() => settings('audio'), 'openai-compatible-speech');
  assert.equal(find((node) => node.props.name === 'route-models'), undefined);
  await button(settings('audio'), '获取可用模型').props.onClick();
  assert.equal(discoveries[0].provider.protocol, 'openai-compatible-speech');
  assert.equal(discoveries[0].provider.modelsPath || '', '');
  const dialog = () => find((node) => node.props.role === 'dialog');
  assert.equal(dialog().props['aria-label'], '选择模型');
  const checkboxes = () => list(dialog(), (node) => node.props.type === 'checkbox');
  assert.equal(checkboxes().length, 2);
  const showAll = checkboxes().find((checkbox) => checkbox.props.checked === false);
  assert.ok(showAll);
  showAll.props.onChange({ target: { checked: true } });
  assert.equal(checkboxes().length, 3);
  assert.ok(checkboxes().every((checkbox) => checkbox.props.checked));
  button(settings('audio'), '更新列表').props.onClick();
  find((node) => node.props['aria-label'] === '调整模型顺序 2').props.onKeyDown({
    key: 'ArrowUp', preventDefault() {}, stopPropagation() {}
  });
  await find((node) => node.type === 'form').props.onSubmit({ preventDefault() {} });
  const saved = writes[0].config.providers.at(-1);
  assert.deepEqual(saved.models, ['second-voice', 'local-voice']);
  assert.equal(saved.names['local-voice'], 'Local voice');
  assert.equal(saved.modelsPath || '', '');
});

for (const [kind, native, requestPath] of [['audio', 'tencent-tts', '/speech'], ['video', 'runway', '/clips']]) {
  test(kind + ' protocol shows its routes and reopens saved custom addresses', async () => {
    const { settings, writes, discoveries } = loadClient();
    const tree = () => settings(kind);
    tree();
    await tick();
    button(tree(), '添加模型提供商').props.onClick();
    button(tree(), '自定义模型 API').props.onClick();
    const change = (node, value) => node.props.onChange({ target: { value } });
    const routes = (formTree) => list(formTree, (node) => node.type === 'input' && /^route-/.test(node.props.name || ''));
    const pick = (id) => pickMediaProtocol(tree, id);
    const help = () => list(tree(), (node) => 'data-route-help' in node.props)[0].props['aria-description'];
    const custom = 'custom-' + kind;
    const protocol = list(tree(), (node) => node.type === 'select' && 'data-mo-image-protocol' in node.props)[0];
    assert.equal(text(list(protocol, (node) => node.type === 'option' && node.props.value === custom)[0]), '自定义 · HTTP');
    change(list(tree(), (node) => node.props.type === 'url')[0], 'https://media.test/v1');
    pick(native);
    assert.equal(routes(tree()).length, 0);
    assert.match(help(), /请求地址/);
    assert.doesNotMatch(help(), /文生图|图生图/);
    if (kind === 'audio') {
      assert.match(help(), /请求地址[^\n]*\/\s*(?:\n|$)/);
      assert.match(help(), /获取模型列表[^\n]*不支持/);
      pick('elevenlabs');
      assert.match(help(), /请求地址/);
      for (const path of ['/text-to-speech/', '/music', '/sound-generation', '/models']) assert.ok(help().includes(path), path);
    }
    pick(custom);
    assert.deepEqual(routes(tree()).map((node) => node.props.name), ['route-generate', 'route-models']);
    assert.match(text(tree()), /请求地址/);
    assert.equal(list(tree(), (node) => node.type === 'button' && text(node).includes('获取可用模型')).length, 0);
    change(routes(tree())[0], requestPath);
    change(routes(tree())[1], '/directory');
    assert.ok(help().includes(requestPath));
    assert.ok(help().includes('/directory'));
    await button(tree(), '获取可用模型').props.onClick();
    assert.equal(discoveries[0].provider.modelsPath, '/directory');
    button(tree(), '更新列表').props.onClick();
    const response = list(tree(), (node) => node.type === 'select' &&
      list(node, (child) => child.props.value === 'binary').length > 0)[0];
    change(response, 'binary');
    await list(tree(), (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
    const saved = writes[0].config.providers.at(-1);
    assert.equal(saved.protocol, custom);
    assert.equal(saved.request.path, requestPath);
    assert.equal(saved.modelsPath, '/directory');

    const fresh = loadClient({ [kind + 'Config']: { providers: [saved], active: { providerId: saved.id, model: saved.models[0] } } });
    const reopened = () => fresh.settings(kind);
    reopened();
    await tick();
    button(reopened(), '编辑').props.onClick();
    assert.deepEqual(routes(reopened()).map((node) => node.props.value), [requestPath, '/directory']);
    pickMediaProtocol(reopened, native);
    assert.equal(routes(reopened()).length, 0);
    assert.doesNotMatch(list(reopened(), (node) => 'data-route-help' in node.props)[0].props['aria-description'], /\/directory/);
  });
}

test('existing custom providers keep their native protocol catalog override after an unrelated edit', async () => {
  const provider = { ...audio.providers[0], presetId: '', protocol: 'openai-compatible-speech', modelsPath: '/legacy-list' };
  const { settings, discoveries, writes } = loadClient({ audioConfig: { ...audio, providers: [provider] } });
  const tree = () => settings('audio');
  tree();
  await tick();
  button(tree(), '编辑').props.onClick();
  assert.equal(list(tree(), (node) => node.props.name === 'route-models').length, 0);
  const help = list(tree(), (node) => 'data-route-help' in node.props)[0];
  assert.match(help.props['aria-description'], /\/legacy-list/);
  await button(tree(), '获取可用模型').props.onClick();
  assert.equal(discoveries[0].provider.modelsPath, '/legacy-list');
  button(list(tree(), (node) => node.props.role === 'dialog')[0], '取消').props.onClick();
  await list(tree(), (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  assert.equal(writes[0].config.providers[0].modelsPath, '/legacy-list');
});

test('the preset model chooser restores built-in models without calling the remote catalog', async () => {
  const { settings, discoveries, writes } = loadClient();
  settings('audio');
  await tick();
  button(settings('audio'), '编辑').props.onClick();
  assert.doesNotMatch(text(settings('audio')), /获取可用模型|选择预设模型/);
  button(settings('audio'), '获取预设模型').props.onClick();
  const dialog = list(settings('audio'), (node) => node.props.role === 'dialog')[0];
  assert.match(text(dialog), /Narrator 1/);
  assert.equal(discoveries.length, 0);
  const model = list(dialog, (node) => node.type === 'input' && node.props.type === 'checkbox').at(-1);
  model.props.onChange();
  button(settings('audio'), '更新列表').props.onClick();
  await list(settings('audio'), (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  assert.ok(writes[0].config.providers[0].models.includes('narrator-1'));

  button(settings('video'), '编辑').props.onClick();
  assert.doesNotMatch(text(settings('video')), /获取可用模型|选择预设模型/);
  button(settings('video'), '获取预设模型').props.onClick();
  const videoDialog = list(settings('video'), (node) => node.props.role === 'dialog')[0];
  assert.match(text(videoDialog), /Movie 1/);
  assert.equal(discoveries.length, 0);
});

for (const codexSelector of [false, true]) {
  test('the ' + (codexSelector ? 'Codex' : 'native') + ' picker omits automatic speech delivery controls', async () => {
    const model = 'seed-tts-2.0';
    const audioConfig = {
      providers: [{ id: 'doubao', presetId: 'doubao-tts-v3', models: [model] }],
      active: { providerId: 'doubao', model }
    };
    const { seat } = loadClient({ audioConfig, codexSelector });
    seat();
    await tick();
    trigger(seat()).props.onClick();
    button(seat(), '音频').props.onClick();
    if (codexSelector) codexSettingsButton(seat()).props.onClick();
    button(seat(), '音频配置').props.onClick();
    assert.ok(button(seat(), '音色'));
    assert.doesNotMatch(text(seat()), /说话风格/);
  });
}

test('speech controls label the neutral level and display manual values as saved', async () => {
  const model = 'seed-tts-2.0';
  const audioConfig = {
    providers: [{ id: 'doubao', name: '豆包', presetId: 'doubao-tts-v3', models: [model], options: { speed: 20 } }],
    active: { providerId: 'doubao', model }
  };
  const { seat, writes } = loadClient({ audioConfig });
  seat();
  await tick();
  trigger(seat()).props.onClick();
  button(seat(), '音频').props.onClick();
  button(seat(), '音频配置').props.onClick();
  assert.equal(text(button(seat(), '音量').children[1]), '原始音量（0）');
  assert.equal(text(button(seat(), '语速').children[1]), '20');
  assert.equal(text(button(seat(), '采样率').children[1]), '随音频格式');

  button(seat(), '音量').props.onClick();
  const volume = () => list(seat(), (node) => node.type === 'input' && node.props['aria-label'] === '音量')[0];
  assert.equal(volume().props.value, 0);
  volume().props.onChange({ target: { value: '15' } });
  await volume().props.onBlur({ currentTarget: { value: '15', valueAsNumber: 15, validity: { valid: true } } });
  assert.equal(writes[0].config.providers[0].modelOptions[model].options.volume, 15);
  button(seat(), '返回').props.onClick();
  assert.equal(text(button(seat(), '音量').children[1]), '15');
});

test('model and voice labels are shown while the stored selections still use IDs', async () => {
  const model = 'qwen3-tts-flash';
  const audioConfig = {
    providers: [{ id: 'qwen', presetId: 'bailian-tts', name: '百炼', baseUrl: 'https://dashscope.aliyuncs.com',
      models: [model], names: { [model]: '我的旁白' }, keyConfigured: true }],
    active: { providerId: 'qwen', model }
  };
  const { settings, seat, writes } = loadClient({ audioConfig });
  settings('audio');
  seat();
  await tick();
  button(settings('audio'), '编辑').props.onClick();
  const form = () => list(settings('audio'), (node) => node.type === 'form')[0];
  const modelField = () => list(form(), (node) => node.props['aria-label'] === '模型 ID 1')[0];
  assert.equal(modelField().props.value, model);
  assert.equal(list(form(), (node) => node.props['aria-label'] === '显示名称 1')[0].props.value, '我的旁白');

  trigger(seat()).props.onClick();
  assert.equal(text(button(seat(), '音频').children[1]), '我的旁白');
  button(seat(), '音频').props.onClick();
  button(seat(), '音频配置').props.onClick();
  assert.match(text(button(seat(), '音色')), /芊悦/);
  button(seat(), '音色').props.onClick();
  const voice = list(seat(), (node) => node.type === 'select' && node.props['aria-label'] === '音色')[0];
  assert.equal(voice.props.value, 'Cherry');
  assert.equal(text(list(voice, (node) => node.type === 'option' && node.props.value === 'Cherry')[0]), '芊悦');
  assert.equal(list(voice, (node) => node.type === 'option' && node.props.value === '').length, 0);
  assert.equal(text(list(voice, (node) => node.type === 'option' && node.props.value === 'Ethan')[0]), '晨煦');
  await voice.props.onChange({ target: { value: 'Ethan' } });
  assert.equal(writes[0].config.providers[0].modelOptions[model].options.voice, 'Ethan');
});

test('open voice mappings are editable defaults and the picker saves the real voice ID', async () => {
  const provider = { id: 'el', models: ['eleven_v4'], protocol: 'elevenlabs', presetId: 'elevenlabs',
    baseUrl: 'https://api.elevenlabs.io/v1', keyConfigured: true };
  const { seat, settings, writes } = loadClient({ audioConfig: {
    providers: [provider], active: { providerId: provider.id, model: provider.models[0] }
  } });
  seat();
  settings('audio');
  await tick();
  const page = () => settings('audio');
  button(page(), '编辑').props.onClick();
  list(page(), (node) => node.props['aria-label'] === '模型选项 1')[0].props.onClick({ currentTarget: { focus() {} } });
  list(page(), (node) => 'data-mo-image-params-lock' in node.props)[0].props.onClick();
  const voiceBox = () => list(page(), (node) => node.props['data-param-box'] === 'enum:voice')[0];
  const speechBox = () => list(page(), (node) => node.props['data-param-box'] === 'speech-delivery')[0];
  const preset = () => list(speechBox(), (node) => node.props['aria-label'] === '语气预设')[0];
  const checks = () => list(speechBox(), (node) => 'data-speech-voice' in node.props);
  const box = voiceBox;
  assert.ok(box());
  assert.match(text(preset()), /跟随预设（台词内标签）/);
  assert.equal(checks().length, 0);
  preset().props.onChange({ target: { value: 'voices' } });
  assert.equal(checks().length, 1);
  assert.equal(checks()[0].props.checked, false);
  button(box(), '添加选项').props.onClick();
  const control = (label) => list(box(), (node) => node.props['aria-label'] === label)[0];
  control('值 2').props.onChange({ target: { value: 'my_voice_id' } });
  control('选项名 2').props.onChange({ target: { value: '主旁白' } });
  control('是否默认 2').props.onChange();
  assert.equal(control('是否默认 2').props.checked, true);
  const customVoice = () => checks().find((node) => node.props['data-speech-voice'] === 'my_voice_id');
  assert.equal(customVoice().props['aria-label'], '支持语气 · 主旁白');
  customVoice().props.onChange({ target: { checked: true } });
  assert.equal(customVoice().props.checked, true);
  await list(page(), (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  const entry = writes[0].config.providers[0].modelOptions.eleven_v4;
  assert.deepEqual(entry.optionMappings.voice, [{ value: 'my_voice_id', label: '主旁白' }]);
  assert.equal(entry.options.voice, 'my_voice_id');
  assert.deepEqual(entry.speechDelivery, { mode: 'voices', voices: ['my_voice_id'] });

  trigger(seat()).props.onClick();
  button(seat(), '音频').props.onClick();
  button(seat(), '音频配置').props.onClick();
  assert.match(text(button(seat(), '音色')), /主旁白/);
  button(seat(), '音色').props.onClick();
  const voicePicker = list(seat(), (node) => node.type === 'select' && node.props['aria-label'] === '音色')[0];
  assert.equal(voicePicker.props.value, 'my_voice_id');
  assert.equal(text(list(voicePicker, (node) => node.props.value === 'my_voice_id' && node.type === 'option')[0]), '主旁白');
});

test('Tencent speech presets display the model voice rows and respect the input lock', async () => {
  const model = 'TextToVoice';
  const provider = { id: 'tencent', protocol: 'tencent-tts', presetId: 'tencent-tts', models: [model] };
  const { settings } = loadClient({ audioConfig: { providers: [provider], active: { providerId: provider.id, model } } });
  const page = () => settings('audio');
  page();
  await tick();
  button(page(), '编辑').props.onClick();
  list(page(), (node) => node.props['aria-label'] === '模型选项 1')[0].props.onClick({ currentTarget: { focus() {} } });
  const input = () => list(page(), (node) => 'data-mo-image-input-settings' in node.props)[0];
  const delivery = () => list(input(), (node) => node.props['data-param-box'] === 'speech-delivery')[0];
  const preset = () => list(delivery(), (node) => node.props['aria-label'] === '语气预设')[0];
  const checks = () => list(delivery(), (node) => 'data-speech-voice' in node.props);
  assert.match(text(preset()), /跟随预设（仅指定音色支持）/);
  assert.equal(preset().props.disabled, true);
  assert.deepEqual(checks().filter((node) => node.props.checked).map((node) => node.props['data-speech-voice']), ['601008']);
  assert.ok(checks().every((node) => node.props.disabled));
  assert.equal(list(input(), (node) => node.props['data-param-box'] === 'enum:emotion').length, 1);
  assert.equal(list(delivery(), (node) => node.props['data-param-box'] === 'enum:emotion').length, 1);
  list(page(), (node) => 'data-mo-image-params-lock' in node.props)[0].props.onClick();
  assert.equal(preset().props.disabled, false);
  preset().props.onChange({ target: { value: 'none' } });
  assert.equal(checks().length, 0);
  assert.equal(list(delivery(), (node) => node.props['data-param-box'] === 'enum:emotion').length, 0);
  preset().props.onChange({ target: { value: '' } });
  assert.equal(checks().length, MEDIA_PRESETS['tencent-tts'].options.voice.choices.length);
});

test('fixed enum choices support deletion, default fallback, restoration, and locks', async () => {
  const model = 'gateway/cogvideox-3@latest';
  const provider = { id: 'zhipu', name: 'Zhipu', protocol: 'zhipu-video', presetId: 'zhipu-video',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4', models: [model], modelOptions: { [model]: { locked: { input: false } } } };
  const { settings, writes } = loadClient({ videoConfig: { providers: [provider], active: { providerId: provider.id, model } } });
  const view = () => settings('video');
  view();
  await tick();
  button(view(), '编辑').props.onClick();
  list(view(), (node) => node.props['aria-label'] === '模型选项 1')[0].props.onClick({ currentTarget: { focus() {} } });
  const input = () => list(view(), (node) => 'data-mo-image-input-settings' in node.props)[0];
  const box = () => list(input(), (node) => node.props['data-param-box'] === 'enum:quality')[0];
  const size = list(input(), (node) => node.props['data-param-box'] === 'size')[0];
  assert.ok(size);
  assert.equal(list(size, (node) => node.props['data-param-box'] === 'enum:quality').length, 0);
  const reference = list(input(), (node) => node.props['data-param-box'] === 'image')[0];
  assert.match(text(reference), /首帧|首尾帧/);
  const radios = () => list(box(), (node) => node.props.type === 'radio');
  const action = (label) => list(box(), (node) => node.type === 'button' && node.props['aria-label'] === label)[0];
  assert.equal(radios().length, 2);
  assert.equal(radios()[0].props.checked, true);
  assert.equal(list(box(), (node) => node.props['data-param-cell'] === 'actions')[0].props.style.justifyContent, 'center');
  action('删除该选项 1').props.onClick();
  assert.equal(radios().length, 1);
  assert.equal(radios()[0].props.checked, true);
  assert.equal(action('删除该选项 1').props.disabled, true);
  button(box(), '添加选项').props.onClick();
  list(box(), (node) => node.type === 'select')[0].props.onChange({ target: { value: '0' } });
  assert.equal(radios().length, 2);
  assert.equal(radios()[1].props.checked, true);
  action('删除该选项 1').props.onClick();
  await button(view(), '一键配置所有模型').props.onClick();
  await list(view(), (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  const entry = writes[0].config.providers[0].modelOptions[model];
  assert.deepEqual(entry.optionMappings.quality, [{ value: 'speed', label: '', hidden: true }]);
  assert.equal(entry.options.quality, 'quality');
  assert.equal(entry.options.fps, 30);
});

test('canvas batch keeps unknown aliases and model parameters on media settings save', async () => {
  for (const [kind,protocol,label] of [['video','seedance-ark','Seedance 2.5'],['audio','openai-compatible-speech','tts-1']]) {
    const provider={id:'relay',protocol,name:'Relay',models:['ep-88888','unknown'],
      names:{'ep-88888':label},baseUrl:'https://example.test/v1',modelOptions:{'ep-88888':{promptOptimization:false}}};
    const {settings,writes}=loadClient({[kind+'Config']:{providers:[provider],active:{providerId:'relay',model:'ep-88888'}}});
    const view=()=>settings(kind);
    view();
    await tick();
    button(view(),'编辑').props.onClick();
    button(view(),'批量匹配能力').props.onClick();
    await list(view(),node=>node.type==='form')[0].props.onSubmit({preventDefault(){}});
    const saved=writes[0].config.providers[0].modelOptions;
    assert.equal(saved['ep-88888'].canvasCapabilities.mode,'auto');
    assert.equal(saved['ep-88888'].promptOptimization,false);
    assert.equal(saved.unknown?.canvasCapabilities,undefined);
  }
});


test('one-click configuration assigns the correct defaults to every aliased preset model', async () => {
  const { client } = loadClient();
  for (const preset of Object.values(MEDIA_PRESETS)) {
    if (!preset.catalogModels.length) continue;
    const models = preset.catalogModels.map((model) => 'workspace/proxy-' + model + '@20261128');
    const provider = { id: 'preset', protocol: preset.id, name: preset.label, models,
      baseUrl: preset.baseUrl || 'https://media.test/v1', modelOptions: {} };
    const { settings, writes } = loadClient({
      [preset.kind + 'Config']: { providers: [provider], active: { providerId: provider.id, model: models[0] } }
    });
    const view = () => settings(preset.kind);
    view();
    await tick();
    button(view(), '编辑').props.onClick();
    await button(view(), '一键配置所有模型').props.onClick();
    await list(view(), (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
    const saved = writes[0].config.providers[0];
    assert.deepEqual(saved.models, models, preset.id);
    for (const [index, model] of preset.catalogModels.entries()) {
      const alias = models[index];
      assert.equal(client.mediaModelIdOf(preset, alias), model, preset.id);
      const type = Object.keys(preset.audioTypes || {}).find((name) => preset.audioTypes[name].models.includes(model));
      const plain = client.mediaOptionSpecFor(preset, model, type);
      assert.deepEqual(client.mediaOptionSpecFor(preset, alias, type), plain, preset.id);
      const defaults = Object.fromEntries(Object.entries(plain)
        .filter(([, spec]) => spec.default !== undefined)
        .map(([key, spec]) => [key, spec.default]));
      assert.deepEqual(saved.modelOptions[alias]?.options || {}, defaults, preset.id + '/' + model);
    }
  }
});

test('opaque audio and video model IDs remain visible in the settings catalog and picker', async () => {
  const opaque = 'voice-catalog/c040d762-2301-49eb-bbd3-cf2d886f74ff';
  const configs = Object.fromEntries([['audio', audio], ['video', video]].map(([kind, fixture]) => {
    const provider = { ...fixture.providers[0], models: [opaque] };
    return [kind + 'Config', { providers: [provider], active: { providerId: provider.id, model: opaque } }];
  }));
  const { seat, settings } = loadClient(configs);
  seat();
  await tick();
  trigger(seat()).props.onClick();
  for (const [kind, label] of [['audio', '音频'], ['video', '视频']]) {
    button(settings(kind), '编辑').props.onClick();
    const field = list(settings(kind), (node) => node.props['aria-label'] === '模型 ID 1')[0];
    assert.equal(field.props.value, opaque);
    assert.match(text(button(seat(), label)), /c040d762-2301-49eb-bbd3-cf2d886f74ff/);
  }
  assert.doesNotMatch(text(seat()), /未命名模型/);
});

test('image quality values retain provider order and put Auto next to Off', () => {
  const { client } = loadClient();
  assert.deepEqual(Array.from(client.qualityRailLevels({
    options: ['off', 'low', 'medium', 'high', 'auto'].map((value) => ({ value }))
  }), (level) => level.value), ['off', 'auto', 'low', 'medium', 'high']);
  assert.equal(client.qualityRailLevels(null).length, 0);
});

test('image settings hide unsupported capabilities and leave a submenu if its capability disappears', async () => {
  const { client, seat } = loadClient();
  await tick();
  const setCapabilities = (quality, control) => client.applyCatalog({ capabilities: [{
    providerId: 'image1',
    models: [{ model: 'example-image', quality, size: { control } }]
  }] });
  setCapabilities({ options: [{ value: 'off' }, { value: 'high' }] }, 'wh');
  trigger(seat()).props.onClick();
  button(seat(), '图像').props.onClick();
  assert.ok(button(seat(), '尺寸'));
  button(seat(), '质量').props.onClick();
  assert.equal(list(seat(), (node) => node.props.role === 'menuitemradio').length, 3);

  setCapabilities(null, 'none');
  const current = seat();
  assert.ok(button(current, '模型'));
  assert.ok(button(current, '提示词设置'));
  assert.doesNotMatch(text(current), /质量|尺寸/);
  assert.equal(list(current, (node) => node.props.role === 'menuitemradio').length, 0);
});

test('Codex keeps the compact model entry visible for all empty media categories', async () => {
  const empty = { providers: [], active: { providerId: '', model: '' } };
  const { seat, clickOutside, writes } = loadClient({
    codexSelector: true, imageConfig: { ...empty, defaults: image.defaults }, audioConfig: empty, videoConfig: empty
  });
  seat();
  await tick();
  for (const [category, title] of [['图像', '生图模型'], ['音频', '音频模型'], ['视频', '视频模型']]) {
    trigger(seat()).props.onClick();
    button(seat(), category).props.onClick();
    const tree = seat();
    const card = list(tree, node => 'data-mo-media-codex-card' in node.props)[0];
    const popup = list(tree, node => 'data-mo-media-codex-popover' in node.props)[0];
    assert.equal(card.props.style.height, 58);
    assert.equal(popup.props.style['--cmes-height'], card.props.style.height + 'px');
    assert.equal(list(card, node => node.props.role === 'slider').length, 0);
    assert.ok(codexSettingsButton(card));
    assert.equal(list(card, node => node.props.className === 'cmes-star').length, 1);
    const link = button(card, title);
    assert.equal(link.props.className, 'cmes-modelLink');
    link.props.onClick();
    assert.ok(text(seat()).includes('还没有模型，去“设置 → ' + title + '”添加'));
    list(seat(), node => 'data-mo-media-back' in node.props)[0].props.onClick();
    assert.ok(button(seat(), title));
    clickOutside();
  }
  assert.equal(writes.length, 0);
});

test('the Codex star edits the right preset library without a concrete audio or video model', async () => {
  const empty = { providers: [], active: { providerId: '', model: '' } };
  const { seat, writes } = loadClient({
    codexSelector: true, audioConfig: empty, videoConfig: { ...video, active: { ...video.active, model: 'auto' } }
  });
  seat();
  await tick();
  const openPresets = (category) => {
    trigger(seat()).props.onClick();
    button(seat(), category).props.onClick();
    const star = list(seat(), node => node.props.className === 'cmes-tool cmes-fast')[0];
    assert.equal(star.props['aria-label'], '编辑提示词预设');
    assert.equal(star.props['aria-haspopup'], 'dialog');
    star.props.onClick();
    const dialog = list(seat(), node => node.type === 'dialog')[0];
    assert.ok(text(dialog).includes(category + '模型 · 提示词预设'));
    return dialog;
  };
  const audioEditor = openPresets('音频');
  list(audioEditor, node => node.props['aria-label'] === '新增预设')[0].props.onClick();
  list(seat(), node => node.type === 'input').at(-1).props.onChange({ target: { value: '配音' } });
  list(seat(), node => node.type === 'textarea').at(-1).props.onChange({ target: { value: '台词 {prompt}' } });
  await button(seat(), '保存').props.onClick();
  await tick();
  button(seat(), '关闭').props.onClick();
  assert.doesNotMatch(text(openPresets('视频')), /配音/);
  button(seat(), '关闭').props.onClick();
  assert.match(text(openPresets('音频')), /配音/);
  assert.equal(writes.length, 0, 'editing the library must not change any provider or model selection');
});

test('choosing a first Codex model expands the compact card and restores its rail', async () => {
  const { seat, writes } = loadClient({ codexSelector: true, audioConfig: { ...audio, active: { providerId: '', model: '' } } });
  seat();
  await tick();
  trigger(seat()).props.onClick();
  button(seat(), '音频').props.onClick();
  button(seat(), '音频模型').props.onClick();
  button(seat(), 'Audio provider').props.onClick();
  button(seat(), 'Audio 2').props.onClick();
  await tick();
  const tree = seat();
  const card = list(tree, node => 'data-mo-media-codex-card' in node.props)[0];
  assert.equal(card.props.style?.height, undefined);
  assert.equal(list(tree, node => 'data-mo-media-codex-popover' in node.props)[0].props.style['--cmes-height'], '104px');
  assert.match(text(card), /Audio 2/);
  assert.equal(list(card, node => node.props.role === 'slider').length, 1);
  assert.deepEqual(writes[0].config.active, { providerId: 'audio1', model: 'audio-2' });
});

test('the Codex media category uses reference rows and models without quality stay locked at Ultra', async () => {
  const { seat, writes, clickOutside } = loadClient({ codexSelector: true });
  const marked = (tree, marker) => list(tree, (node) => marker in node.props)[0];
  const rail = () => list(seat(), (node) => node.props.role === 'slider')[0];
  seat();
  await tick();
  trigger(seat()).props.onClick();
  const categories = seat();
  assert.equal(marked(categories, 'data-mo-media-codex-card'), undefined);
  assert.ok(marked(categories, 'data-mo-media-codex-popover'));
  const rows = list(categories, (node) => node.props.className === 'cmes-row');
  assert.deepEqual(rows.map((node) => text(node.children[0])), ['图像', '音频', '视频']);
  for (const row of rows) {
    const value = list(row, (node) => node.props.className === 'cmes-rowValue')[0];
    assert.equal(value.children[0].props.className, 'cmes-rowFast cmes-star');
    assert.equal(value.children[1].props.className, 'cmes-rowCaption');
  }
  for (const [category, title] of [['图像', '生图模型'], ['音频', '音频模型'], ['视频', '视频模型']]) {
    button(seat(), category).props.onClick();
    const tree = seat();
    const card = marked(tree, 'data-mo-media-codex-card');
    assert.ok(card.props.className.includes('cmes-pane'));
    assert.equal(marked(tree, 'data-mo-media-codex-popover').props['aria-label'], title);
    assert.equal(marked(tree, 'data-mo-media-back'), undefined);
    assert.ok(!list(tree, (node) => node.props.className === 'cmes-head').length);
    const star = list(card, (node) => node.props.className === 'cmes-star')[0];
    assert.equal(list(star, (node) => node.type === 'path').length, 3);
    assert.equal(rail().props['aria-valuetext'], 'Ultra');
    assert.equal(rail().props.style['--cmes-slide'], '0s');
    assert.notEqual(list(card, node => node.props.className === 'cmes-fill')[0].props.style?.transition, 'none');
    assert.equal(rail().props['aria-disabled'], true);
    assert.equal(rail().props.onPointerDown, undefined);
    assert.equal(rail().props.onKeyDown, undefined);
    clickOutside();
    assert.equal(trigger(seat()).props['aria-expanded'], true);
    assert.ok(button(seat(), '图像'));
  }
  button(seat(), '音频').props.onClick();
  list(seat(), (node) => node.props.className === 'cmes-modelLink')[0].props.onClick();
  assert.equal(list(seat(), (node) => node.props.role === 'searchbox').length, 0);
  button(seat(), 'Audio provider').props.onClick();
  assert.equal(list(seat(), (node) => node.props.role === 'searchbox').length, 1);
  assert.ok(list(seat(), (node) => node.props.className === 'cmes-viewport view2')[0]);
  assert.ok(marked(seat(), 'data-mo-media-back'));
  assert.equal(text(list(seat(), (node) => node.props.className === 'cmes-title')[0]), 'Audio provider');
  button(seat(), 'Audio 2').props.onClick();
  await tick();
  assert.match(text(marked(seat(), 'data-mo-media-codex-card')), /Audio 2/);
  assert.deepEqual(writes[0].config.active, { providerId: 'audio1', model: 'audio-2' });
  assert.equal(writes[0].config.providers[0].modelOptions, undefined);
  clickOutside();
  assert.ok(button(seat(), '音频'));
  clickOutside();
  assert.equal(trigger(seat()).props['aria-expanded'], false);
});

test('Codex provider Auto uses the Image picker row and only marks the selected state', async () => {
  for (const model of [image.active.model, 'auto']) {
    const { seat } = loadClient({ codexSelector: true, imageConfig: { ...image, active: { ...image.active, model } } });
    seat();
    await tick();
    trigger(seat()).props.onClick();
    button(seat(), '图像').props.onClick();
    list(seat(), (node) => node.props.className === 'cmes-modelLink')[0].props.onClick();
    const row = () => list(seat(), (node) => node.type === 'button' && node.props.className === 'cmes-row')[0];
    assert.equal(text(row()).trim(), '自动');
    assert.equal(row().props['aria-pressed'], model === 'auto');
    assert.equal(list(row(), (node) => node.props.className === 'cmes-rowDot').length, model === 'auto' ? 1 : 0);
    assert.equal(row().props.onMouseEnter, undefined);
    assert.equal(row().props.onMouseMove, undefined);
    row().props.onFocus();
    assert.equal(row().props['data-highlighted'], undefined);
    assert.equal(row().props['data-option-index'], undefined);
  }
});

test('long Codex provider and model lists have independent 252px scroll areas', async () => {
  const models = Array.from({ length: 24 }, (_, index) => 'model-' + index);
  const providers = Array.from({ length: 18 }, (_, index) => ({
    ...image.providers[0], id: 'provider-' + index, name: 'Provider ' + index, models
  }));
  const { seat } = loadClient({ codexSelector: true, imageConfig: {
    ...image, providers, active: { providerId: providers[0].id, model: models[0] }
  } });
  seat();
  await tick();
  trigger(seat()).props.onClick();
  button(seat(), '图像').props.onClick();
  list(seat(), (node) => node.props.className === 'cmes-modelLink')[0].props.onClick();

  for (const [className, height] of [['cmes-rows', '308px'], ['cmes-list', '348px']]) {
    const tree = seat();
    const scroller = list(tree, (node) => node.props.className === className)[0];
    assert.equal(scroller.props.style.maxHeight, 252);
    assert.equal(scroller.props.style.overflowY, 'auto');
    assert.equal(scroller.props.style.overscrollBehavior, 'contain');
    const popover = list(tree, (node) => 'data-mo-media-codex-popover' in node.props)[0];
    assert.equal(popover.props.style['--cmes-height'], height);
    if (className === 'cmes-rows') button(tree, providers.at(-1).name).props.onClick();
  }
});

test('Codex shows and saves Auto for audio and video using the current provider catalog', async () => {
  const audioConfig = { ...audio, providers: [{ id: 'empty', name: 'Empty', models: [] }, ...audio.providers] };
  const { seat, writes } = loadClient({ codexSelector: true, audioConfig });
  const byClass = (className) => list(seat(), (node) => node.props.className === className)[0];
  const auto = () => button(seat(), '自动');
  seat();
  await tick();
  for (const [label, kind, fixture] of [['音频', 'audio', audio], ['视频', 'video', video]]) {
    trigger(seat()).props.onClick();
    button(seat(), label).props.onClick();
    byClass('cmes-modelLink').props.onClick();
    assert.equal(text(byClass('cmes-row')).trim(), '自动');
    assert.equal(auto().props['aria-pressed'], false);
    auto().props.onClick();
    await tick();
    assert.equal(writes.at(-1).kind, kind);
    assert.deepEqual(writes.at(-1).config.active, { providerId: fixture.active.providerId, model: 'auto' });
    assert.deepEqual(writes.at(-1).config.providers.at(-1).models, fixture.providers[0].models);
    assert.match(text(byClass('cmes-modelLink')), /自动/);
    byClass('cmes-modelLink').props.onClick();
    assert.equal(auto().props['aria-pressed'], true);
    assert.ok(list(auto(), (node) => node.props.className === 'cmes-rowDot')[0]);
    trigger(seat()).props.onClick();
  }
});

for (const codexSelector of [false, true]) {
  test('shared model browser searches all categories and keeps selection and focus in ' + (codexSelector ? 'Codex' : 'native'), async () => {
    for (const [label, fixture] of [['图像', image], ['音频', audio], ['视频', video]]) {
      const { seat } = loadClient({ codexSelector });
      seat();
      await tick();
      trigger(seat()).props.onClick();
      button(seat(), label).props.onClick();
      if (codexSelector) {
        list(seat(), (node) => node.props.className === 'cmes-modelLink')[0].props.onClick();
        const header = () => list(seat(), (node) => node.props.className === 'cmes-title')[0];
        const back = () => list(seat(), (node) => 'data-mo-media-back' in node.props)[0].props.onClick();
        const provider = () => button(seat(), fixture.providers[0].name);
        assert.equal(text(header()), '提供商');
        assert.equal(text(provider()).trim(), fixture.providers[0].name);
        assert.equal(list(provider(), (node) => node.props.className === 'cmes-rowValue').length, 0);
        back();
        assert.ok(list(seat(), (node) => node.props.role === 'slider')[0]);
        list(seat(), (node) => node.props.className === 'cmes-modelLink')[0].props.onClick();
        provider().props.onClick();
      } else {
        button(seat(), '模型').props.onClick();
      }
      const search = (value) => list(seat(), (node) => node.props.role === 'searchbox')[0].props.onChange({ target: { value } });
      const rows = () => list(seat(), (node) => node.props.role === 'menuitemradio');
      search(fixture.active.model.toUpperCase());
      assert.equal(rows().length, 1);
      assert.equal(rows()[0].props['aria-checked'], true);
      assert.equal(rows()[0].props['data-option-index'], 0);
      rows()[0].props.onFocus();
      assert.equal(rows()[0].props['data-highlighted'], '');
      search('unlisted model');
      assert.equal(rows().length, 0);
      if (codexSelector) {
        assert.equal(text(list(seat(), (node) => node.props.className === 'cmes-title')[0]), fixture.providers[0].name);
        list(seat(), (node) => 'data-mo-media-back' in node.props)[0].props.onClick();
        assert.equal(list(seat(), (node) => node.props.role === 'searchbox').length, 0);
        assert.ok(button(seat(), fixture.providers[0].name));
        button(seat(), fixture.providers[0].name).props.onClick();
        assert.equal(list(seat(), (node) => node.props.role === 'searchbox')[0].props.value, '');
        assert.ok(rows().length > 0);
      }
      if (fixture === image && !codexSelector) {
        search('自动');
        assert.equal(rows().length, 1);
        assert.match(text(rows()[0]), /自动/);
      }
    }
  });
}

// Minimal elements for the VM harness. The ancestor chain also exercises clicks on
// SVG children and text/icons nested in controls rather than just the button itself.
function outsideElement(tag, { parent = null, editable = false, onClick = null } = {}) {
  const element = {
    localName: tag, tagName: tag.toUpperCase(), nodeType: 1, parentElement: parent,
    isContentEditable: editable, onclick: onClick,
    getAttribute(name) { return editable && name === 'contenteditable' ? 'true' : null; },
    hasAttribute(name) { return this.getAttribute(name) !== null; },
    matches(selectors) {
      return selectors.split(',').some((part) => {
        const selector = part.trim();
        return selector === tag || (editable && selector.startsWith('[contenteditable'));
      });
    },
    closest(selectors) {
      return this.matches(selectors) ? this : parent?.closest(selectors) || null;
    }
  };
  return element;
}

test('Codex closes the slider card when an external action is pressed and leaves its event alone', async () => {
  const { seat, clickOutside, pressEscape } = loadClient({ codexSelector: true });
  const openCard = () => {
    trigger(seat()).props.onClick();
    button(seat(), '图像').props.onClick();
    assert.ok(list(seat(), (node) => node.props.role === 'slider').length);
  };
  seat();
  await tick();
  const buttonIcon = outsideElement('path', { parent: outsideElement('svg', { parent: outsideElement('button') }) });
  const editor = outsideElement('div', { editable: true });
  for (const target of [buttonIcon, outsideElement('textarea'), editor, outsideElement('div', { onClick() {} })]) {
    openCard();
    clickOutside(target);
    assert.equal(trigger(seat()).props['aria-expanded'], false, target.tagName);
  }
  openCard();
  trigger(seat()).props.onClick();
  assert.equal(trigger(seat()).props['aria-expanded'], false);
  openCard();
  pressEscape();
  assert.equal(trigger(seat()).props['aria-expanded'], false);
});

test('an outside paragraph distinguishes painted text from whitespace on the same line', async () => {
  const { seat, clickOutside } = loadClient({ codexSelector: true });
  const node = outsideElement('p');
  const textNode = { nodeType: 3, textContent: 'Short line' };
  node.childNodes = [textNode];
  node.ownerDocument = {
    createRange() {
      return {
        selectNodeContents(child) { assert.equal(child, textNode); },
        getClientRects() { return [{ left: 10, top: 10, right: 85, bottom: 25 }]; }
      };
    }
  };
  seat();
  await tick();
  trigger(seat()).props.onClick();
  button(seat(), '图像').props.onClick();
  assert.ok(list(seat(), (item) => item.props.role === 'slider').length);
  clickOutside(node, { clientX: 95, clientY: 17 });
  assert.ok(button(seat(), '图像'));
  button(seat(), '图像').props.onClick();
  assert.ok(list(seat(), (item) => item.props.role === 'slider').length);
  clickOutside(node, { clientX: 15, clientY: 17 });
  assert.equal(trigger(seat()).props['aria-expanded'], false);
});

test('outside whitespace closes Codex submenus and a card without a slider', async () => {
  const { seat, clickOutside } = loadClient({ codexSelector: true, videoConfig: { providers: [], active: {} } });
  const clickClass = (className) => list(seat(), (node) => node.props.className === className)[0].props.onClick();
  const go = (label) => button(seat(), label).props.onClick();
  const browse = () => { go('音频'); clickClass('cmes-modelLink'); };
  const options = () => { go('音频'); clickClass('cmes-tool cmes-reset'); };
  seat();
  await tick();
  for (const navigate of [() => {}, browse, () => { browse(); go('Audio provider'); }, options,
    () => { options(); go('音频配置'); go('语速'); }, () => go('视频')]) {
    trigger(seat()).props.onClick();
    navigate();
    assert.equal(list(seat(), (node) => node.props.role === 'slider').length, 0);
    clickOutside();
    assert.equal(trigger(seat()).props['aria-expanded'], false);
  }
});

test('a pointer inside the Codex card can open its model browser, while outside whitespace closes the native menu', async () => {
  const { seat, clickOutside } = loadClient({ codexSelector: true });
  seat();
  await tick();
  trigger(seat()).props.onClick();
  button(seat(), '音频').props.onClick();
  const menu = list(seat(), (node) => 'data-mo-media-codex-popover' in node.props)[0];
  const target = outsideElement('button');
  menu.props.ref.current = { contains: (node) => node === target };
  clickOutside(target);
  menu.props.ref.current = null;
  list(seat(), (node) => node.props.className === 'cmes-modelLink')[0].props.onClick();
  assert.ok(button(seat(), 'Audio provider'));
  const native = loadClient();
  native.seat();
  await tick();
  trigger(native.seat()).props.onClick();
  button(native.seat(), '图像').props.onClick();
  native.clickOutside();
  assert.equal(trigger(native.seat()).props['aria-expanded'], false);
});

test('picker uses declared roles, groups and field types for a model with nonstandard parameter names', async () => {
  const fieldOptions = {
    quality: { label: 'Old quality field', type: 'number', default: 1 },
    fidelity: { role: 'quality', label: 'Fidelity', type: 'string', default: 'draft', choices: ['draft', 'final'] },
    framing: { group: 'size', label: 'Framing', type: 'string', choices: ['wide', 'tall'], default: 'wide' },
    pixelCount: { group: 'size', label: 'Pixels', type: 'number', integer: true, min: 1, max: 100, default: 12 },
    ratio: { group: '', label: 'Playback ratio', type: 'number', default: 1 },
    note: { label: 'Note', type: 'string' },
    detailed: { group: 'Finishing', label: 'Detail', type: 'boolean', default: true }
  };
  const catalogs = { movies: { ...presets.movies, options: fieldOptions } };
  const { seat, writes } = loadClient({ codexSelector: true, catalogs });
  const go = (label) => button(seat(), label).props.onClick();
  seat();
  await tick();
  trigger(seat()).props.onClick();
  go('视频');
  const rail = list(seat(), (node) => node.props.role === 'slider')[0];
  rail.props.onKeyDown({ key: 'End', preventDefault() {}, stopPropagation() {} });
  await tick();
  assert.deepEqual(writes.at(-1).config.providers[0].modelOptions['video-1'].options, { fidelity: 'final' });
  codexSettingsButton(seat()).props.onClick();
  go('视频配置');
  assert.ok(button(seat(), 'Playback ratio'));
  assert.ok(button(seat(), 'Finishing'));
  assert.ok(button(seat(), 'Old quality field'));
  assert.doesNotMatch(text(seat()), /Fidelity/);
  go('尺寸');
  assert.ok(list(seat(), (node) => node.type === 'select' && node.props['aria-label'] === 'Framing').length);
  const pixels = list(seat(), (node) => node.props['aria-label'] === 'Pixels' && node.props.type === 'number')[0];
  assert.equal(pixels.props.step, 1);
  assert.equal(pixels.props.max, 100);
  assert.equal(list(seat(), (node) => node.props['aria-label'] === 'Playback ratio').length, 0);
  const autoSize = list(seat(), (node) => node.props.type === 'checkbox')[0];
  await autoSize.props.onChange({ target: { checked: true } });
  assert.deepEqual(writes.at(-1).config.providers[0].modelOptions['video-1'].options,
    { fidelity: 'final', framing: null, pixelCount: null });

  const native = loadClient({ catalogs });
  native.seat();
  await tick();
  trigger(native.seat()).props.onClick();
  for (const label of ['视频', '视频配置', 'Note']) button(native.seat(), label).props.onClick();
  const note = list(native.seat(), (node) => node.props['aria-label'] === 'Note' && node.props.type === 'text')[0];
  assert.equal(note.props.maxLength, 2048);
  button(native.seat(), '返回').props.onClick();
  assert.ok(button(native.seat(), 'Fidelity'));
});

test('Codex quality rail handles refreshed capabilities while a level is being dragged', async () => {
  const { seat, client } = loadClient({ codexSelector: true });
  seat();
  await tick();
  const offer = (values) => client.applyCatalog({ capabilities: [{ providerId: image.active.providerId,
    models: [{ model: image.active.model, quality: { options: values.map((value) => ({ value })) } }] }] });
  offer(['low', 'medium', 'high', 'max']);
  trigger(seat()).props.onClick();
  button(seat(), '图像').props.onClick();
  const slider = () => list(seat(), (node) => node.props.role === 'slider')[0];
  assert.equal(list(seat(), node => node.props.className === 'cmes-infinity').length, 0);
  slider().props.onPointerDown({ button: 0, pointerId: 7, currentTarget: { setPointerCapture() {}, focus() {} } });
  assert.equal(slider().props['data-pressed'], '');
  assert.equal(slider().props.className, 'cmes-rail', 'the knob responds to press before dragging');
  const props = slider().props;
  const styles = new Map(), classes = new Set();
  props.ref.current = {
    style: { setProperty: (key, val) => styles.set(key, val), removeProperty: key => styles.delete(key) },
    classList: { add: key => classes.add(key), remove: key => classes.delete(key) }
  };
  props.onPointerMove({ clientX: 199, pointerId: 7, currentTarget: {
    getBoundingClientRect: () => ({ left: 0, width: 200 }), hasPointerCapture: () => true
  } });
  assert.equal(styles.get('--cmes-live'), '1');
  assert.ok(classes.has('dragging'));
  offer(['low', 'high']);
  assert.equal(slider().props['aria-valuenow'], slider().props['aria-valuemax']);
  assert.equal(slider().props['aria-valuetext'], 'Ultra');
  slider().props.onPointerCancel();
  assert.equal(styles.size, 0);
  assert.equal(classes.size, 0);
  assert.equal(slider().props['data-pressed'], undefined);
  assert.equal(slider().props.className, 'cmes-rail');
});

test('the category star follows the selected model prompt setting', async () => {
  const { seat, clickOutside } = loadClient({ codexSelector: true });
  seat();
  await tick();
  trigger(seat()).props.onClick();
  const hasStar = () => list(button(seat(), '音频'), (node) => node.props.className === 'cmes-rowFast cmes-star').length === 1;
  assert.ok(hasStar());
  button(seat(), '音频').props.onClick();
  const fast = () => list(seat(), (node) => node.type === 'button' && node.props['aria-label'] === '提示词设置')[0];
  fast().props.onClick();
  const back = list(seat(), (node) => 'data-mo-media-back' in node.props)[0];
  assert.equal(back.props.className, 'cmes-back');
  assert.equal(back.props.style, undefined);
  back.props.onClick();
  fast().props.onClick();
  const rows = list(seat(), (node) => node.props.className === 'cmes-row');
  assert.deepEqual(rows.map((row) => row.children[0].children[0]), ['AI 提示词优化', '提示词预设']);
  assert.ok(rows.every((row) => row.children[0].props.className === 'cmes-rowName'));
  assert.equal(rows[0].children[1].props.type, 'checkbox');
  assert.match(rows[0].children[1].props['aria-description'], /\{prompt\}/);
  assert.equal(text(rows[1].children[1]), '未选择');
  assert.equal(rows[1].children[2].children[0].props.className, 'cmes-iconSmall');
  assert.doesNotMatch(text(seat()), /编辑提示词预设/);
  rows[1].props.onClick();
  assert.equal(promptOptimization(seat()), undefined);
  const gear = button(seat(), '编辑提示词预设').children[0].children[0];
  assert.equal(gear.type, 'svg');
  assert.equal(gear.props['aria-hidden'], 'true');
  assert.equal(list(gear, (node) => node.type === 'circle').length, 1);
  list(seat(), (node) => 'data-mo-media-back' in node.props)[0].props.onClick();
  assert.equal(promptOptimization(seat()).props.checked, true);
  await promptOptimization(seat()).props.onChange({ target: { checked: false } });
  assert.equal(promptOptimization(seat()).props.checked, false);
  clickOutside();
  trigger(seat()).props.onClick();
  assert.equal(hasStar(), false);
});

test('Codex quality changes persist a real video quality value and keep the other options', async () => {
  const videoConfig = {
    providers: [{ id: 'video1', name: 'CogVideoX', presetId: 'zhipu-video', models: ['cogvideox-3'],
      modelOptions: { 'cogvideox-3': { options: { quality: 'speed', duration: 10 } } } }],
    active: { providerId: 'video1', model: 'cogvideox-3' }
  };
  const { seat, writes } = loadClient({ codexSelector: true, videoConfig });
  const rail = () => list(seat(), (node) => node.props.role === 'slider')[0];
  seat();
  await tick();
  trigger(seat()).props.onClick();
  button(seat(), '视频').props.onClick();
  assert.equal(rail().props['aria-valuenow'], 1);
  rail().props.onKeyDown({ key: 'End', preventDefault() {}, stopPropagation() {} });
  await tick();
  assert.deepEqual(writes[0].config.providers[0].modelOptions['cogvideox-3'].options, { quality: 'quality', duration: 10 });
  assert.equal(rail().props['aria-valuetext'], 'Ultra');
  assert.equal(rail().props['aria-disabled'], undefined);
  codexSettingsButton(seat()).props.onClick();
  button(seat(), '视频配置').props.onClick();
  assert.ok(button(seat(), '尺寸'));
  assert.ok(button(seat(), '时长'));
  assert.doesNotMatch(text(seat()), /质量/);
});

test('image Auto displays a parameter only when a candidate can use it', async () => {
  const imageConfig = {
    ...image,
    providers: [{ ...image.providers[0], models: ['example-image', 'second-image'] }],
    active: { ...image.active, model: 'auto' }
  };
  const { client, seat } = loadClient({ imageConfig });
  await tick();
  const setCandidates = (second) => client.applyCatalog({ capabilities: [{
    providerId: 'image1', models: [
      { model: 'example-image', quality: null, size: { control: 'none' } },
      { model: 'second-image', ...second }
    ]
  }] });
  setCandidates({ quality: null, size: { control: 'none' } });
  trigger(seat()).props.onClick();
  button(seat(), '图像').props.onClick();
  assert.doesNotMatch(text(seat()), /质量|尺寸/);

  setCandidates({ quality: { options: [{ value: 'high' }] }, size: { control: 'prompt' } });
  assert.ok(button(seat(), '质量'));
  assert.ok(button(seat(), '尺寸'));
});

test('Codex settings use separate configuration and other settings pages with shared back buttons', async () => {
  const { seat } = loadClient({ codexSelector: true });
  const one = (match) => list(seat(), match)[0];
  const heading = () => text(one((node) => node.props.className === 'cmes-title'));
  const back = () => {
    const row = one((node) => 'data-mo-media-back' in node.props);
    assert.equal(row.props.style, undefined);
    row.props.onClick();
  };
  const click = (label) => button(seat(), label).props.onClick();
  const checkbox = (label) => one((node) => node.props.type === 'checkbox' && node.props['aria-label'] === label);
  seat();
  await tick();
  for (const [category, config, submenu, labels] of [
    ['音频', '音频配置', '语速', ['语速']], ['视频', '视频配置', '尺寸', ['宽高比', '分辨率']]
  ]) {
    trigger(seat()).props.onClick();
    click(category);
    assert.equal(heading(), '');
    const gear = codexSettingsButton(seat());
    assert.equal(gear.props['aria-label'], '设置');
    assert.equal(gear.props.title, undefined);
    assert.equal(typeof gear.props.onPointerEnter, 'function');
    gear.props.onClick();
    assert.equal(heading(), '设置');
    assert.deepEqual(list(seat(), (node) => node.props.role === 'menuitem').map(text).map((label) => label.trim()),
      [config, '其他设置']);
    assert.equal(checkbox('限制生成数量'), undefined);
    click('其他设置');
    assert.equal(heading(), '其他设置');
    assert.ok(checkbox('限制生成数量'));
    assert.ok(checkbox('主动读取'));
    assert.equal(list(seat(), (node) => node.props.role === 'menuitem').length, 0);
    back();
    assert.equal(heading(), '设置');
    click(config);
    assert.equal(heading(), config);
    assert.equal(checkbox('主动读取'), undefined);
    click(submenu);
    assert.equal(heading(), submenu);
    const auto = () => one((node) => node.props.type === 'checkbox');
    const control = (label) => one((node) => ['input', 'select'].includes(node.type) && node.props['aria-label'] === label);
    const rows = () => list(seat(), (node) => node.props.style?.opacity === 0.5 &&
      labels.some((label) => list(node, (child) => child.props['aria-label'] === label).length));
    assert.equal(auto().props.checked, false);
    await auto().props.onChange({ target: { checked: true } });
    assert.equal(rows().length, labels.length);
    for (const label of labels) assert.equal(control(label).props.disabled, true);
    await auto().props.onChange({ target: { checked: false } });
    assert.equal(rows().length, 0);
    for (const label of labels) assert.equal(control(label).props.disabled, false);
    back();
    assert.equal(heading(), config);
    back();
    assert.equal(heading(), '设置');
    back();
    assert.ok(one((node) => node.props.role === 'slider'));
    assert.equal(heading(), '');
    trigger(seat()).props.onClick();
  }
});

for (const codexSelector of [false, true]) {
  test('other image settings toggle output limits and proactive reading in ' + (codexSelector ? 'Codex' : 'native'), async () => {
    const { seat } = loadClient({ codexSelector });
    seat();
    await tick();
    trigger(seat()).props.onClick();
    button(seat(), '图像').props.onClick();
    if (codexSelector) codexSettingsButton(seat()).props.onClick();
    button(seat(), '其他设置').props.onClick();
    const checkbox = (label) => list(seat(), (node) => node.type === 'input' && node.props['aria-label'] === label)[0];
    assert.equal(checkbox('限制生成数量').props.checked, true);
    checkbox('限制生成数量').props.onChange({ target: { checked: false } });
    assert.equal(checkbox('限制生成数量').props.checked, false);
    assert.equal(checkbox('主动读取').props.checked, false);
    checkbox('主动读取').props.onChange({ target: { checked: true } });
    assert.equal(checkbox('主动读取').props.checked, true);
  });

  test('automatic image size disables and greys the preset row in ' + (codexSelector ? 'Codex' : 'native'), async () => {
    const { client, seat } = loadClient({ codexSelector });
    seat();
    await tick();
    client.applyCatalog({ capabilities: [{ providerId: 'image1', models: [
      { model: 'example-image', size: { control: 'preset', tiers: [{ value: '1K' }, { value: '2K' }] } }
    ] }] });
    const one = (match) => list(seat(), match)[0];
    trigger(seat()).props.onClick();
    button(seat(), '图像').props.onClick();
    if (codexSelector) {
      codexSettingsButton(seat()).props.onClick();
      assert.deepEqual(list(seat(), (node) => node.props.className === 'cmes-rowName').map(text), ['尺寸设置', '其他设置']);
    }
    button(seat(), codexSelector ? '尺寸设置' : '尺寸').props.onClick();
    const preset = () => button(seat(), '预设');
    const checkbox = (label) => one((node) => node.props.type === 'checkbox' && node.props['aria-label'] === label);
    const auto = () => checkbox('自动尺寸');
    const strict = () => checkbox('严格');
    assert.equal(preset().props.disabled, false);
    assert.equal(preset().props.style, undefined);
    assert.deepEqual(auto().props.style, strict().props.style);
    if (codexSelector) {
      assert.equal(text(one((node) => 'data-mo-media-choice-value' in node.props)), '2K');
      assert.equal(text(one((node) => node.props.className === 'cmes-title')), '尺寸设置');
      assert.equal(checkbox('限制生成数量'), undefined);
      preset().props.onClick();
      assert.equal(text(one((node) => node.props.className === 'cmes-title')), '预设');
      assert.ok(one((node) => node.props['aria-checked'] === true && node.props.className === 'cmes-model sel'));
      one((node) => 'data-mo-media-back' in node.props).props.onClick();
    }
    auto().props.onChange({ target: { checked: true } });
    assert.equal(preset().props.disabled, true);
    assert.equal(preset().props.style.opacity, 0.5);
    assert.equal(preset().props.onClick, undefined);
    assert.notEqual(strict().props.disabled, true);
    auto().props.onChange({ target: { checked: false } });
    assert.equal(preset().props.disabled, false);
    assert.equal(preset().props.style, undefined);
  });
}

test('image preset tiers preserve the localized custom row and its size controls', async () => {
  const { client, seat } = loadClient();
  await tick();
  client.applyCatalog({ capabilities: [{
    providerId: 'image1',
    models: [{ model: 'example-image', size: { control: 'preset', tiers: [{ value: '2K' }, { value: '4K' }], custom: true } }]
  }] });
  trigger(seat()).props.onClick();
  button(seat(), '图像').props.onClick();
  const imageSettings = seat();
  for (const label of ['模型', '尺寸', '提示词设置']) assert.ok(button(imageSettings, label));
  assert.doesNotMatch(text(imageSettings), /质量/);
  assert.equal(list(imageSettings, (node) => node.props.role === 'searchbox').length, 0);
  button(seat(), '尺寸').props.onClick();
  const size = seat();
  assert.equal(list(size, (node) => node.type === 'input' && node.props['aria-label'] === '宽').length, 0);
  button(size, '预设').props.onClick();
  const tiers = seat();
  assert.match(text(tiers), /4K/);
  assert.doesNotMatch(text(tiers), /\[object Object\]/);
  button(tiers, '自定义').props.onClick();
  assert.equal(list(seat(), (node) => node.type === 'input' && node.props['aria-label'] === '宽').length, 1);
});

test('the image size value respects the model control and preserves settings on round-trip', () => {
  const { client } = loadClient();
  assert.equal(client.sizeValueLabel({ control: 'aspect' }, { auto: false, aspect: '3:4', tier: '2K' }), '3:4 · 2K');
  assert.equal(client.sizeValueLabel({ control: 'preset' }, { auto: false, preset: '2K' }), '2K');
  assert.equal(client.sizeValueLabel({ control: 'wh' }, { auto: false, width: 1024, height: 768 }), '1024 × 768');
  assert.equal(client.sizeControlOf({ control: 'nonsense' }), 'wh');
  assert.equal(client.sizeSpecFor('missing-provider', 'missing-model'), null);
  const { defaults } = client.normalizeImageStore({ defaults: { width: 1024, height: 1536, strict: true, aspect: '2:3', tier: '2K', preset: '2K' } });
  assert.equal(defaults.width, 1024);
  assert.equal(defaults.strict, true);
  assert.equal(defaults.aspect, '2:3');
  assert.equal(defaults.tier, '2K');
  assert.equal(defaults.preset, '2K');
});

for (const [kind, category, codexSelector] of [['image', '图像', false], ['audio', '音频', true], ['video', '视频', false]]) {
  test(kind + ' keeps the optimization preference independent of the selected prompt preset', async () => {
    const promptPresets = { [kind]: [
      { id: 'auto', name: '可填内容', content: '前缀 {prompt} 后缀' },
      { id: 'fixed', name: '固定内容', content: '原样提交' }
    ] };
    const { seat, writes } = loadClient({ codexSelector, imageConfig: { ...image, defaults: { ...image.defaults, promptPresets } } });
    seat();
    await tick();
    const open = () => {
      trigger(seat()).props.onClick();
      button(seat(), category).props.onClick();
      const settings = codexSelector
        ? list(seat(), (node) => node.type === 'button' && node.props['aria-label'] === '提示词设置')[0]
        : button(seat(), '提示词设置');
      settings.props.onClick();
    };
    const select = async (name) => {
      button(seat(), '提示词预设').props.onClick();
      const items = list(seat(), (node) => node.props.role === 'menuitemradio' || node.props.role === 'menuitem');
      assert.match(text(items.at(-1)), /编辑提示词预设/);
      await button(seat(), name).props.onClick();
      list(seat(), (node) => 'data-mo-media-back' in node.props)[0].props.onClick();
    };
    const check = (caption, checked, disabled = false) => {
      assert.equal(text(button(seat(), '提示词预设').children[1]), caption);
      assert.equal(promptOptimization(seat()).props.checked, checked);
      assert.equal(promptOptimization(seat()).props.disabled, disabled);
    };
    open();
    check('未选择', true);
    assert.doesNotMatch(text(seat()), /可填内容|固定内容/);
    await select('可填内容');
    check('可填内容', true);
    await promptOptimization(seat()).props.onChange({ target: { checked: false } });
    check('可填内容', false);
    await select('可填内容');
    check('未选择', false);
    await select('可填内容');
    check('可填内容', false);
    await promptOptimization(seat()).props.onChange({ target: { checked: true } });
    check('可填内容', true);
    if (kind !== 'image') {
      const { active, providers } = writes.at(-1).config;
      assert.deepEqual(providers[0].modelOptions[active.model], { promptPresetId: 'auto', promptOptimization: true });
    }
    await select('固定内容');
    check('固定内容', false, true);
    trigger(seat()).props.onClick();
    open();
    check('固定内容', false, true);
    await select('可填内容');
    check('可填内容', true);
  });
}

test('prompt presets support editing, toggling off and confirmed deletion in a per-media submenu', async () => {
  const promptPresets = { image: [], audio: [{ id: 'a', name: '配音', content: '音频台词' }],
    video: [{ id: 'v', name: '运镜', content: '镜头推近' }] };
  const { seat } = loadClient({ imageConfig: { ...image, defaults: { ...image.defaults, promptPresets } } });
  seat();
  await tick();
  const openMenu = (category = '图像') => {
    trigger(seat()).props.onClick();
    button(seat(), category).props.onClick();
    button(seat(), '提示词设置').props.onClick();
    button(seat(), '提示词预设').props.onClick();
  };
  const byLabel = (label) => list(seat(), (node) => node.props['aria-label'] === label && node.type === 'button').at(-1);
  const input = (type, value) => list(seat(), (node) => node.type === type).at(-1).props.onChange({ target: { value } });
  openMenu();
  button(seat(), '编辑提示词预设').props.onClick();
  byLabel('新增预设').props.onClick();
  const name = '一'.repeat(20);
  input('input', name + '二');
  assert.equal(list(seat(), (node) => node.type === 'input').at(-1).props.value, name);
  input('textarea', 'first line\nsecond line');
  button(seat(), '保存').props.onClick();
  await tick();
  byLabel('编辑').props.onClick();
  input('input', '人像');
  button(seat(), '保存').props.onClick();
  await tick();
  button(seat(), '关闭').props.onClick();
  openMenu();
  button(seat(), '人像').props.onClick();
  await tick();
  assert.equal(button(seat(), '人像').props['aria-checked'], true);
  button(seat(), '返回').props.onClick();
  assert.equal(promptOptimization(seat()).props.checked, false);
  assert.equal(promptOptimization(seat()).props.disabled, true);
  button(seat(), '提示词预设').props.onClick();
  button(seat(), '编辑提示词预设').props.onClick();
  byLabel('编辑').props.onClick();
  input('textarea', '画一幅 {prompt} 的人像');
  await button(seat(), '保存').props.onClick();
  button(seat(), '关闭').props.onClick();
  openMenu();
  assert.equal(button(seat(), '人像').props['aria-checked'], true);
  button(seat(), '返回').props.onClick();
  assert.equal(promptOptimization(seat()).props.checked, true);
  assert.equal(promptOptimization(seat()).props.disabled, false);
  button(seat(), '提示词预设').props.onClick();
  button(seat(), '人像').props.onClick();
  await tick();
  assert.equal(button(seat(), '人像').props['aria-checked'], false);
  button(seat(), '编辑提示词预设').props.onClick();
  byLabel('删除').props.onClick();
  button(seat(), '取消').props.onClick();
  assert.ok(text(seat()).includes('人像'));
  byLabel('删除').props.onClick();
  button(seat(), '删除').props.onClick();
  await tick();
  assert.equal(list(seat(), (node) => node.type === 'td').length, 0);
  button(seat(), '关闭').props.onClick();
  for (const [category, expected] of [['音频', '配音'], ['视频', '运镜']]) {
    openMenu(category);
    const names = list(seat(), (node) => node.props.role === 'menuitemradio').map((node) => text(node).trim());
    assert.deepEqual(names, [expected]);
    trigger(seat()).props.onClick();
  }
});
