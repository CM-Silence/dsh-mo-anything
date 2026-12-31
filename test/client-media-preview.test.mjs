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
  return { ...slot, effects, seat, attributes, client };
}

test('image toolbar and context menu actions follow the active provider and model', () => {
  const { client } = loadPreviewSlot();
  const { applyCatalog, imageActions } = client.__test;
  applyCatalog({ capabilities: [
    { providerId: 'p', models: [{ model: 'a', editor: { modes: ['outpaint'] } },
      { model: 'b', editor: { modes: ['inpaint'] } }, { model: 'c' }] },
    { providerId: 'q', models: [{ model: 'a', editor: { modes: ['camera', 'layout'], maxRefs: 4 } }] }
  ] });
  const actions = (model, providerId = 'p') => Array.from(imageActions({ active: { providerId, model } }), a => a.key);
  const base = ['copy', 'download', 'quote'];
  assert.deepEqual(actions('a'), [...base, 'outpaint']);
  assert.deepEqual(actions('b'), [...base, 'inpaint']);
  assert.deepEqual(actions('c'), base);
  assert.deepEqual(actions('a', 'q'), [...base, 'camera']);
  assert.equal(client.__test.editorAction({ active: { providerId: 'q', model: 'auto' } }, 'layout').model, 'a');
  assert.equal(client.__test.editorAction({ active: { providerId: 'p', model: 'a' } }, 'layout'), undefined);
  assert.deepEqual(actions('auto'), [...base, 'inpaint', 'outpaint']);
  assert.deepEqual(Array.from(imageActions({ active: { providerId: 'p', model: 'auto' } })).slice(3).map(a => a.model), ['b', 'a']);
});

test('camera can orbit continuously through either pole and reports the resulting orientation', () => {
  const { cameraValues, moveCamera } = loadPreviewSlot().client.__test;
  const start = { yaw: 45, pitch: 0, distance: 1 };
  const next = moveCamera(start, -90, 100, -.8);
  assert.deepEqual({ ...next }, { yaw: 315, pitch: 100, distance: .55 });
  assert.deepEqual({ ...cameraValues(next) }, { yaw: 135, pitch: 80, roll: 180, distance: .55 });
  assert.deepEqual({ ...cameraValues(moveCamera(next, 44.9, -200, 3)) }, { yaw: 180, pitch: -80, roll: 180, distance: 1.8 });
  assert.deepEqual({ ...cameraValues(moveCamera(start, 720, -360, 0)) }, start);
  assert.deepEqual(start, { yaw: 45, pitch: 0, distance: 1 });
});

test('camera preview uses full rotations and the inset follows the same orbit', () => {
  const { cameraPreview, cameraValues } = loadPreviewSlot().client.__test;
  const directions = ['front', 'frontRight', 'rightSide', 'backRight', 'back', 'backLeft', 'leftSide', 'frontLeft'];
  for (const [index, direction] of directions.entries()) {
    const pose = Object.freeze({ yaw: index * 45, pitch: 0, distance: 1 });
    const view = cameraPreview(pose, 16 / 9);
    assert.equal(view.direction, direction);
    assert.deepEqual({ ...cameraValues(pose) }, pose);
  }
  const preview = (yaw, pitch = 0, distance = 1) => cameraPreview({ yaw, pitch, distance }, 1);
  assert.equal(preview(270).right, -1);
  assert.equal(preview(90).right, 1);
  assert.equal(preview(0, 90).up, 1);
  assert.equal(preview(0, -90).up, -1);
  assert.equal(preview(180).front, -1);
  assert.ok(preview(89).front > 0 && preview(91).front < 0);
  assert.ok(preview(0, 89).front > 0 && preview(0, 91).front < 0);
  assert.equal(preview(0, 135).direction, 'back');
  for (const [yaw, pitch] of [[90, 0], [180, 0], [45, -90], [270, 90], [0, 135]]) {
    assert.ok(preview(yaw, pitch).style.transform.endsWith('rotateX(' + -pitch + 'deg) rotateY(' + -yaw + 'deg)'));
  }
  assert.notEqual(preview(0, 0, .55).style.width, preview(0, 0, 1.8).style.width);
});

test('mask selections move independently, retaining erasures and the original geometry for undo', () => {
  const { changeMask, maskHit } = loadPreviewSlot().client.__test;
  const draw = (initial, tool, from, to) => changeMask({
    initial, tool, points: [from], brush: 6, index: maskHit(initial, from)
  }, to, 100, 100);
  const first = draw([], 'brush', [10, 30], [90, 30]);
  const rect = draw(first, 'rect', [60, 60], [20, 20]);
  assert.equal(maskHit(rect, [30, 30]), 1);
  const moved = draw(rect, 'move', [30, 30], [50, 70]);
  assert.equal(maskHit(moved, [30, 30]), 0);
  assert.equal(maskHit(moved, [50, 70]), 1);
  assert.equal(maskHit(rect, [50, 70]), -1);
  assert.equal(draw(moved, 'erase', [50, 70], [60, 80]), moved);
  const cut = draw(moved, 'erase', [50, 28], [50, 32]);
  assert.equal(maskHit(cut, [50, 30]), -1);
  const shifted = draw(cut, 'move', [70, 30], [70, 40]);
  assert.equal(maskHit(shifted, [50, 40]), -1);
  assert.equal(maskHit(shifted, [30, 40]), 0);
  assert.equal(maskHit(shifted, [50, 70]), 1);
  assert.equal(draw(shifted, 'move', [1, 1], [10, 20]), shifted);
  assert.equal(draw(shifted, 'rect', [5, 5], [5, 20]), shifted);
  const dot = draw([], 'brush', [5, 5], [5, 5]);
  assert.equal(maskHit(dot, [5, 5]), 0);
  assert.equal(maskHit(dot, [8, 8]), -1);
});

test('rectangles resize in place after a move, clamp inside the image and ignore eraser even over a brush stroke', () => {
  const { changeMask, maskHit } = loadPreviewSlot().client.__test;
  const draw = (initial, tool, from, to, edge) => changeMask({
    initial, tool, points: [from], brush: 12, index: 1, edge
  }, to, 100, 80);
  const stroke = draw([], 'brush', [0, 40], [90, 40]);
  const rect = draw(stroke, 'rect', [50, 50], [10, 10]);
  const erased = draw(rect, 'erase', [30, 35], [30, 45]);
  assert.equal(maskHit(erased, [30, 40]), 1);
  assert.equal(maskHit(erased.slice(0, 1), [30, 40]), -1);
  const moved = draw(erased, 'move', [30, 40], [50, 50]);
  const resized = draw(moved, 'move', [70, 60], [120, 140], 'se');
  const bounds = regions => {
    const r = regions[1];
    return [r.left + r.x, r.top + r.y, r.width, r.height];
  };
  assert.deepEqual(bounds(moved), [30, 20, 40, 40]);
  assert.deepEqual(bounds(resized), [30, 20, 70, 60]);
  assert.deepEqual(bounds(draw(resized, 'move', [30, 20], [100, 80], 'nw')), [99, 79, 1, 1]);
  assert.deepEqual(bounds(draw(resized, 'move', [30, 30], [10, 25], 'w')), [10, 20, 90, 60]);
  assert.equal(maskHit(resized, [90, 70]), 1);
  assert.equal(resized[0], erased[0]);
});

test('outpaint uses original pixel scale at all edges and corners, with one history step per gesture', () => {
  const { resizedPads, editorStep } = loadPreviewSlot().client.__test;
  const initial = { top: 0, bottom: 12, left: 12, right: 0 };
  const drag = edge => resizedPads({ initial, edge, scale: 2, start: [10, 10] }, 0, 20);
  for (const edge of ['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se']) {
    assert.deepEqual({ ...drag(edge) }, {
      top: 0, bottom: edge.includes('s') ? 32 : 12, left: edge.includes('w') ? 32 : 12, right: 0
    });
  }
  const start = { steps: [initial], index: 0 };
  assert.equal(editorStep(start, drag('ne')), start);
  const first = editorStep(start, drag('sw'));
  const number = editorStep(first, drag('s'), true);
  assert.equal(number.steps.length, 2);
  assert.equal(number.steps[0], initial);
  const branch = editorStep({ ...first, index: 0 }, drag('w'));
  assert.equal(branch.steps.length, 2);
  assert.equal(branch.steps[1].bottom, 12);
  assert.equal(first.steps[1].bottom, 32);
});

test('chat renders one image per signed result and only valid interactive edit entries', () => {
  const { render, t } = loadPreviewSlot();
  const meta = { moAnythingImage: { token: token('img') } };
  const editor = { id: '12345678-1234-1234-1234-123456789abc', mode: 'outpaint' };
  const rows = [
    result('mo_image_generate', { meta }), result('mo_image_edit', { meta }),
    result('mo_image_edit', { meta: { moImageEditor: editor } }),
    result('mo_image_edit', { meta: { moImageEditor: { ...editor, mode: 'camera', id: editor.id.replace('1', '9') } } }),
    result('mo_image_edit', { meta: { moImageEditor: { ...editor, id: '../bad' } } }),
    result('other', { meta: { moAnythingImage: { token: token('bad') } } }),
    result('mo_image_edit', { isError: true, meta: { moAnythingImage: { token: token('failed') } } })
  ].map(root => ({ root }));
  const useChat = select => select({ nodes: { turnDataSource: () => ({ subscribe() {}, getSnapshot: () => rows }) } });
  const tail = render({ turn: { turn: 1 }, useChat, t });
  const previews = tail.tag(tail.props).children[0];
  assert.equal(previews.length, 3);
  assert.equal(previews[0].props.result.token, token('img'));
  assert.equal(previews[0].props.checkInline, true);
  assert.equal(previews[1].props.editor, editor);
  assert.equal(previews[2].props.editor.mode, 'camera');
});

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
