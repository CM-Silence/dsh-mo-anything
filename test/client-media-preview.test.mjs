import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const code = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
const token = (name) => name + '.' + 'a'.repeat(43);
const route = '/api/mo-anything/files/';
const result = (name, props = {}) => ({ kind: 'tool-result', name, isError: false, ...props });
const metadata = (kind, id, durationSeconds) => ({ moAnythingMedia: { kind, token: token(id), durationSeconds } });

function loadPreviewSlot(request = async () => new Response('{}', { status: 503 })) {
  let definition;
  let slot;
  let seat;
  const attributes = new Map();
  const title = { setAttribute: (key, value) => attributes.set(key, value), removeAttribute: key => attributes.delete(key) };
  let stateIndex = 0;
  const state = [];
  const effects = [];
  vm.runInNewContext(code, {
    window: { __ModuleLoader__: { load(module) { definition = module; } } },
    CSS: { escape: value => value },
    document: { styleSheets: [], adoptedStyleSheets: [], querySelector(selector) {
      if (selector === '[data-chat-call-id="v"]') return { querySelector: () => title };
      return null;
    }, querySelectorAll() { return []; } },
    fetch: request,
    setTimeout: () => 0, clearTimeout() {},
    AbortController, AbortSignal
  });
  const react = {
    createElement: (tag, props, ...children) => ({ tag, props, children }),
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
    useEffect: (effect) => { effects.push(effect); stateIndex = 0; },
    useState: (initial) => {
      const index = stateIndex++;
      if (state[index] === undefined) state[index] = initial;
      return [state[index], (value) => { state[index] = value; }];
    }
  };
  const client = definition.factory((name) => name === 'react' ? react : {});
  client.apply({
    effect() {},
    locale: { bind: () => (key, params) => params?.time ? key + ' ' + params.time : key },
    slots: {
      inject: (_name, register) => register(),
      register(entry, render) {
        if (entry.name === 'conversation.chat.turnTail') slot = { render, order: entry.order, ...entry.inject() };
        if (entry.name === 'conversation.input.right') seat = render;
        assert.notEqual(entry.id, 'mo-anything-poll-retries');
      }
    }
  });
  return { ...slot, effects, seat, attributes };
}

for (const [name, label] of [
  ['mo_image_generate', 'media.retryImage'], ['mo_image_edit', 'media.retryImage'],
  ['mo_video_generate', 'media.retryVideo'], ['mo_audio_edit', 'media.retryAudio']
]) test(name + ' shows retries in the running tool title and clears when the call settles', async () => {
  let url;
  const { seat, effects, t, attributes } = loadPreviewSlot(async path => {
    url = path;
    return Response.json({ attempt: 1, limit: 5 });
  });
  const root = { phase: 'start', name, callId: 'v' };
  let notify;
  const source = { getSnapshot: () => [{ root }], subscribe(fn) { notify = fn; return () => {}; } };
  const useChat = select => select({ timeline: { turnOrder: [1] }, nodes: { turnDataSource: () => source } });
  const outer = seat({ sessionId: 's', useChat, useSessions: select => select({}), t });
  outer.tag(outer.props);
  const cleanup = effects[0]();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(url, '/api/mo-anything/poll-retry/' + encodeURIComponent('["s","v"]'));
  assert.equal(attributes.get('data-mo-retry'), label + ' (1/5)');
  delete root.phase;
  notify();
  assert.equal(attributes.size, 0);
  cleanup();
});

test('the chat tail plays settled audio and nested video results without an assistant link', () => {
  const { render, order, t } = loadPreviewSlot();
  assert.ok(order < 0, 'the player precedes the default-order native file card');
  const rows = [
    { root: result('mo_audio_edit', { meta: metadata('audio', 'audio') }) },
    { root: result('run_code', { subCalls: [
      result('mo_video_edit', { meta: metadata('video', 'video') }),
      result('mo_video_generate', { meta: metadata('video', 'video') }),
      result('mo_audio_generate', { isError: true, meta: metadata('audio', 'failed') }),
      result('mo_audio_generate', { content: [{ type: 'text', text: '{"needsSettings":true}' }] }),
      result('other_tool', { meta: metadata('audio', 'foreign') })
    ] }) }
  ];
  const turn = { turn: 2 };
  const useChat = (select) => select({ nodes: {
    turnDataSource(number, kind) {
      assert.equal(kind, 'tool-call');
      return { subscribe() {}, getSnapshot: () => number === 2 ? rows : [] };
    }
  } });
  const seat = render({ turn, useChat, t });
  const players = seat.tag(seat.props);
  assert.equal(players.children[0].length, 2);
  for (const [index, kind] of ['audio', 'video'].entries()) {
    const player = players.children[0][index];
    const [media, ...extra] = player.tag(player.props).children;
    assert.equal(media.tag, kind);
    assert.equal(media.props.src, route + token(kind));
    assert.equal(media.props.controls, true);
    assert.equal(media.props.preload, 'metadata');
    assert.equal(media.props.playsInline, kind === 'video' ? true : undefined);
    assert.deepEqual(extra, []);
  }
  const empty = render({ turn: { turn: 3 }, useChat, t });
  assert.equal(empty.tag(empty.props), null);
});

test('recorded media links replay on the current host and playback failure stays in the player row', () => {
  const { render, t } = loadPreviewSlot();
  const link = (url) => ({ type: 'text', text: `[生成音频](${url})` });
  const legacy = result('mo_audio_generate', { content: [link('http://localhost:1111' + route + token('old'))] });
  const unrelated = result('mo_audio_generate', { content: [link('https://example.test/download/audio.mp3')] });
  const useChat = (select) => select({
    nodes: new Map([[0, { kind: 'tool-call', data: { root: legacy } }], [1, { kind: 'tool-call', data: { root: unrelated } }]]),
    locations: { getTurn: () => [0, 1] }
  });
  const players = render({ turn: { turn: 1 }, useChat, t });
  assert.equal(players.children[0].length, 1);
  const [player] = players.children[0];
  const [media] = player.tag(player.props).children;
  assert.equal(media.props.src, route + token('old'));
  media.props.onError();
  const [error, ...extra] = player.tag(player.props).children;
  assert.equal(error.props.role, 'status');
  assert.deepEqual(extra, []);
});

test('saved audio and video duration appears before the browser loads media metadata', () => {
  for (const [kind, seconds, time] of [['audio', 67.2, '1:07'], ['video', 3661, '1:01:01']]) {
    const { render, t } = loadPreviewSlot();
    const root = result('mo_' + kind + '_generate', { meta: metadata(kind, kind, seconds) });
    const useChat = (select) => select({
      nodes: new Map([[0, { kind: 'tool-call', data: { root } }]]),
      locations: { getTurn: () => [0] }
    });
    const [player] = render({ turn: { turn: 1 }, useChat, t }).children[0];
    const [media, duration] = player.tag(player.props).children;
    assert.equal(duration.children[0], 'media.preview.duration ' + time);
    media.props.onDurationChange({ currentTarget: { duration: Infinity } });
    assert.equal(player.tag(player.props).children.length, 2);
    media.props.onDurationChange({ currentTarget: { duration: seconds } });
    assert.equal(player.tag(player.props).children.length, 1);
  }
});

test('old previews read duration from the signed file without waiting for browser metadata', async () => {
  const requests = [];
  const { render, t, effects } = loadPreviewSlot(async (url) => {
    requests.push(url);
    return Response.json({ durationSeconds: 12.4 });
  });
  const root = result('mo_audio_generate', { meta: metadata('audio', 'old') });
  const useChat = (select) => select({
    nodes: new Map([[0, { kind: 'tool-call', data: { root } }]]),
    locations: { getTurn: () => [0] }
  });
  const [player] = render({ turn: { turn: 1 }, useChat, t }).children[0];
  assert.equal(player.tag(player.props).children.length, 1);
  const abort = effects.at(-1)();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(requests.includes(route + token('old') + '?metadata=duration'));
  assert.equal(player.tag(player.props).children[1].children[0], 'media.preview.duration 0:12');
  abort();
});
