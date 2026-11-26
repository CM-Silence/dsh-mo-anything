import test from 'node:test';
import assert from 'node:assert/strict';
import { generateMedia, MEDIA_PRESETS } from '../lib/media-providers.js';
import { mediaModelOptions } from '../lib/media-config.js';

function mockedProvider(providerId, responses, args = {}) {
  const calls = [];
  const result = generateMedia({
    providerId, model: MEDIA_PRESETS[providerId].models[0], prompt: 'Test prompt', apiKey: 'test-secret',
    pollIntervalMs: 0,
    fetch: async (url, init) => {
      const response = responses[calls.length];
      assert.ok(response, 'unexpected provider request');
      calls.push({ url, headers: init.headers, body: init.body && JSON.parse(init.body) });
      return response;
    },
    ...args
  });
  return { calls, result };
}

const audio = (type = 'audio/mpeg') => new Response('audio bytes', { headers: { 'Content-Type': type } });
const video = () => new Response('video bytes', { headers: { 'Content-Type': 'video/mp4' } });

function requestOf(call) {
  return { url: call.url, headers: call.headers, body: call.body };
}

test('the Chinese catalog presets expose models, options and bearer auth', () => {
  for (const id of ['seedance-ark', 'kling', 'zhipu-video', 'minimax-video', 'minimax-video-fast',
    'bailian-tts', 'siliconflow-speech', 'zhipu-speech']) {
    const preset = MEDIA_PRESETS[id];
    assert.ok(preset, id + ' is missing');
    assert.ok(['audio', 'video'].includes(preset.kind), id + ' has a kind');
    assert.ok(preset.label && preset.labelZh, id + ' is labelled');
    assert.ok(preset.website?.startsWith('https://'), id + ' links its website');
    assert.ok(preset.models.length > 0, id + ' lists models');
    assert.ok(Object.keys(preset.options).length > 0, id + ' exposes options');
    assert.deepEqual(preset.defaultAuth, { mode: 'bearer' }, id + ' uses a bearer key');
    assert.equal(preset.source, 'catalog');
  }
});

test('Volcengine Ark Seedance submits text content, polls the task and downloads the video', async () => {
  const run = mockedProvider('seedance-ark', [
    Response.json({ id: 'cgt-1' }),
    Response.json({ status: 'running' }),
    Response.json({ status: 'succeeded', content: { video_url: 'https://ark.test/out.mp4' } }),
    video()
  ], { prompt: '一只橘猫', options: { duration: 5, ratio: '16:9', resolution: '720p' } });
  assert.equal((await run.result).extension, 'mp4');
  assert.equal(run.calls[0].url, 'https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks');
  assert.deepEqual(run.calls[0].body, {
    model: 'doubao-seedance-2-5-260628',
    content: [{ type: 'text', text: '一只橘猫' }],
    resolution: '720p', ratio: '16:9', duration: 5, generate_audio: true
  });
  assert.equal(run.calls[0].headers.Authorization, 'Bearer test-secret');
  assert.deepEqual(run.calls.slice(1, 3).map((call) => call.url), [
    'https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks/cgt-1',
    'https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks/cgt-1'
  ]);
  assert.equal(run.calls[3].url, 'https://ark.test/out.mp4');
});

test('Ark Seedance 2.0 uses its own duration range without changing 2.5 defaults', async () => {
  const provider = { protocol: 'seedance-ark', options: { duration: 25, ratio: '9:16' } };
  const model = 'doubao-seedance-2-0-260128';
  const limited = mediaModelOptions(provider, model);
  assert.equal(limited.optionSpec.duration.max, 15);
  assert.deepEqual(limited.options, { ratio: '9:16' });
  assert.equal(mediaModelOptions(provider, 'doubao-seedance-2-5-260628').options.duration, 25);
  const run = mockedProvider('seedance-ark', [], { model, options: { duration: 16 } });
  await assert.rejects(run.result, /Invalid media option: duration/);
  assert.equal(run.calls.length, 0);
});

test('Kling posts to the model version path and picks the video output', async () => {
  const run = mockedProvider('kling', [
    Response.json({ code: 0, data: { id: 'k-1', status: 'submitted' } }),
    Response.json({ code: 0, data: [{ id: 'k-1', status: 'processing' }] }),
    Response.json({ code: 0, data: [{ id: 'k-1', status: 'succeeded', outputs: [
      { type: 'watermark', url: 'https://kling.test/wm.mp4' },
      { type: 'video', url: 'https://kling.test/out.mp4' }
    ] }] }),
    video()
  ], { options: { duration: 10, ratio: '9:16', resolution: '1080p' } });
  assert.equal((await run.result).extension, 'mp4');
  assert.equal(run.calls[0].url, 'https://api-beijing.klingai.com/text-to-video/kling-4.0');
  assert.deepEqual(run.calls[0].body, { prompt: 'Test prompt', settings: { aspect_ratio: '9:16', duration: 10, resolution: '1080p' } });
  assert.equal(run.calls[0].headers.Authorization, 'Bearer test-secret');
  assert.equal(run.calls[1].url, 'https://api-beijing.klingai.com/tasks?task_ids=k-1');
  assert.equal(run.calls[3].url, 'https://kling.test/out.mp4');
});

test('Kling reports a failed task instead of downloading the watermark asset', async () => {
  const run = mockedProvider('kling', [
    Response.json({ code: 0, data: { id: 'k-2' } }),
    Response.json({ code: 0, data: [{ id: 'k-2', status: 'failed' }] })
  ]);
  await assert.rejects(run.result, /job failed \(failed\)/);
});

test('BigModel CogVideoX polls the async result and reads video_result', async () => {
  const run = mockedProvider('zhipu-video', [
    Response.json({ id: 'z-1', task_status: 'PROCESSING' }),
    Response.json({ task_status: 'PROCESSING' }),
    Response.json({ task_status: 'SUCCESS', video_result: [{ url: 'https://zhipu.test/out.mp4' }] }),
    video()
  ], { options: { size: '1280x720', duration: 5, fps: 30 } });
  assert.equal((await run.result).extension, 'mp4');
  assert.equal(run.calls[0].url, 'https://open.bigmodel.cn/api/paas/v4/videos/generations');
  assert.deepEqual(run.calls[0].body, {
    model: 'cogvideox-3', prompt: 'Test prompt', size: '1280x720', duration: 5, fps: 30,
    quality: 'speed', with_audio: false, watermark_enabled: true
  });
  assert.equal(run.calls[1].url, 'https://open.bigmodel.cn/api/paas/v4/async-result/z-1');
  assert.equal(run.calls[3].url, 'https://zhipu.test/out.mp4');
});

test('BigModel uses the documented request fields for legacy CogVideoX and Vidu Q1', async () => {
  const responses = () => [
    Response.json({ id: 'z-2' }),
    Response.json({ task_status: 'SUCCESS', video_result: [{ url: 'https://zhipu.test/out.mp4' }] }),
    video()
  ];
  const provider = { protocol: 'zhipu-video', options: { size: '1280x720', duration: 10, fps: 60 } };
  for (const model of ['cogvideox-2', 'cogvideox-flash']) {
    const { optionSpec, options } = mediaModelOptions(provider, model);
    assert.equal(optionSpec.duration, undefined);
    assert.deepEqual(options, { fps: 60 });
    const run = mockedProvider('zhipu-video', responses(), { model, options: { ...options, size: '1280x960' } });
    await run.result;
    assert.deepEqual(run.calls[0].body, {
      model, prompt: 'Test prompt', size: '1280x960', fps: 60, quality: 'speed', with_audio: false, watermark_enabled: true
    });
  }
  const model = 'viduq1-text';
  const { optionSpec, options } = mediaModelOptions(provider, model);
  assert.deepEqual(optionSpec.duration.choices, [5]);
  assert.equal(optionSpec.fps, undefined);
  assert.deepEqual(options, {});
  const run = mockedProvider('zhipu-video', responses(), {
    model, options: { ...options, ratio: '9:16', style: 'anime', movementAmplitude: 'large' }
  });
  await run.result;
  assert.deepEqual(run.calls[0].body, {
    model, prompt: 'Test prompt', size: '1920x1080', duration: 5, aspect_ratio: '9:16', style: 'anime',
    movement_amplitude: 'large'
  });
});

test('MiniMax Hailuo V2 polls the task and downloads the video content URL', async () => {
  const run = mockedProvider('minimax-video', [
    Response.json({ task_id: 'mv-1', base_resp: { status_code: 0 } }),
    Response.json({ task: { id: 'mv-1', status: 'running' } }),
    Response.json({ task: { id: 'mv-1', status: 'succeeded', content: { url: 'https://minimax.test/out.mp4' } } }),
    video()
  ], { options: { duration: 10, resolution: '768P', ratio: '9:16' } });
  assert.equal((await run.result).extension, 'mp4');
  assert.equal(run.calls[0].url, 'https://api.minimax.cn/v2/video_generation');
  assert.deepEqual(requestOf(run.calls[0]).body, {
    model: 'MiniMax-H3', content: [{ type: 'text', text: 'Test prompt' }],
    resolution: '768P', duration: 10, ratio: '9:16', aigc_watermark: false
  });
  assert.equal(run.calls[1].url, 'https://api.minimax.cn/v2/query/video_generation/mv-1');
  assert.equal(run.calls[3].url, 'https://minimax.test/out.mp4');
});

test('the MiniMax fast preset only offers the resolutions its models accept', async () => {
  const preset = MEDIA_PRESETS['minimax-video-fast'];
  assert.deepEqual(preset.options.resolution.choices, ['768P', '480P']);
  assert.equal(preset.generatePath, '/v2/video_generation');
  const run = mockedProvider('minimax-video-fast', [
    Response.json({ task_id: 'mv-2' }),
    Response.json({ task: { status: 'succeeded', content: { url: 'https://minimax.test/fast.mp4' } } }),
    video()
  ], { options: { duration: 5, resolution: '480P', ratio: '1:1' } });
  await run.result;
  assert.equal(run.calls[0].body.model, 'MiniMax-H3-Highspeed');
  assert.equal(run.calls[0].body.resolution, '480P');
});

test('Bailian Qwen TTS reads the audio URL out of the JSON response', async () => {
  const run = mockedProvider('bailian-tts', [
    Response.json({ output: { audio: { url: 'https://oss.test/speech.wav' } }, request_id: 'r1' }),
    audio('audio/wav')
  ], { options: { voice: 'Cherry', language: 'Chinese' } });
  const result = await run.result;
  assert.equal(result.extension, 'wav');
  assert.equal(run.calls[0].url, 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation');
  assert.deepEqual(run.calls[0].body, {
    model: 'qwen3-tts-flash', input: { text: 'Test prompt', voice: 'Cherry', language_type: 'Chinese' }
  });
  assert.equal(run.calls[0].headers.Authorization, 'Bearer test-secret');
  assert.equal(run.calls[1].url, 'https://oss.test/speech.wav');
});

test('SiliconFlow prefixes the voice with the model and returns binary audio', async () => {
  const run = mockedProvider('siliconflow-speech', [audio()], {
    options: { voice: 'alex', format: 'wav', speed: 1.2 }
  });
  const result = await run.result;
  assert.equal(result.extension, 'wav');
  assert.equal(run.calls[0].url, 'https://api.siliconflow.cn/v1/audio/speech');
  assert.deepEqual(run.calls[0].body, {
    model: 'FunAudioLLM/CosyVoice2-0.5B', input: 'Test prompt', voice: 'FunAudioLLM/CosyVoice2-0.5B:alex',
    response_format: 'wav', speed: 1.2
  });
});

test('BigModel GLM-TTS requests a non-streaming wav body', async () => {
  const run = mockedProvider('zhipu-speech', [audio('audio/wav')], { options: { voice: 'tongtong', speed: 1.5 } });
  const result = await run.result;
  assert.equal(result.extension, 'wav');
  assert.equal(run.calls[0].url, 'https://open.bigmodel.cn/api/paas/v4/audio/speech');
  assert.deepEqual(run.calls[0].body, {
    model: 'glm-tts', input: 'Test prompt', voice: 'tongtong', response_format: 'wav', speed: 1.5,
    volume: 1, stream: false
  });
});

test('the new prompts are capped by the provider limits', async () => {
  for (const [id, limit] of [['bailian-tts', 600], ['zhipu-speech', 1024]]) {
    const run = mockedProvider(id, [Response.json({})], { prompt: 'x'.repeat(limit + 1) });
    await assert.rejects(run.result, new RegExp('up to ' + limit + ' characters'));
  }
});

test('Doubao V3 collects the audio frames of an SSE stream', async () => {
  const frame = (code, data) => 'data: ' + JSON.stringify({ code, message: '', data }) + '\n\n';
  const sse = 'event: 352\n' + frame(0, Buffer.from('audio ').toString('base64'))
    + 'event: 352\n' + frame(0, Buffer.from('bytes').toString('base64'))
    + 'event: 152\n' + frame(20000000, null);
  const run = mockedProvider('doubao-tts-v3', [
    new Response(sse, { headers: { 'Content-Type': 'text/event-stream' } })
  ], { prompt: '你好', options: { voice: 'zh_female_vv_uranus_bigtts' } });
  assert.equal((await run.result).bytes.toString(), 'audio bytes');
  assert.equal(run.calls[0].url, 'https://openspeech.bytedance.com/api/v3/tts/unidirectional/sse');
  assert.equal(run.calls[0].headers['X-Api-Key'], 'test-secret');
  assert.equal(run.calls[0].headers['X-Api-Resource-Id'], 'seed-tts-2.0');
  assert.deepEqual(run.calls[0].body, {
    user: { uid: 'mo-anything' },
    namespace: 'BidirectionalTTS',
    req_params: {
      text: '你好', speaker: 'zh_female_vv_uranus_bigtts',
      audio_params: { format: 'mp3', sample_rate: 24000, speech_rate: 0, loudness_rate: 0 }
    }
  });
});

test('Doubao V3 reports the failure code carried inside the stream', async () => {
  const sse = 'event: 153\ndata: ' + JSON.stringify({
    code: 40402003, message: 'TTSExceededTextLimit: exceed max limit', data: null
  }) + '\n';
  const run = mockedProvider('doubao-tts-v3', [
    new Response(sse, { headers: { 'Content-Type': 'text/event-stream' } })
  ]);
  await assert.rejects(run.result, /Doubao speech failed \(code 40402003\)/);
});

test('Doubao V3 uses the saved Ogg extension and rejects truncated streams', async () => {
  const sse = 'data: ' + JSON.stringify({ code: 0, data: Buffer.from('ogg bytes').toString('base64') }) + '\n';
  const ogg = mockedProvider('doubao-tts-v3', [new Response(sse + 'data: {"code":20000000}\n')],
    { options: { format: 'ogg_opus' } });
  assert.equal((await ogg.result).extension, 'ogg');
  assert.equal(ogg.calls[0].body.req_params.audio_params.format, 'ogg_opus');
  const interrupted = mockedProvider('doubao-tts-v3', [new Response(sse)]);
  await assert.rejects(interrupted.result, /ended before completion/);
});

test('iFlytek long text creates a task, polls it and downloads the returned link', async () => {
  const link = 'https://storage.test/long.mp3';
  const run = mockedProvider('iflytek-long-tts', [
    Response.json({ header: { code: 0, task_id: 'task-1' } }),
    Response.json({ header: { code: 0, task_status: '3' } }),
    Response.json({
      header: { code: 0, task_status: '5' },
      payload: { audio: { audio: Buffer.from(link).toString('base64'), encoding: 'lame' } }
    }),
    audio()
  ], {
    apiKey: 'api-key-1', credentials: { appId: 'app-1', apiSecret: 'secret-1' },
    options: { voice: 'x4_yeting' }
  });
  assert.equal((await run.result).extension, 'mp3');
  const create = new URL(run.calls[0].url);
  assert.equal(create.origin + create.pathname, 'https://api-dx.xf-yun.com/v1/private/dts_create');
  for (const key of ['host', 'date', 'authorization']) assert.ok(create.searchParams.get(key), 'signs ' + key);
  assert.equal(run.calls[0].headers.Authorization, undefined);
  assert.deepEqual(run.calls[0].body.header, { app_id: 'app-1' });
  assert.deepEqual(run.calls[0].body.parameter.dts.audio, {
    encoding: 'lame', sample_rate: 16000, channels: 1, bit_depth: 16
  });
  assert.equal(run.calls[0].body.payload.text.text, Buffer.from('Test prompt').toString('base64'));
  const query = new URL(run.calls[1].url);
  assert.equal(query.origin + query.pathname, 'https://api-dx.xf-yun.com/v1/private/dts_query');
  assert.ok(query.searchParams.get('authorization'));
  assert.deepEqual(run.calls[1].body.header, { app_id: 'app-1', task_id: 'task-1' });
  assert.equal(run.calls[3].url, link);
});

test('iFlytek long text surfaces a failed task', async () => {
  const run = mockedProvider('iflytek-long-tts', [
    Response.json({ header: { code: 0, task_id: 'task-2' } }),
    Response.json({ header: { code: 0, task_status: '4' } })
  ], { baseUrl: 'https://example.test/proxy', credentials: { appId: 'app-1', apiSecret: 'secret-1' } });
  await assert.rejects(run.result, /Media provider job failed \(4\)/);
  assert.deepEqual(run.calls.map((call) => new URL(call.url).pathname),
    ['/proxy/v1/private/dts_create', '/proxy/v1/private/dts_query']);
});
