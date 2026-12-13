import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createGunzip } from 'node:zlib';
import { mediaProcessRunner, probeMediaDuration } from '../lib/local-media.js';
import { probeVideo } from '../lib/video-read.js';
import { toolAssets } from '../lib/reader-manifest.js';

const posixTargets = {
  'linux-x64': { elfMachine: 62 },
  'linux-arm64': { elfMachine: 183 },
  'darwin-x64': { machoCpu: 0x01000007 },
  'darwin-arm64': { machoCpu: 0x0100000c }
};
const platform = `${process.platform}-${process.arch}`;
const legacy = new URL('../vendor/ffmpeg/bin/', import.meta.url);
const installed = existsSync(new URL(platform + (process.platform === 'win32' ? '/ffmpeg.exe' : '/ffmpeg.gz'), legacy));

test('reader manifests pin the required files for each supported platform', () => {
  for (const platform of ['win32-x64', ...Object.keys(posixTargets)]) {
    for (const tool of ['ffmpeg', 'ffprobe']) {
      const assets = toolAssets('cache', tool, platform);
      assert.equal(assets.filter((file) => file.executable).length, 1);
      for (const asset of assets) {
        assert.match(asset.sha256, /^[a-f0-9]{64}$/);
        assert.ok(asset.bytes > 0);
        assert.ok(asset.parts[0].startsWith(`vendor/ffmpeg/bin/${platform}/`));
      }
    }
  }
  assert.deepEqual(toolAssets('cache', 'ffprobe', 'unsupported'), []);
});

test('legacy media binaries match the pinned platform and cache keys', {
  skip: ![...Object.keys(posixTargets), 'win32-x64'].every((p) => existsSync(new URL(p + '/', legacy)))
}, async () => {
  const base = legacy;
  for (const tool of ['ffmpeg', 'ffprobe']) {
    const pe = await readFile(new URL(`win32-x64/${tool}.exe`, base));
    assert.equal(pe.toString('ascii', 0, 2), 'MZ');
    const peHeader = pe.readUInt32LE(0x3c);
    assert.equal(pe.toString('latin1', peHeader, peHeader + 4), 'PE\0\0');
    assert.equal(pe.readUInt16LE(peHeader + 4), 0x8664);
  }
  for (const [target, { elfMachine, machoCpu }] of Object.entries(posixTargets)) {
    const directory = new URL(`${target}/`, base);
    for (const tool of ['ffmpeg', 'ffprobe']) {
      const source = createReadStream(new URL(`${tool}.gz`, directory));
      const stream = source.pipe(createGunzip());
      source.once('error', (error) => stream.destroy(error));
      const hash = createHash('sha256');
      let header;
      let bytes = 0;
      for await (const chunk of stream) {
        header ??= chunk.subarray(0, 32);
        hash.update(chunk);
        bytes += chunk.length;
      }
      const [spec] = toolAssets('cache', tool, target);
      assert.equal(bytes, spec.bytes);
      assert.equal(hash.digest('hex'), spec.sha256);
      if (elfMachine) {
        assert.equal(header.readUInt32LE(0), 0x464c457f);
        assert.equal(header[4], 2);
        assert.equal(header.readUInt16LE(18), elfMachine);
      } else {
        assert.equal(header.readUInt32LE(0), 0xfeedfacf);
        assert.equal(header.readUInt32LE(4), machoCpu);
        assert.equal(header.readUInt32LE(12), 2);
      }
    }
  }
});

test('legacy media tools probe, decode and resample without system FFmpeg', { skip: !installed }, async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mo-media-bundle-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  const keys = [pathKey, 'MO_VIDEO_FFMPEG', 'MO_VIDEO_FFPROBE', 'FFMPEG_PATH', 'FFPROBE_PATH'];
  const previous = keys.map((key) => process.env[key]);
  for (const key of keys) delete process.env[key];
  process.env[pathKey] = directory;
  t.after(() => keys.forEach((key, index) => {
    if (previous[index] === undefined) delete process.env[key];
    else process.env[key] = previous[index];
  }));

  const run = mediaProcessRunner({ cwd: directory, cacheDirectory: directory, signal: AbortSignal.timeout(15_000) });
  const file = path.join(directory, '片段 & 声音.mp4');
  await run('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'testsrc2=size=96x64:rate=5:duration=1',
    '-f', 'lavfi', '-i', 'sine=sample_rate=48000:duration=1', '-c:v', 'mpeg4', '-c:a', 'aac', file]);
  const metadata = await probeVideo(file, run);
  assert.equal(metadata.width, 96);
  assert.equal(metadata.height, 64);
  assert.equal(metadata.hasAudio, true);
  assert.equal(await probeMediaDuration(file, 'video', run), 1);
  const audioFile = path.join(directory, '声音.wav');
  await run('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'sine=sample_rate=16000:duration=1.25', audioFile]);
  assert.equal(await probeMediaDuration(audioFile, 'audio', run), 1.25);
  assert.equal(await probeMediaDuration(audioFile, 'video', run), undefined);
  const { data: frame } = await run('ffmpeg', ['-v', 'error', '-i', file, '-an', '-frames:v', '1',
    '-vf', 'scale=48:32', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1']);
  assert.equal(frame.length, 48 * 32 * 3);
  const { data: pcm } = await run('ffmpeg', ['-v', 'error', '-i', file, '-vn', '-t', '0.5', '-ac', '1',
    '-ar', '16000', '-f', 'f32le', 'pipe:1']);
  assert.equal(pcm.length, 8000 * Float32Array.BYTES_PER_ELEMENT);
  if (Object.hasOwn(posixTargets, platform)) {
    const files = (await readdir(path.join(directory, 'media-tools'))).sort();
    assert.equal(files.length, 2);
    assert.match(files[0], /^ffmpeg-[\da-f]{16}$/);
    assert.match(files[1], /^ffprobe-[\da-f]{16}$/);
  }
});
