/**
 * 更新状态服务：把「检查 npm → 有没有新版 → 装哪个版本 → 装完没有」
 * 收成一个有状态对象，路由和启动预热都只跟它打交道。
 *
 * 从镜像检测新版，安装仍使用 npm 版本规格，并指定同一个镜像。
 *
 * 自我更新有个绕不开的坑：装新版本时插件自己会被卸载，这次调用等不到结果。
 * 所以状态靠标记文件 + 当前版本号事后判定，见 hydrate()。
 */
import { randomUUID } from 'node:crypto';
import {
  classifySource, clearMarker, compareVersions, fetchChangelogNotes, fetchLatestVersion,
  judgeMarker, readMarker, NPM_NAME, UPDATE_REGISTRY, writeMarker
} from './update.js';

// 宿主进程启动时刻：process.uptime 是进程年龄，模块重新 import 不会把它重置。
const PROCESS_STARTED_AT = Date.now() - Math.round(process.uptime() * 1000);

/** 使用精确的 npm 版本规格安装更新。 */
export const UPDATE_SPEC = (version) => `${NPM_NAME}@${version}`;

/**
 * @param {object} options
 * @param {string} options.currentVersion 插件自己的版本号
 * @param {string} [options.markerFile] 标记文件路径
 * @param {Function} [options.request] 出站请求（默认 lib/net.js 的 request）
 * @param {object} [options.pluginManager] DSH 的插件管理器服务
 * @param {(line: string) => void} [options.log] 宿主日志
 * @param {() => number} [options.now]
 * @param {(ms: number) => Promise<void>} [options.sleep]
 * @param {number} [options.installDelayMs] 先让"正在更新"气泡露个脸
 * @param {string} [options.registryBase] 检查与安装使用的 registry
 */
export function createUpdateService(options = {}) {
  const currentVersion = String(options.currentVersion || '0.0.0');
  const markerFile = typeof options.markerFile === 'string' ? options.markerFile : '';
  const request = options.request;
  const registry = options.registryBase || UPDATE_REGISTRY;
  const pluginManager = options.pluginManager;
  const log = typeof options.log === 'function' ? options.log : () => {};
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const sleep = typeof options.sleep === 'function'
    ? options.sleep
    : (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
  const installDelayMs = Number.isFinite(options.installDelayMs) ? options.installDelayMs : 800;

  // 服务可能在 pluginManager 就绪之前就建好了（插件加载顺序不保证），
  // 所以这里允许传一个取值函数，每次调用时再解析。
  function manager() {
    const value = typeof pluginManager === 'function' ? pluginManager() : pluginManager;
    return value && typeof value.installBundle === 'function' ? value : null;
  }

  let phase = 'idle';
  let latest = '';
  let notes = '';
  let url = '';
  let checkedAt = '';
  let error = '';
  let source = '';
  let updatable = false;
  let updatedBeforeRestart = false;
  let refreshing = null;
  let loadingNotes = null;
  let pendingRestart = false;
  let applying = null;
  let disposed = false;

  async function readSource() {
    const manager_ = manager();
    if (!manager_ || typeof manager_.listBundles !== 'function') return { source: '', updatable: false };
    try {
      const bundles = await manager_.listBundles();
      const hit = (Array.isArray(bundles) ? bundles : []).find((item) => item && item.name === NPM_NAME);
      return {
        source: hit && typeof hit.source === 'string' ? hit.source : '',
        // 只有以 npm 版本安装的包才能走 updateBundle（卸旧装新、失败自动装回）。
        updatable: hit?.update === 'registry' || hit?.updatable === true
      };
    } catch (_error) {
      return { source: '', updatable: false };
    }
  }

  function status() {
    return {
      state: phase,
      current: currentVersion,
      latest,
      notes,
      notesPending: !!loadingNotes,
      url,
      checkedAt,
      // 没有插件管理器就没法自助更新；本地链接安装同样不行。
      installable: !!manager() && classifySource(source) !== 'link',
      source,
      updatedBeforeRestart: phase === 'done' ? updatedBeforeRestart : false,
      error
    };
  }

  function safeLog(line) {
    try { log(line); } catch (_error) { /* ignore */ }
  }

  // 更新说明可能需要尝试多个 CDN，不能让它挡住更新按钮或安装。
  function loadNotes(version) {
    notes = '';
    const task = fetchChangelogNotes(version, { request, cdnSources: options.cdnSources });
    loadingNotes = task;
    task.then((text) => {
      if (loadingNotes !== task || disposed) return;
      if (latest === version) notes = text;
      loadingNotes = null;
    });
  }

  /** 只等镜像确认版本，同一时间的检查共用请求。 */
  async function checkLatest() {
    if (disposed || pendingRestart || ['updating', 'done', 'failed'].includes(phase)) return;
    if (refreshing) return refreshing;
    refreshing = (async () => {
      phase = 'checking';
      try {
        const bundle = await readSource();
        source = bundle.source;
        updatable = bundle.updatable;
        const release = await fetchLatestVersion({
          request,
          registryBase: registry,
          onError: (reason) => safeLog('update check failed: ' + String(reason || 'unknown'))
        });
        if (disposed) return;
        checkedAt = new Date(now()).toISOString();
        if (!release) {
          phase = latest ? 'available' : 'idle';
          error = 'update check failed';
          return;
        }
        const verdict = compareVersions(release.version, currentVersion);
        if (verdict === 1) {
          if (latest !== release.version) {
            latest = release.version;
            loadNotes(latest);
          }
          url = release.url;
        } else {
          latest = '';
          notes = '';
          loadingNotes = null;
          url = '';
        }
        error = '';
        phase = verdict === 1 ? 'available' : 'idle';
      } catch (caught) {
        if (disposed) return;
        checkedAt = new Date(now()).toISOString();
        phase = latest ? 'available' : 'idle';
        error = 'update check failed';
        safeLog('update check failed: ' + String(caught && caught.message ? caught.message : caught));
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  }

  async function refresh() {
    await checkLatest();
    await loadingNotes;
  }

  /**
   * 确认镜像版本后发起安装，路由不等 pnpm，安装结果通过 status() 与标记文件体现。
   * @param {string} [expectedLatest] 弹窗中用户确认的版本，仅用于检查提示是否过期。
   * @returns {Promise<{ok: true}|{ok: false, code: string}>}
   */
  async function apply(expectedLatest) {
    if (applying || pendingRestart || phase === 'updating' || phase === 'done') return { ok: true };
    // 设置页可能已打开很久。安装前再查一次镜像，不能安装过期的缓存版本。
    await checkLatest();
    if (applying || pendingRestart || phase === 'updating') return { ok: true };
    if (disposed || error || phase !== 'available' || !latest) return { ok: false, code: 'update.failed' };
    if (expectedLatest && expectedLatest !== latest) return { ok: false, code: 'update.changed' };
    const to = latest;
    const active = manager();
    if (!active) {
      return { ok: false, code: 'update.unsupported' };
    }
    if (classifySource(source) === 'link') return { ok: false, code: 'update.localDev' };
    // 无法读取安装来源时不能贸然替换本地开发链接。
    if (!source && !updatable) return { ok: false, code: 'update.failed' };

    const requestId = randomUUID();
    if (markerFile) {
      try {
        writeMarker(markerFile, { from: currentVersion, to, requestId, startedAt: now() });
      } catch (caught) {
        safeLog('update marker write failed: ' + String(caught && caught.message ? caught.message : caught));
      }
    }
    phase = 'updating';
    error = '';

    // GitHub 装的包要换成 npm 版，只能「先卸载再安装」；这条自建路径没有
    // DSH updateBundle 的自动回滚，所以失败时按记下来的原规格装回去，
    // 并把结果用稳定 code 交给界面去提醒用户（不能悄悄吞掉失败）。
    const previousSpec = source;
    const rollback = async (activeManager) => {
      if (!previousSpec) return false;
      try {
        const restored = await activeManager.installBundle(previousSpec, { enabled: true, registry });
        const application = (restored?.result ?? restored)?.application;
        return application !== 'failed' && application !== 'cancelled';
      } catch (_error) {
        return false;
      }
    };

    const work = (async () => {
      let removed = false;
      const fail = async (detail) => {
        const restored = removed ? await rollback(active) : false;
        phase = 'failed';
        // 有回滚动作时给出稳定 code，界面据此说清「失败但已恢复」或
        // 「失败且没恢复」；没有回滚动作时保留原始错误信息。
        error = removed
          ? (restored ? 'update.failedRestored' : 'update.failedBroken')
          : detail;
        if (markerFile) clearMarker(markerFile);
        safeLog('update failed: ' + detail
          + (removed ? (restored ? '（已装回原版本）' : '（原版本未能装回）') : ''));
      };
      try {
        await sleep(installDelayMs);
        let result;
        if (updatable && typeof active.updateBundle === 'function') {
          // npm 安装：走原生更新，它会在装失败时把旧版本装回来。
          result = await active.updateBundle(NPM_NAME, to, { requestId, registry });
        } else {
          const spec = UPDATE_SPEC(to);
          const installOptions = { requestId, enabled: true, saveExact: true, registry };
          try {
            result = await active.installBundle(spec, installOptions);
          } catch (caught) {
            if (!(caught && caught.code === 'already-installed')) throw caught;
            result = { application: 'failed', error: caught };
          }
          // DSH 新版把 already-installed 放在返回值里，旧版会抛异常。
          const attempt = result?.result ?? result;
          if (attempt?.error?.code === 'already-installed' && previousSpec) {
            const removal = await active.removeBundle(NPM_NAME);
            const state = (removal?.result ?? removal)?.application;
            if (state === 'failed' || state === 'cancelled') {
              await fail(state);
              return;
            }
            removed = true;
            result = await active.installBundle(spec, installOptions);
          }
        }
        const application = (result?.result ?? result)?.application;
        if (application === 'failed' || application === 'cancelled') {
          await fail(application);
          return;
        }
        phase = 'done';
        pendingRestart = true;
        updatedBeforeRestart = false;
        latest = to;
      } catch (caught) {
        await fail(String(caught && caught.message ? caught.message : caught));
      }
    })();

    applying = work;
    work.finally(() => { applying = null; });
    return { ok: true };
  }

  /**
   * 启动时读标记文件：上一次更新到底成没成。
   * - 当前版本已经等于目标 → done（本次会话第一次加载就说"更新完成"）
   * - 仍是旧版本且超时 → failed
   * - 仍在进行中 → updating
   */
  async function hydrate() {
    if (!markerFile) return;
    const marker = readMarker(markerFile);
    if (!marker) {
      if (phase === 'done' || phase === 'failed') { phase = 'idle'; error = ''; }
      return;
    }
    const verdict = judgeMarker(marker, currentVersion, now());
    if (verdict.state === 'stale') {
      clearMarker(markerFile);
      return;
    }
    if (verdict.state === 'done') {
      latest = verdict.to || latest;
      phase = 'done';
      updatedBeforeRestart = (Number(marker.startedAt) || 0) < PROCESS_STARTED_AT;
      clearMarker(markerFile);
      return;
    }
    if (verdict.state === 'failed') {
      latest = verdict.to || latest;
      phase = 'failed';
      error = 'update incomplete';
      clearMarker(markerFile);
      return;
    }
    if (verdict.state === 'updating') {
      latest = verdict.to || latest;
      phase = 'updating';
    }
  }

  /** 客户端弹完气泡后的回执：同一件事不再重复提示。 */
  async function ack() {
    if (phase !== 'done' && phase !== 'failed') return { ok: true };
    if (markerFile) clearMarker(markerFile);
    if (phase === 'done') latest = '';
    phase = latest && compareVersions(latest, currentVersion) === 1 ? 'available' : 'idle';
    error = '';
    return { ok: true };
  }

  return {
    status,
    refresh,
    apply,
    hydrate,
    ack,
    /** 等到当前安装结束（测试与调试用；正常路径不需要等它）。 */
    settled: () => (applying ? applying.catch(() => {}) : Promise.resolve()),
    dispose() {
      disposed = true;
      refreshing = null;
      applying = null;
    }
  };
}
