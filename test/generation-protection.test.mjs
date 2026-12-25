import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { saveMedia } from '../lib/media-plugin.js';
import { findMediaExecutable, mediaProcessRunner } from '../lib/local-media.js';
import { RECOVERY_NOTICE } from '../lib/generation-protection.js';

for (const kind of ['audio', 'video']) {
  test('断流后封装可播放的' + kind + '片段并清理缓存', async (t) => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), 'mo-recovery-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const signal = AbortSignal.timeout(30000);
    for (const tool of ['ffmpeg', 'ffprobe']) {
      if (!await findMediaExecutable(tool, cwd, undefined, signal)) return t.skip(tool + ' unavailable');
    }
    const run = mediaProcessRunner({ cwd, signal, cacheDirectory: cwd });
    const audio = kind === 'audio';
    const extension = audio ? 'wav' : 'mp4';
    const { data } = await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i',
      audio ? 'sine=duration=1' : 'color=size=64x64:duration=2', ...(audio ? [] :
        ['-c:v', 'mpeg4', '-g', '5', '-movflags', 'frag_keyframe+empty_moov']), '-f', extension, 'pipe:1']);
    const stream = () => new ReadableStream({
      start(controller) { controller.enqueue(data.subarray(0, Math.floor(data.length * 0.8))); },
      pull(controller) { controller.error(Object.assign(new Error('interrupted'), { code: 'media_network' })); }
    });
    await assert.rejects(saveMedia(cwd, { stream: stream(), extension }, kind, signal, false), /interrupted/);
    const saved = await saveMedia(cwd, { stream: stream(), extension }, kind, signal, { cacheDirectory: cwd });
    assert.equal(saved.note, RECOVERY_NOTICE);
    assert.deepEqual((await readdir(cwd)).filter(name => name !== 'media-tools'), [path.basename(saved.path)]);
    await run('ffmpeg', ['-v', 'error', '-xerror', '-i', saved.path, '-f', 'null', '-']);
  });
}
