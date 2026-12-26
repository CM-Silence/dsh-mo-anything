import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { saveMedia } from '../lib/media-plugin.js';
import { generateMedia, MEDIA_PRESETS, normalizeMediaOutput } from '../lib/media-providers.js';
import { mediaModelOptions } from '../lib/media-config.js';
import { readMediaEvents } from '../lib/media-json-transport.js';
import { callImageApi } from '../lib/index.js';
import { resolveAdapter } from '../lib/adapters.js';
import { outputPresetManifest, resolveConfiguredOutput } from '../lib/provider-operations.js';
import { readOutput, taskPlanOf, taskResultImageOf, taskStateOf } from '../lib/output-profiles.js';

const videoUrl = 'https://cdn.test/result.mp4';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';
const imageUrl = 'https://cdn.test/image?token=t';
const audioUrl = 'https://cdn.test/result.mp3';
const audio = () => new Response('ID3audio', { headers: { 'content-type': 'audio/mpeg' } });
const video = () => new Response('video', { headers: { 'content-type': 'video/mp4' } });
const media = (kind, output, responses, extra = {}) => {
  const calls = [], jobs = [];
  const request = { body: '{"input":"{{prompt}}"}', path: '/v1/videos', ...output };
  const result = generateMedia({
    providerId: 'custom-' + kind, model: 'example', apiKey: 'private-key', baseUrl: 'https://gateway.test/proxy',
    request, prompt: 'test', pollIntervalMs: 0, onJob: job => jobs.push(job), ...extra,
    fetch: async (url, init) => {
      calls.push({ url, ...init });
      const data = responses.shift();
      if (data === undefined) throw new Error('Unexpected request');
      return data instanceof Response ? data : Response.json(data);
    }
  });
  return { result, calls, jobs };
};

test('all audio and video output lists offer auto-detection once and reject the removed format', () => {
  for (const preset of Object.values(MEDIA_PRESETS)) {
    for (const { returnFormats } of [preset, ...Object.values(preset.audioTypes || {})]) {
      assert.equal(returnFormats.filter(value => value === 'detect').length, 1, preset.id);
      assert.equal(returnFormats.includes('relay'), false, preset.id);
      assert.throws(() => normalizeMediaOutput({ responseType: 'relay' }, preset.kind, returnFormats), /supported/);
    }
  }
});

test('automatic output formats reuse one real response and the saved format can decode the next response', async () => {
  const b64 = 'SUQzYXVkaW8=';
  for (const [kind, reply, expected, responsePath] of [
    ['audio', audio, 'binary'],
    ['audio', () => new Response(Buffer.from('ID3audio')), 'binary'],
    ['audio', () => new Response(Buffer.from([1, 0, 2, 0]), { headers: { 'content-type': 'audio/pcm' } }), 'pcm16'],
    ['audio', () => ({ data: { audio: '494433617564696f' } }), 'hex', 'data.audio'],
    ['audio', () => ({ choices: [{ message: { audio: { data: b64 } } }] }), 'chat-audio'],
    ['audio', () => ({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16', data: 'AAABAA==' } }] } }] }), 'gemini-audio'],
    ['audio', () => ({ data: [{ b64_json: b64 }] }), 'base64', 'data.0.b64_json'],
    ['audio', () => ({ run: { output: { data: b64 } } }), 'base64', 'run.output.data'],
    ['audio', () => ({ audio: { url: 'data:audio/mpeg;base64,' + b64 } }), 'base64', 'audio.url'],
    ['audio', () => ({ audio: [{ data: b64 }] }), 'base64', 'audio.0.data'],
    ['audio', () => ({ data: { output: { tracks: [{ audioUrl }] } } }), 'url', 'data.output.tracks.0.audioUrl'],
    ['audio', () => ({ clips: [{ audioUrl }] }), 'url', 'clips.0.audioUrl'],
    ['audio', () => ({ choices: [{ message: { content: audioUrl } }] }), 'chat-link'],
    ['audio', () => ({ extra: { blobs: [{ finished: b64 }] }, source_audio: b64 }), 'base64', 'extra.blobs.0.finished'],
    ['audio', () => ({ packet: { encodedTrack: '494433617564696f' } }), 'hex', 'packet.encodedTrack'],
    ['audio', () => ({ code: 3000, data: b64 }), 'doubao-tts'],
    ['audio', () => ({ code: 20000000, audio: b64 }), 'doubao-scene-audio'],
    ['audio', () => ({ base_resp: { status_code: 0 }, data: { audio: '494433617564696f' } }), 'minimax-speech'],
    ['audio', () => [{ code: 0, data: { audio: 'SUQz', status: 1 } }, { code: 0, data: { status: 2 } }], 'iflytek-tts'],
    ['audio', () => ({ payload: { audio: { audio: Buffer.from(audioUrl).toString('base64') } } }), 'iflytek-long-tts'],
    ['audio', () => ({ result: JSON.stringify([{ status: 1, file: audioUrl }]) }), 'ace-step-music'],
    ['audio', () => ({ outputs: { '5': { audio: [{ type: 'output', filename: 'track.mp3' }] } } }), 'comfyui-audio'],
    ['audio', () => ({ Response: { Audio: b64 } }), 'tencent-tts'],
    ['audio', () => new Response('data: {"choices":[{"delta":{"audio":{"data":"SUQz"}}}]}\n\ndata: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } }), 'chat-audio'],
    ['video', video, 'binary'],
    ['video', () => new Response(Buffer.from('....ftypisom....')), 'binary'],
    ['video', () => ({ content: { video_url: videoUrl } }), 'seedance-ark'],
    ['video', () => ({ data: [{ outputs: [{ type: 'image', url: imageUrl }, { type: 'video', url: videoUrl }] }] }), 'kling'],
    ['video', () => ({ outputs: { '7': { gifs: [{ type: 'output', filename: 'movie.mp4' }] } } }), 'comfyui-video'],
    ['video', () => ({ data: [{ url: videoUrl }] }), 'url', 'data.0.url'],
    ['video', () => ({ data: { resultJson: JSON.stringify({ resultUrls: ['/delivery/movie.mp4'] }) } }), 'url', 'data.resultJson.resultUrls.0'],
    ['video', () => ({ envelope: { clips: [{ asset: videoUrl + '?sig=temporary' }] }, referenceVideo: videoUrl }), 'url', 'envelope.clips.0.asset']
  ]) {
    const download = kind === 'audio' ? audio : video;
    const first = media(kind, { responseType: 'detect', path: '/render' }, [reply(), download()]);
    const file = await first.result;
    assert.deepEqual(file.detectedOutput, { responseType: expected, ...(responsePath && { responsePath }) }, expected);
    assert.equal(first.calls.filter(c => c.method === 'POST').length, 1);
    assert.deepEqual(JSON.parse(first.calls[0].body), { input: 'test' });
    const second = media(kind, { ...file.detectedOutput, path: '/render' }, [reply(), download()]);
    const next = await second.result;
    assert.equal(next.detectedOutput, undefined);
    assert.deepEqual(next.bytes, file.bytes);
    assert.equal(next.extension, file.extension);
    assert.deepEqual(second.calls.map(c => c.method), first.calls.map(c => c.method));
  }
});

test('text, chat, mislabeled files and headerless event streams can be saved and replayed', async () => {
  const stream = (...content) => new Response(content.map(item => 'data: ' + JSON.stringify({
    choices: [{ delta: { content: item } }]
  }) + '\n\n').join('') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  for (const [kind, make, output, target, providerId] of [
    ['audio', () => new Response('data:audio/mpeg;base64,SUQz'), { responseType: 'text-base64' }],
    ['audio', () => new Response('SUQz'), { responseType: 'text-base64' }],
    ['audio', () => new Response('SUQz\r\nYXVkaW8='), { responseType: 'text-base64' }],
    ['audio', () => Response.json('SUQz'), { responseType: 'text-base64' }],
    ['audio', () => new Response(audioUrl), { responseType: 'text-url' }, audioUrl],
    ['audio', () => new Response(audioUrl), { responseType: 'text-url' }, audioUrl, 'openai-compatible-speech'],
    ['video', () => Response.json(videoUrl), { responseType: 'text-url' }, videoUrl],
    ['video', () => new Response('/clip.mp4'), { responseType: 'text-url' }, 'https://gateway.test/clip.mp4'],
    ['video', () => ({ metadata: { url: videoUrl } }), { responseType: 'url', responsePath: 'metadata.url' }, videoUrl],
    ['video', () => ({ choices: [{ message: { content: '[watch](' + videoUrl + ')' } }] }), { responseType: 'chat-link' }, videoUrl],
    ['video', () => ({ choices: [{ message: { content: [{ type: 'video_url', video_url: { url: videoUrl } }] } }] }),
      { responseType: 'chat-link' }, videoUrl],
    ['video', () => stream('Here is [the clip](https://cdn.', 'test/result.mp4)'), { responseType: 'chat-link' }, videoUrl],
    ['video', () => stream([{ type: 'video_url', video_url: { url: videoUrl } }]), { responseType: 'chat-link' }, videoUrl],
    ['audio', () => new Response('ID3file'), { responseType: 'binary' }],
    ['audio', () => new Response('data: {"data":{"status":2,"audio":"494433"}}\n\ndata: [DONE]\n\n'),
      { responseType: 'hex', responsePath: 'data.audio' }],
    ['audio', () => new Response(Uint8Array.of(0, 1, 0, 2), { headers: { 'content-type': 'audio/L16;rate=16000' } }),
      { responseType: 'pcm16', byteOrder: 'be', sampleRate: 16000 }]
  ]) {
    const run = spec => media(kind, { ...spec, path: '/create' }, [make(), kind === 'audio' ? audio() : video()],
      providerId && { providerId, output: spec });
    const first = run({ responseType: 'detect' });
    const file = await first.result;
    assert.deepEqual(file.detectedOutput, output);
    const next = run(JSON.parse(JSON.stringify(file.detectedOutput)));
    const replay = await next.result;
    assert.equal(replay.detectedOutput, undefined);
    assert.deepEqual(replay.bytes, file.bytes);
    assert.equal(replay.extension, file.extension);
    if (output.byteOrder === 'be') {
      assert.equal(file.bytes.readUInt32LE(24), 16000);
      assert.deepEqual([...file.bytes.subarray(44)], [1, 0, 2, 0]);
    }
    for (const { calls } of [first, next]) {
      assert.deepEqual(calls.map(c => c.method), target ? ['POST', 'GET'] : ['POST']);
      if (target) assert.equal(calls[1].url, target);
    }
  }
});

test('custom list output remembers the success condition and follows the finished clip when order changes', async () => {
  const model = { responseType: 'detect', path: '/render' };
  const pending = { state: 'streaming', audio_url: 'https://cdn.test/preview.mp3' };
  const finished = { state: 'complete', audio_url: audioUrl + '?signed=first' };
  const first = media('audio', model, [{ data: { clips: [pending, finished] } }, audio()]);
  const spec = (await first.result).detectedOutput;
  assert.deepEqual(spec, { responseType: 'filtered-json', listPath: 'data.clips', statusPath: 'state',
    successStatus: 'complete,completed,success,succeeded,done', resultType: 'url', responsePath: 'audio_url' });
  assert.equal(first.calls[1].url, finished.audio_url);
  const changed = { state: 'SUCCESS', audio_url: audioUrl + '?signed=next' };
  const second = media('audio', spec, [{ data: { clips: [changed, pending] } }, audio()]);
  assert.equal((await second.result).extension, 'mp3');
  assert.equal(second.calls[1].url, changed.audio_url);
  const preview = media('audio', spec, [{ data: { clips: [pending, { ...finished, state: 'failed' }] } }]);
  await assert.rejects(preview.result, /No completed/);
  assert.equal(preview.calls.length, 1);
  const videoClips = [
    { status: 'running', videoUrl: 'https://cdn.test/preview.mp4' },
    { status: 'done', videoUrl, audioUrl }
  ];
  const firstVideo = media('video', model, [{ clips: videoClips }, video()]);
  const rule = (await firstVideo.result).detectedOutput;
  assert.deepEqual(rule, { responseType: 'filtered-json', listPath: 'clips', statusPath: 'status',
    successStatus: spec.successStatus, resultType: 'url', responsePath: 'videoUrl' });
  const nextVideo = media('video', rule, [{ clips: videoClips.slice().reverse() }, video()]);
  await nextVideo.result;
  for (const { calls } of [firstVideo, nextVideo]) assert.equal(calls[1].url, videoUrl);
  for (const [type, body] of [['base64', 'SUQz'], ['hex', '494433']]) {
    const result = await media('audio', { ...spec, resultType: type, successStatus: '2', responsePath: 'file.data' }, [
      { data: { clips: [{ state: 2, file: { data: body } }] } }
    ]).result;
    assert.equal(result.bytes.toString(), 'ID3');
  }
  for (const invalid of [{ listPath: 'x()' }, { statusPath: '' }, { successStatus: '*' },
    { resultType: 'content' }, { responsePath: 'media[bad]' }]) {
    assert.throws(() => normalizeMediaOutput({ ...spec, ...invalid }, 'audio'));
  }
  assert.throws(() => normalizeMediaOutput({ responseType: 'pcm16', byteOrder: 'bad' }, 'audio'), /byte order/);
});

test('saved link and binary presets reject wrong media, error pages and echoed input fields', async () => {
  for (const [responseType, response] of [
    ['text-url', new Response('not a link')], ['text-url', new Response(videoUrl)],
    ['chat-link', { input: { audio_url: audioUrl } }], ['chat-link', { choices: [{ message: { content: videoUrl } }] }],
    ['chat-link', { error: 'rejected', choices: [{ message: { content: audioUrl } }] }],
    ['chat-link', { choices: [{ message: { role: 'user', content: audioUrl } }] }],
    ['text-base64', new Response(Buffer.from('{"error":"rejected"}').toString('base64'))],
    ['binary', new Response('{"error":"invalid"}')], ['binary', new Response('<html>not audio</html>')],
    ['binary', new Response('plain text')], ['text-base64', new Response('not encoded!')]
  ]) {
    const run = media('audio', { responseType, format: 'mp3' }, [response]);
    await assert.rejects(run.result);
    assert.deepEqual(run.calls.map(c => c.method), ['POST']);
  }
});

test('an immediate video with a request ID uses its file directly without guessing a poll route', async () => {
  const output = { responseType: 'url', responsePath: 'video_url' };
  for (const spec of [{ responseType: 'detect' }, output]) {
    const run = media('video', spec, [{ id: 'receipt-id', video_url: videoUrl }, video()]);
    const file = await run.result;
    if (spec.responseType === 'detect') assert.deepEqual(file.detectedOutput, output);
    assert.equal(file.extension, 'mp4');
    assert.deepEqual(run.calls.map(item => item.method), ['POST', 'GET']);
    assert.equal(run.calls[1].url, videoUrl);
  }
});

test('detection follows the actual task to completion, including custom fields, without storing signed poll URLs', async () => {
  for (const [kind, path, submit, result, output] of [
    ['video', '/v1/videos', { id: 'job', status: 'queued' }, { status: 'completed', video_url: videoUrl }, { responseType: 'task-videos' }],
    ['video', '/v1/videos', { id: 'job', status: 'queued' }, { status: 'completed', finish: { artifact: videoUrl } },
      { responseType: 'task-json', resultType: 'url', pollPath: '/v1/videos/{taskId}', responsePath: 'finish.artifact' }],
    ['audio', '/create', { status_url: '/task/a?token=secret' }, { status: 'done', final: { raw: 'SUQz' } },
      { responseType: 'task-json', resultType: 'base64', responsePath: 'final.raw' }],
    ['audio', '/suno/submit/music', { data: 'job' }, { status: 'SUCCESS', audio_url: audioUrl }, { responseType: 'task-suno' }],
    ['video', '/api/v1/jobs/createTask', { data: { taskId: 'job' } },
      { data: { state: 'success', resultJson: JSON.stringify({ resultUrls: [videoUrl] }) } }, { responseType: 'task-kie' }]
  ]) {
    for (const spec of [{ responseType: 'detect' }, output]) {
      const run = media(kind, { ...spec, path }, [submit, { status: 'pending' }, result, kind === 'audio' ? audio() : video()]);
      const file = await run.result;
      if (spec.responseType === 'detect') assert.deepEqual(file.detectedOutput, output);
      assert.equal(file.extension, kind === 'audio' ? 'mp3' : 'mp4');
      assert.equal(run.calls.filter(item => item.method === 'POST').length, 1);
    }
  }
});

test('automatic media detection declines failed, ambiguous and echoed responses without resubmitting', async () => {
  const broken = media('audio', { responseType: 'detect', path: '/make' }, [
    { audio_url: audioUrl }, new Response('{"error":"not ready"}', { headers: { 'content-type': 'audio/mpeg' } })
  ]);
  await assert.rejects(broken.result, /instead of a file/);
  assert.deepEqual(broken.calls.map(c => c.method), ['POST', 'GET']);
  for (const response of [
    { input: { audio_url: audioUrl }, cover: audioUrl, prompt: audioUrl, referenceAudio: audioUrl },
    { status: 'failed', data: [{ url: audioUrl }] }, { code: '429', data: { audio: '494433' } },
    { alternate: { a: audioUrl, b: audioUrl } }, { packet: { b64: 'bad payload!' } },
    { packet: { status: 'in_progress', asset: audioUrl } }, { packet: { type: 'function_call', value: audioUrl } },
    { status: 'pending', id: 'job1', url: audioUrl }, { status_url: 'https://other.test/status' },
    new Response('{"error":"private-content"}', { headers: { 'content-type': 'audio/mpeg' } }),
    new Response('invalid', { status: 503 })
  ]) {
    const run = media('audio', { responseType: 'detect', path: '/make' }, [response]);
    await assert.rejects(run.result);
    assert.deepEqual(run.calls.map(c => c.method), ['POST']);
  }
});

test('early stream failures clean temporary output even when recovery is disabled', async t => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'mo-part-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const signal = AbortSignal.timeout(10000);
  await Promise.all(Array.from({ length: 12 }, async () => {
    const stream = new ReadableStream({
      start(controller) { controller.enqueue(Buffer.from('partial')); },
      pull(controller) { controller.error(Object.assign(new Error('interrupted'), { code: 'media_network' })); }
    });
    await assert.rejects(saveMedia(folder, { stream, extension: 'mp4' }, 'video', signal, false), /interrupted/);
  }));
  assert.deepEqual(await readdir(folder), []);
});

test('OpenAI-style video relays accept distinct completion envelopes without resubmitting', async () => {
  for (const done of [
    { status: 'completed', video_url: videoUrl },
    { status: 'completed', metadata: { url: videoUrl } },
    { data: { status: 'SUCCESS', result_url: videoUrl } },
    { status: 'completed', data: [{ video_url: videoUrl }] },
    { task_status: 'succeed', data: { task_result: { videos: [{ url: videoUrl }] } } },
    { status: 'success', output: { video_url: videoUrl } },
    { status: 'completed', unsigned_urls: [videoUrl] },
    { status: 'completed', outputs: [{ content_url: videoUrl }] },
    { status: 'completed', fastrouter_assets: { urls: [videoUrl] } },
    { status: 'completed', data: { outputs: [videoUrl] } },
    { status: 'success', data: { response: { resultUrls: [videoUrl] } } },
    { data: { data: { data: { task_status: 'succeed', task_result: { videos: [{ url: videoUrl }] } } } } },
    { status: 'completed', content: { video_url: videoUrl } }
  ]) {
    const { result, calls, jobs } = media('video', { responseType: 'task-videos' }, [
      { data: { task_id: 'task-1' } }, { status: 'processing', url: 'https://cdn.test/preview.mp4' }, done, video()
    ]);
    assert.equal((await result).extension, 'mp4');
    assert.deepEqual(calls.map(x => x.method), ['POST', 'GET', 'GET', 'GET']);
    assert.equal(calls[1].url, 'https://gateway.test/proxy/v1/videos/task-1');
    assert.equal(calls[3].url, videoUrl);
    assert.deepEqual(calls[3].headers, {});
    assert.deepEqual(jobs.map(x => x.phase), ['poll', 'download']);
  }
});

test('task content endpoint keeps the proxy prefix and strips credentials at a CDN redirect', async () => {
  const { calls, result, jobs } = media('video', { responseType: 'task-videos' }, [
    { id: 'v_1', status: 'queued' }, new Response(null, { status: 503 }), { status: 'completed' },
    new Response(null, { status: 302, headers: { location: videoUrl } }), video()
  ]);
  assert.equal((await result).extension, 'mp4');
  assert.equal(calls[3].url, 'https://gateway.test/proxy/v1/videos/v_1/content');
  assert.equal(calls[3].headers.Authorization, 'Bearer private-key');
  assert.deepEqual(calls[4].headers, {});
  assert.equal(calls.filter(c => c.method === 'POST').length, 1);
  assert.ok(jobs.some(x => x.attempt === 1));
});

test('video jobs retain their actual status route and content fallback through default or overridden outputs', async () => {
  for (const responseType of ['detect', 'task-videos']) {
    const run = media('video', { responseType, path: '/v1/modelgo/videos' }, [
      { task_id: 'gw.x', polling_url: '/v1/videos/gw.x' }, { status: 'completed' }, video()
    ]);
    assert.equal((await run.result).extension, 'mp4');
    assert.deepEqual(run.calls.map(call => new URL(call.url).pathname),
      ['/proxy/v1/modelgo/videos', '/v1/videos/gw.x', '/v1/videos/gw.x/content']);
  }
  for (const output of [undefined, { responseType: 'detect' }]) {
    for (const [fields, expected] of [[{}, 'videos/job.a/content'], [{ video_url: 'files/job.mp4' }, 'files/job.mp4'],
      [{ result: { videoUrl } }, videoUrl]]) {
      const run = media('video', {}, [
        { task_id: 'job.a' }, { status: 'completed', ...fields }, video()
      ], { providerId: 'openai-videos', model: 'v', output });
      assert.equal((await run.result).extension, 'mp4');
      assert.equal(run.calls[2].url, new URL(expected, 'https://gateway.test/proxy/').href);
      assert.equal(run.calls.filter(call => call.method === 'POST').length, 1);
    }
  }
});

test('Suno and Kie use their own result paths, including stringified JSON', async () => {
  const song = media('audio', { path: '/suno/submit/music', responseType: 'task-suno' }, [
    { data: 'track-12' }, { data: { status: 'SUCCESS', data: [{ video_url: videoUrl, audio_url: audioUrl }, { audio_url: 'unused' }] } },
    audio()
  ]);
  assert.equal((await song.result).extension, 'mp3');
  assert.equal(song.calls[1].url, 'https://gateway.test/proxy/suno/fetch/track-12');
  assert.equal(song.calls[2].url, audioUrl);
  const movie = media('video', { path: '/api/v1/jobs/createTask', responseType: 'task-kie' }, [
    { code: 200, data: { taskId: 'm1' } },
    { code: 200, data: { state: 'success', resultJson: JSON.stringify({ resultUrls: [videoUrl] }) } }, video()
  ]);
  assert.equal((await movie.result).extension, 'mp4');
  assert.equal(movie.calls[1].url, 'https://gateway.test/proxy/api/v1/jobs/recordInfo?taskId=m1');
  assert.equal(movie.calls[2].url, videoUrl);
});

test('a learned custom video result follows the new job URL instead of persisting the first URL or guessing a template', async () => {
  let output = { responseType: 'detect' };
  for (const id of ['first', 'second']) {
    const url = '/progress/' + id + '?sign=for-' + id;
    const run = media('video', output, [
      { id, status_url: url }, { state: 'completed', finished: { artifact: videoUrl } }, video()
    ]);
    const file = await run.result;
    assert.equal(file.extension, 'mp4');
    assert.deepEqual(run.calls.map(item => item.url), [
      'https://gateway.test/proxy/v1/videos', 'https://gateway.test' + url, videoUrl
    ]);
    if (id === 'first') {
      output = file.detectedOutput;
      assert.deepEqual(output, { responseType: 'task-json', resultType: 'url', responsePath: 'finished.artifact' });
    } else assert.equal(file.detectedOutput, undefined);
  }
});

test('dynamic polling and JSON result steps handle fal, Replicate, Location and OpenRouter', async () => {
  for (const [initial, rest] of [
    [{ request_id: 'f1', status_url: '/status', response_url: '/result' },
      [{ status: 'IN_QUEUE' }, { status: 'COMPLETED' }, { video: { url: videoUrl } }]],
    [{ urls: { get: 'https://gateway.test/status' } }, [{ status: 'succeeded', output: [videoUrl] }]],
    [new Response(null, { status: 202, headers: { location: '/status' } }), [{ state: 'finished', result: { url: videoUrl } }]],
    [{ polling_url: '/status' }, [{ status: 'completed', unsigned_urls: [videoUrl] }]]
  ]) {
    const { result, calls } = media('video', { responseType: 'detect' }, [initial, ...rest, video()]);
    assert.equal((await result).extension, 'mp4');
    assert.equal(calls[1].url, 'https://gateway.test/status');
    assert.equal(calls.at(-1).url, videoUrl);
    assert.deepEqual(calls.at(-1).headers, {});
  }
});

test('no requests to foreign status or result endpoints, no preview downloads after failure', async () => {
  for (const [responses, error] of [
    [[{ polling_url: 'https://foreign.test/status' }], /origin/],
    [[{ polling_url: '/status' }, { status: 'completed', response_url: '//foreign.test/result' }], /origin/],
    [[{ polling_url: '/v1/videos/123' }, { status: 'completed', response_url: '/result' }, { status: 'failed' }], /error/],
    [[{ polling_url: '/v1/videos/123' }, { status: 'completed', response_url: '/result' },
      { status: 'queued', video_url: videoUrl }], /pending/],
    [[{ polling_url: '/status' }, { status: 'completed', error: 'bad', video_url: videoUrl }], /failed/],
    [[{ polling_url: '/status' }, { data: { state: 'fail', video_url: videoUrl } }], /failed/],
    [[{ polling_url: '/status' }, { status: 'cancelled', video_url: videoUrl }], /stopped/]
  ]) {
    const { result, calls } = media('video', { responseType: 'detect' }, responses);
    await assert.rejects(result, error);
    assert.ok(calls.every(c => new URL(c.url).origin === 'https://gateway.test'));
    assert.equal(calls.filter(c => c.method === 'POST').length, 1);
  }
  const malformed = media('video', { responseType: 'task-videos' }, [{ id: '../bad' }]);
  await assert.rejects(malformed.result, /task ID/);
  assert.equal(malformed.calls.length, 1);
});

test('custom output supports numeric state, bracket paths, alternatives and a separate result download', async () => {
  const output = { responseType: 'task-json', taskIdPath: 'job.ticket', pollPath: '/check?id={taskId}',
    statusPath: 'phase.value', successStatus: '2,3', failureStatus: '-1', pendingStatus: '0,1', resultType: 'base64',
    responsePath: 'invalid|media[0].items[].file', format: 'mp3' };
  const { result, calls } = media('audio', output, [
    { job: { ticket: 24 } }, { phase: { value: 1 } }, { phase: { value: 2 }, media: [{ items: [{}, { file: 'SUQz' }] }] }
  ]);
  assert.equal((await result).bytes.toString(), 'ID3');
  assert.equal(calls[1].url, 'https://gateway.test/proxy/check?id=24');
  const file = media('audio', { ...output, resultType: 'content', contentPath: '/out/{taskId}.mp3' }, [
    { job: { ticket: 24 } }, { phase: { value: 3 } }, audio()
  ]);
  assert.equal((await file.result).extension, 'mp3');
  assert.equal(file.calls[2].url, 'https://gateway.test/proxy/out/24.mp3');
  for (const invalid of [{ pollPath: '//evil/{taskId}' }, { taskIdPath: 'x()' }, { statusPath: 'state[' }, { resultType: 'content' }]) {
    assert.throws(() => normalizeMediaOutput({ ...output, ...invalid }, 'audio'));
  }
  assert.throws(() => normalizeMediaOutput(output, 'audio', MEDIA_PRESETS['openai-compatible-speech'].returnFormats));
  assert.throws(() => normalizeMediaOutput({ ...output, failureStatus: '2' }, 'audio'), /Duplicate/);
  const provider = { protocol: 'custom-audio', request: { ...output, body: '{}', path: '/create' },
    modelOptions: { a: { output: { responseType: 'task-json', pollPath: '/status/{taskId}' } } } };
  assert.deepEqual(mediaModelOptions(provider, 'a').request,
    { responseType: 'task-json', pollPath: '/status/{taskId}', body: '{}', path: '/create' });
});

test('opaque generation IDs stay one encoded query value, without accepting dot segments or injected query fields', async () => {
  const output = { responseType: 'task-json', path: '/v2/video/generations', pollPath: '/v2/video/generations?generation_id={taskId}' };
  const task = media('video', output, [{ id: 'job:google/veo-3.1' }, { status: 'completed', video: { url: videoUrl } }, video()]);
  assert.equal((await task.result).extension, 'mp4');
  assert.equal(task.calls[1].url, 'https://gateway.test/proxy/v2/video/generations?generation_id=job%3Agoogle%2Fveo-3.1');
  for (const id of ['../other', 'a/b/./c', '/url', 'a//b', 'a&b=c', 'a?other', 'a%2eb']) {
    const invalid = media('video', output, [{ id }]);
    await assert.rejects(invalid.result, /valid task ID/);
    assert.equal(invalid.calls.length, 1);
  }
});

test('automatic detection reads direct binary, data URLs, hex and chat links, never echoed source URLs', async () => {
  for (const response of [audio(), { data: [{ b64_json: 'SUQz' }] }, { data: { audio: '494433' } },
    new Response('data:audio/mpeg;base64,SUQz'), { run: { output: { data: 'SUQz' } } },
    { audioContent: 'SUQz' }, { audio: [{ data: 'SUQz', mimeType: 'audio/mpeg' }] },
    { audio: { url: 'data:audio/mpeg;base64,SUQz' } }]) {
    const { result } = media('audio', { responseType: 'detect' }, [response]);
    assert.equal((await result).extension, 'mp3');
  }
  const text = media('video', { responseType: 'detect' }, [
    { choices: [{ message: { content: '![cover](https://cdn.test/cover.jpg) [video](' + videoUrl + ')' } }] }, video()
  ]);
  const message = await text.result;
  assert.equal(message.extension, 'mp4');
  assert.deepEqual(message.detectedOutput, { responseType: 'chat-link' });
  assert.equal(text.calls[1].url, videoUrl);
  const echo = media('video', { responseType: 'detect' }, [{ input: { video_url: videoUrl }, preview_url: videoUrl }]);
  await assert.rejects(echo.result, /No reliable video output/);
  assert.equal(echo.calls.length, 1);
});

test('automatic detection selects audio-only links in mixed results and ignores input, errors, covers and task IDs', async () => {
  for (const payload of [
    { data: { result: { music: [{ audio_url: audioUrl }] } } },
    { result: { fileInfo: { mp3Url: audioUrl } } },
    { data: { output: { tracks: [{ audioUrl }] } } },
    { clips: [{ audioUrl }] },
    { clips: [{ audioUrl: 'https://cdn.test/demo.mp3', state: 'streaming' }, { audioUrl, state: 'complete' }] },
    { data: { clips: [{ audio_url: 'https://cdn.test/demo.mp3', status: 'failed' }, { audio_url: audioUrl, status: 'success' }] } },
    { choices: [{ message: { content: [{ type: 'text', text: '[speech](' + audioUrl + ')' }] } }] },
    { candidates: [{ content: { parts: [{ fileData: { fileUri: audioUrl, mimeType: 'audio/mp3' } }] } }] }
  ]) {
    const { result, calls } = media('audio', { responseType: 'detect' }, [payload, audio()]);
    assert.equal((await result).extension, 'mp3');
    assert.equal(calls[1].url, audioUrl);
  }
  for (const payload of [
    { input: { audio_url: audioUrl } }, { data: 'taskid12' }, { status: 'failed', audio_url: audioUrl },
    { url: 'https://cdn.test/cover.jpg' }, { status: 'pending', audio_url: audioUrl },
    { clips: [{ state: 'streaming', audioUrl }] }, { clips: [{ status: 0, audioUrl }] },
    { data: { clips: [{ state: 'rendering', audioUrl }] } }, { clips: [{ status: 'draft', audioUrl }] },
    { clips: [{ status: 'complete', success: false, audioUrl }] }, { url: videoUrl }
  ]) {
    const { result, calls } = media('audio', { responseType: 'detect', format: 'mp3' }, [payload]);
    await assert.rejects(result);
    assert.equal(calls.length, 1);
  }
});

test('hex TTS streams can send a final aggregate or only a final status', async () => {
  assert.equal((await media('audio', { responseType: 'hex' }, [{ data: { audio: '494433' } }]).result).extension, 'mp3');
  for (const last of [{}, { audio: '494433' }]) {
    const packet = data => 'data: ' + JSON.stringify({ data }) + '\n\n';
    const stream = new Response(packet({ status: 1, audio: '4944' }) + packet({ status: 1, audio: '33' }) +
      packet({ status: 2, ...last }) + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    const file = await media('audio', { responseType: 'detect' }, [stream]).result;
    assert.equal(file.bytes.toString(), 'ID3');
  }
});

test('relay images cover Chat, Responses, Gemini, nested result envelopes and relative links without scanning inputs', () => {
  const relay = resolveConfiguredOutput('relay-images');
  const chat = message => ({ choices: [{ message }] });
  for (const payload of [
    chat({ images: [{ image_url: { url: imageUrl } }] }),
    chat({ content: [{ type: 'image_url', image_url: { url: imageUrl } }] }),
    chat({ content: '![generated image](' + imageUrl + ')' }),
    { output_text: '![generated image](' + imageUrl + ')' },
    { output: [{ type: 'message', content: [{ type: 'output_text', text: '![result](' + imageUrl + ')' }] }] },
    { run: { output: { output: chat({ content: [{ image: imageUrl }] }) } } },
    { candidates: [{ content: { parts: [{ file_data: { file_uri: imageUrl } }, { thought: true, inlineData: { data: png } }] } }] },
    { assets: [{ url: imageUrl }] }, { data: { results: [imageUrl] } },
    { data: { resultJson: JSON.stringify({ resultUrls: [imageUrl] }) } }, { data: [{ url: imageUrl }] }
  ]) assert.deepEqual(readOutput(payload, relay), { url: imageUrl });
  for (const payload of [chat({ content: 'data:image/png;base64,' + png }),
    { data: [{ b64_json: png }] }, { output: [{ type: 'image_generation_call', result: png }] }]) {
    assert.equal(readOutput(payload, relay).bytes.toString('base64'), png);
  }
  assert.equal(readOutput(chat({ content: '![result](/assets/id)' }), relay, {
    baseUrl: 'https://gateway.test', responseUrl: 'https://gateway.test/v1/chat/completions'
  }).url, 'https://gateway.test/assets/id');
  for (const payload of [{ input: { image_url: imageUrl } }, { status: 'failed', image_url: imageUrl },
    { status: 'queued', url: imageUrl }, { output: [{ type: 'image_generation_call', status: 'in_progress', result: png }] },
    { choices: [{ finish_reason: 'content_filter', message: { content: imageUrl } }] },
    { candidates: [{ finishReason: 'SAFETY', content: { parts: [{ inlineData: { data: png } }] } }] },
    { output: [{ type: 'tool_call', result: png }] }]) {
    assert.throws(() => readOutput(payload, relay));
  }
  const custom = resolveConfiguredOutput({ kind: 'json', pick: [{ path: 'rows[1].urls[].image' }] });
  assert.equal(readOutput({ rows: [{}, { urls: [{ image: imageUrl }] }] }, custom).url, imageUrl);
  for (const url of [{ url: imageUrl }, 'file:///tmp/result.png', 'javascript:void(0)', '//fake.test/path']) {
    assert.throws(() => readOutput({ url }, relay, { baseUrl: 'https://gateway.test' }));
  }
  const numeric = { ...resolveConfiguredOutput('task-images'), statusPath: 'stage', success: ['2'], failure: ['-1'] };
  assert.equal(taskStateOf(numeric, { stage: 2, assets: [{ url: imageUrl }] }).state, 'success');
  assert.equal(taskStateOf(numeric, { stage: -1 }).state, 'failure');
  assert.equal(taskResultImageOf(numeric, { assets: [{ url: imageUrl }] }, { done: true }).url, imageUrl);
});

test('image task output presets extract completed results and use the configured service root', () => {
  for (const [name, submission, path, result] of [
    ['task-kie', { data: { taskId: 'a1' } }, '/api/v1/jobs/recordInfo?taskId=a1',
      { data: { state: 'success', resultJson: JSON.stringify({ resultUrls: [imageUrl] }) } }],
    ['task-images', { task_id: 'a1' }, '/v1/images/tasks/a1', { status: 'completed', result_url: imageUrl }]
  ]) {
    assert.ok(outputPresetManifest().includes(name));
    const spec = resolveConfiguredOutput(name);
    const plan = taskPlanOf(spec, submission, { provider: { baseUrl: 'https://gateway.test/proxy/v1' } });
    assert.equal(plan.taskId, 'a1');
    assert.equal(plan.pollTargets[0], 'https://gateway.test/proxy' + path);
    assert.equal(taskStateOf(spec, result, plan.taskId).state, 'success');
    assert.equal(taskResultImageOf(spec, result, { done: true }).url, imageUrl);
    assert.equal(taskResultImageOf(spec, { input: { url: imageUrl } }, { done: true }), null);
  }
});

test('the image request path consumes final Responses and Chat SSE events, never a partial image', async (t) => {
  const provider = { id: 'relay', adapter: 'openai-images', baseUrl: 'https://gateway.test/v1', key: 'test-key',
    models: ['m'], operations: { generate: { output: 'relay-images' } } };
  const run = () => callImageApi('generate', resolveAdapter(provider, 'm'), provider, {
    model: 'm', prompt: 'x', fitted: { width: 512, height: 512, size: '512x512' }
  });
  const delta = content => ({ choices: [{ delta: { content } }] });
  const preview = { type: 'image_generation.partial_image', b64_json: png };
  const examples = [
    [{ type: 'response.output_item.done', item: { type: 'image_generation_call', result: png } }],
    [preview, { type: 'image_generation.completed', b64_json: png }],
    [delta('data:image/png;base64,' + png.slice(0, 20)), delta(png.slice(20)), '[DONE]'],
    [preview], [preview, { error: { message: 'blocked' } }]
  ];
  t.mock.method(globalThis, 'fetch', async () => new Response(examples.shift().map(event =>
    'data: ' + (typeof event === 'string' ? event : JSON.stringify(event)) + '\n\n').join(''),
  { headers: { 'content-type': 'text/event-stream' } }));
  for (let i = 0; i < 3; i++) assert.equal((await run()).bytes.toString('base64'), png);
  await assert.rejects(run(), /before completion/);
  await assert.rejects(run(), /error/);
  assert.equal(examples.length, 0);
});

test('chat JSON and SSE audio, fragmented Base64 and Gemini PCM become playable WAV', async () => {
  const stream = (parts, done = true) => new Response(parts.map(data =>
    'data: ' + JSON.stringify({ choices: [{ delta: { audio: { data } } }] }) + '\r\n\r\n').join('') + (done ? 'data: [DONE]\n\n' : ''),
  { headers: { 'content-type': 'text/event-stream' } });
  for (const [type, response, rate] of [
    ['chat-audio', { choices: [{ message: { audio: { data: 'AQIDBA==' } } }] }, 24000],
    ['chat-audio', stream(['AQI=', 'AwQ=']), 24000],
    ['detect', stream(['AQI', 'DBA==']), 24000],
    ['gemini-audio', { candidates: [{ content: { parts: [{ text: 'x' }, {
      inlineData: { data: 'AQIDBA==', mimeType: 'audio/L16;codec=pcm;rate=16000' }
    }] } }] }, 16000]
  ]) {
    const result = await media('audio', { responseType: type }, [response]).result;
    assert.equal(result.extension, 'wav');
    assert.equal(result.bytes.readUInt32LE(24), rate);
    assert.deepEqual([...result.bytes.subarray(44)], [1, 2, 3, 4]);
  }
  await assert.rejects(media('audio', { responseType: 'chat-audio' }, [stream(['AQI='], false)]).result, /before completion/);
  const partial = await media('audio', { responseType: 'chat-audio' }, [stream(['AQI='], false)], { generationProtection: true }).result;
  assert.ok(partial.interrupted);
});

test('model placeholders in protocol paths are encoded separately from the request body and output preset', async () => {
  const model = 'team/a?x=1';
  const task = media('audio', {
    path: '/v1beta/models/{model}:generateContent', responseType: 'gemini-audio',
    body: '{"contents":[{"parts":[{"text":"{{prompt}}"}]}]}'
  }, [{ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16', data: 'AQI=' } }] } }] }], { model });
  assert.equal((await task.result).extension, 'wav');
  assert.equal(task.calls[0].url, 'https://gateway.test/proxy/v1beta/models/team%2Fa%3Fx%3D1:generateContent');
  assert.deepEqual(JSON.parse(task.calls[0].body), { contents: [{ parts: [{ text: 'test' }] }] });
});

test('raw PCM and Gemini audio streams preserve sample values and sample rate, without a second WAV header', async () => {
  const raw = (mime, data = [1, 2, 3, 4]) => new Response(Uint8Array.from(data), { headers: { 'content-type': mime } });
  const gemini = (data, rate = 16000) => ({ candidates: [{ content: { parts: [
    { thought: true, inlineData: { data: 'AwQ=' } },
    { inline_data: { data, mime_type: 'audio/L16;codec=pcm;rate=' + rate } }
  ] } }] });
  const stop = { candidates: [{ finishReason: 'STOP' }] };
  const ndjson = (...events) => new Response(events.map(event => JSON.stringify(event)).join('\n'),
    { headers: { 'content-type': 'application/x-ndjson' } });
  for (const [spec, input, expected] of [
    [{ responseType: 'pcm16', sampleRate: '44100' }, raw('application/octet-stream'), 44100],
    [{ responseType: 'detect' }, raw('audio/pcm;rate=22050'), 22050],
    [{ responseType: 'detect' }, raw('audio/L16;rate=8000', [2, 1, 4, 3]), 8000],
    [{ responseType: 'gemini-audio' }, ndjson(gemini('AQI='), gemini('AwQ='), stop), 16000],
    [{ responseType: 'gemini-audio', sampleRate: 32000 }, ndjson(gemini('AQIDBA=='), stop), 32000]
  ]) {
    const { bytes, extension } = await media('audio', spec, [input]).result;
    assert.equal(extension, 'wav');
    assert.equal(bytes.readUInt32LE(24), expected);
    assert.equal(bytes.readUInt32LE(28), expected * 2);
    assert.equal(bytes.readUInt32LE(40), 4);
    assert.deepEqual([...bytes.subarray(44)], [1, 2, 3, 4]);
  }
  for (const input of [raw('audio/x-pcm;channels=2'), raw('audio/pcm', [1]), raw('application/json')]) {
    await assert.rejects(media('audio', { responseType: 'pcm16' }, [input]).result, /PCM/);
  }
  for (const last of [gemini('AwQ=', 22050), { candidates: [{ finishReason: 'SAFETY' }] }]) {
    await assert.rejects(media('audio', { responseType: 'detect' }, [ndjson(gemini('AQI='), last, stop)]).result);
  }
  assert.throws(() => normalizeMediaOutput({ responseType: 'pcm16', sampleRate: 10 }, 'audio'), /rate/);
  assert.throws(() => normalizeMediaOutput({ responseType: 'pcm16' }, 'video'));
});

test('stream readers accept typed messages, multiline events and final image events without a redundant aggregate', async () => {
  const done = 'data: [DONE]\n\n';
  const event = (data, name) => (name ? 'event: ' + name + '\n' : '') + 'data: ' + JSON.stringify(data) + '\n\n';
  const item = { type: 'image_generation_call', result: png };
  const final = event({ item }, 'response.output_item.done') + event({ response: { output: [] } }, 'response.completed');
  assert.deepEqual(readMediaEvents(final, 'image').result, { output: [item] });
  const invalid = event({ item: { ...item, status: 'in_progress' } }, 'response.output_item.done') + done;
  assert.throws(() => readOutput(readMediaEvents(invalid, 'image').result, resolveConfiguredOutput('relay-images')));
  const packet = { choices: [{ index: 0, delta: { content: [{ type: 'video_url', video_url: { url: videoUrl } }] } }] };
  const full = ': heartbeat\n\nevent: message\ndata: {"choices":\ndata: ' + JSON.stringify(packet.choices) + '}\r\n\r\n' + done;
  const { result, calls } = media('video', { responseType: 'detect' }, [
    new Response(full, { headers: { 'content-type': 'text/event-stream' } }), video()
  ]);
  assert.equal((await result).extension, 'mp4');
  assert.equal(calls[1].url, videoUrl);
  for (const error of ['event: error\n', event({ choices: [{ finish_reason: 'length' }] }),
    event({ choices: [{ finish_reason: 'content_filter' }] }), event({ type: 'response.failed' })]) {
    assert.throws(() => readMediaEvents(event(packet) + error + done, 'video'));
  }
});
