import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { materializeGzip } from './bundled-asset.js';

const overrides = {
  ffmpeg: ['MO_VIDEO_FFMPEG', 'FFMPEG_PATH'],
  ffprobe: ['MO_VIDEO_FFPROBE', 'FFPROBE_PATH']
};
const platform = `${process.platform}-${process.arch}`;
const mediaBin = fileURLToPath(new URL(`../vendor/ffmpeg/bin/${platform}/`, import.meta.url));

async function mediaExecutables(tool, cacheDirectory, signal) {
  const override = overrides[tool].map((name) => process.env[name]).find(Boolean);
  if (override) return [override];

  if (process.platform === 'win32') {
    const bundled = path.join(mediaBin, `${tool}.exe`);
    return existsSync(bundled) ? [bundled, tool] : [tool];
  }

  const manifest = path.join(mediaBin, 'manifest.json');
  if (!existsSync(manifest)) return [tool];
  try {
    const { [tool]: { bytes, sha256 } } = JSON.parse(await readFile(manifest, 'utf8'));
    const cache = cacheDirectory ?? path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'mo-anything');
    const target = path.resolve(cache, 'media-tools', `${tool}-${sha256.slice(0, 16)}`);
    const file = await materializeGzip({ parts: [path.join(mediaBin, `${tool}.gz`)], target, bytes, sha256,
      executable: true }, signal);
    return [file, tool];
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error(`无法展开内置 ${tool}。请检查插件安装和缓存目录权限。`, { cause: error });
  }
}

const unavailable = (error) => error.code === 'ENOENT' || error.name === 'SubprocessExecutableNotFoundError';

async function resolveExecutable(candidates, subprocess, signal) {
  for (const candidate of candidates) {
    try {
      const found = await subprocess.resolveExecutable(candidate, undefined, signal);
      if (found) return found;
    } catch (error) {
      if (!unavailable(error)) throw error;
    }
  }
  throw Object.assign(new Error('Executable unavailable'), { code: 'ENOENT' });
}

async function collect(stream, limit, tail, terminate) {
  if (!stream) return { bytes: Buffer.alloc(0), truncated: false };
  // A seek can decode several frames. Retain only the last full raster and the tail of diagnostics.
  if (tail) {
    const buffer = Buffer.allocUnsafe(limit);
    let offset = 0;
    let total = 0;
    for await (const chunk of stream) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += bytes.length;
      if (bytes.length >= limit) {
        bytes.copy(buffer, 0, bytes.length - limit);
        offset = 0;
      } else {
        const first = Math.min(bytes.length, limit - offset);
        bytes.copy(buffer, offset, 0, first);
        bytes.copy(buffer, 0, first);
        offset = (offset + bytes.length) % limit;
      }
    }
    const bytes = total <= limit ? buffer.subarray(0, total)
      : offset ? Buffer.concat([buffer.subarray(offset), buffer.subarray(0, offset)], limit) : buffer;
    return { bytes, truncated: total > limit };
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) {
      terminate();
      throw new Error('媒体读取进程的输出超过大小上限。');
    }
    chunks.push(chunk);
  }
  return { bytes: Buffer.concat(chunks, size), truncated: false };
}

export function mediaProcessRunner({ cwd, signal, subprocess, cacheDirectory }) {
  const commands = new Map();
  return async (tool, args, { output = 128 * 1024, lastFrame = false, diagnostics = 64 * 1024, deadline = signal } = {}) => {
    deadline?.throwIfAborted();
    let child;
    let exit;
    let terminate;
    try {
      if (!commands.has(tool)) {
        const candidates = await mediaExecutables(tool, cacheDirectory, deadline);
        const command = subprocess ? await resolveExecutable(candidates, subprocess, deadline) : candidates[0];
        commands.set(tool, command);
      }
      const command = commands.get(tool);
      deadline?.throwIfAborted();
      if (subprocess) {
        child = subprocess.spawn({ argv: [command, ...args], cwd, signal: deadline, graceMs: 1000,
          stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' }, env: { LC_ALL: 'C', FFREPORT: undefined } });
        exit = child.done.then(({ exitCode }) => exitCode);
        terminate = () => child.terminate();
      } else {
        const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(path|systemroot|windir|temp|tmp|tmpdir|ld_library_path)$/i.test(key)));
        child = spawn(command, args, { cwd, signal: deadline, windowsHide: true,
          env: { ...env, LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'pipe'] });
        exit = new Promise((resolve, reject) => {
          let failure;
          child.once('error', (error) => { failure = error; });
          child.once('close', (code) => { if (failure) reject(failure); else resolve(code); });
        });
        terminate = () => child.kill();
      }
      const results = await Promise.allSettled([
        exit, collect(child.stdout, output, lastFrame, terminate), collect(child.stderr, diagnostics, true, terminate)
      ]);
      deadline?.throwIfAborted();
      for (const result of results) if (result.status === 'rejected') throw result.reason;
      const [code, stdout, stderr] = results.map((result) => result.value);
      const log = stderr.bytes.toString('utf8');
      if (code !== 0) {
        const detail = log.trim().split(/\r?\n/).slice(-3).join('\n').slice(-600);
        throw new Error(`${tool} 无法读取该媒体文件${detail ? '\n' + detail : '。'}`);
      }
      return { data: stdout.bytes, log, logTruncated: stderr.truncated };
    } catch (error) {
      deadline?.throwIfAborted();
      if (unavailable(error)) {
        throw new Error(`找不到 ${tool}。请核对插件安装包中的媒体工具，或使用系统 PATH 和环境变量指定此平台的 FFmpeg。`, { cause: error });
      }
      throw error;
    }
  };
}

export async function probeMediaDuration(input, kind, run) {
  const { data } = await run('ffprobe', [
    '-v', 'error', '-max_alloc', '134217728', '-protocol_whitelist', 'file,pipe',
    '-format_whitelist', 'wav,mp3,flac,aac,ogg,mov,mp4,m4a,3gp,3g2,mj2,matroska,webm',
    '-select_streams', kind === 'audio' ? 'a' : 'v',
    '-show_entries', 'format=duration:stream=duration', '-of', 'json', '-i', input
  ]);
  const { format, streams = [] } = JSON.parse(data.toString('utf8'));
  if (!streams.length) return undefined;
  const valid = (value) => Number.isFinite(value) && value > 0;
  const duration = Number(format?.duration);
  return valid(duration) ? duration : streams.map((stream) => Number(stream.duration)).filter(valid).sort((a, b) => b - a)[0];
}

export async function resolveMediaInput(ctx, host, exec, input, signal) {
  const workingDirectory = exec.agent && await ctx.get?.('workingDirectory')?.ensure?.(exec.agent, signal);
  const cwd = workingDirectory || host.cwd(exec);
  const fs = ctx.get?.('fs');
  if (fs?.resolve && fs.stat && fs.processPath) {
    const target = await fs.resolve(input, { ...(cwd && { cwd }), signal });
    const info = await fs.stat(target, signal);
    if (info?.type !== 'file') throw new Error('媒体路径必须指向存在的普通文件。');
    ctx.emit?.('fs/observed', target, { kind: 'present', version: info.version }, exec);
    const file = fs.processPath(target);
    return { file, cwd: cwd || path.dirname(file) };
  }
  if (exec?.agent) throw new Error('当前宿主没有可用的文件系统服务，无法读取媒体附件。');
  const file = path.resolve(cwd || process.cwd(), input);
  if (!(await stat(file)).isFile()) throw new Error('媒体路径必须指向存在的普通文件。');
  return { file, cwd: cwd || path.dirname(file) };
}
