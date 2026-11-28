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
  const panel = list(custom.render(customProps), (node) => 'data-mo-image-input-settings' in node.props)[0];
  const customInput = input(panel);
  assert.equal(customInput.props.value, 'none');
  assert.equal(customInput.props.disabled, false);
  customInput.props.onChange({ target: { value: 'json' } });
  const editor = list(custom.render(customProps), (node) => node.props['aria-label'] === 'media.referenceInput.json')[0];
  assert.equal(editor.type, 'textarea');
  assert.deepEqual(JSON.parse(editor.props.placeholder), { image_url: '{{image_data_url}}' });
  editor.props.onChange({ target: { value: '{"image":"{{image_base64}}"}' } });
  list(custom.render(customProps), (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  assert.equal(saved.modelOptions.first.imageInput, 'json');
  assert.equal(saved.modelOptions.first.imageInputJson, '{"image":"{{image_base64}}"}');
  assert.equal(saved.modelOptions.second, undefined);
});
