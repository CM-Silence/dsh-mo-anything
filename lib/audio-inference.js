import { fork } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const worker = fileURLToPath(new URL('./audio-read-worker.js', import.meta.url));
const IDLE_MS = 30_000;

function runtimeEnv(runtime) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(path|systemroot|windir|temp|tmp|tmpdir)$/i.test(key)));
  const libraryVar = { darwin: 'DYLD_LIBRARY_PATH', linux: 'LD_LIBRARY_PATH' }[process.platform];
  if (libraryVar) {
    const resolveNative = createRequire(runtime);
    const native = `sherpa-onnx-${process.platform}-${process.arch}`;
    const locations = [path.join(path.dirname(runtime), 'lib')];
    try { locations.unshift(path.dirname(resolveNative.resolve(`${native}/package.json`))); } catch { /* platform packaging varies */ }
    env[libraryVar] = [...locations, process.env[libraryVar]].filter(Boolean).join(path.delimiter);
  }
  return env;
}

function launch(key, runtime) {
  const child = fork(worker, [], { env: runtimeEnv(runtime), windowsHide: true, execArgv: [],
    serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  const process = { key, child, diagnostics: '', idle: undefined, closing: false };
  child.stderr.on('data', (chunk) => { process.diagnostics = (process.diagnostics + chunk.toString()).slice(-800); });
  child.on('error', (error) => { process.diagnostics = error.message; });
  process.closed = new Promise((resolve) => child.once('close', () => {
    clearTimeout(process.idle);
    process.closing = true;
    resolve();
  }));
  return process;
}

function stop(process) {
  clearTimeout(process.idle);
  if (!process.closing) {
    process.closing = true;
    process.child.kill();
  }
  return process.closed;
}

function reference({ child }, method) {
  child[method]();
  child.channel?.[method]?.();
  child.stderr?.[method]?.();
}

/** One resident model per reader. The caller serializes requests. */
export function createAudioInference(ctx) {
  let current;
  ctx.effect?.(() => () => { if (current) void stop(current); }, 'mo-anything: audio inference');

  return async (request, signal) => {
    signal.throwIfAborted();
    const key = JSON.stringify([request.mode, request.files, request.mode === 'transcribe' ? request.language : null]);
    if (current && (current.closing || current.key !== key)) {
      reference(current, 'ref');
      await stop(current);
      current = undefined;
    }
    signal.throwIfAborted();
    let runtime;
    try { runtime = require.resolve('sherpa-onnx-node'); }
    catch (error) { throw new Error('当前插件安装缺少 sherpa-onnx 本地运行时。请检查插件依赖是否安装完整。', { cause: error }); }
    const process = current ??= launch(key, runtime);
    const { child } = process;
    clearTimeout(process.idle);
    reference(process, 'ref');

    try {
      return await new Promise((resolve, reject) => {
        const finish = (error, result) => {
          signal.removeEventListener('abort', abort);
          child.removeListener('message', message);
          child.removeListener('close', closed);
          if (error) reject(error);
          else resolve(result);
        };
        const abort = () => { void stop(process); }; // Rejection waits for close so a new model cannot overlap teardown.
        const closed = () => finish(signal.aborted ? signal.reason
          : new Error(`本地音频模型进程未返回结果。${process.diagnostics.trim()}`));
        const message = ({ error, result }) => {
          if (signal.aborted) return;
          finish(error ? new Error('本地音频模型运行失败。' + error) : null, result);
        };
        signal.addEventListener('abort', abort, { once: true });
        child.once('close', closed);
        child.once('message', message);
        child.send({ ...request, runtime }, (error) => {
          if (error) { process.diagnostics = error.message; void stop(process); }
        });
      });
    } catch (error) {
      await stop(process);
      current = undefined;
      throw error;
    } finally {
      if (!process.closing) {
        process.idle = setTimeout(() => { void stop(process); }, IDLE_MS);
        process.idle.unref();
        reference(process, 'unref');
      }
    }
  };
}
