import test from 'node:test';
import assert from 'node:assert/strict';
import { generateMedia, MEDIA_PRESETS } from '../lib/media-providers.js';

function mockedProvider(providerId, responses, args = {}) {
  const calls = [];
  const result = generateMedia({
    providerId, model: MEDIA_PRESETS[providerId].models[0], prompt: 'Test prompt', apiKey: 'test-secret',
    pollIntervalMs: 0,
    fetch: async (url, init) => {
      const response = responses[calls.length];
      assert.ok(response, 'unexpected provider request');
      calls.push({ url, ...init, body: init.body && JSON.parse(init.body) });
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

test('ComfyUI audio and video submit the saved workflow and download the requested media type', async () => {
  const workflow = JSON.stringify({
    1: { class_type: 'Text', inputs: { text: '{{prompt}}', checkpoint: '{{model}}' } }
  });
  for (const [kind, extension, content] of [['audio', 'mp3', audio], ['video', 'mp4', video]]) {
    const filename = 'generated.' + extension;
    const run = mockedProvider('comfyui-' + kind, [
      Response.json({ prompt_id: 'local-job' }),
      Response.json({}),
      Response.json({ 'local-job': { status: { status_str: 'success' }, outputs: {
        1: { images: [{ filename: 'preview.png', type: 'temp' }] },
        2: { [kind]: [{ filename, subfolder: 'saved items', type: 'output' }] }
      } } }),
      content()
    ], { model: 'local-model', prompt: 'A "quoted" prompt\n{{model}}', workflow });
    assert.equal((await run.result).extension, extension);
    assert.deepEqual(run.calls[0].body.prompt[1].inputs, { text: 'A "quoted" prompt\n{{model}}', checkpoint: 'local-model' });
    assert.deepEqual(run.calls.map((call) => call.url), [
      'http://127.0.0.1:8188/prompt', 'http://127.0.0.1:8188/history/local-job', 'http://127.0.0.1:8188/history/local-job',
      'http://127.0.0.1:8188/view?filename=' + filename + '&subfolder=saved+items&type=output'
    ]);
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

  const instrumental = mockedProvider('minimax-music', [miniMaxAudio()]);
  await instrumental.result;
  assert.equal(instrumental.calls[0].body.is_instrumental, true);
  assert.equal(instrumental.calls[0].body.lyrics_optimizer, false);

  const singing = mockedProvider('minimax-music', [miniMaxAudio()], { options: { instrumental: false } });
  await singing.result;
  assert.equal(singing.calls[0].body.is_instrumental, false);
  assert.equal(singing.calls[0].body.lyrics_optimizer, true);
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
  await assert.rejects(mockedProvider('elevenlabs', [failure]).result, { message: 'Media provider failed (HTTP 401)' });
});
