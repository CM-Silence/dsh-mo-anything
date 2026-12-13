import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { decodePng, pngHeaderOf } from '../lib/png-scale.js';
import { videoReadTool } from '../lib/video-read-tool.js';
import { readVideoReferences } from '../lib/video-references.js';

const ffmpeg = process.env.MO_VIDEO_FFMPEG || process.env.FFMPEG_PATH || 'ffmpeg';
const ffprobe = process.env.MO_VIDEO_FFPROBE || process.env.FFPROBE_PATH || 'ffprobe';
const haveFfmpeg = [ffmpeg, ffprobe].every((program) => spawnSync(program, ['-version'], { windowsHide: true }).status === 0);

function fixture(args, file) {
  const result = spawnSync(ffmpeg, ['-v', 'error', '-nostdin', ...args,
    '-c:v', 'mpeg4', '-threads:v', '1', '-g', '40', '-output_ts_offset', '5', file], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
}

function setup(cwd, { vision = true, maxImagesPerMessage = 4 } = {}) {
  let routeChecks = 0;
  const saved = [];
  const services = {
    workingDirectory: { ensure: () => cwd },
    fs: {
      resolve(input, options) {
        assert.equal(options.cwd, cwd);
        return path.resolve(options.cwd, input);
      },
      async stat(target) { return { type: (await stat(target)).isFile() ? 'file' : 'directory', version: 'test' }; },
      processPath: (target) => target
    },
    llm: { resolveModelInfo(provider, model) {
      assert.equal(provider, 'routed');
      assert.equal(model, 'chat');
      routeChecks++;
      return { inputModalities: vision ? ['text', 'image'] : ['text'] };
    } },
    attachments: {
      imageLimits: { mediaTypes: ['image/png'], maxImageDimension: 200, maxImagePixels: 18_000,
        maxImageBytes: 20_000, maxMessageImageBytes: 30_000, maxImagesPerMessage },
      async saveImage({ data, mediaType, name }) {
        const { width, height } = pngHeaderOf(data);
        assert.equal(mediaType, 'image/png');
        assert.ok(width <= 200 && height <= 200 && width * height <= 18_000);
        assert.ok(data.length <= 20_000);
        saved.push(data);
        return { id: String(saved.length), mediaType, name };
      }
    }
  };
  const tool = videoReadTool({ get: (name) => services[name] }, {
    directory: cwd, cwd: () => cwd, makeSignal: (exec, ms) => exec.signal || AbortSignal.timeout(ms)
  });
  const exec = { agent: { options: { provider: 'default', model: 'fallback' },
    session: { requestHeader: () => ({ config: { provider: 'routed', model: 'chat' } }) } } };
  const run = async (args) => {
    const result = await tool.execute(args, exec);
    const blocks = tool.output.render(args, result);
    return { result, blocks, summary: JSON.parse(blocks[0].text) };
  };
  return { run, saved, checks: () => routeChecks };
}

test('video reading uses real playback timestamps and bounded DSH image attachments', { skip: !haveFfmpeg && 'FFmpeg and ffprobe are required' }, async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'mo-video-read-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const input = 'scene cut & 中文.mp4';
  fixture(['-f', 'lavfi', '-i', 'color=black:size=160x90:rate=10:duration=3.3',
    '-f', 'lavfi', '-i', 'color=white:size=160x90:rate=10:duration=4.7',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0', '-an'], path.join(cwd, input));

  const { run, saved, checks } = setup(cwd);
  const probe = await run({ input, mode: 'probe' });
  assert.deepEqual(probe.summary, { mode: 'probe', video: { start: 0, duration: 8, width: 160,
    height: 90, fps: 10, hasAudio: false, hasSubtitles: false } });
  assert.equal(probe.blocks.length, 1);
  assert.equal(checks(), 0);

  const scan = await run({ input, from: 1, to: 7, samples: 4 });
  assert.equal(scan.summary.sampling, 'scene+uniform');
  assert.deepEqual(scan.summary.range, [1, 7]);
  assert.deepEqual(scan.summary.times, [1.7, 3.4, 4.7, 6.2]);
  assert.equal(scan.summary.sheet, undefined);
  assert.deepEqual(scan.blocks.slice(1), [{ type: 'image', attachment: scan.result.sheet }]);

  const details = await run({ input, times: [3.32, 3.29, 8, 3.32] });
  assert.deepEqual(details.summary.frames, [{ at: 3.3, requestedAt: 3.32 }, { at: 3.2, requestedAt: 3.29 }, { at: 7.9, requestedAt: 8 }]);
  assert.equal(details.blocks.length, 4);
  assert.equal(saved.length, 4);
  assert.equal(checks(), 2);
  assert.ok(saved.slice(1).reduce((total, data) => total + data.length, 0) <= 30_000);
  assert.ok(decodePng(saved[1]).rgba[0] > 230);
  assert.ok(decodePng(saved[2]).rgba[0] < 25);

  const shared = await run({ input, times: [3.3, 3.31, 3.32] });
  assert.deepEqual(shared.summary.frames, [3.3, 3.31, 3.32].map((requestedAt) => ({ at: 3.3, requestedAt, imageIndex: 1 })));
  assert.equal(shared.blocks.length, 2);
  assert.equal(saved.length, 5);

  const localRef = { supportsLocal: true, formats: ['mp4'], maxLocalBytes: 1024 * 1024, maxLocalTotalBytes: 2 * 1024 * 1024 };
  const referencePath = path.join(cwd, input);
  await assert.rejects(() => readVideoReferences([referencePath], { ...localRef, maxSeconds: 7 }, AbortSignal.timeout(10_000), cwd), /单段参考视频时长/);
  await assert.rejects(() => readVideoReferences([referencePath, referencePath], { ...localRef, maxTotalSeconds: 15 }, AbortSignal.timeout(10_000), cwd), /本地参考视频总时长/);

  const textOnly = setup(cwd, { vision: false });
  assert.equal((await textOnly.run({ input, mode: 'probe' })).blocks.length, 1);
  await assert.rejects(() => textOnly.run({ input }), /支持图片输入/);
  assert.equal(textOnly.saved.length, 0);
  await assert.rejects(() => run({ input: 'https://example.com/video.mp4', mode: 'probe' }), /本地文件/);
  await assert.rejects(() => run({ input: '.', mode: 'probe' }), /普通文件/);
  await assert.rejects(() => run({ input, times: [1, 2, 3, 4, 5] }), /1 至 4/);
  const oneImage = setup(cwd, { maxImagesPerMessage: 1 });
  await assert.rejects(() => oneImage.run({ input, times: [1, 2] }), /最多回传 1 张/);
});

test('precise video reading returns the held frame in a sparse variable-rate clip', { skip: !haveFfmpeg && 'FFmpeg and ffprobe are required' }, async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'mo-video-read-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const input = 'variable.mp4';
  fixture(['-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=10:duration=5',
    '-vf', "select='eq(n,0)+eq(n,20)+eq(n,49)'", '-fps_mode', 'vfr'], path.join(cwd, input));
  const { run } = setup(cwd);
  const result = await run({ input, times: [1, 4] });
  assert.deepEqual(result.summary.frames, [{ at: 0, requestedAt: 1 }, { at: 2, requestedAt: 4 }]);
  const scan = await run({ input, from: 3, to: 4 });
  assert.deepEqual(scan.summary.range, [3, 4]);
  assert.deepEqual(scan.summary.times, [2]);
});
