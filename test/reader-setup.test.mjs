import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { audioReadTool } from '../lib/audio-read-tool.js';
import { videoReadTool } from '../lib/video-read-tool.js';
import { modelAssets, READER_SOURCE } from '../lib/reader-manifest.js';
import { writeAsset } from '../lib/reader-file.js';
import { prepareReader } from '../lib/reader-setup.js';

async function fixture(t) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'mo-reader-'));
  const directory = path.join(base, 'mo-anything');
  const root = path.join(base, 'plugin-v1');
  const signal = AbortSignal.timeout(15_000);
  const exec = { name: 'mo_audio_read', callId: 'read', agent: {} };
  const calls = [];
  const services = {
    subprocess: { resolveExecutable: () => undefined },
    approval: { request: (req) => { calls.push(req); return 'rejected'; } }
  };
  const ctx = { get: (name) => services[name] };
  const deps = { root, download: assert.fail, install: assert.fail };
  const prepare = (mode, requestInstall) => prepareReader(ctx, exec, { directory, mode, requestInstall, signal }, deps);
  for (const name of ['MO_VIDEO_FFMPEG', 'MO_VIDEO_FFPROBE', 'FFMPEG_PATH', 'FFPROBE_PATH']) {
    const previous = process.env[name];
    delete process.env[name];
    if (previous !== undefined) t.after(() => { process.env[name] = previous; });
  }
  t.after(() => rm(base, { recursive: true, force: true }));
  return { base, directory, root, signal, exec, ctx, calls, services, deps, prepare };
}

test('missing components are reported together, scoped to the requested mode, with no install side effects', async (t) => {
  const { base, prepare, calls, services } = await fixture(t);
  for (const [mode, expected, absent] of [
    ['probe', /ffprobe/, /ffmpeg|sherpa|Whisper|Zipformer/],
    ['scan', /ffprobe.*ffmpeg/, /sherpa|Whisper|Zipformer/],
    ['frames', /ffprobe.*ffmpeg/, /sherpa|Whisper|Zipformer/],
    ['events', /ffprobe.*ffmpeg.*sherpa.*Zipformer/, /Whisper/],
    ['transcribe', /ffprobe.*ffmpeg.*sherpa.*Whisper/, /Zipformer/]
  ]) {
    await assert.rejects(prepare(mode), (error) => {
      assert.match(error.message, expected);
      assert.doesNotMatch(error.message, absent);
      assert.match(error.message, /request_install:true.*用户/);
      return true;
    });
  }
  services.subprocess.resolveExecutable = (name) => '/system/' + name;
  assert.deepEqual([...(await prepare('probe', true)).commands.keys()], ['ffprobe']);
  assert.deepEqual([...(await prepare('frames')).commands.keys()], ['ffprobe', 'ffmpeg']);
  assert.deepEqual(calls, []);
  assert.deepEqual(await readdir(base), []);
});

test('neither reader treats a model parameter as user consent', async (t) => {
  const { directory, exec, ctx, services, signal, calls } = await fixture(t);
  services.fs = { resolve: (file) => file, stat: () => ({ type: 'file' }), processPath: (file) => file };
  const host = { directory, makeSignal: () => signal, cwd: () => directory };
  for (const create of [audioReadTool, videoReadTool]) {
    const tool = create(ctx, host);
    exec.name = tool.name;
    const args = { input: 'test.mp4', mode: 'probe' };
    await assert.rejects(tool.execute(args, exec), /request_install:true/);
    await assert.rejects(tool.execute({ ...args, request_install: true }, exec), /未获用户授权/);
    assert.equal(calls.at(-1).toolName, tool.name);
    assert.match(calls.at(-1).reason, /ffprobe/);
  }
  assert.equal(calls.length, 2);
});

test('missing, cancelled and unavailable approval fail closed before npm or downloads', async (t) => {
  const { base, services, prepare } = await fixture(t);
  for (const outcome of ['cancelled', 'unavailable', 'rejected', true]) {
    services.approval.request = () => outcome;
    await assert.rejects(prepare('events', true), /未获用户授权/);
  }
  delete services.approval;
  await assert.rejects(prepare('events', true), /无法请求用户授权/);
  assert.deepEqual(await readdir(base), []);
});

function fixtureAsset(spec, bytes) {
  return { ...spec, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

test('one approval installs only absent files, preserves old decoder and reuses the result across updates', async (t) => {
  const { directory, services, deps, prepare, root, exec } = await fixture(t);
  const history = [];
  services.subprocess.resolveExecutable = (name) => '/system/' + name;
  services.approval.request = (req) => {
    assert.equal(req.agent, exec.agent);
    assert.equal(req.callId, exec.callId);
    assert.ok(req.reason.includes(directory));
    assert.match(req.reason, /npm.*sherpa.*Whisper.*编码器/);
    assert.doesNotMatch(req.reason, /词表|解码器|Zipformer|ffprobe/);
    history.push('approval');
    return 'allowed-once';
  };
  const specs = modelAssets(directory, 'transcribe');
  const encoder = Buffer.from('encoder');
  const tokens = Buffer.from('tokens');
  const decoder = Buffer.from('already expanded');
  deps.models = { encoder: fixtureAsset(specs.encoder, encoder), tokens: fixtureAsset(specs.tokens, tokens),
    decoder: fixtureAsset(specs.decoder, decoder) };
  const legacy = path.join(root, specs.tokens.parts[0]);
  await mkdir(path.dirname(legacy), { recursive: true });
  await writeFile(legacy, tokens);
  await mkdir(path.dirname(specs.decoder.target), { recursive: true });
  assert.equal(path.basename(specs.decoder.target), 'whisper-base-decoder-int8-9759d217388a01b3.onnx');
  await writeFile(specs.decoder.target, decoder);
  deps.install = async (dir) => {
    history.push('npm');
    const runtime = path.join(dir, 'audio-reader-models', 'runtime', 'node_modules', 'sherpa-onnx-node');
    await mkdir(runtime, { recursive: true });
    await writeFile(path.join(runtime, 'index.js'), '');
    await writeFile(path.join(runtime, 'sherpa-onnx.node'), '');
  };
  deps.download = async (url) => {
    history.push(url);
    return new Response(encoder);
  };
  const [first, second] = await Promise.all([prepare('transcribe', true), prepare('transcribe', true)]);
  assert.deepEqual(first.files, second.files);
  assert.deepEqual(history, ['approval', 'npm', READER_SOURCE + specs.encoder.parts[0]]);

  deps.root = path.join(directory, 'plugin-v2');
  deps.install = deps.download = services.approval.request = assert.fail;
  const after = await prepare('transcribe');
  assert.equal(after.runtime, first.runtime);
  for (const [name, expected] of Object.entries({ tokens, encoder, decoder })) {
    assert.equal(after.files[name], specs[name].target);
    assert.deepEqual(await readFile(after.files[name]), expected);
  }
});

test('split gzip assets are verified before publication and corrupt or interrupted downloads leave no partial file', async (t) => {
  const { base, directory, signal } = await fixture(t);
  const data = Buffer.from('decoder content');
  const spec = fixtureAsset(modelAssets(directory, 'transcribe').decoder, data);
  const open = (bytes) => {
    const compressed = gzipSync(bytes);
    return (part) => [part === spec.parts[0] ? compressed.subarray(0, 5) : compressed.subarray(5)];
  };
  await assert.rejects(writeAsset(spec, open(Buffer.alloc(data.length)), signal), /校验失败/);
  await assert.rejects(writeAsset(spec, () => { throw new Error('interrupted'); }, signal), /interrupted/);
  assert.deepEqual(await readdir(path.dirname(spec.target)), []);
  await writeAsset(spec, open(data), signal);
  assert.deepEqual(await readFile(spec.target), data);
  assert.equal(await writeAsset(spec, assert.fail, signal), spec.target);
  assert.deepEqual(await readdir(base), ['mo-anything']);
});
