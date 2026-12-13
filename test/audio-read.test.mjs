import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { audioReadTool } from '../lib/audio-read-tool.js';

const ffmpeg = process.env.MO_VIDEO_FFMPEG || process.env.FFMPEG_PATH || 'ffmpeg';
const ffprobe = process.env.MO_VIDEO_FFPROBE || process.env.FFPROBE_PATH || 'ffprobe';
const haveFfmpeg = [ffmpeg, ffprobe].every((program) => spawnSync(program, ['-version'], { windowsHide: true }).status === 0);

function runtimeInstalled() {
  try { return Boolean(createRequire(import.meta.url).resolve('sherpa-onnx-node')); }
  catch { return false; }
}

test('installing or updating the plugin does not install local reader dependencies', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(!pkg.files.some((file) => /^(audio-models|vendor)/.test(file)));
  assert.equal(pkg.dependencies?.['sherpa-onnx-node'], undefined);
  assert.equal(pkg.optionalDependencies?.['sherpa-onnx-node'], undefined);
  assert.equal(pkg.scripts.postinstall, undefined);
});

test('audio reading probes, tags and transcribes bounded ranges using available local assets', { skip: !haveFfmpeg }, async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mo-audio-read-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const input = '带音轨的素材 & test.mp4';
  const video = spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=black:size=64x64:duration=4',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000:duration=4', '-c:v', 'mpeg4', '-c:a', 'aac',
    '-threads', '1', path.join(directory, input)], { windowsHide: true, encoding: 'utf8' });
  assert.equal(video.status, 0, video.error?.message ?? video.stderr);
  const tool = audioReadTool({ effect: (start) => t.after(start()) },
    { directory, cwd: () => directory, makeSignal: () => AbortSignal.timeout(30_000) });
  const probe = await tool.execute({ input, mode: 'probe' });
  assert.equal(probe.audio.sampleRate, 16000);
  assert.equal(probe.audio.channels, 1);
  assert.equal(probe.audio.codec, 'aac');
  assert.deepEqual(JSON.parse(tool.output.render({}, probe)[0].text), probe);
  await assert.rejects(() => tool.execute({ input, from: 2, to: 1 }), /有效的音频时间区间/);
  await assert.rejects(() => tool.execute({ input: 'https://example.com/sound.mp3' }), /本地音频/);

  if (runtimeInstalled() && existsSync(new URL('../audio-models/zipformer-small-int8/model.int8.onnx', import.meta.url))) {
    const tagged = await tool.execute({ input, mode: 'events', from: 0.5, to: 3 });
    assert.equal(tagged.range[0], 0.5);
    assert.ok(Math.abs(tagged.range[1] - 3) < 0.02, 'reported end follows the decoded AAC samples');
    assert.equal(tagged.partial, false);
    assert.ok(tagged.events.length <= 24);
    assert.ok(tagged.events.every(({ from, to }) => from >= 0.5 && to <= 3));
  }
  if (runtimeInstalled() && existsSync(new URL('../audio-models/whisper-base-int8/base-encoder.int8.onnx', import.meta.url))) {
    const transcript = await tool.execute({ input, mode: 'transcribe', from: 0, to: 1, language: 'en' });
    assert.equal(transcript.mode, 'transcribe');
    assert.ok(Array.isArray(transcript.segments));
    assert.equal(transcript.range[0], 0);
    assert.ok(Math.abs(transcript.range[1] - 1) <= 1024 / 16000, 'decoded end is within one AAC frame');
  }
});
