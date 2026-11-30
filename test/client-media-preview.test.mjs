import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const code = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
const token = (name) => name + '.' + 'a'.repeat(43);
const route = '/api/mo-anything/files/';
const result = (name, props = {}) => ({ kind: 'tool-result', name, isError: false, ...props });
const metadata = (kind, id) => ({ moAnythingMedia: { kind, token: token(id) } });

function loadPreviewSlot() {
  let definition;
  let slot;
  let failed = false;
  vm.runInNewContext(code, {
    window: { __ModuleLoader__: { load(module) { definition = module; } } },
    document: { styleSheets: [], adoptedStyleSheets: [], querySelector() { return null; }, querySelectorAll() { return []; } },
    fetch: async () => new Response('{}', { status: 503 }),
    setTimeout: () => 0, clearTimeout() {},
    AbortSignal
  });
  const react = {
    createElement: (tag, props, ...children) => ({ tag, props, children }),
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
    useState: () => [failed, (value) => { failed = value; }]
  };
  const client = definition.factory((name) => name === 'react' ? react : {});
  client.apply({
    effect() {},
    locale: { bind: () => (key) => key },
    slots: {
      inject: (_name, register) => register(),
      register(entry, render) {
        if (entry.name === 'conversation.chat.turnTail') slot = { render, order: entry.order, ...entry.inject() };
      }
    }
  });
  return slot;
}

test('the chat tail plays settled audio and nested video results without an assistant link', () => {
  const { render, order, t } = loadPreviewSlot();
  assert.ok(order < 0, 'the player precedes the default-order native file card');
  const rows = [
    { root: result('mo_audio_generate', { meta: metadata('audio', 'audio') }) },
    { root: result('run_code', { subCalls: [
      result('mo_video_generate', { meta: metadata('video', 'video') }),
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
