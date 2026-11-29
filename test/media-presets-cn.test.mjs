import test from 'node:test';
import assert from 'node:assert/strict';
import { generateMedia, listMediaModels, MEDIA_PRESETS } from '../lib/media-providers.js';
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

test('Chinese video providers apply keyframe and reference roles without changing the selected model', async () => {
  const frames = ['first', 'last'].map((label) => ({ contentType: 'image/png', buffer: Buffer.from(label) }));
  const [first, last] = frames.map(({ buffer }) => `data:image/png;base64,${buffer.toString('base64')}`);
  const url = 'https://cdn.test/clip.mp4';

  const flash = mockedProvider('zhipu-video', [Response.json({ id: 'z' }),
    Response.json({ task_status: 'SUCCESS', video_result: [{ url }] }), video()], { model: 'cogvideox-flash', images: [frames[0]] });
  await flash.result;
  assert.equal(flash.calls[0].body.model, 'cogvideox-flash');
  assert.equal(flash.calls[0].body.image_url, first);
  assert.equal(flash.calls[0].body.duration, undefined);
  await assert.rejects(mockedProvider('zhipu-video', [], { model: 'cogvideox-flash', images: frames }).result, /不支持此图片用途或数量/);
  await assert.rejects(mockedProvider('dashscope-video', [], { images: frames }).result, /不支持图生视频/);

  const ark = mockedProvider('seedance-ark', [Response.json({ id: 'ark' }),
    Response.json({ status: 'succeeded', content: { video_url: url } }), video()], {
    images: frames, imageMode: 'first_last_frames', options: { ratio: '9:16' }
  });
  await ark.result;
  assert.equal(ark.calls[0].body.ratio, 'adaptive');
  assert.deepEqual(ark.calls[0].body.content.slice(1), [
    { type: 'image_url', role: 'first_frame', image_url: { url: first } },
    { type: 'image_url', role: 'last_frame', image_url: { url: last } }
  ]);

  const klingResponses = () => [Response.json({ code: 0, data: { id: 'k' } }),
    Response.json({ data: [{ status: 'succeeded', outputs: [{ type: 'video', url }] }] }), video()];
  const kling = mockedProvider('kling', klingResponses(), { images: frames, imageMode: 'reference' });
  await kling.result;
  assert.match(kling.calls[0].url, /\/omni-video\/kling-4\.0$/);
  assert.deepEqual(kling.calls[0].body.contents.slice(1), frames.map(({ buffer }, index) => ({
    type: 'refer_image', id: `Image${index + 1}`, url: buffer.toString('base64')
  })));
  await assert.rejects(mockedProvider('kling', [], { model: 'kling-2.6', images: frames }).result, /需要 1080p/);
  const olderKling = mockedProvider('kling', klingResponses(), { model: 'kling-2.6', images: frames, options: { resolution: '1080p' } });
  await olderKling.result;
  assert.match(olderKling.calls[0].url, /\/image-to-video\/kling-2\.6$/);
  assert.equal(olderKling.calls[0].body.contents[2].type, 'last_frame');
  assert.equal(olderKling.calls[0].body.settings.aspect_ratio, undefined);

  const hailuo = mockedProvider('minimax-video-fast', [Response.json({ task_id: 'h3' }),
    Response.json({ task: { status: 'succeeded', content: { url } } }), video()], { model: 'MiniMax-H3-Lite', images: frames });
  await hailuo.result;
  assert.deepEqual(hailuo.calls[0].body.content.slice(1), [first, last].map((url) => ({
    type: 'image_url', role: 'reference_image', image_url: { url }
  })));
  assert.equal(hailuo.calls[0].body.ratio, '16:9');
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

test('Ark Seedance reports the 404 stage and recognized error code without disclosing upstream details', async () => {
  const rejected = mockedProvider('seedance-ark', [Response.json({
    error: { code: 'ModelNotOpen', message: 'upstream text containing test-secret' }
  }, { status: 404 })]);
  await assert.rejects(rejected.result, (error) => {
    assert.match(error.message, /任务提交失败.*HTTP 404.*ModelNotOpen/);
    assert.doesNotMatch(error.message, /test-secret/);
    return true;
  });
  assert.equal(rejected.calls.length, 1);

  const missingTask = mockedProvider('seedance-ark', [
    Response.json({ id: 'cgt-1' }),
    new Response('<html>404</html>', { status: 404 })
  ]);
  await assert.rejects(missingTask.result, /任务查询失败.*HTTP 404.*任务 ID/);
  assert.equal(missingTask.calls.length, 2);

  const other = mockedProvider('seedance-ark', [Response.json({
    error: { code: 'InvalidParameter', message: 'duration is invalid' }
  }, { status: 400 })]);
  await assert.rejects(other.result, /HTTP 400.*InvalidParameter.*duration is invalid/);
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
  assert.deepEqual(run.calls[0].body.settings, { aspect_ratio: '16:9', duration: 5, resolution: '720p' });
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

test('Doubao TTS 2.0 keeps speech direction outside the text sent over SSE', async () => {
  const prompt = '等等……我回来了！';
  const style = '带着惊喜，但不要太快';
  const sse = 'data: {"code":0,"data":"YXVkaW8="}\n\ndata: {"code":20000000}\n';
  const run = mockedProvider('doubao-tts-v3', [new Response(sse)], { prompt, options: { style } });
  await run.result;
  assert.equal(run.calls[0].body.req_params.text, prompt);
  assert.deepEqual(JSON.parse(run.calls[0].body.req_params.additions), { context_texts: [style] });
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

test('Doubao V3 uses the Ogg sample rate and extension and rejects truncated streams', async () => {
  const sse = 'data: ' + JSON.stringify({ code: 0, data: Buffer.from('ogg bytes').toString('base64') }) + '\n';
  const ogg = mockedProvider('doubao-tts-v3', [new Response(sse + 'data: {"code":20000000}\n')],
    { options: { format: 'ogg_opus' } });
  assert.equal((await ogg.result).extension, 'ogg');
  assert.equal(ogg.calls[0].body.req_params.audio_params.format, 'ogg_opus');
  assert.equal(ogg.calls[0].body.req_params.audio_params.sample_rate, 48000);
  const invalid = mockedProvider('doubao-tts-v3', [], { options: { format: 'ogg_opus', sampleRate: 24000 } });
  await assert.rejects(invalid.result, /Ogg Opus requires a sample rate of 48000 Hz/);
  assert.equal(invalid.calls.length, 0);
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

test('Bailian workspace audio routes Fun-Music and scene audio through one connection', async () => {
  const providerId = 'bailian-music';
  assert.deepEqual(MEDIA_PRESETS[providerId].catalogModels, ['fun-music-v1', 'fun-music-preview', 'qwen-audio-3.1-tts-next']);
  assert.equal(mediaModelOptions({ protocol: providerId }, 'fun-music-preview').optionSpec.gender, undefined);
  const baseUrl = 'https://workspace.cn-beijing.maas.aliyuncs.com/api/v1';
  const output = () => Response.json({ output: { audio: { url: 'https://storage.test/audio.wav' } } });
  const music = mockedProvider(providerId, [output(), audio('audio/wav')], {
    baseUrl, model: 'fun-music-preview', options: { format: 'wav', instrumental: true }
  });
  assert.equal((await music.result).extension, 'wav');
  assert.equal(music.calls[0].url, baseUrl + '/services/audio/music/generation');
  assert.deepEqual(music.calls[0].body, {
    model: 'fun-music-preview', input: { prompt: 'Test prompt', format: 'wav', is_instrumental: true }
  });
  assert.equal(music.calls[0].headers.Authorization, 'Bearer test-secret');
  assert.deepEqual(music.calls[1].headers, {});
  const scene = mockedProvider(providerId, [output(), audio('audio/wav')], {
    baseUrl, model: 'qwen-audio-3.1-tts-next', options: { channels: 1 }
  });
  assert.equal((await scene.result).extension, 'wav');
  assert.equal(scene.calls[0].url, baseUrl + '/services/audio/tts/SpeechSynthesizer');
  assert.deepEqual(scene.calls[0].body.input, {
    text_prompt: 'Test prompt', format: 'wav', sample_rate: 48000, channels: 1
  });
});

test('Doubao audio V3 uses the saved speech connection for the Seed-Audio model', async () => {
  const run = mockedProvider('doubao-tts-v3', [Response.json({ audio: 'YXVkaW8=' })], {
    model: 'seed-audio-1.0', options: { format: 'ogg_opus' }
  });
  assert.equal((await run.result).extension, 'ogg');
  assert.equal(run.calls[0].url, 'https://openspeech.bytedance.com/api/v3/tts/create');
  assert.equal(run.calls[0].headers['X-Api-Key'], 'test-secret');
  assert.deepEqual(run.calls[0].body, {
    model: 'seed-audio-1.0', text_prompt: 'Test prompt', audio_config: { format: 'ogg_opus' }
  });
});

test('Doubao music signs creation and polling and preserves the audio format for both models', async () => {
  for (const { model, action, options, extension, bytes } of [
    { model: 'doubao-music-song', action: 'GenSongForTime', options: { format: 'mp3' }, extension: 'mp3', bytes: 'audio' },
    { model: 'doubao-music-bgm', action: 'GenBGM', options: { duration: 45, prepaid: true }, extension: 'wav', bytes: 'RIFF0000WAVE' }
  ]) {
    const run = mockedProvider('doubao-music', [
      Response.json({ Code: 0, Result: { TaskID: 'music-1' } }),
      Response.json({ Code: 0, Result: { Status: 1 } }),
      Response.json({ Code: 0, Result: { Status: 2, SongDetail: { AudioUrl: 'https://storage.test/audio' } } }),
      new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } })
    ], { model, options, credentials: { accessKeyId: 'test-ak' }, streamOutput: true });
    const asset = await run.result;
    assert.equal(asset.extension, extension);
    assert.equal(await new Response(asset.stream).text(), bytes);
    assert.deepEqual(run.calls.slice(0, 3).map((call) => new URL(call.url).searchParams.get('Action')), [action, 'QuerySong', 'QuerySong']);
    assert.match(run.calls[0].headers.Authorization, /^HMAC-SHA256 Credential=test-ak\/\d{8}\/cn-beijing\/imagination\/request,/);
    assert.match(run.calls[0].headers['X-Content-Sha256'], /^[0-9a-f]{64}$/);
    assert.notEqual(run.calls[0].headers.Authorization, run.calls[1].headers.Authorization);
    assert.deepEqual(run.calls[0].body, model === 'doubao-music-song'
      ? { Prompt: 'Test prompt', ModelVersion: 'v5.0', VodFormat: 'mp3' }
      : { Text: 'Test prompt', Version: 'v5.0', Duration: 45 });
    assert.deepEqual(run.calls[3].headers, {});
  }
});

test('TokenHub Mureka chooses the documented endpoint for each music mode', async () => {
  for (const [options, action] of [[{}, 'easy-generation'], [{ lyrics: 'Sample lyrics' }, 'generation'],
    [{ instrumental: true }, 'instrumental-generation']]) {
    const run = mockedProvider('tencent-mureka', [
      Response.json({ status: 'succeeded', choices: [{ url: 'https://storage.test/music.mp3' }] }), audio()
    ], { options });
    assert.equal((await run.result).extension, 'mp3');
    assert.equal(run.calls[0].url, 'https://tokenhub.tencentmaas.com/v1/wand/mureka-music/' + action);
    assert.deepEqual(run.calls[0].body, {
      model: 'mureka-music-v9', prompt: 'Test prompt', n: 1, ...(options.lyrics && { lyrics: options.lyrics })
    });
  }
});

test('Tencent VOD uses TC3 for music and sound effects and rejects failed tasks', async () => {
  const task = () => Response.json({ Response: { TaskId: 'vod-1' } });
  const done = (details) => Response.json({ Response: { AigcAudioTask: { Status: 'FINISH', ...details } } });
  const credentials = { secretId: 'test-id', subAppId: '123' };
  const run = mockedProvider('tencent-vod-music', [
    task(), done({ ErrCode: 0, Output: { AudioInfos: [{ FileUrl: 'https://storage.test/music.mp3' }] } }), audio()
  ], { credentials, options: { lyrics: 'Sample lyrics' } });
  assert.equal((await run.result).extension, 'mp3');
  assert.equal(run.calls[0].url, 'https://vod.tencentcloudapi.com/');
  assert.deepEqual(run.calls[0].body, {
    ModelName: 'MiniMaxMusic', SceneType: 'music', Prompt: 'Test prompt', SubAppId: 123,
    OutputConfig: { StorageMode: 'Temporary', OutputAudioFormat: 'mp3' },
    AdditionalParameters: '{"lyrics":"Sample lyrics"}'
  });
  assert.equal(run.calls[0].headers['X-TC-Action'], 'CreateAigcAudioTask');
  assert.equal(run.calls[1].headers['X-TC-Action'], 'DescribeTaskDetail');
  assert.match(run.calls[1].headers.Authorization, /\/vod\/tc3_request/);
  const failed = mockedProvider('tencent-vod-music', [
    task(), done({ ErrCode: 70000, ErrCodeExt: 'ModelGenerateFailed' })
  ], { model: 'Kling', credentials });
  await assert.rejects(failed.result, /ModelGenerateFailed/);
  assert.equal(failed.calls[0].body.SceneType, 'sfx');
});

test('Kling sound effects polls its audio endpoint and downloads the selected format', async () => {
  const reply = (data) => Response.json({ code: 0, data });
  const run = mockedProvider('kling-audio', [
    reply({ task_id: 'sfx-1' }), reply({ task_status: 'processing' }),
    reply({ task_status: 'succeed', task_result: { audios: [{ url_wav: 'https://storage.test/sfx.wav' }] } }), audio('audio/wav')
  ], { options: { format: 'wav', duration: 3.5 } });
  assert.equal((await run.result).extension, 'wav');
  assert.equal(run.calls[0].url, 'https://api-singapore.klingai.com/v1/audio/text-to-audio');
  assert.deepEqual(run.calls[0].body, { prompt: 'Test prompt', duration: 3.5 });
  assert.equal(run.calls[1].url, run.calls[0].url + '/sfx-1');
});

test('Bailian and TokenHub model discovery keeps only models that use the active protocol', async () => {
  const signal = AbortSignal.timeout(1000);
  const pages = [
    { total: 4, models: [{ model: 'qwen4-max' }, { model: 'fun-music-v1', name: 'Fun Music' }] },
    { total: 4, models: [{ model: 'qwen-audio-3.1-tts-next' }, { model: 'qwen3-asr' }] }
  ];
  const bailian = await listMediaModels({
    protocol: 'bailian-music', baseUrl: 'https://workspace.cn-beijing.maas.aliyuncs.com/api/v1', signal, apiKey: 'test-secret',
    fetch: async (url) => {
      const query = new URL(url).searchParams;
      assert.equal(query.get('page_size'), '100');
      return Response.json({ success: true, output: pages[Number(query.get('page_no')) - 1] });
    }
  });
  assert.deepEqual(bailian.models, ['fun-music-v1', 'qwen-audio-3.1-tts-next']);
  assert.equal(bailian.names['fun-music-v1'], 'Fun Music');
  const provider = MEDIA_PRESETS['tencent-mureka'];
  const tencent = await listMediaModels({
    protocol: provider.id, baseUrl: provider.baseUrl, signal, apiKey: 'test-secret',
    fetch: async (url) => {
      assert.equal(url, 'https://tokenhub.tencentmaas.com/v1/models');
      return Response.json({ data: [{ id: 'mureka-music-v9' }, { id: 'deepseek-v4' }, { id: 'minimax-music-3.0' }] });
    }
  });
  assert.deepEqual(tencent.models, ['mureka-music-v9']);
});

test('model discovery uses output metadata and names to filter a mixed custom catalog', async () => {
  const catalog = await listMediaModels({
    protocol: 'custom-audio', baseUrl: 'https://gateway.test/v1', modelsPath: '/models', signal: AbortSignal.timeout(1000),
    fetch: async () => Response.json({ data: [
      { id: 'generic', output_modalities: ['audio'] }, { id: 'example-tts' }, { id: 'speech-recognition' },
      { id: 'sora-2' }, { id: 'text-only', output_modalities: ['text'] }
    ] })
  });
  assert.deepEqual(catalog.models, ['generic', 'example-tts']);
  assert.deepEqual(catalog.allModels, ['generic', 'example-tts', 'speech-recognition', 'sora-2', 'text-only']);
  assert.equal(catalog.filteredCount, 3);
});

test('ElevenLabs lists live speech models with its API key and leaves voice conversion out', async () => {
  const catalog = await listMediaModels({
    protocol: 'elevenlabs', baseUrl: MEDIA_PRESETS.elevenlabs.baseUrl, apiKey: 'test-secret',
    signal: AbortSignal.timeout(1000),
    fetch: async (url, init) => {
      assert.equal(url, 'https://api.elevenlabs.io/v1/models');
      assert.equal(new Headers(init.headers).get('xi-api-key'), 'test-secret');
      return Response.json([
        { model_id: 'eleven_new_tts', name: 'New speech', can_do_text_to_speech: true },
        { model_id: 'eleven_sts_v2', can_do_text_to_speech: false, can_do_voice_conversion: true }
      ]);
    }
  });
  assert.deepEqual(catalog.models, ['eleven_new_tts']);
  assert.deepEqual(catalog.allModels, catalog.models);
  assert.equal(catalog.names.eleven_new_tts, 'New speech');
});

test('ElevenLabs model discovery stops locally without a key and normalizes official API roots', async () => {
  const connection = { protocol: 'elevenlabs', baseUrl: 'https://api.elevenlabs.io', signal: AbortSignal.timeout(1000) };
  await assert.rejects(listMediaModels({ ...connection, fetch: () => { assert.fail('Missing key must stop before fetch'); } }),
    (error) => error.localized?.code === 'media.elevenLabsKeyRequired');
  const catalog = await listMediaModels({
    ...connection, baseUrl: 'https://api.eu.residency.elevenlabs.io/', apiKey: 'test-key',
    fetch: async (url, init) => {
      assert.equal(url, 'https://api.eu.residency.elevenlabs.io/v1/models');
      assert.equal(new Headers(init.headers).get('xi-api-key'), 'test-key');
      return Response.json([{ model_id: 'new-tts', can_do_text_to_speech: true }]);
    }
  });
  assert.deepEqual(catalog.models, ['new-tts']);

  await assert.rejects(listMediaModels({
    ...connection, apiKey: 'test-key',
    fetch: async () => Response.json({ detail: { code: 'workspace_not_found', message: 'private workspace name' } }, { status: 404 })
  }), (error) => error.status === 404 && error.localized?.code === 'media.elevenLabsWorkspace'
    && !error.message.includes('private workspace name'));
  await assert.rejects(listMediaModels({
    ...connection, apiKey: 'test-key',
    fetch: async () => Response.json({ detail: { code: 'unauthorized' } }, { status: 401 })
  }), (error) => error.status === 401 && error.localized?.code === 'media.elevenLabsKeyRejected');
});
