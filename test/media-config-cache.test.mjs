import assert from 'node:assert/strict';
import { mkdtemp, readFile, rmdir, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createMediaConfigStore, mediaModelOptions } from '../lib/media-config.js';

const activeRef = 'MO_ANYTHING_' + 'A'.repeat(32);
const inactiveRef = 'MO_ANYTHING_' + 'B'.repeat(32);

async function fixture(t, service = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'mo-media-config-'));
  const file = path.join(directory, 'config.json');
  t.after(async () => {
    await unlink(file).catch(() => {});
    await rmdir(directory);
  });
  return {
    file,
    store: createMediaConfigStore({ directory, credentials: () => service, log() {} }),
    write: (audio) => writeFile(file, JSON.stringify({ version: 1, audio }))
  };
}

function speech(id, keyRef) {
  return {
    id, keyRef, protocol: 'openai-compatible-speech', baseUrl: 'https://example.invalid',
    models: ['tts-1']
  };
}

test('media selections reuse normalized configuration and notice same-size edits with a restored mtime', async (t) => {
  let key = 'first-key';
  const { store, file, write } = await fixture(t, { resolve: () => ({ value: key }) });
  const date = new Date('2024-01-01T00:00:00Z');
  const audio = {
    providers: [speech('first', activeRef), speech('other', inactiveRef)],
    active: { providerId: 'first', model: 'tts-1' }
  };
  await write(audio);
  await utimes(file, date, date);

  const initial = await store.selection('audio');
  key = 'updated-key';
  const repeated = await store.selection('audio');
  assert.equal(repeated.provider, initial.provider);
  assert.equal(repeated.apiKey, 'updated-key');

  await write({ ...audio, active: { providerId: 'other', model: 'tts-1' } });
  await utimes(file, date, date);
  assert.equal((await store.selection('audio')).provider.id, 'other');

  await unlink(file);
  assert.match((await store.selections(['audio']))[0].issue, /Choose an active/);
});

test('audio and video Auto persist a provider-scoped selection without adding a fake model', async (t) => {
  const { store, file } = await fixture(t);
  for (const [kind, protocol, model] of [
    ['audio', 'openai-compatible-speech', 'tts-1'], ['video', 'runway', 'gen4.5']
  ]) {
    const active = { providerId: kind + '-primary', model: 'auto' };
    const provider = {
      id: active.providerId, protocol, baseUrl: 'https://example.invalid', auth: { mode: 'none' },
      models: [model, ' auto ', 'gateway/auto'],
      names: { [model]: 'Primary model', auto: 'Reserved ID' }
    };
    const other = { ...provider, id: kind + '-other', models: [kind + '-other-model'] };
    const saved = await store.save(kind, { providers: [provider, other], active });
    assert.deepEqual(saved[kind].active, active, kind);
    assert.deepEqual(saved[kind].providers[0].models, [model, 'gateway/auto']);
    assert.deepEqual(saved[kind].providers[0].names, { [model]: 'Primary model' });
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8'))[kind].active, active);
    const selection = await store.selection(kind);
    assert.equal(selection.provider.id, active.providerId);
    assert.equal(selection.model, 'auto');
    assert.equal(selection.issue, undefined);

    const switched = { ...active, model };
    await store.save(kind, { providers: [provider, other], active: switched });
    assert.deepEqual((await store.get())[kind].active, switched);
    assert.equal((await store.selection(kind)).model, model);
  }
});

test('Auto requires a provider with a real model, even when another provider has models', async (t) => {
  const { store, write } = await fixture(t);
  const providers = [
    { ...speech('reserved-only'), models: ['auto'] },
    { ...speech('configured'), auth: { mode: 'none' } }
  ];
  for (const providerId of ['reserved-only', 'missing']) {
    await write({ providers, active: { providerId, model: 'auto' } });
    const { audio } = await store.get();
    assert.deepEqual(audio.active, { providerId: '', model: '' });
    assert.deepEqual(audio.providers[0].models, []);
    assert.deepEqual(audio.providers[1].models, ['tts-1']);
    await assert.rejects(store.selection('audio'), /Choose an active/);
  }
});

test('shared workflows provide model-specific exposed inputs and honor overrides', async (t) => {
  const { store, write } = await fixture(t);
  const workflow = (speed) => JSON.stringify({
    'speaker.1': {
      class_type: 'Speaker',
      inputs: { text: '{{prompt}}', speed, enabled: true, link: ['1', 0] }
    }
  });
  const speed = 'speaker%2E1.speed';
  const enabled = 'speaker%2E1.enabled';
  await write({
    providers: [{
      id: 'local', protocol: 'comfyui-audio', baseUrl: 'http://example.invalid', workflow: workflow(1),
      models: ['first', 'second', 'override'],
      modelOptions: {
        first: { exposedParams: [enabled, 'speaker%2E1.text', speed, 'speaker%2E1.link'] },
        second: { exposedParams: [speed, enabled], hiddenParams: [speed] },
        override: { workflow: workflow('fast'), exposedParams: [speed] }
      }
    }],
    active: { providerId: 'local', model: 'first' }
  });
  const { provider } = await store.selection('audio');
  const { inputBindings } = mediaModelOptions(provider, 'first');
  assert.deepEqual(Object.keys(inputBindings), [speed, enabled]);
  assert.deepEqual(inputBindings[speed], { node: 'speaker.1', key: 'speed', spec: { type: 'number' } });
  assert.equal(mediaModelOptions(provider, 'first').inputBindings, inputBindings);
  assert.deepEqual(Object.keys(mediaModelOptions(provider, 'second').inputBindings), [enabled]);
  assert.deepEqual(mediaModelOptions(provider, 'override').inputBindings[speed].spec,
    { type: 'string', maxLength: 8192 });
});

test('a blocked public credential lookup leaves active selection and credential rotation free', { timeout: 5_000 }, async (t) => {
  const keys = new Map([[activeRef, 'old-key'], [inactiveRef, 'unused-key']]);
  const blocked = Promise.withResolvers();
  const started = Promise.withResolvers();
  let waitForDescription = true;
  const { store, write } = await fixture(t, {
    set: (ref, value) => keys.set(ref, value),
    unset: (ref) => keys.delete(ref),
    resolve: (ref) => ({ value: keys.get(ref) }),
    async describe(ref) {
      if (ref === inactiveRef && waitForDescription) {
        waitForDescription = false;
        started.resolve();
        await blocked.promise;
      }
      return { configured: keys.has(ref) };
    }
  });
  const active = { providerId: 'active', model: 'tts-1' };
  await write({ providers: [speech('active', activeRef), speech('unused', inactiveRef)], active });

  const reading = store.get();
  await started.promise;
  try {
    assert.equal((await store.selection('audio')).apiKey, 'old-key');
    const saved = await store.save('audio', {
      providers: [{ ...speech('active'), apiKey: 'new-key' }],
      active
    });
    assert.deepEqual(saved.audio.providers.map((provider) => provider.keyConfigured), [true]);
    assert.equal((await store.selection('audio')).apiKey, 'new-key');
    assert.equal(keys.has(activeRef), false);
    assert.equal(keys.has(inactiveRef), false);
  } finally {
    blocked.resolve();
    const { audio } = await reading;
    assert.deepEqual(audio.providers.map(({ id, keyConfigured }) => [id, keyConfigured]), [['active', true]]);
  }
});
