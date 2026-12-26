import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createMediaConfigStore } from '../lib/media-config.js';
import { generateMedia, MEDIA_PRESETS } from '../lib/media-providers.js';

function mockedProvider(providerId, responses, args = {}) {
  const calls = [];
  const result = generateMedia({
    providerId, model: MEDIA_PRESETS[providerId].models[0], prompt: 'Test prompt', apiKey: 'test-secret',
    pollIntervalMs: 0,
    fetch: async (url, init) => {
      const response = responses[calls.length];
      assert.ok(response, 'unexpected provider request');
      const body = typeof init.body === 'string' ? init.body : undefined;
      calls.push({ url, ...init, raw: body, body: body && JSON.parse(body) });
      return response;
    },
    ...args
  });
  return { calls, result };
}

const bytes = (text) => Buffer.from(text, 'utf8');
const base64 = (text) => bytes(text).toString('base64');

test('Doubao speech sends the appid in the body and the token in a Bearer; header', async () => {
  const run = mockedProvider('doubao-tts', [Response.json({ code: 3000, data: base64('doubao bytes') })], {
    credentials: { appId: 'app-123' },
    options: { voice: 'zh_female_qingxinnvsheng_moon_bigtts', format: 'mp3', rate: 16000, speed: 1.1, volume: 1.2 }
  });
  const result = await run.result;
  assert.deepEqual(result.bytes, bytes('doubao bytes'));
  assert.equal(result.contentType, 'audio/mpeg');
  assert.equal(run.calls[0].url, 'https://openspeech.bytedance.com/api/v1/tts');
  assert.equal(run.calls[0].headers.Authorization, 'Bearer;test-secret');
  const { app, user, audio, request } = run.calls[0].body;
  assert.deepEqual(app, { appid: 'app-123', token: 'access_token', cluster: 'volcano_tts' });
  assert.equal(user.uid, 'mo-anything');
  assert.equal(audio.voice_type, 'zh_female_qingxinnvsheng_moon_bigtts');
  assert.equal(audio.encoding, 'mp3');
  assert.equal(audio.rate, 16000);
  assert.equal(audio.speed_ratio, 1.1);
  assert.equal(audio.loudness_ratio, 1.2);
  assert.equal(request.text, 'Test prompt');
  assert.equal(request.operation, 'query');
  // 每个请求都要一个唯一 reqid，否则豆包会当成重复请求。
  assert.match(request.reqid, /^[0-9a-f-]{36}$/);
});

test('Doubao speech surfaces the provider error code and refuses to run without an appid', async () => {
  const failed = mockedProvider('doubao-tts', [Response.json({ code: 3010, message: 'text too long' })], {
    credentials: { appId: 'app-123' }
  });
  await assert.rejects(failed.result, /Doubao speech failed \(code 3010\)/);
  const missing = mockedProvider('doubao-tts', [], { credentials: {} });
  await assert.rejects(missing.result, /App ID/);
});

test('Tencent Cloud speech signs the exact body it sends', async () => {
  const run = mockedProvider('tencent-tts', [Response.json({ Response: { Audio: base64('tencent bytes'), RequestId: 'r-1' } })], {
    apiKey: 'secret-key', credentials: { secretId: 'AKIDtest' },
    options: { voice: '101001', codec: 'mp3', sampleRate: 24000, speed: 1, volume: 2 }
  });
  const result = await run.result;
  assert.deepEqual(result.bytes, bytes('tencent bytes'));
  assert.equal(run.calls[0].url, 'https://tts.tencentcloudapi.com/');
  assert.equal(run.calls[0].headers['X-TC-Action'], 'TextToVoice');
  assert.equal(run.calls[0].headers['X-TC-Version'], '2019-08-23');
  assert.equal(run.calls[0].headers['Content-Type'], 'application/json; charset=utf-8');
  assert.match(run.calls[0].headers.Authorization, /^TC3-HMAC-SHA256 Credential=AKIDtest\/\d{4}-\d{2}-\d{2}\/tts\/tc3_request, SignedHeaders=content-type;host, Signature=[a-f0-9]{64}$/);
  // 签名算的是字符串，发出去的也必须是同一串（顺序固定），所以这里比对原始字节。
  assert.equal(run.calls[0].raw, JSON.stringify({
    Text: 'Test prompt', SessionId: JSON.parse(run.calls[0].raw).SessionId, VoiceType: 101001,
    Codec: 'mp3', SampleRate: 24000, Speed: 1, Volume: 2
  }));
  assert.match(JSON.parse(run.calls[0].raw).SessionId, /^[0-9a-f-]{36}$/);
});

test('Tencent Cloud uses the default or configured voice list for emotion', async () => {
  const prompt = '等等……我在这儿。';
  const override = { mode: 'voices', voices: ['101001'] };
  for (const [voice, emotion, speechDelivery] of [
    ['601008', 'sad'], ['101001', undefined], ['601008', undefined, override], ['101001', 'sad', override]
  ]) {
    const run = mockedProvider('tencent-tts', [Response.json({ Response: { Audio: base64('tencent bytes') } })], {
      credentials: { secretId: 'AKIDtest' }, prompt, speechDelivery, options: { voice, emotion: 'sad' }
    });
    await run.result;
    const payload = JSON.parse(run.calls[0].raw);
    assert.equal(payload.Text, prompt);
    assert.equal(payload.EmotionCategory, emotion);
  }
});

test('Tencent Cloud speech reports Response.Error instead of returning empty audio', async () => {
  const run = mockedProvider('tencent-tts', [Response.json({
    Response: { Error: { Code: 'FailedOperation.ServiceIsolate', Message: 'not activated' } }
  })], { apiKey: 'secret-key', credentials: { secretId: 'AKIDtest' } });
  await assert.rejects(run.result, /FailedOperation\.ServiceIsolate/);
});

class FakeSocket {
  constructor(url) {
    this.url = url;
    this.handlers = new Map();
    FakeSocket.instance = this;
    queueMicrotask(() => this.dispatch('open', {}));
  }

  addEventListener(name, handler) {
    this.handlers.set(name, [...(this.handlers.get(name) || []), handler]);
  }

  dispatch(name, event) {
    for (const handler of this.handlers.get(name) || []) handler(event);
  }

  send(data) {
    FakeSocket.sent = JSON.parse(data);
    queueMicrotask(() => {
      this.dispatch('message', { data: JSON.stringify({ code: 0, data: { audio: base64('ifly'), status: 1 } }) });
      this.dispatch('message', { data: JSON.stringify({ code: 0, data: { audio: base64('tek'), status: 2 } }) });
    });
  }

  close() { this.closed = true; }
}

test('WebSocket output detection reuses the normal generation frame and returns the audio', async () => {
  let calls = 0;
  const result = await generateMedia({
    providerId: 'iflytek-tts', model: 'online-tts', apiKey: 'api-key',
    prompt: '你好', output: { responseType: 'detect' },
    credentials: { appId: 'app-123', apiSecret: 'api-secret' },
    webSocket: class extends FakeSocket {
      send(data) { calls++; super.send(data); }
    }
  });
  assert.deepEqual(result.detectedOutput, { responseType: 'iflytek-tts' });
  assert.deepEqual(result.bytes, bytes('iflytek'));
  assert.equal(calls, 1);
  assert.equal(FakeSocket.instance.closed, true);
});

test('iFlytek streams base64 frames over a signed websocket', async () => {
  const result = await generateMedia({
    providerId: 'iflytek-tts', model: 'online-tts', prompt: '你好', apiKey: 'api-key',
    credentials: { appId: 'app-123', apiSecret: 'api-secret' }, webSocket: FakeSocket,
    options: { voice: 'xiaoyan', format: 'mp3', speed: 60, volume: 40, pitch: 50 }
  });
  assert.deepEqual(result.bytes, bytes('iflytek'));
  assert.equal(result.extension, 'mp3');
  const url = new URL(FakeSocket.instance.url);
  assert.equal(url.protocol, 'wss:');
  assert.equal(url.host, 'tts-api.xfyun.cn');
  assert.equal(url.pathname, '/v2/tts');
  assert.equal(url.searchParams.get('host'), 'tts-api.xfyun.cn');
  assert.ok(url.searchParams.get('authorization'));
  assert.deepEqual(FakeSocket.sent, {
    common: { app_id: 'app-123' },
    business: { aue: 'lame', sfl: 1, vcn: 'xiaoyan', speed: 60, volume: 40, pitch: 50, tte: 'UTF8' },
    data: { status: 2, text: Buffer.from('你好', 'utf8').toString('base64') }
  });
  assert.equal(FakeSocket.instance.closed, true);
});

test('iFlytek rejects an error frame and needs both credentials', async () => {
  class FailingSocket extends FakeSocket {
    send() {
      queueMicrotask(() => this.dispatch('message', { data: JSON.stringify({ code: 11200, message: 'no license' }) }));
    }
  }
  await assert.rejects(generateMedia({
    providerId: 'iflytek-tts', model: 'online-tts', prompt: '你好', apiKey: 'api-key',
    credentials: { appId: 'app-123', apiSecret: 'api-secret' }, webSocket: FailingSocket
  }), /code 11200/);
  await assert.rejects(generateMedia({
    providerId: 'iflytek-tts', model: 'online-tts', prompt: '你好', apiKey: 'api-key',
    credentials: { appId: 'app-123' }, webSocket: FakeSocket
  }), /API Secret/);
});

test('the extra credentials live in the credential store, never in the config file', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mo-anything-credentials-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const secrets = new Map();
  const service = {
    async set(ref, value) { secrets.set(ref, value); },
    async describe(ref) { return { configured: secrets.has(ref) }; },
    async resolve(ref) { return { value: secrets.get(ref) }; },
    async unset(ref) { secrets.delete(ref); }
  };
  const store = createMediaConfigStore({ directory, credentials: () => service, log: () => {} });
  const save = (provider) => store.save('audio', {
    providers: [{ id: 'doubao', protocol: 'doubao-tts', presetId: 'doubao-tts', baseUrl: MEDIA_PRESETS['doubao-tts'].baseUrl,
      name: '豆包', models: ['seed-tts-1.1'], ...provider }],
    active: { providerId: 'doubao', model: 'seed-tts-1.1' }
  });

  const view = await save({ apiKey: 'token', credentials: { appId: 'app-123' } });
  assert.deepEqual(view.audio.providers[0].credentials, { appId: true });
  assert.equal(view.audio.providers[0].keyConfigured, true);
  assert.equal('extraRef' in view.audio.providers[0], false);
  const disk = await readFile(path.join(directory, 'config.json'), 'utf8');
  assert.equal(disk.includes('app-123'), false);
  assert.equal(disk.includes('token'), false);
  assert.match(disk, /"extraRef": "MO_ANYTHING_[A-F0-9]{32}"/);

  const selection = await store.selection('audio');
  assert.equal(selection.apiKey, 'token');
  assert.deepEqual(selection.credentials, { appId: 'app-123' });

  // 保存时不带 credentials：沿用旧值；带 clearCredentials：连凭据一起清掉。
  await save({ name: '豆包' });
  assert.deepEqual((await store.selection('audio')).credentials, { appId: 'app-123' });
  const cleared = await save({ name: '豆包', clearCredentials: true });
  assert.deepEqual(cleared.audio.providers[0].credentials, { appId: false });
  await assert.rejects(store.selection('audio'), /appId credential/);
});

test('saving one extra field keeps the others, and switching provider drops the stale ref', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mo-anything-credentials-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const secrets = new Map();
  const service = {
    async set(ref, value) { secrets.set(ref, value); },
    async describe(ref) { return { configured: secrets.has(ref) }; },
    async resolve(ref) { return { value: secrets.get(ref) }; },
    async unset(ref) { secrets.delete(ref); }
  };
  const store = createMediaConfigStore({ directory, credentials: () => service, log: () => {} });
  const save = (provider) => store.save('audio', {
    providers: [{ id: 'xfyun', protocol: 'iflytek-tts', presetId: 'iflytek-tts', baseUrl: MEDIA_PRESETS['iflytek-tts'].baseUrl,
      name: '讯飞', models: ['online-tts'], apiKey: 'api-key', ...provider }],
    active: { providerId: 'xfyun', model: 'online-tts' }
  });

  await save({ credentials: { appId: 'app-123' } });
  const merged = await save({ credentials: { apiSecret: 'api-secret' } });
  assert.deepEqual(merged.audio.providers[0].credentials, { appId: true, apiSecret: true });
  assert.deepEqual((await store.selection('audio')).credentials, { appId: 'app-123', apiSecret: 'api-secret' });

  // 换成豆包：旧的讯飞凭据不该继续挂在磁盘上。
  await store.save('audio', {
    providers: [{ id: 'xfyun', protocol: 'doubao-tts', presetId: 'doubao-tts', baseUrl: MEDIA_PRESETS['doubao-tts'].baseUrl,
      name: '豆包', models: ['seed-tts-1.1'], apiKey: 'token', credentials: { appId: 'app-456' } }],
    active: { providerId: 'xfyun', model: 'seed-tts-1.1' }
  });
  const refs = [...secrets.keys()];
  assert.equal(refs.length, 2); // 一个 keyRef、一个 extraRef
  assert.equal([...secrets.values()].some((value) => value.includes('api-secret')), false);
});
