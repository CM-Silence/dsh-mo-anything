import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createMediaConfigStore, mediaModelOptions, mediaOptions } from '../lib/media-config.js';
import { generateMedia, MEDIA_PRESETS, listMediaModels, mediaAudioType, mediaModelIdOf, mediaOptionSpec, videoImageModes, validMediaPath,
  normalizeMediaOutput, probeMediaProtocols } from '../lib/media-providers.js';

function mockedProvider(providerId, responses, args = {}) {
  const calls = [];
  const result = generateMedia({
    providerId, model: MEDIA_PRESETS[providerId].models[0], prompt: 'Test prompt', apiKey: 'test-secret',
    pollIntervalMs: 0,
    fetch: async (url, init) => {
      const response = responses[calls.length];
      assert.ok(response, 'unexpected provider request');
      calls.push({ url, ...init, body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body });
      if (response instanceof Error) throw response;
      return response;
    },
    ...args
  });
  return { calls, result };
}

const audio = () => new Response('audio bytes', { headers: { 'Content-Type': 'audio/mpeg' } });
const video = () => new Response('video bytes', { headers: { 'Content-Type': 'video/mp4' } });
const miniMaxAudio = () => Response.json({ data: { audio: 'aabb' }, base_resp: { status_code: 0 } });
const googleOutput = (type, content) => Response.json({
  steps: [{ type: 'model_output', content: [{ type, ...content }] }]
});

test('音视频返回预设支持显式选择、跨协议取值，且不接受另一类媒体的格式', async () => {
  for (const item of Object.values(MEDIA_PRESETS)) {
    if (item.setup === 'request') continue;
    const spec = { responseType: item.id };
    assert.deepEqual(normalizeMediaOutput(spec, item.kind), spec);
    for (const entry of [item, ...Object.values(item.audioTypes || {})]) {
      assert.deepEqual(normalizeMediaOutput({ ...spec, responsePath: 'old' }, item.kind, entry.returnFormats), spec);
    }
  }
  assert.throws(() => normalizeMediaOutput({ responseType: 'runway' }, 'audio'));
  const request = { path: '/render', body: '{}', responseType: 'minimax-speech' };
  const args = { baseUrl: 'https://gateway.test', model: 'm', request };
  const speech = mockedProvider('custom-audio', [miniMaxAudio()], args);
  assert.equal((await speech.result).bytes.toString('hex'), 'aabb');
  const frames = [{ data: { status: 1, audio: 'YQ==' } }, { data: { status: 2, audio: 'Yg==' } }];
  const relay = mockedProvider('custom-audio', [Response.json(frames)],
    { ...args, request: { ...request, responseType: 'iflytek-tts' } });
  assert.equal((await relay.result).bytes.toString(), 'ab');
  const run = mockedProvider('custom-video', [Response.json({ output: ['https://cdn.test/out.mp4'] }), video()],
    { ...args, request: { ...request, responseType: 'runway' } });
  assert.equal((await run.result).extension, 'mp4');
  assert.deepEqual(run.calls[1].headers, {});
  const native = mockedProvider('kokoro-speech', [audio()], { output: { responseType: 'kokoro-speech' } });
  assert.equal((await native.result).extension, 'mp3');
});

test('媒体探测只用同源 GET，按目录、节点或接口声明判断，不把错误响应当作命中', async () => {
  for (const [kind, path, data, expected] of [
    ['audio', '/models', [{ model_id: 'voice', can_do_text_to_speech: true }], 'elevenlabs'],
    ['audio', '/v1/models', { data: [{ id: 'tts-1' }] }, 'openai-compatible-speech'],
    ['video', '/models', { data: [{ id: 'seedance2_5' }] }, 'runway-seedance'],
    ['video', '/videos/models', { data: [{ id: 'test-clip', object: 'video_model' }] }, 'openai-videos'],
    ['video', '/object_info', { KSampler: { input: {} } }, 'comfyui-video'],
    ['video', '/openapi.json', { paths: { '/videos/generations': { post: {} } } }, 'zhipu-video'],
    ['audio', '/models', { error: 'bad' }, undefined]
  ]) {
    const calls = [];
    const result = await probeMediaProtocols({ protocol: 'custom-' + kind, baseUrl: 'https://gateway.test',
      fetch: async (url, init) => {
        calls.push([url, init]);
        return url.endsWith(path) ? Response.json(data) : new Response('', { status: 404 });
      } });
    assert.equal(result.protocols[0], expected, path);
    assert.ok(calls.every(([url, init]) => new URL(url).origin === 'https://gateway.test'
      && init.method === 'GET' && init.redirect === 'error'));
  }
});

test('OpenAI Videos API 按秒提交 JSON，轮询同一任务，直链下载不携带凭据', async () => {
  const id = 'openai-videos';
  const base = 'https://gateway.test/v1';
  assert.equal(MEDIA_PRESETS[id].source, 'custom');
  assert.equal(MEDIA_PRESETS[id].baseUrl, '');
  assert.deepEqual(MEDIA_PRESETS[id].models, []);
  const args = { baseUrl: base, model: 'test-video', options: { duration: 2, size: '1280x720' } };
  const catalog = await listMediaModels({ protocol: id, baseUrl: base, apiKey: 'test-secret',
    signal: AbortSignal.timeout(5000), fetch: async url => {
      assert.equal(url, base + '/models');
      return Response.json({ data: [{ id: 'test-video' }, { id: 'tts' }] });
    } });
  assert.deepEqual(catalog.models, ['test-video']);
  const alternate = await listMediaModels({ protocol: id, baseUrl: base, signal: AbortSignal.timeout(5000),
    fetch: async url => url === base + '/videos/models'
      ? Response.json({ data: [{ id: 'test-clip', object: 'video_model' }] })
      : new Response('', { status: 404 }) });
  assert.deepEqual(alternate.models, ['test-clip']);
  const run = mockedProvider(id, [
    Response.json({ id: 'task_1', status: 'queued' }),
    Response.json({ status: 'in_progress' }),
    Response.json({ status: 'completed', video_url: 'https://cdn.test/clip.mp4' }), video()
  ], { ...args, output: { responseType: id } });
  assert.equal((await run.result).extension, 'mp4');
  assert.deepEqual(run.calls[0].body, {
    model: 'test-video', prompt: 'Test prompt', seconds: '2', size: '1280x720'
  });
  assert.deepEqual(run.calls.map(call => call.url),
    [base + '/videos', base + '/videos/task_1', base + '/videos/task_1', 'https://cdn.test/clip.mp4']);
  assert.deepEqual(run.calls[3].headers, {});
  const fallback = mockedProvider(id, [Response.json({ id: 'task_2', status: 'completed' }),
    new Response(null, { status: 302, headers: { Location: 'https://cdn.test/clip.mp4' } }), video()], args);
  await fallback.result;
  assert.equal(fallback.calls[1].url, base + '/videos/task_2/content');
  assert.equal(fallback.calls[1].headers.Authorization, 'Bearer test-secret');
  assert.deepEqual(fallback.calls[2].headers, {});
  const methods = [];
  const resumed = mockedProvider(id, [], { ...args, fetch: async (url, init) => {
    methods.push(init.method);
    if (methods.length === 1) return Response.json({ id: 'task_3', status: 'queued' });
    if (methods.length === 2) throw new Error('disconnected');
    if (methods.length === 3) return new Response('', { status: 503 });
    if (methods.length === 4) return Response.json({ status: 'completed', video_url: 'https://cdn.test/out.mp4' });
    return video();
  } });
  await resumed.result;
  assert.deepEqual(methods, ['POST', 'GET', 'GET', 'GET', 'GET']);
});

test('video polling tolerates transient responses and resets its retry budget on valid progress', async () => {
  const run = mockedProvider('runway', [
    Response.json({ id: 'clip' }),
    new Error('disconnected'), new Response('', { status: 503 }), new Response('{"status":'),
    Response.json({ status: 'RUNNING' }),
    ...Array.from({ length: 5 }, () => new Response(null, { status: 202 })),
    Response.json({}), ...Array.from({ length: 5 }, () => Response.json({ status: 'starting' })),
    Response.json({ status: ' succeeded ', output: ['https://assets.example/result.mp4'] }), video()
  ]);
  assert.equal((await run.result).extension, 'mp4');
  assert.equal(run.calls.filter(call => call.method === 'POST').length, 1);
  assert.equal(run.calls.length, 18);
  assert.ok(run.calls.slice(1, -1).every(call => call.url.endsWith('/tasks/clip')));
});

test('OpenAI video jobs with only an ID at submission can still be queried', async () => {
  const run = mockedProvider('openai-videos', [
    Response.json({ id: 'created' }), Response.json({ status: 'running' }),
    Response.json({ status: 'completed' }), video()
  ], { baseUrl: 'https://gateway.test/v1', model: 'test-video' });
  assert.equal((await run.result).extension, 'mp4');
  assert.deepEqual(run.calls.map(call => new URL(call.url).pathname),
    ['/v1/videos', '/v1/videos/created', '/v1/videos/created', '/v1/videos/created/content']);
});

test('audio retries only the POST query for the accepted task, including a temporarily empty list', async () => {
  const data = value => Response.json({ code: 200, data: value });
  const run = mockedProvider('ace-step-music', [
    data({ task_id: 'track' }), new Response(null, { status: 429 }), data([]),
    data([{ task_id: 'track', status: '0' }]), new Error('connection reset'),
    data([{ task_id: 'track', status: '1', result: JSON.stringify([{ status: '1', file: '/track.mp3' }]) }]), audio()
  ], { model: 'ace-step-turbo' });
  assert.equal((await run.result).extension, 'mp3');
  assert.deepEqual(run.calls.map(call => new URL(call.url).pathname),
    ['/release_task', ...Array(5).fill('/query_result'), '/track.mp3']);
  for (const call of run.calls.slice(1, -1)) {
    assert.equal(call.method, 'POST');
    assert.deepEqual(call.body, { task_id_list: ['track'] });
  }
});

test('a completed job retries only the download, without sending credentials to the CDN', async () => {
  const url = 'https://cdn.test/track.mp3';
  const run = mockedProvider('kling-audio', [
    Response.json({ code: 0, data: { task_id: 'sfx' } }),
    Response.json({ code: 0, data: { task_status: 'succeed', task_result: { audios: [{ url_mp3: url }] } } }),
    new Response(null, { status: 404 }), new Error('disconnected'), new Response(null, { status: 502 }), audio()
  ], { streamOutput: true, options: { format: 'mp3' } });
  assert.equal(await new Response((await run.result).stream).text(), 'audio bytes');
  assert.equal(run.calls.length, 6);
  for (const call of run.calls.slice(2)) {
    assert.equal(call.url, url);
    assert.equal(call.method, 'GET');
    assert.deepEqual(call.headers, {});
  }
});

test('stream and HTTP failures share one download retry budget and task IDs are sanitized', async () => {
  const progress = [];
  const broken = new ReadableStream({ start(controller) { controller.error(new Error('lost connection')); } });
  const run = mockedProvider('runway', [
    Response.json({ id: 'test-secret' }),
    Response.json({ status: 'SUCCEEDED', output: ['https://assets.example/file.mp4'] }),
    new Response(null, { status: 202 }), new Response(null, { status: 503 }),
    new Response(null, { status: 504 }), new Response(broken), video()
  ], { streamOutput: true, onJob: event => progress.push(event) });
  const asset = await run.result;
  await assert.rejects(new Response(asset.stream).arrayBuffer().catch(asset.retryDownload), { code: 'media_network' });
  assert.equal(run.calls.length, 6);
  assert.deepEqual(progress, [{ taskId: undefined, phase: 'poll' }, { taskId: undefined, phase: 'download' }]);
});

test('unconfirmed job states and transient polling errors are bounded and never count as task failure', async () => {
  for (const transient of [() => Response.json({ status: 'UNRECOGNIZED' }), () => new Response(null, { status: 500 })]) {
    const counts = [];
    const run = mockedProvider('runway', [Response.json({ id: 'clip' }), ...Array.from({ length: 6 }, transient)], {
      onJob: ({ attempt, limit }) => { if (attempt) counts.push(`(${attempt}/${limit})`); }
    });
    await assert.rejects(run.result, error => {
      assert.notEqual(error.code, 'task_failed');
      assert.doesNotMatch(error.message, /job failed/);
      assert.match(error.message, /UNRECOGNIZED|HTTP 500/);
      assert.match(error.message, /\(5\/5\)/);
      return true;
    });
    assert.deepEqual(counts, ['(1/5)', '(2/5)', '(3/5)', '(4/5)', '(5/5)']);
    assert.deepEqual(run.calls.map(call => call.method), ['POST', ...Array(6).fill('GET')]);
  }
});

test('no retries on submission errors, explicit failure, cancellation or polling auth errors', async () => {
  const submission = mockedProvider('runway', [new Response(null, { status: 503 })]);
  await assert.rejects(submission.result, { status: 503 });
  assert.equal(submission.calls.length, 1);
  for (const [response, expected] of [
    [Response.json({ status: 'FAILED', error: 'content rejected' }), { code: 'task_failed', message: /content rejected/ }],
    [Response.json({ status: 'CANCELLED' }), { message: /CANCELLED/ }],
    [new Response(null, { status: 403 }), { status: 403 }]
  ]) {
    const run = mockedProvider('runway', [Response.json({ id: 'clip' }), response]);
    await assert.rejects(run.result, expected);
    assert.deepEqual(run.calls.map(call => call.method), ['POST', 'GET']);
  }
});

test('cancellation interrupts a Retry-After wait without querying again', { timeout: 1500 }, async () => {
  const controller = new AbortController();
  const run = mockedProvider('runway', [Response.json({ id: 'clip' }),
    new Response(null, { status: 429, headers: { 'Retry-After': '60' } })], { signal: controller.signal });
  setTimeout(() => controller.abort(), 30);
  await assert.rejects(run.result, { name: 'AbortError' });
  assert.equal(run.calls.length, 2);
});

test('local speech presets send speech requests and wrap CosyVoice PCM as WAV', async () => {
  for (const [providerId, model, path, voice, format] of [
    ['kokoro-speech', 'kokoro', '/v1/audio/speech', 'af_bella', 'mp3'],
    ['localai-speech', 'piper-zh', '/v1/audio/speech', undefined, 'wav'],
    ['vllm-omni-speech', 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice', '/v1/audio/speech', undefined, 'wav']
  ]) {
    const run = mockedProvider(providerId, [audio()], { model, apiKey: '' });
    assert.equal((await run.result).extension, format);
    assert.equal(new URL(run.calls[0].url).pathname, path);
    assert.deepEqual(run.calls[0].body, { model, input: 'Test prompt', response_format: format, ...(voice && { voice }) });
    assert.equal(run.calls[0].headers.Authorization, undefined);
  }
  await assert.rejects(mockedProvider('gpt-sovits-speech', []).result, /reference audio path/);
  const sovits = mockedProvider('gpt-sovits-speech', [new Response('wav', { headers: { 'Content-Type': 'audio/wav' } })], {
    options: { referencePath: 'voices/test.wav', referenceText: '参考文本', referenceLanguage: 'zh' }
  });
  assert.equal((await sovits.result).extension, 'wav');
  assert.equal(sovits.calls[0].url, 'http://127.0.0.1:9880/tts');
  assert.deepEqual(sovits.calls[0].body, {
    text: 'Test prompt', text_lang: 'auto', ref_audio_path: 'voices/test.wav',
    prompt_lang: 'zh', prompt_text: '参考文本', media_type: 'wav', streaming_mode: false
  });

  const pcm = Buffer.from([1, 2, 3, 4]);
  const cosy = mockedProvider('cosyvoice-speech', [new Response(pcm)]);
  const wav = await cosy.result;
  assert.equal(cosy.calls[0].url, 'http://127.0.0.1:50000/inference_sft');
  assert.deepEqual(Object.fromEntries(cosy.calls[0].body), { tts_text: 'Test prompt', spk_id: '中文女' });
  assert.equal(cosy.calls[0].headers['Content-Type'], undefined);
  assert.equal(wav.extension, 'wav');
  assert.equal(wav.bytes.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.bytes.readUInt32LE(24), 22050);
  assert.equal(wav.bytes.readUInt32LE(40), pcm.length);
  assert.deepEqual(wav.bytes.subarray(44), pcm);
});

test('ACE-Step discovers installed models, polls music jobs, and authenticates the audio download', async () => {
  const model = 'acestep-v15-turbo';
  const wrapped = (data) => Response.json({ code: 200, data, error: null });
  const catalog = await listMediaModels({ protocol: 'ace-step-music', baseUrl: MEDIA_PRESETS['ace-step-music'].baseUrl,
    signal: AbortSignal.timeout(1000), fetch: async (url) => {
      assert.equal(url, 'http://127.0.0.1:8001/v1/models');
      return wrapped({ models: [{ name: model, is_default: true }] });
    }
  });
  assert.deepEqual(catalog.models, [model]);
  const file = '/v1/audio?path=%2Ftmp%2Ftrack.mp3';
  const run = mockedProvider('ace-step-music', [
    wrapped({ task_id: 'song' }), wrapped([{ status: 0, task_id: 'song' }]),
    wrapped([{ status: 1, task_id: 'song', result: JSON.stringify([{ status: 1, file }]) }]), audio()
  ], { model, options: { lyrics: '歌詞', duration: 30 } });
  assert.equal((await run.result).extension, 'mp3');
  assert.deepEqual(run.calls.map(({ url }) => new URL(url).pathname), ['/release_task', '/query_result', '/query_result', '/v1/audio']);
  assert.deepEqual(run.calls[0].body, {
    model, prompt: 'Test prompt', lyrics: '歌詞', audio_duration: 30, audio_format: 'mp3', batch_size: 1
  });
  assert.deepEqual(run.calls[2].body, { task_id_list: ['song'] });
  assert.equal(run.calls[3].url, 'http://127.0.0.1:8001' + file);
  assert.equal(run.calls[3].headers.Authorization, 'Bearer test-secret');
  const failed = mockedProvider('ace-step-music', [
    wrapped({ task_id: 'song' }), wrapped([{ status: 2, task_id: 'song', result: 'out of memory (test-secret)' }])
  ], { model });
  await assert.rejects(failed.result, ({ code, message }) =>
    code === 'task_failed' && message.includes('out of memory') && !message.includes('test-secret'));
});

test('a provider error code can reject a submission but a polling error does not reopen it', async () => {
  const error = () => Response.json({ code: 400, error: 'invalid parameter' });
  const model = 'ace-step-turbo';
  await assert.rejects(mockedProvider('ace-step-music', [error()], { model }).result, { submissionState: 'rejected' });
  const query = mockedProvider('ace-step-music', [
    Response.json({ code: 200, data: { task_id: 'song' } }), error()
  ], { model });
  await assert.rejects(query.result, (failure) => {
    assert.match(failure.message, /invalid parameter/);
    assert.equal(failure.submissionState, undefined);
    return true;
  });
  await assert.rejects(mockedProvider('minimax-speech', [
    Response.json({ base_resp: { status_code: 1001 } })
  ]).result, { submissionState: 'rejected' });
});

test('LocalAI and vLLM-Omni submit audio generation to their documented endpoints', async () => {
  for (const [preset, model, audioType, path, expected] of [
    ['localai-music', 'ace-step-turbo', 'music', '/v1/sound-generation',
      { model_id: 'ace-step-turbo', text: 'Test prompt', duration_seconds: 12, instrumental: false }],
    ['localai-sound-effects', 'audioldm2', 'sound-effects', '/v1/sound-generation',
      { model_id: 'audioldm2', text: 'Test prompt', duration_seconds: 12 }],
    ['vllm-omni-audio', 'stabilityai/stable-audio-open-1.0', 'sound-effects', '/v1/audio/generate',
      { model: 'stabilityai/stable-audio-open-1.0', input: 'Test prompt', audio_length: 12, response_format: 'wav' }]
  ]) {
    const run = mockedProvider(preset, [new Response('audio', { headers: { 'Content-Type': 'audio/wav' } })], {
      model, audioType, options: { duration: 12 }
    });
    assert.equal((await run.result).extension, 'wav');
    assert.equal(new URL(run.calls[0].url).pathname, path);
    assert.deepEqual(run.calls[0].body, expected);
  }
});

test('local video presets forward a first frame and retrieve generated video', async () => {
  const image = { contentType: 'image/png', buffer: Buffer.from('frame') };
  const options = { size: '832×480', frames: 81, fps: 16, seed: 42 };
  const localAi = mockedProvider('localai-video', [Response.json({ data: [{ url: '/generated-videos/test.mp4' }] }), video()], {
    model: 'longcat-video', options, images: [image]
  });
  assert.equal((await localAi.result).extension, 'mp4');
  assert.deepEqual(localAi.calls[0].body, {
    model: 'longcat-video', prompt: 'Test prompt', width: 832, height: 480, num_frames: 81, fps: 16, seed: 42,
    start_image: 'data:image/png;base64,' + image.buffer.toString('base64')
  });
  assert.deepEqual(localAi.calls.map(({ url }) => new URL(url).pathname), ['/video', '/generated-videos/test.mp4']);

  for (const providerId of ['vllm-omni-video', 'sglang-video']) {
    const model = 'Wan-AI/Wan2.2-I2V-A14B-Diffusers';
    const baseUrl = MEDIA_PRESETS[providerId].baseUrl.replace('/v1', '/proxy/v1');
    const run = mockedProvider(providerId, [
      Response.json({ id: 'video-test', status: 'queued' }),
      Response.json({ id: 'video-test', status: 'in_progress' }),
      Response.json({ id: 'video-test', status: 'completed' }), video()
    ], { baseUrl, model, options, images: [image] });
    assert.equal((await run.result).extension, 'mp4');
    const form = run.calls[0].body;
    assert.deepEqual(Object.fromEntries([...form].filter(([name]) => name !== 'input_reference')), {
      model, prompt: 'Test prompt', size: '832x480', num_frames: '81', fps: '16', seed: '42'
    });
    assert.equal(form.get('input_reference').type, 'image/png');
    assert.equal(await form.get('input_reference').text(), 'frame');
    assert.deepEqual(run.calls.map(({ url }) => new URL(url).pathname), [
      '/proxy/v1/videos', '/proxy/v1/videos/video-test', '/proxy/v1/videos/video-test', '/proxy/v1/videos/video-test/content'
    ]);
    assert.equal(run.calls[3].headers.Authorization, 'Bearer test-secret');
    await assert.rejects(mockedProvider(providerId, [Response.json({ id: 'failed', status: 'failed' })], { model }).result,
      { code: 'task_failed', submissionState: 'accepted', message: /job failed/ });
  }
});

test('saved custom reference names emit typed media values without request-template placeholders', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mo-reference-fields-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createMediaConfigStore({ directory, credentials: () => undefined, log: () => {} });
  const audioUrl = 'https://assets.test/sample.wav';
  const imageUrl = 'https://assets.test/cover.png';
  const videoUrl = 'https://assets.test/guide.mp4';
  const cases = [
    ['audio', { locked: { audio: false }, referenceFields: { audio: { name: 'source_audio', multiple: true } } },
      { audios: [audioUrl] }, { source_audio: [audioUrl] }, audio],
    ['video', { locked: { image: true, video: false }, imageInput: 'url', videoInput: 'url',
      referenceFields: { image: { name: 'poster' }, video: { name: 'clips', multiple: true } } },
      { images: [{ url: imageUrl }], videos: [{ url: videoUrl }] }, { poster: imageUrl, clips: [videoUrl] }, video]
  ];
  for (const [kind, entry, media, expected, response] of cases) {
    const protocol = 'custom-' + kind;
    const model = 'test-model';
    const provider = { id: kind, protocol, baseUrl: 'https://gateway.test', models: [model],
      request: { path: '/generate', body: '{"prompt":"{{prompt}}"}', responseType: 'binary' }, modelOptions: { [model]: entry } };
    await store.save(kind, { providers: [provider], active: { providerId: kind, model } });
    const { providers: [saved] } = (await store.get())[kind];
    assert.deepEqual(saved.modelOptions[model].locked, entry.locked);
    const run = mockedProvider(protocol, [response()], { model, baseUrl: provider.baseUrl, ...mediaModelOptions(saved, model), ...media });
    await run.result;
    assert.deepEqual(run.calls[0].body, { prompt: 'Test prompt', ...expected });
  }
});

test('a configurable audio preset forwards the configured URL field on its generation request', async () => {
  const url = 'https://assets.test/example.wav';
  const run = mockedProvider('openai-compatible-speech', [audio()], {
    model: 'custom-tts', baseUrl: 'https://gateway.test', audios: [url], referenceFields: { audio: { name: 'guide' } }
  });
  await run.result;
  assert.equal(run.calls[0].body.guide, url);
  assert.equal(run.calls[0].body.input, 'Test prompt');
});

test('ComfyUI audio and video submit the saved workflow and download the requested media type', async () => {
  const workflow = JSON.stringify({
    1: { class_type: 'Text', inputs: { text: '{{prompt}}', checkpoint: '{{model}}' } }
  });
  for (const [kind, extension, content] of [['audio', 'mp3', audio], ['video', 'mp4', video]]) {
    const filename = 'generated.' + extension;
    const run = mockedProvider('comfyui-' + kind, [
      Response.json({ prompt_id: 'local-job' }),
      ...Array.from({ length: 5 }, () => Response.json({})),
      Response.json({ 'local-job': { status: { status_str: 'running', completed: false }, outputs: {} } }),
      Response.json({ 'local-job': { status: { status_str: 'success' }, outputs: {
        1: { images: [{ filename: 'preview.png', type: 'temp' }] },
        2: { [kind]: [
          { filename: 'also-generated.webm', type: 'output' },
          { filename, subfolder: 'saved items', type: 'output' }
        ] }
      } } }),
      content()
    ], { model: 'local-model', prompt: 'A "quoted" prompt\n{{model}}', workflow, workflowFormat: extension });
    assert.equal((await run.result).extension, extension);
    assert.deepEqual(run.calls[0].body.prompt[1].inputs, { text: 'A "quoted" prompt\n{{model}}', checkpoint: 'local-model' });
    assert.deepEqual(run.calls.map((call) => call.url), [
      'http://127.0.0.1:8188/prompt', ...Array(7).fill('http://127.0.0.1:8188/history/local-job'),
      'http://127.0.0.1:8188/view?filename=' + filename + '&subfolder=saved+items&type=output'
    ]);
  }
});

test('Runway Seedance uses ordered keyframes or reference images according to their role', async () => {
  const frames = ['first', 'last'].map((label) => ({ contentType: 'image/png', buffer: Buffer.from(label) }));
  const uris = frames.map(({ buffer }) => `data:image/png;base64,${buffer.toString('base64')}`);
  const responses = () => [Response.json({ id: 'clip' }),
    Response.json({ status: 'SUCCEEDED', output: ['https://cdn.test/clip.mp4'] }), video()];
  const interpolation = mockedProvider('runway-seedance', responses(), { images: frames, imageMode: 'first_last_frames' });
  await interpolation.result;
  assert.match(interpolation.calls[0].url, /\/image_to_video$/);
  assert.deepEqual(interpolation.calls[0].body.promptImage, [{ uri: uris[0], position: 'first' }, { uri: uris[1], position: 'last' }]);
  const guidance = mockedProvider('runway-seedance', responses(), { images: frames, model: 'seedance2_5_flash' });
  await guidance.result;
  assert.match(guidance.calls[0].url, /\/text_to_video$/);
  assert.deepEqual(guidance.calls[0].body.references, uris.map((uri) => ({ uri })));
});

test('Wan 3 and Google Omni put reference images in their native input structures', async () => {
  const image = { contentType: 'image/png', buffer: Buffer.from('frame') };
  const data = image.buffer.toString('base64');
  const wan = mockedProvider('dashscope-wan3', [Response.json({ output: { task_id: 'clip' } }),
    Response.json({ output: { task_status: 'SUCCEEDED', video_url: 'https://cdn.test/clip.mp4' } }), video()], {
    baseUrl: 'https://workspace.test/api/v1', images: [image], imageMode: 'reference'
  });
  await wan.result;
  assert.deepEqual(wan.calls[0].body.input, {
    prompt: 'Test prompt', media: [{ type: 'reference_image', url: `data:image/png;base64,${data}` }]
  });
  const omni = mockedProvider('google-video', [googleOutput('video', { data })], { images: [image] });
  await omni.result;
  assert.deepEqual(omni.calls[0].body.input, [{ type: 'image', data, mime_type: 'image/png' }, { type: 'text', text: 'Test prompt' }]);
  assert.equal(omni.calls[0].body.generation_config.video_config.task, 'image_to_video');
  const tooLong = mockedProvider('google-video', [], { images: [image, image], imageMode: 'first_last_frames', options: { duration: 15 } });
  await assert.rejects(tooLong.result, /最长 10 秒/);
});

test('custom media protocols accept the base route and single-slash relative paths', () => {
  for (const kind of ['audio', 'video']) {
    assert.equal(MEDIA_PRESETS['custom-' + kind].label, 'Custom');
    assert.equal(MEDIA_PRESETS['custom-' + kind].labelKey, 'form.customProtocol');
  }
  for (const route of ['/', '/render?format=raw', '/models']) assert.ok(validMediaPath(route), route);
  for (const route of ['', 'models', '//example.test', '/with space', '/bad#fragment', '/bad\\path']) {
    assert.equal(validMediaPath(route), false, route);
  }
});

test('custom JSON media supports a binary file, a download URL and Base64', async () => {
  const setup = {
    model: 'custom-model', baseUrl: 'https://custom.test/v1', request: {
      path: '/clips', body: '{"nested":[{"model":"{{model}}","caption":"Say {{ prompt }}"}]}', format: 'mp4'
    }
  };
  const cases = [
    ['binary', [video()]],
    ['url', [Response.json({ data: [{ result: 'https://cdn.test/clip.mp4' }] }), video()]],
    ['base64', [Response.json({ data: [{ result: Buffer.from('video bytes').toString('base64') }] })]]
  ];
  for (const [responseType, responses] of cases) {
    const run = mockedProvider('custom-video', responses, {
      ...setup, request: { ...setup.request, responseType, responsePath: 'data.0.result' }
    });
    assert.equal((await run.result).bytes.toString(), 'video bytes');
    assert.equal(run.calls[0].url, 'https://custom.test/v1/clips');
    assert.deepEqual(run.calls[0].body, { nested: [{ model: 'custom-model', caption: 'Say Test prompt' }] });
    if (responseType === 'url') assert.deepEqual(run.calls[1].headers, {});
  }
});

test('custom returns infer the file type from downloaded filenames, MIME and bytes', async () => {
  const request = { path: '/generate', body: '{"prompt":"{{prompt}}","format":"webm"}' };
  const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from('webm')]);
  const responseAt = { data: { file: 'https://cdn.test/result.webm?signature=test' } };
  const fromUrl = mockedProvider('custom-video', [
    Response.json(responseAt), new Response(Buffer.from('video bytes'), { headers: { 'Content-Type': 'application/octet-stream' } })
  ], { model: 'clip', request: { ...request, responseType: 'url', responsePath: 'data.file' }, baseUrl: 'https://custom.test' });
  assert.equal((await fromUrl.result).extension, 'webm');
  assert.equal(fromUrl.calls[0].body.format, 'webm');
  assert.equal(fromUrl.calls[1].url, responseAt.data.file);

  const fromHeader = mockedProvider('custom-video', [
    new Response(Buffer.from('video bytes'), { headers: {
      'Content-Type': 'application/octet-stream', 'Content-Disposition': "attachment; filename*=UTF-8''clip%20final.mov"
    } })
  ], { model: 'clip', request: { ...request, responseType: 'binary' }, baseUrl: 'https://custom.test' });
  assert.equal((await fromHeader.result).extension, 'mov');

  const fromMime = mockedProvider('custom-audio', [
    new Response(Buffer.from('audio bytes'), { headers: { 'Content-Type': 'audio/x-wav' } })
  ], { model: 'voice', request: { ...request, responseType: 'binary' }, baseUrl: 'https://custom.test' });
  assert.equal((await fromMime.result).extension, 'wav');

  const fromBytes = mockedProvider('custom-video', [
    new Response(new ReadableStream({ start(controller) {
      controller.enqueue(webm.subarray(0, 3));
      controller.enqueue(webm.subarray(3));
      controller.close();
    } }), { headers: { 'Content-Type': 'application/octet-stream' } })
  ], { model: 'clip', request: { ...request, responseType: 'binary', format: 'mp4' }, baseUrl: 'https://custom.test', streamOutput: true });
  const streamed = await fromBytes.result;
  assert.equal(streamed.extension, 'webm');
  assert.deepEqual(Buffer.from(await new Response(streamed.stream).arrayBuffer()), webm);

  const fromBase64 = mockedProvider('custom-video', [Response.json({ media: webm.toString('base64') })],
    { model: 'clip', request: { ...request, responseType: 'base64', responsePath: 'media' }, baseUrl: 'https://custom.test' });
  assert.equal((await fromBase64.result).extension, 'webm');

  const unknown = mockedProvider('custom-video', [new Response(Buffer.from('unknown'))],
    { model: 'clip', request: { ...request, responseType: 'binary' }, baseUrl: 'https://custom.test' });
  await assert.rejects(unknown.result, /identify a supported video file/);
});

test('built-in protocols can override the final HTTP or completed job response', async () => {
  const wav = Buffer.from('RIFF0000WAVE');
  const voice = mockedProvider('openai-compatible-speech', [
    Response.json({ payload: { wave: wav.toString('base64') } })
  ], { model: 'speech', baseUrl: 'https://custom.test/v1', output: { responseType: 'base64', responsePath: 'payload.wave' } });
  const output = await voice.result;
  assert.equal(output.extension, 'wav');
  assert.deepEqual(output.bytes, wav);
  assert.equal(voice.calls.length, 1);
  assert.match(voice.calls[0].url, /\/audio\/speech$/);

  const clip = mockedProvider('runway', [
    Response.json({ id: 'clip' }),
    Response.json({ status: 'RUNNING' }),
    Response.json({ status: 'SUCCEEDED', result: { file: 'https://assets.test/clip.mov' } }),
    new Response(Buffer.from('video bytes'))
  ], { output: { responseType: 'url', responsePath: 'result.file' } });
  assert.equal((await clip.result).extension, 'mov');
  assert.deepEqual(clip.calls.map(({ method }) => method), ['POST', 'GET', 'GET', 'GET']);
  assert.equal(clip.calls.filter(({ url }) => url.endsWith('/tasks/clip')).length, 2);

  const invalid = mockedProvider('runway', [], { output: { responseType: 'binary' } });
  await assert.rejects(invalid.result, /return format supported by this protocol/);
  assert.equal(invalid.calls.length, 0);
});

test('custom video uses the selected image input format and expands JSON array placeholders', async () => {
  const image = { contentType: 'image/png', buffer: Buffer.from('frame') };
  const base64 = image.buffer.toString('base64');
  const url = 'https://images.test/start.png';
  const spec = { model: 'custom', baseUrl: 'https://custom.test', request: {
    path: '/generate', body: '{"model":"{{model}}","first":"{{image}}","references":"{{images}}","hint":"{{prompt}}"}',
    responseType: 'binary', format: 'mp4'
  } };
  for (const [imageInput, pictures, expected] of [
    ['url', [{ url }], url], ['base64', [image], base64], ['data-url', [image], `data:image/png;base64,${base64}`]
  ]) {
    const run = mockedProvider('custom-video', [video()], { ...spec, imageInput, images: pictures });
    await run.result;
    assert.deepEqual(run.calls[0].body, { model: 'custom', first: expected, references: [expected], hint: 'Test prompt' });
  }
  const textOnly = mockedProvider('custom-video', [video()], { ...spec, imageInput: 'url' });
  await textOnly.result;
  assert.deepEqual(textOnly.calls[0].body, { model: 'custom', first: null, references: [], hint: 'Test prompt' });
  await assert.rejects(mockedProvider('custom-video', [], { ...spec, images: [image] }).result, /不支持图生视频/);
});

test('custom reference JSON merges nested fields and is only applied when images are supplied', async () => {
  const image = { contentType: 'image/png', buffer: Buffer.from('frame'), url: 'https://images.test/start.png' };
  const base64 = image.buffer.toString('base64');
  const spec = { model: 'custom', baseUrl: 'https://custom.test', imageInput: 'json',
    request: { path: '/generate', body: '{"input":{"prompt":"{{prompt}}","parameters":{"duration":5}}}', responseType: 'binary', format: 'mp4' },
    imageInputJson: '{"input":{"image_url":"{{image_url}}","references":"{{images_base64}}","parameters":{"source":"image"}}}'
  };
  const withImages = mockedProvider('custom-video', [video()], { ...spec, images: [image, image] });
  await withImages.result;
  assert.deepEqual(withImages.calls[0].body, { input: {
    prompt: 'Test prompt', image_url: image.url, references: [base64, base64], parameters: { duration: 5, source: 'image' }
  } });
  const withoutImages = mockedProvider('custom-video', [video()], spec);
  await withoutImages.result;
  assert.deepEqual(withoutImages.calls[0].body, { input: { prompt: 'Test prompt', parameters: { duration: 5 } } });
});

test('ElevenLabs speech and music use model and settings in the correct fields', async () => {
  const speech = mockedProvider('elevenlabs', [audio()], { options: { voice: 'voice_id' } });
  assert.equal((await speech.result).extension, 'mp3');
  assert.equal(speech.calls[0].url, 'https://api.elevenlabs.io/v1/text-to-speech/voice_id?output_format=mp3_44100_128');
  assert.equal(speech.calls[0].headers['xi-api-key'], 'test-secret');
  assert.deepEqual(speech.calls[0].body, { text: 'Test prompt', model_id: 'eleven_v4' });

  const music = mockedProvider('elevenlabs-music', [audio()], { options: { duration: 10, instrumental: true } });
  assert.equal((await music.result).contentType, 'audio/mpeg');
  assert.equal(music.calls[0].url, 'https://api.elevenlabs.io/v1/music');
  assert.deepEqual(music.calls[0].body, {
    model_id: 'music_v2_5', prompt: 'Test prompt', music_length_ms: 10000, force_instrumental: true
  });
});

test('a single audio provider routes grouped models to the correct endpoint', async () => {
  const music = mockedProvider('elevenlabs', [audio()], { model: 'music_v2', options: { instrumental: true } });
  await music.result;
  assert.equal(music.calls[0].url, 'https://api.elevenlabs.io/v1/music');
  assert.equal(music.calls[0].body.force_instrumental, true);

  const effect = mockedProvider('elevenlabs', [audio()], {
    model: 'eleven_text_to_sound_v3', options: { duration: 0.75, loop: true, promptInfluence: 0.6 }
  });
  assert.equal((await effect.result).contentType, 'audio/mpeg');
  assert.equal(effect.calls[0].url, 'https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_44100_128');
  assert.equal(effect.calls[0].headers['xi-api-key'], 'test-secret');
  assert.deepEqual(effect.calls[0].body, {
    text: 'Test prompt', model_id: 'eleven_text_to_sound_v3', duration_seconds: 0.75, loop: true, prompt_influence: 0.6
  });

  const miniMax = mockedProvider('minimax-speech', [miniMaxAudio()], { model: 'music-3.0' });
  await miniMax.result;
  assert.equal(miniMax.calls[0].url, 'https://api.minimax.io/v1/music_generation');
});

test('MiniMax decodes hex audio and chooses instrumental or lyric generation from options', async () => {
  const speech = mockedProvider('minimax-speech', [miniMaxAudio()], { options: { format: 'wav', speed: 1.2 } });
  assert.deepEqual(await speech.result, { bytes: Buffer.from('aabb', 'hex'), extension: 'wav', contentType: 'audio/wav' });
  assert.equal(speech.calls[0].url, 'https://api.minimax.io/v1/t2a_v2');
  assert.equal(speech.calls[0].body.voice_setting.speed, 1.2);
  assert.equal(Object.hasOwn(speech.calls[0].body.voice_setting, 'emotion'), false);

  const instrumental = mockedProvider('minimax-music', [miniMaxAudio()], { options: { instrumental: true } });
  await instrumental.result;
  assert.equal(instrumental.calls[0].body.is_instrumental, true);
  assert.equal(instrumental.calls[0].body.lyrics_optimizer, false);

  const singing = mockedProvider('minimax-music', [miniMaxAudio()]);
  await singing.result;
  assert.equal(singing.calls[0].body.is_instrumental, false);
  assert.equal(singing.calls[0].body.lyrics_optimizer, true);

  const lyrics = mockedProvider('minimax-music', [miniMaxAudio()], { options: { lyrics: 'A song of the sea' } });
  await lyrics.result;
  assert.equal(lyrics.calls[0].body.lyrics, 'A song of the sea');
  assert.equal(lyrics.calls[0].body.lyrics_optimizer, false);
});

test('MiniMax 2.8 sends a supported emotion separately from the exact transcript', async () => {
  const prompt = '等等……\n我在这儿。';
  const speech = mockedProvider('minimax-speech', [miniMaxAudio()], {
    model: 'gateway/speech-2.8-turbo@latest', prompt, options: { emotion: 'sad' }
  });
  await speech.result;
  assert.equal(speech.calls[0].body.text, prompt);
  assert.equal(speech.calls[0].body.voice_setting.emotion, 'sad');
  const invalid = mockedProvider('minimax-speech', [], { options: { emotion: 'whisper' } });
  await assert.rejects(invalid.result, /Invalid media option: emotion/);
  assert.equal(invalid.calls.length, 0);
});

test('Google speech uses Interactions and returns its WAV data', async () => {
  const tts = mockedProvider('google-speech', [googleOutput('audio', { data: 'YXVkaW8=' })], {
    options: { voice: 'Puck', style: 'cheerful' }
  });
  assert.equal((await tts.result).bytes.toString(), 'audio');
  assert.equal(tts.calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/interactions');
  assert.equal(tts.calls[0].headers['x-goog-api-key'], 'test-secret');
  assert.equal(tts.calls[0].body.input[0].content[0].annotations[0].style, 'cheerful');
  assert.deepEqual(tts.calls[0].body.generation_config.speech_config, [{ voice: 'Puck' }]);
});

test('Runway polls pending jobs and downloads without sending credentials', async () => {
  const runway = mockedProvider('runway', [
    Response.json({ id: 'runway-job' }), Response.json({ status: 'PENDING' }),
    Response.json({ status: 'SUCCEEDED', output: ['https://assets.example/result.mp4'] }), video()
  ], { baseUrl: 'https://runway.example/gateway/v1/' });
  assert.equal((await runway.result).extension, 'mp4');
  assert.deepEqual(runway.calls.map(({ url }) => url), [
    'https://runway.example/gateway/v1/text_to_video', 'https://runway.example/gateway/v1/tasks/runway-job',
    'https://runway.example/gateway/v1/tasks/runway-job', 'https://assets.example/result.mp4'
  ]);
  assert.equal(runway.calls[1].headers['X-Runway-Version'], '2024-11-06');
  assert.deepEqual(runway.calls[3].headers, {});
});

test('DashScope uses Wan 2.7 dimensions and reads the nested successful task result', async () => {
  const wan = mockedProvider('dashscope-video', [
    Response.json({ output: { task_id: 'wan_job' } }),
    Response.json({ output: { task_status: 'SUCCEEDED', video_url: 'https://assets.example/wan.mp4' } }), video()
  ], { options: { ratio: '9:16', resolution: '1080P', duration: 9, negativePrompt: 'flicker' } });
  assert.equal((await wan.result).bytes.toString(), 'video bytes');
  assert.equal(wan.calls[0].headers['X-DashScope-Async'], 'enable');
  assert.deepEqual(wan.calls[0].body, {
    model: 'wan2.7-t2v', input: { prompt: 'Test prompt', negative_prompt: 'flicker' },
    parameters: { ratio: '9:16', resolution: '1080P', duration: 9 }
  });
  assert.equal(wan.calls[1].url, 'https://dashscope.aliyuncs.com/api/v1/tasks/wan_job');
});

test('Wan 3 and Seedance reuse their provider protocols with distinct generation options', async () => {
  const wan = mockedProvider('dashscope-wan3', [
    Response.json({ output: { task_id: 'wan_job' } }),
    Response.json({ output: { task_status: 'SUCCEEDED', video_url: 'https://assets.example/wan.mp4' } }), video()
  ], { baseUrl: 'https://workspace.cn-beijing.maas.aliyuncs.com/api/v1', options: { audio: false, duration: 20 } });
  await wan.result;
  assert.deepEqual(wan.calls[0].body, {
    model: 'wan3.0-video', input: { prompt: 'Test prompt' },
    parameters: { ratio: 'adaptive', resolution: '720P', duration: 20, audio: false }
  });

  const seedance = mockedProvider('runway-seedance', [
    Response.json({ id: 'runway-job' }),
    Response.json({ status: 'SUCCEEDED', output: ['https://assets.example/seedance.mp4'] }), video()
  ], { options: { duration: 20 } });
  await seedance.result;
  assert.deepEqual(seedance.calls[0].body, {
    model: 'seedance2_5', promptText: 'Test prompt', ratio: '1280:720', duration: 20
  });
});

test('Google video forwards its credential only to the configured origin', async () => {
  const omni = mockedProvider('google-video', [
    googleOutput('video', { uri: 'https://generativelanguage.googleapis.com/v1beta/files/file123:download?alt=media' }),
    Response.json({ state: 'PROCESSING' }), Response.json({ state: 'ACTIVE' }),
    Response.redirect('https://storage.example/video.mp4'), video()
  ]);
  assert.equal((await omni.result).contentType, 'video/mp4');
  assert.equal(omni.calls[0].body.response_format.duration, '5s');
  assert.equal(omni.calls[3].url, 'https://generativelanguage.googleapis.com/v1beta/files/file123:download?alt=media');
  assert.equal(omni.calls[3].headers['x-goog-api-key'], 'test-secret');
  assert.deepEqual(omni.calls[4].headers, {});
});

test('custom speech can use a local compatible endpoint without credentials', async () => {
  const custom = mockedProvider('openai-compatible-speech', [audio()], {
    model: 'my-model', baseUrl: 'http://127.0.0.1:8200/v1', apiKey: ''
  });
  assert.equal((await custom.result).contentType, 'audio/mpeg');
  assert.equal(custom.calls[0].url, 'http://127.0.0.1:8200/v1/audio/speech');
  assert.equal(custom.calls[0].headers.Authorization, undefined);
});

test('media options use the same scalar constraints when saved and submitted', async () => {
  const invalid = [
    ['openai-compatible-speech', 'voice', 'x'.repeat(2049)],
    ['openai-compatible-speech', 'instructions', 'x'.repeat(4097)],
    ['openai-compatible-speech', 'speed', Infinity],
    ['openai-compatible-speech', 'speed', NaN],
    ['openai-compatible-speech', 'speed', 4.1],
    ['runway', 'duration', 1],
    ['runway', 'duration', 2.5],
    ['zhipu-video', 'fps', '30'],
    ['zhipu-video', 'fps', 50],
    ['zhipu-video', 'withAudio', 'false']
  ];
  for (const [providerId, key, value] of invalid) {
    const options = { [key]: value };
    assert.throws(() => mediaOptions(options, MEDIA_PRESETS[providerId].options), /Invalid value for/);
    const attempt = mockedProvider(providerId, [], { model: providerId === 'zhipu-video' ? 'cogvideox-3' : 'model',
      baseUrl: 'https://service.test/v1', options });
    await assert.rejects(attempt.result, /Invalid media option/);
    assert.equal(attempt.calls.length, 0);
  }

  const spec = MEDIA_PRESETS['openai-compatible-speech'].options;
  const options = { voice: 'v'.repeat(spec.voice.maxLength), instructions: 'i'.repeat(4096), speed: 0.25 };
  assert.deepEqual(mediaOptions(options, spec), options);
  const sent = mockedProvider('openai-compatible-speech', [audio()], { model: 'tts', baseUrl: 'https://service.test/v1', options });
  await sent.result;
  for (const [key, value] of Object.entries(options)) assert.equal(sent.calls[0].body[key], value);

  const sfx = MEDIA_PRESETS['elevenlabs-sound-effects'].options;
  assert.deepEqual(mediaOptions({ loop: false, promptInfluence: 0, duration: null }, sfx, true),
    { loop: false, promptInfluence: 0, duration: null });
  assert.throws(() => mediaOptions({ loop: null }, sfx), /Invalid value/);
});

test('every declared scalar default survives media option validation', () => {
  for (const preset of Object.values(MEDIA_PRESETS)) {
    const specs = [preset.options, ...Object.values(preset.audioTypes || {}).map(({ options }) => options),
      ...Object.values(preset.modelOptionOverrides || {})];
    for (const options of specs) {
      for (const [key, spec] of Object.entries(options)) {
        if (spec?.default === undefined) continue;
        const values = { [key]: spec.default };
        assert.deepEqual(mediaOptions(values, options), values, preset.id + '.' + key);
      }
    }
  }
});

test('every preset model keeps its defaults and capabilities for a namespaced or versioned ID', () => {
  for (const preset of Object.values(MEDIA_PRESETS)) {
    for (const model of preset.catalogModels) {
      const alias = 'my-gateway/proxy-' + model.toUpperCase() + '@20261128';
      const label = preset.id + '/' + model;
      const type = mediaAudioType(preset, model);
      assert.equal(mediaModelIdOf(preset, alias), model, label);
      assert.equal(mediaAudioType(preset, alias), type, label);
      const spec = mediaOptionSpec(preset, model, type);
      assert.deepEqual(mediaOptionSpec(preset, alias, type), spec, label);
      if (preset.kind === 'video') {
        const modes = videoImageModes(preset.id, model);
        assert.deepEqual(videoImageModes(preset.id, alias), modes, label);
        assert.deepEqual(preset.imageModes[model] || {}, modes, label + ' settings manifest');
      }
      const defaults = Object.fromEntries(Object.entries(spec).filter(([, field]) => field.default !== undefined)
        .map(([key, field]) => [key, field.default]));
      assert.deepEqual(mediaOptions(defaults, spec), defaults, label);
    }
  }
  assert.equal(mediaModelIdOf(MEDIA_PRESETS.runway, 'gateway/gen4.50'), undefined);
  assert.equal(mediaModelIdOf(MEDIA_PRESETS['minimax-video'], 'gateway/MiniMax-H3-Max@20261128'), undefined);
  assert.equal(mediaModelIdOf(MEDIA_PRESETS['runway-seedance'], 'gateway/seedance2.5.flash-latest'), 'seedance2_5_flash');
  assert.equal(mediaModelIdOf(MEDIA_PRESETS['zhipu-video'], 'gateway/cogvideox-3+cogvideox-2'), undefined);
});

test('ComfyUI audio and video discover installed checkpoint and diffusion models', async () => {
  const objectInfo = {
    CheckpointLoaderSimple: { input: { required: { ckpt_name: [['custom/stable-audio.safetensors']] } } },
    UNETLoader: { input: { optional: { unet_name: [['custom/stable-audio.safetensors', 'wan-video.safetensors']] } } }
  };
  for (const kind of ['audio', 'video']) {
    const paths = [];
    const result = await listMediaModels({
      protocol: 'comfyui-' + kind, baseUrl: 'http://127.0.0.1:8188/comfy', signal: AbortSignal.timeout(1000),
      fetch: async (url, init) => {
        assert.equal(init.method, 'GET');
        const path = new URL(url).pathname;
        paths.push(path);
        const node = path.split('/').at(-1);
        if (kind === 'video' && node !== 'object_info') return new Response(null, { status: 404 });
        return Response.json(node === 'object_info' ? objectInfo : { [node]: objectInfo[node] });
      }
    });
    const models = ['custom/stable-audio.safetensors', 'wan-video.safetensors'];
    assert.deepEqual(result.models, models);
    assert.deepEqual(result.allModels, models);
    assert.equal(result.filteredCount, 0);
    assert.deepEqual(paths, [
      '/comfy/object_info/CheckpointLoaderSimple', '/comfy/object_info/UNETLoader',
      ...(kind === 'video' ? ['/comfy/object_info'] : [])
    ]);
  }
});

test('a discovered namespaced audio model keeps the preset label and route', async () => {
  const id = 'seller/seed-audio-1.0@latest';
  assert.equal(mediaAudioType(MEDIA_PRESETS['doubao-tts-v3'], id), 'sound-effects');
  const models = await listMediaModels({
    protocol: 'seedance-ark', baseUrl: 'https://gateway.test/v3', apiKey: 'test-key', signal: AbortSignal.timeout(1000),
    fetch: async () => Response.json({ data: [{ id: 'seller/doubao-seedance-2-5-260628@latest' }, { id: 'seller/chat-only' }] })
  });
  assert.deepEqual(models.models, ['seller/doubao-seedance-2-5-260628@latest']);
  assert.equal(models.names[models.models[0]], MEDIA_PRESETS['seedance-ark'].catalogNames['doubao-seedance-2-5-260628']);
  const alias = 'proxy/GEN4.5@20261128';
  await assert.rejects(mockedProvider('runway', [], { model: alias, prompt: 'x'.repeat(1001) }).result, /up to 1000 characters/);
});

test('mapped enum defaults apply to provider payloads and deleted values fail before a request', async () => {
  const model = 'proxy/GEN4.5@20261128';
  const optionMappings = { ratio: [{ value: '1280:720', hidden: true }] };
  const request = mockedProvider('runway', [Response.json({ id: 'job' }),
    Response.json({ status: 'SUCCEEDED', output: ['https://assets.example/clip.mp4'] }), video()], { model, optionMappings });
  assert.equal((await request.result).extension, 'mp4');
  assert.equal(request.calls[0].body.model, model);
  assert.equal(request.calls[0].body.ratio, '720:1280');
  const invalid = mockedProvider('runway', [], { model, optionMappings, options: { ratio: '1280:720' } });
  await assert.rejects(invalid.result, /Invalid media option: ratio/);
  assert.equal(invalid.calls.length, 0);
});

test('invalid inputs and oversized or credential-bearing responses fail before output', async () => {
  const invalid = mockedProvider('runway', [], { options: { duration: 7.5 } });
  await assert.rejects(invalid.result, /Invalid media option: duration/);
  assert.equal(invalid.calls.length, 0);

  const longPrompt = mockedProvider('runway', [], { prompt: 'x'.repeat(1001) });
  await assert.rejects(longPrompt.result, /up to 1000 characters/);
  const longLyrics = mockedProvider('minimax-music', [], { options: { lyrics: 'x'.repeat(3501) } });
  await assert.rejects(longLyrics.result, /Invalid media option: lyrics/);

  const oversized = new Response('a', {
    headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': 33 * 1024 * 1024 }
  });
  await assert.rejects(mockedProvider('elevenlabs', [oversized]).result, /exceeds 32 MiB/);

  const failure = new Response('The key test-secret is invalid.', { status: 401 });
  await assert.rejects(mockedProvider('elevenlabs', [failure]).result, {
    status: 401, message: 'Media provider failed (HTTP 401): The key [redacted] is invalid.'
  });
});

test('media submission and polling preserve upstream error codes and messages', async () => {
  for (const polling of [false, true]) {
    const failure = Response.json({ error: { code: 1214, message: 'duration 参数非法' } }, { status: 400 });
    const run = mockedProvider('zhipu-video', [...(polling ? [Response.json({ id: 'task' })] : []), failure]);
    await assert.rejects(run.result, {
      status: 400, upstreamCode: '1214', message: 'Media provider failed (HTTP 400): [1214] duration 参数非法'
    });
    assert.deepEqual(run.calls.map(({ method }) => method), polling ? ['POST', 'GET'] : ['POST']);
  }
});

test('media fallback skips HTML, oversized bodies and empty responses', async () => {
  for (const body of ['<!doctype html><html>private gateway details</html>', 'x'.repeat(128 * 1024 + 1), null]) {
    const run = mockedProvider('zhipu-video', [new Response(body, { status: 502 })]);
    await assert.rejects(run.result, { status: 502, message: 'Media provider failed (HTTP 502)' });
    assert.equal(run.calls.length, 1);
  }
});

test('binary generation can stream a bounded response', async () => {
  const run = mockedProvider('elevenlabs', [audio()], { streamOutput: true });
  const asset = await run.result;
  assert.equal(asset.bytes, undefined);
  assert.equal(asset.contentType, 'audio/mpeg');
  assert.equal(await new Response(asset.stream).text(), 'audio bytes');

  let sent = 0;
  let cancelled = false;
  const chunk = new Uint8Array(1024 * 1024);
  const upstream = new ReadableStream({
    pull(controller) {
      sent++;
      controller.enqueue(chunk);
    },
    cancel() { cancelled = true; }
  });
  const oversized = await mockedProvider('elevenlabs', [new Response(upstream)], { streamOutput: true }).result;
  await assert.rejects(async () => { for await (const _chunk of oversized.stream) { /* discard */ } }, /exceeds 32 MiB/);
  assert.ok(sent <= 34);
  assert.equal(cancelled, true);
});

test('iFlytek stops collecting at the audio limit and rejects incomplete synthesis', async () => {
  const audio = 'YQ==';
  const largeAudio = Buffer.alloc(1024 * 1024).toString('base64');
  function run(frames, count) {
    let received = 0;
    class MockSocket extends EventTarget {
      closed = false;
      constructor() {
        super();
        queueMicrotask(() => this.dispatchEvent(new Event('open')));
      }
      send() {
        for (let index = 0; index < count && !this.closed; index++) {
          received++;
          this.dispatchEvent(new MessageEvent('message', { data: frames(index) }));
        }
        this.close();
      }
      close() {
        if (this.closed) return;
        this.closed = true;
        this.dispatchEvent(new Event('close'));
      }
    }
    return { ...mockedProvider('iflytek-tts', [], { credentials: { appId: 'app', apiSecret: 'secret' }, webSocket: MockSocket }),
      received: () => received };
  }
  const oversized = run(() => JSON.stringify({ data: { audio: largeAudio, status: 1 } }), 35);
  await assert.rejects(oversized.result, /exceeds 32 MiB/);
  assert.equal(oversized.received(), 33);
  await assert.rejects(run(() => JSON.stringify({ data: { audio, status: 1 } }), 1).result,
    { message: /before synthesis completed/, submissionState: 'unknown' });
  await assert.rejects(run(() => JSON.stringify({ code: 10001 }), 1).result, { submissionState: 'rejected' });
  await assert.rejects(run(() => JSON.stringify({ data: { audio: '!', status: 2 } }), 1).result, /invalid audio data/);
  const done = run((index) => JSON.stringify({ data: { audio, status: index + 1 } }), 2);
  assert.equal((await done.result).bytes.toString(), 'aa');
});

test('custom video budgets the merged JSON before encoding repeated image substitutions', async () => {
  const buffer = Buffer.alloc(1024 * 1024);
  buffer.toString = () => { throw new Error('image encoded before size check'); };
  const images = [{ buffer, contentType: 'image/png' }];
  const request = { path: '/generate', responseType: 'binary', format: 'mp4' };
  for (const options of [
    { imageInput: 'base64', request: { ...request, body: JSON.stringify({ image: 'ref={{image}};'.repeat(50) }) } },
    { imageInput: 'json', request: { ...request, body: '{}' },
      imageInputJson: JSON.stringify({ images: Array(50).fill('{{images_data_url}}') }) }
  ]) {
    const run = mockedProvider('custom-video', [], { baseUrl: 'https://custom.test', model: 'custom-video-model', images, ...options });
    await assert.rejects(run.result, /request body exceeds 64 MiB/);
    assert.equal(run.calls.length, 0);
  }
});
