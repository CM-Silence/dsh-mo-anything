import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createMediaConfigStore, mediaModelOptions } from '../lib/media-config.js';
import { generateMedia, resolveVideoImageMode } from '../lib/media-providers.js';
import { forCanvas } from '../lib/canvas-bridge.js';
import { normalizeConfig, validateProviderDraft } from '../lib/config-store.js';
import { imageMaskInput } from '../lib/status.js';
import { prepareEdit, resolveAdapter } from '../lib/adapters.js';

const image = { url: 'https://assets.test/start.png' };
const end = { url: 'https://assets.test/end.png' };
const picture = { buffer: Buffer.from('pixel'), contentType: 'image/png' };
const clip = { buffer: Buffer.from('clip'), contentType: 'video/mp4' };
const sound = 'https://assets.test/sound.wav';

test('mask mapping respects JSON and multipart, independent output and explicit opt-out', () => {
  for (const as of ['base64', 'dataUrl', 'url', 'multipart']) {
    const multipart = as === 'multipart';
    const mask = { enabled: true, format: 'white', name: multipart ? 'mask_file' : 'input.mask', ...(!multipart && { as }) };
    const raw = { id: 'p', adapter: 'custom', models: ['m'], baseUrl: 'https://relay.test/v1',
      operations: { edit: { path: '/edit', transport: multipart ? as : 'json', output: 'relay-images' } },
      modelOptions: { m: { mask, fields: { image: multipart ? { multipart: 'image' } : { path: 'input.image', as: 'dataUrl' } } } } };
    validateProviderDraft(raw);
    const p = normalizeConfig({ providers: [raw] }).providers[0];
    const adapter = resolveAdapter(p, 'm');
    const maskInput = imageMaskInput(p, 'm', adapter);
    assert.equal(maskInput.format, 'white');
    const input = { model: 'm', prompt: 'a', images: [picture], maskInput,
      canvasMask: { ...picture, url: 'https://assets.test/mask.png' } };
    const result = prepareEdit(adapter, p, input, [], 'image');
    if (multipart) assert.equal(result.body.get('mask_file').type, 'image/png');
    else {
      assert.equal(JSON.parse(result.body).input.mask, as === 'url' ? input.canvasMask.url :
        (as === 'dataUrl' ? 'data:image/png;base64,' : '') + 'cGl4ZWw=');
      assert.throws(() => prepareEdit(adapter, p, { ...input, maskInput: { ...maskInput, name: 'prompt' } }, [], 'image'),
        { code: 'badMask' });
    }
    assert.equal(result.output.kind, 'json');
    assert.deepEqual(p.modelOptions.m.mask, mask);
    assert.throws(() => validateProviderDraft({ ...raw, modelOptions: { m: { mask: { enabled: true, name: '__proto__.mask' } } } }));
    p.modelOptions.m.mask = { enabled: false };
    assert.equal(imageMaskInput(p, 'm', adapter), undefined);
    assert.equal(imageMaskInput(p, 'm', adapter, true), undefined);
  }
});

test('custom image names survive switching transports without rewriting stored fields', () => {
  for (const field of [{ path: 'input.source', as: 'base64' }, { multipart: 'original' }]) {
    const original = structuredClone(field);
    const provider = { id: 'g', adapter: 'custom', models: ['m'], baseUrl: 'https://relay.test',
      operations: { edit: { path: '/edit', output: 'relay-images' } },
      modelOptions: { m: { fields: { image: field }, mask: { enabled: true, name: 'region' } } } };
    for (const transport of ['multipart', 'json', 'multipart']) {
      provider.operations = { edit: { ...provider.operations.edit, transport } };
      const adapter = resolveAdapter(provider, 'm');
      const input = { model: 'm', prompt: 'x', images: [picture], canvasMask: picture,
        maskInput: imageMaskInput(provider, 'm', adapter) };
      const { body } = prepareEdit(adapter, provider, input, [], 'image');
      if (transport === 'multipart') {
        assert.equal(body.get(field.path || field.multipart).type, 'image/png');
        assert.equal(body.get('region').type, 'image/png');
      } else {
        const data = JSON.parse(body);
        if (field.path) assert.equal(data.input.source, 'cGl4ZWw=');
        else assert.equal(data.original, 'data:image/png;base64,cGl4ZWw=');
        assert.equal(data.region, 'data:image/png;base64,cGl4ZWw=');
      }
      assert.deepEqual(provider.modelOptions.m.fields.image, original);
    }
  }
});
const request = { path: '/create', body: '{"model":"{{model}}","prompt":"{{prompt}}"}', responseType: 'binary' };
const provider = { id: 'relay', protocol: 'custom-video', baseUrl: 'https://relay.test', models: ['m', 'unchanged'], request };
const withEntry = (entry, body) => ({ ...provider, ...(body && { request: { ...request, body: JSON.stringify(body) } }),
  modelOptions: { m: entry } });

async function submit(entry, media, body) {
  const resolved = mediaModelOptions(withEntry(entry, body), 'm');
  let sent;
  await generateMedia({ providerId: 'custom-video', model: 'm', baseUrl: provider.baseUrl, prompt: 'motion',
    ...resolved, ...media, fetch: async (_url, init) => {
      sent = JSON.parse(init.body);
      return new Response('clip', { headers: { 'content-type': 'video/mp4' } });
    } });
  return sent;
}

test('frame layouts keep first and last in order, leave the source template intact, and add no unrequested frame', async () => {
  for (const [style, expected] of [
    ['fields', { first_frame: image.url, last_frame: end.url }],
    ['content', { content: [{ type: 'first_frame', url: image.url }, { type: 'last_frame', url: end.url }] }],
    ['role', { content: [{ type: 'image_url', image_url: image, role: 'first_frame' },
      { type: 'image_url', image_url: end, role: 'last_frame' }] }],
    ['image_list', { image_list: [{ type: 'first_frame', image: image.url }, { type: 'end_frame', image: end.url }] }],
    ['frame_images', { frame_images: [{ type: 'image_url', image_url: image, frame_type: 'first_frame' },
      { type: 'image_url', image_url: end, frame_type: 'last_frame' }] }]
  ]) {
    const settings = { frameInput: { style, format: 'url' } };
    const result = await submit(settings, { images: [image, end], imageMode: 'first_last_frames' });
    assert.deepEqual(result, { model: 'm', prompt: 'motion', ...expected });
    assert.deepEqual(await submit(settings, {}), { model: 'm', prompt: 'motion' });
    await assert.rejects(submit(settings, { images: [image], imageMode: 'last_frame' }), /不支持/);
  }
  const nested = { frameInput: { first: 'input.start', last: 'input.end' }, imageRoles: { last_frame: true } };
  const template = { input: { text: '{{prompt}}' }, images: '{{images}}' };
  assert.deepEqual(await submit(nested, { images: [end], imageMode: 'last_frame' }, template),
    { input: { text: 'motion', end: end.url } });
  assert.deepEqual(await submit(nested, { images: [image] }, template), { input: { text: 'motion', start: image.url } });
  assert.equal(template.images, '{{images}}');
});

test('ordinary references and separate frame encoding are mutually exclusive and independently switchable', async () => {
  const settings = { imageInput: 'url', frameInput: { first: 'start', last: 'end', format: 'data-url' },
    referenceFields: { image: { name: 'reference_images', multiple: true } } };
  assert.deepEqual(await submit(settings, { images: [picture, picture], imageMode: 'first_last_frames' }),
    { model: 'm', prompt: 'motion', start: 'data:image/png;base64,cGl4ZWw=', end: 'data:image/png;base64,cGl4ZWw=' });
  assert.deepEqual(await submit(settings, { images: [image, end], imageMode: 'reference' }),
    { model: 'm', prompt: 'motion', reference_images: [image.url, end.url] });
  const restricted = { ...settings, referenceEnabled: { image: false }, imageRoles: { first_frame: false, last_frame: true } };
  assert.deepEqual(mediaModelOptions(withEntry(restricted), 'm').imageModes, { first_last_frames: 2, last_frame: 1 });
  const tail = await submit(restricted, { images: [picture] });
  assert.equal(tail.end, 'data:image/png;base64,cGl4ZWw=');
  assert.equal(tail.start, undefined);
  await assert.rejects(submit(restricted, { images: [image], imageMode: 'reference' }), /不支持/);
  await assert.rejects(submit(restricted, { images: [picture], imageMode: 'first_frame' }), /不支持/);
  assert.deepEqual(mediaModelOptions(withEntry({ ...settings, frameInput: { enabled: false } }), 'm').imageModes,
    { first_frame: 1, reference: 30 });
});

test('custom videos support independent audio and local video encoding, with strict URL and count validation', async () => {
  const settings = { videoInput: 'base64', referenceFields: { audio: { name: 'soundtrack' }, video: { name: 'refs', multiple: true } } };
  const result = await submit(settings, { audios: [sound], videos: [clip] });
  assert.deepEqual(result, { model: 'm', prompt: 'motion', soundtrack: sound, refs: ['Y2xpcA=='] });
  const inline = await submit({ videoInput: 'data-url' }, { videos: [clip] }, { source: '{{video}}' });
  assert.deepEqual(inline, { source: 'data:video/mp4;base64,Y2xpcA==' });
  await assert.rejects(submit(settings, { audios: [sound, sound] }), /音频/);
  await assert.rejects(submit(settings, { videos: [{ url: 'https://assets.test/v.mp4' }] }), /链接/);
  await assert.rejects(submit({ ...settings, referenceEnabled: { audio: false } }, { audios: [sound] }), /音频/);
  await assert.rejects(submit({ ...settings, referenceEnabled: { video: false } }, { videos: [clip] }), /视频/);
  await assert.rejects(submit(settings, { audios: ['file:///c:/private.wav'] }), /URL/);
});

test('multipart upload places frames and references in separate file fields, including model-specific templates', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mo-upload-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createMediaConfigStore({ directory, credentials: () => undefined, log() {} });
  const entry = { frameInput: { style: 'fields', format: 'multipart', first: 'start', last: 'tail' },
    videoInput: 'multipart', imageInput: 'multipart',
    referenceFields: { video: { name: 'ref_videos', multiple: true }, image: { name: 'references', multiple: true } },
    request: { path: '/create-video', body: '{"input":"{{prompt}}","metadata":{"duration":4}}' },
    output: { responseType: 'detect' } };
  const save = transport => store.save('video', { providers: [{
    ...withEntry(entry), request: { ...request, transport }
  }], active: { providerId: provider.id, model: 'm' } });
  await assert.rejects(save('json'), /multipart/);
  await save('multipart');
  const saved = (await store.get()).video.providers[0];
  assert.equal(saved.request.transport, 'multipart');
  assert.equal(saved.request.responseType, 'binary');
  const options = mediaModelOptions(saved, 'm');
  assert.equal(options.request.responseType, 'detect');
  assert.equal(options.request.transport, 'multipart');
  const send = async (images, videos, imageMode, config = options) => {
    let sent;
    const result = await generateMedia({ providerId: 'custom-video', model: 'm', baseUrl: saved.baseUrl, prompt: 'motion',
      ...config, images, videos, imageMode, fetch: async (url, init) => {
        assert.equal(new URL(url).pathname, config.request.path);
        assert.equal(new Headers(init.headers).has('content-type'), false);
        sent = init.body;
        return new Response('clip', { headers: { 'content-type': 'video/mp4' } });
      } });
    assert.equal(result.extension, 'mp4');
    assert.ok(sent instanceof FormData);
    return sent;
  };
  const form = await send([picture, { ...picture, buffer: Buffer.from('tail') }], [clip], 'first_last_frames');
  assert.equal(form.get('input'), 'motion');
  assert.deepEqual(JSON.parse(form.get('metadata')), { duration: 4 });
  assert.equal(await form.get('start').text(), 'pixel');
  assert.equal(await form.get('tail').text(), 'tail');
  assert.equal(form.get('ref_videos').type, 'video/mp4');
  assert.equal(form.has('references'), false);
  const refs = await send([picture, picture], [], 'reference');
  assert.equal(refs.getAll('references').length, 2);
  assert.equal(refs.has('start'), false);
  const inline = mediaModelOptions({ ...withEntry({ imageInput: 'multipart', videoInput: 'multipart' }),
    request: { ...request, body: '{"source":"{{image}}","clips":"{{videos}}"}', transport: 'multipart' } }, 'm');
  const files = await send([picture], [clip], 'first_frame', inline);
  assert.equal(files.get('source').type, 'image/png');
  assert.equal(await files.get('clips').text(), 'clip');
  await assert.rejects(send([picture], [], 'first_frame', { ...options, frameInput: { ...options.frameInput, first: 'input' } }),
    /conflicting/);
});

test('model capabilities persist across reopen without changing provider, output or unrelated models', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mo-relay-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = () => createMediaConfigStore({ directory, credentials: () => undefined, log() {} });
  const entry = { frameInput: { style: 'fields', format: 'base64', first: 'start', last: 'end' },
    imageRoles: { last_frame: true, first_last_frames: false }, locked: { frames: true },
    videoInput: 'data-url', referenceFields: { video: { name: 'guide' }, audio: { name: 'sound' } } };
  const save = next => store().save('video', { providers: [withEntry(next)], active: { providerId: provider.id, model: 'm' } });
  await save(entry);
  const [saved] = (await store().get()).video.providers;
  assert.deepEqual(saved.modelOptions.m, entry);
  assert.equal(saved.modelOptions.unchanged, undefined);
  assert.deepEqual(saved.request, request);
  assert.deepEqual(mediaModelOptions(saved, 'm').imageModes, { first_frame: 1, last_frame: 1 });
  assert.deepEqual(mediaModelOptions(saved, 'unchanged').imageModes, {});
  for (const first of ['end', '__proto__.image', 'constructor', 'end.child']) {
    await assert.rejects(save({ ...entry, frameInput: { ...entry.frameInput, first } }), /frame/i);
  }
  await assert.rejects(submit({ frameInput: { first: 'prompt' } }, { images: [image] }), /conflicts/);
});

test('native roles can be narrowed and do not leak from InfCanvas into unconfigured chat', () => {
  const native = { protocol: 'minimax-video', modelOptions: { 'MiniMax-H3': { canvasCapabilities: { mode: 'auto' } } } };
  const defaults = mediaModelOptions(native, 'MiniMax-H3');
  assert.equal(defaults.imageModes.last_frame, undefined);
  assert.equal(defaults.videoAudio, undefined);
  const configured = { ...native, modelOptions: { 'MiniMax-H3': { imageRoles: { last_frame: true,
    reference: false, first_last_frames: false }, referenceEnabled: { audio: true } } } };
  const settings = mediaModelOptions(configured, 'MiniMax-H3');
  assert.deepEqual(settings.imageModes, { first_frame: 1, last_frame: 1 });
  assert.equal(settings.videoAudio.maxCount, 3);
  assert.equal(resolveVideoImageMode(native.protocol, 'MiniMax-H3', 1, 'last_frame', settings.imageInput,
    undefined, undefined, undefined, false, settings), 'last_frame');
  const custom = withEntry({ canvasCapabilities: { mode: 'manual', tailFrame: true, audios: 2 } });
  const info = forCanvas({ inputs: { image: { modes: { last_frame: 1 } }, audio: { max: 1 } } }, custom, 'm', 'video', null, {});
  assert.deepEqual(info.inputs.image.modes, { last_frame: 1 });
  assert.equal(info.inputs.audio.max, 1);
});
