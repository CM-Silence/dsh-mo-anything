import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { MEDIA_PRESETS } from '../lib/media-providers.js';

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

function loadClient({ imageConfig = image, audioConfig = audio, videoConfig = video } = {}) {
  let definition;
  let current;
  const frames = new Map();
  const effects = [];
  const registrations = [];
  const writes = [];
  const discoveries = [];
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
    if (url === '/api/mo-anything/config') {
      if (options.method === 'PUT') {
        const change = JSON.parse(options.body);
        writes.push(change);
        config = { ...config, [change.kind]: change.config };
      }
      return Response.json({ config, presets });
    }
    if (url === '/api/mo-anything/models') {
      discoveries.push(JSON.parse(options.body));
      return Response.json({ models: ['local-voice', 'second-voice'], names: { 'local-voice': 'Local voice' } });
    }
    return Response.json({ config: imageConfig });
  }
  const listeners = new Map();
  const window = {
    __ModuleLoader__: { load(module) { definition = module; } },
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) { listeners.get(type)?.delete(listener); },
    dispatchEvent(event) { for (const listener of listeners.get(event.type) || []) listener(event); }
  };
  const document = {
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener() {}, removeEventListener() {},
    body: {}, styleSheets: [], adoptedStyleSheets: []
  };
  vm.runInNewContext(source, {
    window, document, fetch, AbortSignal, URL,
    Event: class Event { constructor(type) { this.type = type; } },
    CustomEvent: class CustomEvent {},
    setTimeout: () => 0,
    clearTimeout() {}
  });
  const client = definition.factory((name) => name === 'react' ? React
    : name === '@deepseek-ai/dsh-client-ui-primitives' ? { IconChevronDownOutlineRegular: 'NativeChevronDown' } : {});
  client.apply({
    effect() {},
    slots: {
      inject(_name, register) { register(); },
      register(slot, component) { registrations.push({ slot, component }); }
    }
  });
  function expand(node, path = '') {
    if (Array.isArray(node)) return node.map((child, index) => expand(child, path + '/' + (child?.props?.key || index)));
    if (node == null || typeof node !== 'object') return node;
    if (typeof node.type === 'function') {
      const key = path + '/' + node.type.name;
      if (!frames.has(key)) frames.set(key, { state: [], effects: [] });
      current = frames.get(key);
      current.index = 0;
      return expand(node.type(node.props), key);
    }
    return { ...node, children: expand(node.children, path) };
  }
  function render(id, slotType) {
    const registration = registrations.find(({ slot }) => slot.id === id && slot.name === slotType);
    const tree = expand(React.createElement(registration.component, registration.slot.inject()), id);
    for (const effect of effects.splice(0)) effect();
    return tree;
  }
  return {
    registrations, writes, discoveries, client: client.__test,
    seat: () => render('mo-image-model-seat', 'conversation.input.right'),
    settings: (kind) => render('mo-' + kind + '-models', 'settings.section')
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

function list(node, match) {
  if (Array.isArray(node)) return node.flatMap((child) => list(child, match));
  if (node && typeof node === 'object') return [...(match(node) ? [node] : []), ...list(node.children, match)];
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

function trigger(tree) {
  return list(tree, (node) => node.type === 'button' && 'data-mo-media-trigger' in node.props)[0];
}

test('all three settings categories have a native slot and icon', () => {
  const { registrations } = loadClient();
  const sections = registrations.filter(({ slot }) => slot.name === 'settings.section');
  assert.deepEqual(sections.map(({ slot }) => slot.label()), ['生图模型', '音频模型', '视频模型']);
  for (const { slot } of sections) {
    const icon = registrations.find((entry) => entry.slot.name === 'settings.section.icon' && entry.slot.id === slot.id);
    assert.equal(icon.component({ size: 20 }).props.width, 20);
  }
});

test('the icon opens categories, then settings, then the searchable model list', async () => {
  const { seat, writes } = loadClient();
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
    [['图像', 'Example image'], ['音频', 'audio-1'], ['视频', 'video-1']]);
  button(tree, '视频').props.onClick();
  tree = seat();
  assert.equal(list(tree, (node) => node.props.role === 'searchbox' || node.props.role === 'menuitemradio').length, 0);
  assert.ok(button(tree, '尺寸'));
  assert.ok(button(tree, '时长（秒）'));
  button(tree, '模型').props.onClick();
  tree = seat();
  assert.ok(button(tree, 'video-1').props['aria-checked']);
  assert.doesNotMatch(text(tree), /audio-2/);
  button(tree, '返回').props.onClick();
  assert.ok(button(seat(), '时长（秒）'));
  button(seat(), '返回').props.onClick();
  button(seat(), '音频').props.onClick();
  tree = seat();
  assert.ok(button(tree, '音色'));
  assert.ok(button(tree, '语速'));
  button(tree, '模型').props.onClick();
  tree = seat();
  assert.equal(button(tree, 'audio-2').props['aria-checked'], false);
  const search = list(tree, (node) => node.props.role === 'searchbox')[0];
  search.props.onChange({ target: { value: 'audio-2' } });
  tree = seat();
  assert.doesNotMatch(text(tree), /audio-1/);
  button(tree, 'audio-2').props.onClick();
  await tick();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].kind, 'audio');
  assert.deepEqual(writes[0].config.active, { providerId: 'audio1', model: 'audio-2' });
  assert.equal(trigger(seat()).props['aria-expanded'], false);
  trigger(seat()).props.onClick();
  assert.equal(text(button(seat(), '音频').children[1]), 'audio-2');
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

test('media option pages edit the selected model and reset to saved provider defaults', async () => {
  const { seat, writes } = loadClient();
  seat();
  await tick();
  trigger(seat()).props.onClick();
  button(seat(), '视频').props.onClick();
  button(seat(), '尺寸').props.onClick();
  const optionForm = () => list(seat(), (node) => node.type === 'form' && 'data-mo-media-setting' in node.props)[0];
  const selects = list(optionForm(), (node) => node.type === 'select');
  assert.equal(selects.length, 2);
  selects[0].props.onChange({ target: { value: '9:16' } });
  selects[1].props.onChange({ target: { value: '1080P' } });
  await optionForm().props.onSubmit({ preventDefault() {} });
  assert.equal(writes[0].kind, 'video');
  assert.deepEqual(writes[0].config.providers[0].options, { duration: 8 });
  assert.deepEqual(writes[0].config.providers[0].modelOptions['video-1'].options, { ratio: '9:16', resolution: '1080P' });
  assert.deepEqual(writes[0].config.active, { providerId: 'video1', model: 'video-1' });
  assert.match(text(button(seat(), '尺寸')), /9:16 · 1080P/);

  button(seat(), '时长（秒）').props.onClick();
  const input = list(optionForm(), (node) => node.type === 'input')[0];
  assert.equal(input.props.placeholder, '8');
  assert.equal(input.props.step, 1);
  input.props.onChange({ target: { value: '11', valueAsNumber: 11 } });
  await optionForm().props.onSubmit({ preventDefault() {} });
  assert.match(text(button(seat(), '时长（秒）')), /11/);

  button(seat(), '时长（秒）').props.onClick();
  list(optionForm(), (node) => node.type === 'input')[0].props.onChange({ target: { value: '' } });
  await optionForm().props.onSubmit({ preventDefault() {} });
  assert.deepEqual(writes[2].config.providers[0].modelOptions['video-1'].options, { ratio: '9:16', resolution: '1080P' });
  assert.match(text(button(seat(), '时长（秒）')), /8/);

  button(seat(), '返回').props.onClick();
  button(seat(), '音频').props.onClick();
  button(seat(), '语速').props.onClick();
  const speed = list(optionForm(), (node) => node.type === 'input')[0];
  assert.equal(speed.props.min, 0.5);
  speed.props.onChange({ target: { value: '1.25', valueAsNumber: 1.25 } });
  await optionForm().props.onSubmit({ preventDefault() {} });
  assert.equal(writes[3].kind, 'audio');
  assert.deepEqual(writes[3].config.providers[0].modelOptions['audio-1'].options, { speed: 1.25 });
});

test('audio provider setup loads its preset catalog and leaves a saved key out of edit payloads', async () => {
  const { settings, writes } = loadClient();
  settings('audio');
  await tick();
  button(settings('audio'), '编辑').props.onClick();
  let tree = settings('audio');
  const form = list(tree, (element) => element.type === 'form')[0];
  assert.doesNotMatch(text(form), /API 协议|Movies preset/);
  assert.equal(list(form, (element) => element.type === 'a')[0].props.href, 'https://audio.test/');
  const secret = list(form, (element) => element.type === 'input' && element.props.type === 'password')[0];
  assert.equal(secret.props.value, '');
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
  const modelId = list(draft, (element) => element.props['aria-label'] === '模型 ID 1')[0];
  assert.equal(modelId.props.value, 'narrator-1');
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
  const workflow = '{"1":{"class_type":"Text","inputs":{"text":"{{prompt}}"}}}';
  button(form(), '添加模型').props.onClick();
  change(labeled('模型 ID 1'), 'local-video');
  change(labeled('显示名称 1'), 'Local video');
  labeled('模型选项 1').props.onClick({ currentTarget: { focus() {} } });
  assert.match(text(form()), /\{\{prompt\}\}/);
  assert.equal(list(form(), (node) => 'data-mo-image-input-settings' in node.props).length, 1);
  change(controls('textarea')[0], workflow);
  await form().props.onSubmit({ preventDefault() {} });
  const local = writes[0].config.providers.at(-1);
  assert.equal(local.protocol, 'comfyui-video');
  assert.equal(local.presetId, 'comfyui-video');
  assert.equal(local.modelOptions['local-video'].workflow, workflow);
  assert.equal(local.names['local-video'], 'Local video');

  button(settings('video'), '添加模型提供商').props.onClick();
  button(settings('video'), '自定义模型 API').props.onClick();
  change(controls('input').find((node) => node.props.type === 'url'), 'https://custom.test/v1');
  change(labeled('API 协议'), 'runway');
  const protocolField = list(form(), (node) => 'data-mo-image-protocol' in node.props)[0];
  assert.equal(list(protocolField, (node) => node.type === 'a').length, 0);
  const routeHelp = list(protocolField, (node) => 'data-route-help' in node.props)[0];
  assert.match(routeHelp.props['aria-description'], /\/text_to_video/);
  assert.doesNotMatch(routeHelp.props['aria-description'], /https?:\/\//);

  change(labeled('API 协议'), 'custom-video');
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
  await form().props.onSubmit({ preventDefault() {} });
  const custom = writes[1].config.providers.at(-1);
  assert.equal(custom.presetId, '');
  assert.equal(custom.protocol, 'custom-video');
  assert.equal(custom.request.path, '/clips');
  assert.equal(custom.request.responseType, 'binary');
  assert.equal(custom.request.format, 'mp4');
  assert.deepEqual(custom.models, ['custom-clip']);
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

test('media input settings use both host select classes for ratio and format', async () => {
  const { settings } = loadClient();
  settings('video');
  await tick();
  for (const [kind, value, label] of [['audio', 'elevenlabs', '格式'], ['video', 'movies', '宽高比']]) {
    button(settings(kind), '添加模型提供商').props.onClick();
    const find = (predicate) => list(settings(kind), predicate)[0];
    const presetSelect = find((node) => node.type === 'select');
    presetSelect.props.onChange({ target: { value } });
    find((node) => node.props['aria-label'] === '模型选项 1').props.onClick({ currentTarget: { focus() {} } });
    const panel = find((node) => 'data-mo-image-input-settings' in node.props);
    const parameter = list(panel, (node) => node.type === 'label' && text(node).includes(label))[0];
    const select = list(parameter, (node) => node.type === 'select')[0];
    assert.equal(select.props.className, presetSelect.props.className);
    assert.match(select.props.className, /_input \S+_selectInput$/);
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
  const selectRow = (model) => {
    const row = list(form(), (node) => /_modelRow$/.test(node.props.className || '') &&
      list(node, (child) => child.type === 'input' && child.props.value === model).length)[0];
    list(row, (node) => node.props['data-mo-image-model-options'] === 'available')[0].props.onClick({ currentTarget: { focus() {} } });
    const panel = list(form(), (node) => 'data-mo-image-input-settings' in node.props)[0];
    return { panel, type: list(panel, (node) => node.type === 'select')[0] };
  };
  for (const [id, type, setting] of [
    ['eleven_v4', 'speech', '音色'], ['music_v2', 'music', '纯音乐'], ['eleven_text_to_sound_v3', 'sound-effects', '循环']
  ]) {
    const row = selectRow(id);
    assert.equal(row.type.props.value, type);
    assert.match(text(row.panel), new RegExp(setting));
  }
  await form().props.onSubmit({ preventDefault() {} });
  assert.equal(writes[0].config.providers.at(-1).presetId, 'elevenlabs');
  assert.ok(writes[0].config.providers.at(-1).models.includes('music_v2'));
  assert.ok(writes[0].config.providers.at(-1).models.includes('eleven_text_to_sound_v3'));
  trigger(seat()).props.onClick();
  button(seat(), '音频').props.onClick();
  button(seat(), '模型').props.onClick();
  for (const [id, type, label] of [['eleven_v4', 'speech', '语音'], ['music_v2', 'music', '音乐'], ['eleven_text_to_sound_v3', 'sound-effects', '音效']]) {
    const row = button(seat(), id);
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

  button(settings('audio'), '添加模型提供商').props.onClick();
  button(settings('audio'), '自定义模型 API').props.onClick();
  const find = (match) => list(settings('audio'), match)[0];
  const change = (node, value) => node.props.onChange({ target: { value } });
  change(find((node) => node.props.type === 'url'), 'https://tts.test/v1');
  change(find((node) => node.props['aria-label'] === 'API 协议'), 'openai-compatible-speech');
  await button(settings('audio'), '获取可用模型').props.onClick();
  assert.equal(discoveries[0].provider.protocol, 'openai-compatible-speech');
  const dialog = find((node) => node.props.role === 'dialog');
  assert.equal(dialog.props['aria-label'], '选择模型');
  for (const checkbox of list(dialog, (node) => node.props.type === 'checkbox')) checkbox.props.onChange();
  button(settings('audio'), '更新列表').props.onClick();
  find((node) => node.props['aria-label'] === '调整模型顺序 2').props.onKeyDown({
    key: 'ArrowUp', preventDefault() {}, stopPropagation() {}
  });
  await find((node) => node.type === 'form').props.onSubmit({ preventDefault() {} });
  const saved = writes[0].config.providers.at(-1);
  assert.deepEqual(saved.models, ['second-voice', 'local-voice']);
  assert.equal(saved.names['local-voice'], 'Local voice');
});

test('image quality values retain provider order and put Auto next to Off', () => {
  const { client } = loadClient();
  assert.deepEqual(Array.from(client.qualityRailLevels({
    options: ['off', 'low', 'medium', 'high', 'auto'].map((value) => ({ value }))
  }), (level) => level.value), ['off', 'auto', 'low', 'medium', 'high']);
  assert.equal(client.qualityRailLevels(null).length, 0);
});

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
  for (const label of ['模型', '质量', '尺寸', '提示词优化']) assert.ok(button(imageSettings, label));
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
