import test from 'node:test';
import assert from 'node:assert/strict';
import { generateMedia } from '../lib/media-providers.js';

const first = 'https://cdn.test/camera.mp4';
const second = 'https://cdn.test/movement.mov';
const output = 'https://cdn.test/generated.mp4';
const picture = { buffer: Buffer.from('reference picture'), contentType: 'image/png' };
const clip = { buffer: Buffer.from('reference clip'), contentType: 'video/mp4' };
const video = () => new Response('video bytes', { headers: { 'Content-Type': 'video/mp4' } });

function runMedia(providerId, model, args, responses = []) {
  const calls = [];
  const result = generateMedia({
    providerId, model, prompt: 'Use the reference while generating a new clip.', apiKey: 'test-key', pollIntervalMs: 0,
    fetch: async (url, { body, method }) => {
      const response = responses[calls.length];
      calls.push({ url, method, body: body && JSON.parse(body) });
      assert.ok(response, 'unexpected provider request');
      return response;
    },
    ...args
  });
  return { calls, result };
}

const klingResponses = () => [
  Response.json({ code: 0, data: { id: 'kling-task' } }),
  Response.json({ data: [{ status: 'succeeded', outputs: [{ type: 'video', url: output }] }] }),
  video()
];

test('Gemini Omni composes ordered URI and inline video guidance with reference images', async () => {
  const model = 'gemini-omni-1.2-flash';
  const run = runMedia('google-video', model, {
    images: [picture], videos: [{ url: first }, clip], options: { duration: 10 }
  }, [Response.json({
    steps: [{ type: 'model_output', content: [{ type: 'video', data: Buffer.from('video bytes').toString('base64') }] }]
  })]);
  assert.equal((await run.result).extension, 'mp4');
  assert.match(run.calls[0].url, /\/v1beta\/interactions$/);
  const { input, generation_config, response_format } = run.calls[0].body;
  assert.deepEqual(input, [
    { type: 'image', data: picture.buffer.toString('base64'), mime_type: 'image/png' },
    { type: 'video', uri: first },
    { type: 'video', data: clip.buffer.toString('base64'), mime_type: 'video/mp4' },
    { type: 'text', text: 'Use the reference while generating a new clip.' }
  ]);
  assert.equal(generation_config.video_config.task, 'reference_to_video');
  assert.equal(response_format.duration, '10s');

  const long = runMedia('google-video', model, { videos: [{ url: first }, { url: second }], options: { duration: 11 } });
  await assert.rejects(long.result, /超过 10 秒.*1 段参考视频/);
  assert.equal(long.calls.length, 0);
});

test('Kling 4.0 submits multiple feature videos with stable prompt IDs', async () => {
  const run = runMedia('kling', 'kling-4.0', {
    images: [picture], videos: [{ url: first }, { url: second }], prompt: 'Match @Video1 and @Video2 using @Image1.'
  }, klingResponses());
  assert.equal((await run.result).extension, 'mp4');
  assert.match(run.calls[0].url, /\/omni-video\/kling-4\.0$/);
  assert.deepEqual(run.calls[0].body.contents, [
    { type: 'prompt', text: 'Match @Video1 and @Video2 using @Image1.' },
    { type: 'refer_image', url: picture.buffer.toString('base64'), id: 'Image1' },
    { type: 'feature_video', url: first, id: 'Video1' },
    { type: 'feature_video', url: second, id: 'Video2' }
  ]);
});

test('Kling 2.6 uses one appearance image and one motion video without incompatible output settings', async () => {
  const run = runMedia('kling', 'kling-2.6', {
    images: [picture], videos: [{ url: first }], options: { resolution: '1080p', ratio: '9:16', duration: 5 }
  }, klingResponses());
  assert.equal((await run.result).extension, 'mp4');
  assert.match(run.calls[0].url, /\/motion-control\/kling-2\.6$/);
  assert.deepEqual(run.calls[0].body, {
    contents: [
      { type: 'prompt', text: 'Use the reference while generating a new clip.' },
      { type: 'image', url: picture.buffer.toString('base64') },
      { type: 'video', url: first }
    ],
    settings: { character_orientation: 'video', audio: 'off', resolution: '1080p' }
  });

  const missingPicture = runMedia('kling', 'kling-2.6', { videos: [{ url: first }] });
  await assert.rejects(missingPicture.result, /需要 1 张参考图/);
  assert.equal(missingPicture.calls.length, 0);
});

test('MiniMax H3 variants submit public URLs, file IDs, and local MP4 as video references', async () => {
  const fileId = 'mm_file://reference-file';
  for (const [providerId, model] of [
    ['minimax-video', 'MiniMax-H3'], ['minimax-video-fast', 'MiniMax-H3-Highspeed'],
    ['minimax-video-fast', 'MiniMax-H3-Lite'], ['minimax-video-fast', 'MiniMax-H3-Max']
  ]) {
    const run = runMedia(providerId, model, {
      images: [picture], videos: [{ url: first }, { url: fileId }, clip]
    }, [Response.json({ task_id: 'h3-task' }), Response.json({ task: { status: 'succeeded', content: { url: output } } }), video()]);
    assert.equal((await run.result).extension, 'mp4');
    assert.match(run.calls[0].url, /\/v2\/video_generation$/);
    assert.equal(run.calls[0].body.model, model);
    assert.deepEqual(run.calls[0].body.content.slice(1), [
      { type: 'image_url', role: 'reference_image', image_url: { url: `data:image/png;base64,${picture.buffer.toString('base64')}` } },
      ...[first, fileId, `data:video/mp4;base64,${clip.buffer.toString('base64')}`].map((url) => ({
        type: 'video_url', video_url: { url }, role: 'reference_video'
      }))
    ]);
  }
});

test('text and image presets without native video reference reject videos before submission', async () => {
  for (const [providerId, model] of [
    ['dashscope-video', 'wan2.7-t2v'], ['runway', 'gen4.5'], ['kling', 'kling-2.5-turbo'],
    ['zhipu-video', 'cogvideox-3'], ['zhipu-video', 'cogvideox-2'],
    ['zhipu-video', 'cogvideox-flash'], ['zhipu-video', 'viduq1-text']
  ]) {
    const run = runMedia(providerId, model, { videos: [{ url: first }] });
    await assert.rejects(run.result, /未启用参考视频/, model);
    assert.equal(run.calls.length, 0);
  }
});
