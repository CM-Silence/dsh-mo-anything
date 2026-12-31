import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

import { MEDIA_PRESETS } from '../lib/media-providers.js';

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
const t = (key, params) => (params ? key + ':' + JSON.stringify(params) : key);

function loadClient() {
  let definition;
  let current;
  const frames = new Map();
  const effects = [];
  const h = (type, props, ...children) => ({ type, props: props || {}, children });
  const Fragment = 'Fragment';
  const React = {
    Fragment,
    createElement: h,
    useState(initial) {
      const frame = current;
      const index = frame.index++;
      if (!(index in frame.state)) frame.state[index] = typeof initial === 'function' ? initial() : initial;
      return [frame.state[index], (next) => { frame.state[index] = typeof next === 'function' ? next(frame.state[index]) : next; }];
    },
    useEffect(fn, deps) {
      const frame = current;
      const index = frame.index++;
      const prev = frame.effects[index];
      if (!prev || (deps || []).some((dep, at) => dep !== prev.deps[at])) {
        effects.push(() => {
          prev?.cleanup?.();
          frame.effects[index] = { deps: deps || [], cleanup: fn() };
        });
      }
    },
    useLayoutEffect() { current.index++; },
    useMemo(fn) { current.index++; return fn(); },
    useCallback(fn) { current.index++; return fn; },
    useRef(value) { return React.useState(() => ({ current: value }))[0]; }
  };
  const document = {
    querySelector() { return null; }, querySelectorAll() { return []; },
    addEventListener() {}, removeEventListener() {},
    body: {}, styleSheets: [], adoptedStyleSheets: []
  };
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load(module) { definition = module; } }, addEventListener() {}, removeEventListener() {} },
    document, console, fetch: async () => Response.json({ config: {} }),
    AbortSignal, URL, Event: class Event { constructor(type) { this.type = type; } },
    CustomEvent: class CustomEvent {}, setTimeout: () => 0, clearTimeout() {}
  });
  const client = definition.factory((name) => (name === 'react' ? React
    : name === '@deepseek-ai/dsh-client-ui-primitives' ? { IconChevronDownOutlineRegular: 'NativeChevronDown' } : {}));
  function expand(node, path = '') {
    if (Array.isArray(node)) return node.map((child, index) => expand(child, path + '/' + (child?.props?.key || index)));
    if (node == null || typeof node !== 'object') return node;
    if (node.type === Fragment) return { type: Fragment, props: node.props, children: expand(node.children, path) };
    if (typeof node.type === 'function') {
      const key = path + '/' + node.type.name;
      if (!frames.has(key)) frames.set(key, { state: [], effects: [] });
      current = frames.get(key);
      current.index = 0;
      return expand(node.type(node.props), key);
    }
    return { ...node, children: expand(node.children, path) };
  }
  return {
    client,
    render(overrides = {}) {
      const tree = expand(h(client.__test.MediaProviderForm, {
        provider: { id: 'p1' }, presets: Object.values(MEDIA_PRESETS), kind: 'audio', isNew: false,
        busy: false, error: '', t, language: 'zh', onSave() {}, onClose() {}, ...overrides
      }));
      for (const effect of effects.splice(0)) effect();
      return tree;
    }
  };
}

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

const providerOf = (id, extra = {}) => ({
  id: 'p1', protocol: id, presetId: id, name: MEDIA_PRESETS[id].label, baseUrl: MEDIA_PRESETS[id].baseUrl,
  models: [...MEDIA_PRESETS[id].models], ...extra
});
const credentialFields = (tree) => list(tree, (node) => 'data-mo-image-credential' in node.props);
const credentialInput = (field) => list(field, (node) => node.type === 'input')[0];

test('音视频自动识别只改返回选项，保留自定义请求和模型覆盖', async () => {
  for (const kind of ['audio', 'video']) {
    const { render } = loadClient();
    const request = { path: '/create', body: '{"caption":"{{prompt}}"}', transport: 'multipart', responseType: 'binary' };
    const provider = providerOf('custom-' + kind, { presetId: '', baseUrl: 'https://gateway.test', request, models: ['a', 'b'],
      modelOptions: { b: { output: { responseType: 'url', responsePath: 'file.link' } } } });
    let saved;
    const view = () => render({ kind, provider, onSave: value => { saved = value; } });
    const select = () => list(view(), n => n.props['aria-label'] === 'media.returnFormat')[0];
    assert.equal(list(select(), n => n.props.value === 'detect').length, 1);
    assert.equal(list(select(), n => n.props.value === 'relay').length, 0);
    select().props.onChange({ target: { value: 'detect' } });
    assert.equal(select().props.value, 'detect');
    assert.match(text(view()), /form.outputPreset.detectHint/);
    assert.equal(saved, undefined);
    await list(view(), n => n.type === 'form')[0].props.onSubmit({ preventDefault() {} });
    assert.equal(saved.request.responseType, 'detect');
    for (const key of ['path', 'body', 'transport']) assert.equal(saved.request[key], request[key]);
    assert.equal(saved.modelOptions.b.output.responsePath, 'file.link');
  }
});

test('媒体链接预设和按状态筛选的自定义字段可在同一返回设置中编辑，不修改协议或输入', () => {
  for (const kind of ['audio', 'video']) {
    const { render } = loadClient();
    const request = { path: '/custom', body: '{"caption":"{{prompt}}"}', responseType: 'text-url' };
    const provider = providerOf('custom-' + kind, { presetId: '', baseUrl: 'https://gateway.test', request,
      models: ['a', 'b'], modelOptions: { a: { output: { responseType: 'filtered-json',
        resultType: 'url', listPath: 'data.clips', responsePath: 'file_url', statusPath: 'state', successStatus: 'done' } } } });
    let saved;
    const view = () => render({ kind, provider, onSave: value => { saved = value; } });
    const field = label => list(view(), node => node.props['aria-label'] === label)[0];
    const select = field('media.returnFormat');
    for (const value of ['text-url', 'text-base64', 'chat-link', 'filtered-json']) {
      assert.equal(list(select, node => node.type === 'option' && node.props.value === value).length, 1);
    }
    assert.equal(field('media.response.listPath'), undefined);
    select.props.onChange({ target: { value: 'chat-link' } });
    field('form.modelOptions 1').props.onClick({ currentTarget: { focus() {} } });
    assert.equal(field('media.response.listPath').props.value, 'data.clips');
    assert.equal(field('media.task.statusPath').props.value, 'state');
    assert.equal(field('media.task.successStatus').props.value, 'done');
    assert.equal(field('media.response.itemType').props.value, 'url');
    assert.equal(field('media.response.itemPath').props.value, 'file_url');
    assert.equal(field('media.task.pollPath'), undefined);
    field('media.response.itemPath').props.onChange({ target: { value: 'asset.url' } });
    list(view(), node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
    assert.deepEqual(JSON.parse(JSON.stringify(saved.request)), { ...request, responseType: 'chat-link' });
    assert.equal(saved.modelOptions.a.output.responsePath, 'asset.url');
    assert.equal(saved.modelOptions.a.output.statusPath, 'state');
    assert.equal(saved.modelOptions.b, undefined);
  }
});

test('PCM 字节序和采样率沿用已有返回设置控件，只对裸音频显示字节序', () => {
  const { render } = loadClient();
  const provider = providerOf('custom-audio', { presetId: '', baseUrl: 'https://gateway.test', models: ['a'],
    request: { path: '/speak', body: '{}', responseType: 'pcm16', byteOrder: 'be', sampleRate: 16000 } });
  let saved;
  const view = () => render({ kind: 'audio', provider, onSave: value => { saved = value; } });
  const field = label => list(view(), node => node.props['aria-label'] === label)[0];
  assert.equal(field('media.response.byteOrder').props.value, 'be');
  assert.equal(field('media.response.rate').props.value, 16000);
  field('media.response.byteOrder').props.onChange({ target: { value: 'le' } });
  list(view(), node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  assert.equal(saved.request.byteOrder, 'le');
  field('media.returnFormat').props.onChange({ target: { value: 'chat-audio' } });
  assert.equal(field('media.response.byteOrder'), undefined);
});

test('option choices show the Chinese voice name while values stay untouched', () => {
  const { client } = loadClient();
  const spec = MEDIA_PRESETS['doubao-tts'].options.voice;
  const value = 'zh_female_qingxinnvsheng_moon_bigtts';
  assert.equal(client.__test.mediaOptionChoiceLabel(value, spec, t), '清新女声');
  assert.equal(client.__test.mediaOptionChoiceLabel(value, {}, t), value);
  assert.equal(client.__test.mediaOptionChoiceLabel(true, {}, t), 'seat.on');
});

test('a preset-declared credential gets its own field and rides along on save', () => {
  const { render } = loadClient();
  let saved;
  const onSave = (next) => { saved = next; };
  let tree = render({ onSave, provider: providerOf('tencent-tts') });
  const fields = credentialFields(tree);
  assert.deepEqual(fields.map((node) => node.props['data-mo-image-credential']), ['secretId']);
  assert.match(text(fields[0]), /SecretId/);
  const input = credentialInput(fields[0]);
  assert.equal(input.props.type, 'text');
  assert.equal(input.props.placeholder, 'media.credentialEnter');
  input.props.onChange({ target: { value: '  AKIDexample  ' } });
  tree = render({ onSave, provider: providerOf('tencent-tts') });
  list(tree, (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  // 值来自 vm 里的另一个 realm，展开成本 realm 的普通对象再比（否则原型不同会判不等）。
  assert.deepEqual({ ...saved.credentials }, { secretId: 'AKIDexample' });
  assert.equal(saved.protocol, 'tencent-tts');
  assert.equal(saved.clearCredentials, undefined);
});

test('two credentials stay separate fields and secrets are masked', () => {
  const { render } = loadClient();
  const tree = render({ provider: providerOf('iflytek-tts') });
  const fields = credentialFields(tree);
  assert.deepEqual(fields.map((node) => node.props['data-mo-image-credential']), ['appId', 'apiSecret']);
  assert.deepEqual(fields.map((node) => credentialInput(node).props.type), ['text', 'password']);
  const declared = MEDIA_PRESETS['iflytek-tts'].credentials.find((entry) => entry.name === 'appId');
  assert.equal(text(list(fields[0], (node) => node.type === 'label')[0]), declared.labelZh);
});

test('saved credentials only echo a saved hint, and clearing removes them', () => {
  const { render } = loadClient();
  let saved;
  const onSave = (next) => { saved = next; };
  const provider = providerOf('iflytek-tts', { credentials: { appId: true, apiSecret: true } });
  let tree = render({ onSave, provider });
  const fields = credentialFields(tree);
  assert.deepEqual(fields.map((node) => credentialInput(node).props.placeholder), ['media.credentialSaved', 'media.credentialSaved']);
  // 已保存的值不会被回显——输入框始终是空的，只靠 placeholder 说「已保存」。
  assert.deepEqual(fields.map((node) => credentialInput(node).props.value), ['', '']);
  const clearLabel = list(tree, (node) => node.type === 'label' && text(node).includes('media.clearCredentials'))[0];
  assert.ok(clearLabel, 'expected the clear checkbox');
  const clear = list(clearLabel, (node) => node.type === 'input')[0];
  clear.props.onChange({ target: { checked: true } });
  tree = render({ onSave, provider });
  assert.deepEqual(credentialFields(tree).map((node) => credentialInput(node).props.disabled), [true, true]);
  list(tree, (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  assert.equal(saved.clearCredentials, true);
  assert.equal(saved.credentials, undefined);
});

test('a provider without declared credentials shows no extra inputs', () => {
  const { render } = loadClient();
  const tree = render({ provider: providerOf('bailian-tts') });
  assert.equal(credentialFields(tree).length, 0);
});

test('each credential label links to the page where that id lives', () => {
  const { render } = loadClient();
  const tree = render({ provider: providerOf('iflytek-tts') });
  const links = list(tree, (node) => 'data-mo-image-credential-docs' in node.props);
  assert.deepEqual(links.map((node) => node.props['data-mo-image-credential-docs']), ['appId', 'apiSecret']);
  for (const node of links) {
    assert.equal(node.type, 'a');
    assert.equal(node.props.href, MEDIA_PRESETS['iflytek-tts'].credentials.find(
      (entry) => entry.name === node.props['data-mo-image-credential-docs']).docs);
    assert.equal(text(node), 'media.credentialDocs');
  }
});

test('the link sits right after the label instead of the far right of the row', () => {
  const { render } = loadClient();
  const tree = render({ provider: providerOf('tencent-tts') });
  const field = credentialFields(tree)[0];
  const row = [field, ...list(field, () => true)].find((node) => node.children?.some(
    (child) => child && typeof child === 'object' && child.type === 'a'));
  assert.ok(row, 'expected a row holding the label and its link');
  // 用 space-between 会把链接推到最右边，这里的行只用 6px 的间距紧跟 label。
  assert.equal(row.props.style.justifyContent, undefined);
  assert.equal(row.props.style.gap, 6);
  assert.deepEqual(row.children.map((child) => child.type), ['label', 'a']);
});

test('a signature-only provider still asks for its key', () => {
  const { render } = loadClient();
  // 讯飞长文本的鉴权走 query 签名，auth.mode 是 none —— 但 Key 仍然必须有。
  const tree = render({ provider: providerOf('iflytek-long-tts') });
  const labels = list(tree, (node) => node.type === 'label').map(text);
  assert.ok(labels.includes('form.apiKey'), 'expected the API key field');
  assert.deepEqual(credentialFields(tree).map((node) => node.props['data-mo-image-credential']), ['appId', 'apiSecret']);
});

test('video model options inherit preset image formats and save custom overrides inside input settings', () => {
  const expandModel = (tree) => list(tree, (node) =>
    node.props['aria-label'] === 'form.modelOptions 1')[0].props.onClick({ currentTarget: { focus() {} } });
  const input = (tree) => list(tree, (node) => node.type === 'select' && node.props['aria-label'] === 'media.referenceInput')[0];
  const preset = loadClient();
  const presetProps = { kind: 'video', provider: providerOf('zhipu-video', { models: ['cogvideox-flash', 'viduq1-text'] }) };
  expandModel(preset.render(presetProps));
  assert.equal(input(preset.render(presetProps)), undefined);
  assert.equal(MEDIA_PRESETS['zhipu-video'].imageInputs['cogvideox-flash'], 'data-url');
  assert.equal(MEDIA_PRESETS['zhipu-video'].imageInputs['viduq1-text'], 'none');

  const custom = loadClient();
  let saved;
  const customProps = { kind: 'video', onSave: (value) => { saved = value; }, provider: providerOf('custom-video', {
    presetId: '', baseUrl: 'https://example.test', models: ['first', 'second'],
    request: { path: '/video', body: '{"reference":"{{image}}"}', responseType: 'binary', format: 'mp4' }
  }) };
  expandModel(custom.render(customProps));
  assert.equal(input(custom.render(customProps)), undefined);
  const supported = list(custom.render(customProps), (node) => node.props['aria-label'] === 'form.imageSupported')[0];
  assert.equal(supported.props.checked, false);
  assert.equal(supported.props.disabled, false);
  supported.props.onChange({ target: { checked: true } });
  const customInput = input(custom.render(customProps));
  assert.equal(customInput.props.value, 'data-url');
  assert.equal(customInput.props.disabled, false);
  customInput.props.onChange({ target: { value: 'json' } });
  const editor = list(custom.render(customProps), (node) => node.props['aria-label'] === 'media.referenceInput.json')[0];
  assert.equal(editor.type, 'textarea');
  assert.deepEqual(JSON.parse(editor.props.value), { image: '{{image_data_url}}' });
  editor.props.onChange({ target: { value: '{"image":"{{image_base64}}"}' } });
  list(custom.render(customProps), (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  assert.equal(saved.modelOptions.first.imageInput, 'json');
  assert.equal(saved.modelOptions.first.imageInputJson, '{"image":"{{image_base64}}"}');
  assert.equal(saved.modelOptions.second, undefined);
});

test('preset references use canonical model capabilities and unlock independently', () => {
  const { render } = loadClient();
  const first = 'gateway/seedance2_5@20261128';
  const second = 'seedance2_5_flash';
  const preset = {
    ...MEDIA_PRESETS['runway-seedance'],
    videoReferences: {
      seedance2_5: { maxCount: 10, supportsLocal: true, acceptsRunwayUri: true, httpsOnly: true,
        imageModes: ['reference'], minSeconds: 1, maxSeconds: 8, formats: ['mp4'] }
    }
  };
  let saved;
  const props = {
    kind: 'video', presets: [preset], provider: providerOf(preset.id, { models: [first, second] }),
    onSave: (value) => { saved = value; }
  };
  const openModel = (index) => list(render(props), (node) => node.props['aria-label'] === 'form.modelOptions ' + index)[0]
    .props.onClick({ currentTarget: { focus() {} } });
  const box = () => list(render(props), (node) => node.props['data-param-box'] === 'video')[0];
  const enable = () => list(box(), (node) => node.props['aria-label'] === 'media.videoReference.enabled')[0];
  const videoLock = () => list(box(), (node) => node.props['data-lock-key'] === 'video')[0];
  const name = () => list(box(), (node) => node.props['aria-label'] === 'form.paramName')[0];

  openModel(1);
  assert.equal(enable().props.checked, true);
  assert.equal(enable().props.disabled, true);
  assert.match(text(box()), /media\.videoReference\.maxCount\s+10/);
  assert.match(text(box()), /media\.videoReference\.duration\s+1–8/);
  assert.match(text(box()), /media\.videoReference\.https \/ media\.videoReference\.local \/ runway:\/\//);
  assert.match(text(box()), /media\.videoReference\.imageModes\s+media\.referenceInput\.guidance/);
  assert.equal(name().props.disabled, true);
  assert.equal(name().props.placeholder, 'referenceVideos');
  assert.equal(videoLock().props.disabled, true);
  list(render(props), (node) => 'data-mo-image-params-lock' in node.props)[0].props.onClick();
  assert.equal(videoLock().props['aria-pressed'], 'false');
  videoLock().props.onClick();
  assert.equal(enable().props.disabled, true);
  videoLock().props.onClick();
  assert.equal(enable().props.disabled, false);
  name().props.onChange({ target: { value: 'source_clips' } });
  enable().props.onChange({ target: { checked: false } });
  assert.equal(enable().props.checked, false);
  assert.equal(name(), undefined);
  assert.doesNotMatch(text(box()), /media\.videoReference\.(?:maxCount|sources|duration)/);
  enable().props.onChange({ target: { checked: true } });
  assert.equal(name().props.value, 'source_clips');
  enable().props.onChange({ target: { checked: false } });
  list(render(props), (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  assert.equal(saved.modelOptions[first].locked.input, false);
  assert.equal(saved.modelOptions[first].locked.video, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(saved.modelOptions[first].referenceFields)), { video: { name: 'source_clips' } });
  assert.equal(saved.modelOptions[first].referenceEnabled.video, false);
  assert.equal(saved.modelOptions[first].imageInput, undefined);

  openModel(2);
  assert.equal(enable().props.checked, false);
  assert.equal(enable().props.disabled, true);
  assert.equal(name(), undefined);
});

test('native reference video lists the actual provider resource schemes and required images', () => {
  const videoBox = (id, model) => {
    const { render } = loadClient();
    const props = { kind: 'video', provider: providerOf(id, { models: [model] }) };
    list(render(props), (node) => node.props['aria-label'] === 'form.modelOptions 1')[0]
      .props.onClick({ currentTarget: { focus() {} } });
    return list(render(props), (node) => node.props['data-param-box'] === 'video')[0];
  };
  assert.match(text(videoBox('seedance-ark', 'doubao-seedance-2-5-260628')), /asset:\/\//);
  assert.match(text(videoBox('minimax-video', 'MiniMax-H3')), /mm_file:\/\//);
  assert.match(text(videoBox('runway-seedance', 'seedance2_5')), /runway:\/\//);
  assert.match(text(videoBox('kling', 'kling-2.6')), /media\.videoReference\.requiredImages\s+1/);
});

test('preset audio unlocks to a checkbox, then shows name, encoding and value shape', () => {
  const { render } = loadClient();
  const model = 'eleven_multilingual_v2';
  let saved;
  const props = { kind: 'audio', provider: providerOf('elevenlabs', { models: [model] }), onSave: (value) => { saved = value; } };
  list(render(props), (node) => node.props['aria-label'] === 'form.modelOptions 1')[0].props.onClick({ currentTarget: { focus() {} } });
  const box = () => list(render(props), (node) => node.props['data-param-box'] === 'audio-reference')[0];
  const control = (label) => list(box(), (node) => node.props['aria-label'] === label)[0];
  const enable = () => control('media.referenceAudio.enabled');
  assert.equal(enable().props.disabled, true);
  assert.equal(enable().props.checked, false);
  const lock = () => list(box(), (node) => node.props['data-lock-key'] === 'audio')[0];
  assert.equal(lock().props.disabled, true);
  list(render(props), (node) => 'data-mo-image-params-lock' in node.props)[0].props.onClick();
  assert.equal(lock().props['aria-pressed'], 'false');
  assert.equal(enable().props.disabled, false);
  assert.equal(control('form.paramName'), undefined);
  enable().props.onChange({ target: { checked: true } });
  control('form.paramName').props.onChange({ target: { value: '' } });
  assert.equal(enable().props.checked, true);
  control('form.paramName').props.onChange({ target: { value: 'clips' } });
  control('media.referenceInput.cardinality').props.onChange({ target: { value: 'array' } });
  list(render(props), (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(saved.modelOptions[model].referenceFields)), { audio: { name: 'clips', multiple: true } });
});

test('custom reference video binds inline URLs and saves a separate JSON template', () => {
  const { render } = loadClient();
  const request = {
    path: '/video', body: '{"prompt":"{{prompt}}","poster":"{{image}}","clips":"{{videos}}","nested":{"first":"prefix {{video}}"}}'
  };
  let saved;
  const props = { kind: 'video', onSave: (value) => { saved = value; }, provider: providerOf('custom-video', {
    presetId: '', baseUrl: 'https://example.test', models: ['mixed'],
    request: { ...request, responseType: 'binary', format: 'mp4' },
    modelOptions: { mixed: { request, imageInput: 'url', videoInput: 'url' } }
  }) };
  list(render(props), (node) => node.props['aria-label'] === 'form.modelOptions 1')[0].props.onClick({ currentTarget: { focus() {} } });
  const box = (name) => list(render(props), (node) => node.props['data-param-box'] === name)[0];
  const mode = () => list(box('video'), (node) => node.props['aria-label'] === 'media.videoReference.input')[0];
  assert.equal(mode().props.value, 'url');
  assert.deepEqual(list(mode(), (node) => node.type === 'option').map(({ props }) => props.value), ['url', 'data-url', 'base64', 'json']);
  assert.equal(list(box('image'), (node) => 'data-media-reference-binding' in node.props)[0].props.value, 'poster');
  assert.equal(list(box('video'), (node) => 'data-media-video-reference-binding' in node.props)[0].props.value, 'clips');
  assert.deepEqual(list(box('video'), (node) => 'data-media-video-reference-binding' in node.props)
    .map(node => node.props.value), ['clips', 'nested']);
  assert.equal(list(box('common'), (node) => node.props['data-param-role'] === 'video').length, 0);

  mode().props.onChange({ target: { value: 'json' } });
  const editor = list(box('video'), (node) => node.props['aria-label'] === 'media.videoReference.json')[0];
  assert.deepEqual(JSON.parse(editor.props.value), { video_url: '{{video_url}}' });
  const videoInputJson = '{"reference":{"url":"{{video_url}}"}}';
  editor.props.onChange({ target: { value: videoInputJson } });
  list(render(props), (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  assert.equal(saved.modelOptions.mixed.videoInput, 'json');
  assert.equal(saved.modelOptions.mixed.videoInputJson, videoInputJson);
  assert.equal(saved.modelOptions.mixed.imageInput, 'url');
  assert.deepEqual(JSON.parse(saved.modelOptions.mixed.request.body), JSON.parse(request.body));
});

test('custom video frame and audio mappings live under special inputs and preserve the protocol and output', () => {
  const { render } = loadClient();
  const request = { path: '/video', body: '{"prompt":"{{prompt}}"}', responseType: 'task-json',
    pollPath: '/tasks/{taskId}', statusPath: 'state', pendingStatus: '0,1', successStatus: '2' };
  let saved;
  const props = { kind: 'video', onSave: value => { saved = value; }, provider: providerOf('custom-video', {
    presetId: '', baseUrl: 'https://example.test', models: ['mixed', 'other'], request
  }) };
  list(render(props), node => node.props['aria-label'] === 'form.modelOptions 1')[0].props.onClick({ currentTarget: { focus() {} } });
  const group = () => list(render(props), node => node.props['data-mo-special-inputs'] === 'mixed')[0];
  const field = label => list(group(), node => node.props['aria-label'] === label)[0];
  assert.equal(field('media.frame.enabled').props.checked, false);
  field('media.frame.enabled').props.onChange({ target: { checked: true } });
  field('media.frame.layout').props.onChange({ target: { value: '3' } });
  assert.equal(field('media.frame.first').props.value, 'start_image_url');
  assert.equal(field('media.frame.last').props.value, 'end_image_url');
  list(group(), node => node.props['data-mo-image-role'] === 'last_frame')[0].props.onChange({ target: { checked: true } });
  field('media.referenceAudio.enabled').props.onChange({ target: { checked: true } });
  list(render(props), node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  const entry = saved.modelOptions.mixed;
  assert.equal(entry.frameInput.last, 'end_image_url');
  assert.equal(entry.imageRoles.last_frame, true);
  assert.equal(entry.referenceFields.audio.name, 'audio_url');
  assert.equal(saved.modelOptions.other, undefined);
  for (const [key, value] of Object.entries(request)) assert.equal(saved.request[key], value, key);
});

test('音视频请求地址与 API 协议共用下拉样式，选完预设仍可手填', () => {
  for (const [kind, presetPath] of [['video', '/v1/videos'], ['audio', '/v1/audio/speech']]) {
    const { render } = loadClient();
    const props = { kind, provider: providerOf('custom-' + kind, { presetId: '', baseUrl: 'https://example.test',
      request: { path: '/create', body: '{}' } }) };
    const find = match => list(render(props), match)[0];
    const input = () => find(n => n.props.name === 'route-generate');
    const select = () => find(n => n.type === 'select' && n.props['aria-label'] === 'media.requestPath');
    const protocol = find(n => 'data-mo-image-protocol' in n.props);
    assert.equal(input().props.list, undefined);
    assert.equal(input().props.className, protocol.props.className);
    assert.equal(select().props.className, protocol.props.className);
    assert.ok(list(select(), n => n.type === 'option' && n.props.value === presetPath).length);
    assert.equal(input().props.value, '/create');
    select().props.onChange({ target: { value: presetPath } });
    assert.equal(input().props.value, presetPath);
    assert.equal(select().props.value, presetPath);
    input().props.onChange({ target: { value: '/custom' } });
    assert.equal(input().props.value, '/custom');
    assert.equal(select().props.value, '');
  }
});

test('changing a model input preset preserves other fields, transport, output and sibling models', () => {
  for (const kind of ['video', 'audio']) {
    const { render } = loadClient();
    let saved;
    const request = { path: '/create', body: '{"model":"{{model}}","prompt":"{{prompt}}","seed":7,"input":"keep"}',
      responseType: 'task-json', pollPath: '/query/{taskId}', resultType: 'url', responsePath: 'out.url' };
    const props = { kind, provider: providerOf('custom-' + kind, { presetId: '', baseUrl: 'https://example.test',
      models: ['first', 'second'], request }), onSave(value) { saved = value; } };
    const find = match => list(render(props), match)[0];
    assert.equal(find(n => n.props.name === 'route-generate').props.value, '/create');
    find(n => n.props['aria-label'] === 'form.transport').props.onChange({ target: { value: 'multipart' } });
    find(n => n.props['aria-label'] === 'form.modelOptions 1').props.onClick({ currentTarget: { focus() {} } });
    const preset = find(n => n.props['data-mo-input-preset'] === kind);
    assert.equal(preset.props.value, 'model + prompt');
    assert.ok(!preset.props.disabled);
    assert.ok(list(preset, n => n.props.value === 'model + input.prompt')[0].props.disabled);
    const next = kind === 'video' ? 'model + content[].text' : 'model + text';
    preset.props.onChange({ target: { value: next } });
    assert.equal(find(n => n.props['data-mo-input-preset'] === kind).props.value, next);
    find(n => n.type === 'form').props.onSubmit({ preventDefault() {} });
    const entry = saved.modelOptions.first;
    assert.deepEqual(JSON.parse(entry.request.body), { model: '{{model}}', seed: 7, input: 'keep',
      ...(kind === 'video' ? { content: [{ type: 'text', text: '{{prompt}}' }] } : { text: '{{prompt}}' }) });
    assert.deepEqual(JSON.parse(JSON.stringify(saved.request)), { ...request, transport: 'multipart' });
    assert.equal(entry.request.path, request.path);
    assert.equal(entry.request.responseType, undefined);
    assert.equal(entry.output, undefined);
    assert.equal(saved.modelOptions.second, undefined);
  }
});
