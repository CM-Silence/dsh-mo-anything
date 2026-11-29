import assert from 'node:assert/strict';
import test from 'node:test';

import { generateMedia } from '../lib/media-providers.js';

const sourceUrl = 'https://assets.test/source.mp4';
const resultUrl = 'https://cdn.test/result.mp4';
const guide = { contentType: 'image/png', buffer: Buffer.from('guide') };
const guideUri = `data:image/png;base64,${guide.buffer.toString('base64')}`;
const clip = {
  contentType: 'video/mp4',
  buffer: Buffer.from('000000186674797069736f6d0000020069736f6d69736f32', 'hex')
};
const clipUri = `data:video/mp4;base64,${clip.buffer.toString('base64')}`;

function generate(providerId, model, submit, poll, args) {
  const requests = [];
  const responses = [
    Response.json(submit),
    Response.json(poll),
    new Response('finished clip', { headers: { 'Content-Type': 'video/mp4' } })
  ];
  const result = generateMedia({
    providerId, model, baseUrl: 'https://provider.test/api', prompt: 'Use the references.',
    apiKey: 'test-secret', pollIntervalMs: 0,
    fetch: async (url, init) => {
      requests.push({ url, method: init.method, headers: init.headers, body: init.body && JSON.parse(init.body) });
      const response = responses.shift();
      assert.ok(response, 'unexpected provider request');
      return response;
    },
    ...args
  });
  return { requests, result };
}

test('Ark Seedance keeps reference videos in order and marks 2.5 jobs as reference generation', async () => {
  for (const [model, hasReferenceTaskType] of [
    ['gateway/doubao-seedance-2-5-260628@latest', true],
    ['doubao-seedance-2-0-260128', false]
  ]) {
    const { requests, result } = generate('seedance-ark', model,
      { id: 'job' }, { status: 'succeeded', content: { video_url: resultUrl } }, {
        images: [guide],
        videos: [{ url: sourceUrl }, { url: 'asset://asset-test-1' }],
        options: { ratio: '9:16' }
      });
    assert.equal((await result).extension, 'mp4');
    const [submission, poll, download] = requests;
    assert.equal(submission.url, 'https://provider.test/api/contents/generations/tasks');
    assert.equal(submission.body.model, model);
    assert.equal(submission.body.ratio, '9:16');
    assert.deepEqual(submission.body.content, [
      { type: 'text', text: 'Use the references.' },
      { type: 'image_url', image_url: { url: guideUri }, role: 'reference_image' },
      { type: 'video_url', video_url: { url: sourceUrl }, role: 'reference_video' },
      { type: 'video_url', video_url: { url: 'asset://asset-test-1' }, role: 'reference_video' }
    ]);
    assert.equal(submission.body.omni_reference_task_type, hasReferenceTaskType ? 'reference' : undefined);
    assert.equal(poll.url, 'https://provider.test/api/contents/generations/tasks/job');
    assert.equal(download.url, resultUrl);
  }
});

test('native video reference names change only the bound fields and disable rejects before HTTP', async () => {
  const run = (args) => generate('seedance-ark', 'doubao-seedance-2-5-260628', { id: 'job' },
    { status: 'succeeded', content: { video_url: resultUrl } }, { images: [guide], videos: [{ url: sourceUrl }],
      referenceFields: { image: { name: 'source_image' }, video: { name: 'source_video' } }, ...args });
  const edited = run();
  await edited.result;
  assert.deepEqual(edited.requests[0].body.content.slice(1), [
    { type: 'image_url', source_image: { url: guideUri }, role: 'reference_image' },
    { type: 'video_url', source_video: { url: sourceUrl }, role: 'reference_video' }
  ]);
  const disabled = run({ imageInput: 'none', videos: [] });
  await assert.rejects(disabled.result, /不支持图生视频/);
  assert.equal(disabled.requests.length, 0);
});

test('both Wan3 models submit reference clips through the asynchronous media array', async () => {
  for (const model of ['wan3.0-video', 'wan3.0-video-prime']) {
    const { requests, result } = generate('dashscope-wan3', model,
      { output: { task_id: 'job' } }, { output: { task_status: 'SUCCEEDED', video_url: resultUrl } }, {
        videos: [{ url: sourceUrl }, { url: 'http://assets.test/second.mov' }],
        ...(model === 'wan3.0-video-prime' && { images: [guide] })
      });
    assert.equal((await result).extension, 'mp4');
    const [submission, poll, download] = requests;
    assert.equal(submission.url, 'https://provider.test/api/services/aigc/video-generation/video-synthesis');
    assert.equal(submission.headers['X-DashScope-Async'], 'enable');
    assert.equal(submission.body.model, model);
    assert.deepEqual(submission.body.input.media, [
      ...(model === 'wan3.0-video-prime' ? [{ type: 'reference_image', url: guideUri }] : []),
      { type: 'reference_video', url: sourceUrl },
      { type: 'reference_video', url: 'http://assets.test/second.mov' }
    ]);
    assert.equal(poll.url, 'https://provider.test/api/tasks/job');
    assert.equal(download.url, resultUrl);
  }
});

test('Wan3 rejects output durations that cannot leave one second for each reference', async () => {
  const { requests, result } = generate('dashscope-wan3', 'wan3.0-video', {}, {}, {
    videos: [{ url: sourceUrl }, { url: 'https://assets.test/second.mp4' }],
    options: { duration: 29 }
  });
  await assert.rejects(result, /总时长不能超过 30 秒/);
  assert.deepEqual(requests, []);
});

test('Runway Seedance variants use text-to-video guidance for URLs, uploads and inline clips', async () => {
  for (const model of ['seedance2_5', 'seedance2_5_flash']) {
    const { requests, result } = generate('runway-seedance', model,
      { id: 'job' }, { status: 'SUCCEEDED', output: [resultUrl] }, {
        images: [guide],
        videos: [{ url: sourceUrl }, { url: 'runway://reference/upload-1' }, clip]
      });
    assert.equal((await result).extension, 'mp4');
    const [submission, poll, download] = requests;
    assert.equal(submission.url, 'https://provider.test/api/text_to_video');
    assert.equal(submission.body.model, model);
    assert.deepEqual(submission.body.references, [{ uri: guideUri }]);
    assert.deepEqual(submission.body.referenceVideos, [sourceUrl, 'runway://reference/upload-1', clipUri]
      .map((uri) => ({ type: 'video', uri })));
    assert.equal(submission.body.promptVideo, undefined);
    assert.equal(poll.url, 'https://provider.test/api/tasks/job');
    assert.equal(download.url, resultUrl);
  }
});
