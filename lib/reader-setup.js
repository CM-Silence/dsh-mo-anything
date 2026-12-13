import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';
import { createImageQueue } from './image-queue.js';
import { findMediaExecutable, mediaDirectory } from './local-media.js';
import { request } from './net.js';
import { localAsset, pluginRoot, writeAsset } from './reader-file.js';
import { modelAssets, READER_SOURCE, toolAssets } from './reader-manifest.js';

const version = '1.13.8';
const native = `sherpa-onnx-${process.platform === 'win32' ? 'win' : process.platform}-${process.arch}`;
const modelParts = { encoder: '编码器', tokens: '词表', decoder: '解码器', model: '权重', labels: '标签' };
const installs = createImageQueue({ concurrency: 1, maxWaiting: 4, taskLabel: '读取组件安装' });
const runtimeDir = (directory) => path.join(directory, 'audio-reader-models', 'runtime');

export const readerInstallParameter = {
  type: 'boolean',
  description: 'Omit on first read. If dependencies are missing, retry with true to ask the user through DSH. Only explicit approval installs the listed components. Never bypass a refusal.'
};
export const INSTALL_TIMEOUT = 600_000;

function findRuntime(directory, root) {
  for (const base of [runtimeDir(directory), root]) {
    try {
      const entry = base === root ? 'sherpa-onnx-node' : path.join(base, 'node_modules', 'sherpa-onnx-node');
      const runtime = createRequire(path.join(base, 'package.json')).resolve(entry);
      if (!existsSync(runtime)) continue;
      const folder = path.dirname(runtime);
      // npm can install the JS wrapper even if the optional native package failed.
      if (['.', path.join('..', native), path.join('node_modules', native)]
        .some((dir) => existsSync(path.join(folder, dir, 'sherpa-onnx.node')))) return runtime;
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error;
    }
  }
}

async function installRuntime(directory, signal) {
  const cwd = runtimeDir(directory);
  await mkdir(cwd, { recursive: true, mode: 0o700 });
  // Fixed package names only. Never run lifecycle scripts or change the host's dependencies.
  const args = ['install', '--prefix', '.', '--ignore-scripts', '--no-save', '--no-package-lock', '--no-audit',
    '--no-fund', '--omit=optional', `sherpa-onnx-node@${version}`, `${native}@${version}`];
  const options = { cwd, windowsHide: true, signal };
  try {
    if (process.platform === 'win32') {
      await promisify(execFile)('cmd.exe', ['/d', '/c', 'npm.cmd', ...args], options);
    } else {
      await promisify(execFile)('npm', args, options);
    }
  } catch (error) {
    signal.throwIfAborted();
    throw new Error('安装 sherpa-onnx 失败，请检查本机的 npm 命令和软件源连接。', { cause: error });
  }
}

async function inspect({ directory, mode, subprocess, signal, root, models }) {
  const missing = [];
  const assets = new Map();
  const commands = new Map();
  for (const tool of mode === 'probe' ? ['ffprobe'] : ['ffprobe', 'ffmpeg']) {
    const command = await findMediaExecutable(tool, directory, subprocess, signal, root);
    if (command) {
      commands.set(tool, command);
      continue;
    }
    const files = toolAssets(directory, tool);
    if (!files.length) throw new Error(`当前平台没有可用的 ${tool} 安装包。请先征得用户同意，再配置系统 FFmpeg。`);
    missing.push(tool);
    for (const asset of files) assets.set(asset.target, asset);
  }
  const files = {};
  let runtime;
  let needsRuntime = false;
  if (mode === 'events' || mode === 'transcribe') {
    runtime = findRuntime(directory, root);
    needsRuntime = !runtime;
    if (needsRuntime) missing.push(`sherpa-onnx-node@${version}`);
    const model = mode === 'events' ? 'Zipformer Small INT8' : 'Whisper Base INT8';
    const parts = [];
    for (const [key, asset] of Object.entries(models)) {
      files[key] = await localAsset(asset, signal, root);
      if (!files[key]) {
        parts.push(modelParts[key]);
        assets.set(asset.target, asset);
      }
    }
    if (parts.length) missing.push(`${model}（${parts.join('、')}）`);
  }
  return { commands, runtime, files, missing, assets, needsRuntime };
}

export async function prepareReader(ctx, exec, { directory, mode, requestInstall, signal },
  { root = pluginRoot, download = request, install = installRuntime, models } = {}) {
  directory = mediaDirectory(directory);
  const options = { directory, mode, subprocess: ctx.get?.('subprocess'), signal, root,
    models: models ?? modelAssets(directory, mode) };
  // Both readers share FFmpeg. Recheck after queueing so overlapping requests reuse the first installation.
  const release = requestInstall === true ? await installs.acquire(signal) : undefined;
  try {
    const plan = await inspect(options);
    signal.throwIfAborted();
    if (!plan.missing.length) return plan;
    const list = plan.missing.join('、');
    if (requestInstall !== true) {
      throw new Error(`缺少本地读取组件：${list}。尚未下载。请用原参数加 request_install:true 重试，由 DSH 先向用户询问。同意后仅安装缺失项到 ${directory}，拒绝或取消则停止。不要自行下载。`);
    }
    const approval = ctx.get?.('approval');
    if (!exec.agent || !approval?.request) throw new Error('当前宿主无法请求用户授权，未安装任何组件。请停止安装。');
    const sources = [plan.assets.size && 'GitHub', plan.needsRuntime && 'npm'].filter(Boolean).join(' 和 ');
    const outcome = await approval.request({
      agent: exec.agent, callId: exec.callId, toolName: exec.name, signal,
      reason: `本次读取需要从 ${sources} 安装 ${list} 到 ${directory}。媒体文件留在本机。是否允许安装并继续读取？`
    });
    signal.throwIfAborted();
    if (outcome !== 'allowed-once') throw new Error('本次安装未获用户授权。未下载读取组件，请停止，不要重复申请或改用其他方式安装。');
    if (plan.needsRuntime) await install(directory, signal);
    for (const asset of plan.assets.values()) {
      await writeAsset(asset, async (part) => {
        const response = await download(READER_SOURCE + part, { signal, redirect: 'error', headers: { 'Accept-Encoding': 'identity' } });
        if (!response.ok || !response.body) {
          await response.body?.cancel();
          throw new Error(`下载 ${part} 失败 (HTTP ${response.status})。`);
        }
        return response.body;
      }, signal);
    }
    const ready = await inspect(options);
    if (ready.missing.length) throw new Error('安装后仍缺少读取组件：' + ready.missing.join('、'));
    return ready;
  } finally {
    release?.();
  }
}
