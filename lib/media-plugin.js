import { RECOVERY_NOTICE } from './generation-protection.js';
import { selectedPromptPreset, presetSettings, presetTemplate, presetPromptGuide, promptOptimizationEnabled, renderPresetPrompt } from './prompt-presets.js';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';

import { assertLocalRequest } from './config-store.js';
import { createCallRegistry } from './image-jobs.js';
import { errorBody } from './localized-error.js';
import { createImageQueue } from './image-queue.js';
import { checkImageOutput } from './image-service.js';
import { stableStringify } from './image-execution.js';
import { createMediaConfigStore, MEDIA_KINDS, mediaOptions, mediaModelOptions } from './media-config.js';
import { generateMedia, listMediaModels, probeMediaProtocols, mediaGeneratorId, mediaModelIdOf, MEDIA_PRESETS, parseMediaWorkflow, resolveVideoImageMode, validateMediaPrompt,
  MEDIA_OUTPUT_LIMITS, VIDEO_IMAGE_MODES, VIDEO_IMAGE_MAX_COUNT, VIDEO_IMAGE_TOTAL_BYTES } from './media-providers.js';
import { mediaPromptProfile } from './media-prompt-profiles.js';
import { settingsSnapshot, toolStepOf } from './settings-memory.js';
import { outputLimitDescription, outputParameters } from './output-authorization.js';
import { autoModelFailure } from './auto-model-failure.js';
import { resolveMediaInputOverrides } from './media-input-fields.js';
import { canvasSceneLimit, canvasVideoSchema } from './canvas-bridge.js';
import { registerPrivateRoute, sendJson } from './web-route.js';
import { checkVideoReferenceCount, MAX_VIDEO_REFERENCES, readVideoReferences, videoReferenceImageMode, videoReferenceUrl } from './video-references.js';
import { MAX_AUDIO_REFERENCES, videoImageSource } from './media-reference-fields.js';
import { videoReadTool } from './video-read-tool.js';
import { audioReadTool } from './audio-read-tool.js';
import { mediaProcessRunner, probeMediaDuration } from './local-media.js';

const API = '/api/mo-anything';
const AUTO_MODEL = 'auto';
const modelParameter = { type: 'string', minLength: 1, maxLength: 256 };
const FORMAT = {
  audio: { mp3: 'audio/mpeg', wav: 'audio/wav', pcm: 'audio/pcm', ogg: 'audio/ogg', opus: 'audio/ogg',
    flac: 'audio/flac', m4a: 'audio/mp4', aac: 'audio/aac', webm: 'audio/webm' },
  video: { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/mp4' }
};
const MEDIA = {
  audio: { folder: 'generated-audio', label: '生成音频', timeoutMs: 240_000 },
  video: { folder: 'generated-videos', label: '生成视频', timeoutMs: 900_000 }
};
const PLAYBACK_PROBE_TIMEOUT_MS = 4000;
const PLAYBACK_RESULT_WAIT_MS = 600;
const PLAYBACK_DURATION_CACHE_LIMIT = 128;

function mediaJobError(error, job, signal) {
  if (error?.code === 'task_failed' || error?.code === 'task_stopped') return error;
  const task = job.taskId ? '任务 ' + job.taskId : '任务';
  const stage = job.phase === 'poll'
    ? `上游已受理${task}，暂未确认最终状态`
    : `上游已完成${task}，${job.phase === 'save' ? '保存' : '获取'}成品失败`;
  const reason = signal.aborted ? signal.reason : error;
  const detail = reason?.message ? '。' + reason.message : '';
  return Object.assign(new Error(stage + detail + '。请先在提供商处核实原任务，勿重复提交。', { cause: error }), {
    name: reason?.name || 'Error', code: reason?.code, status: error?.status, upstreamCode: error?.upstreamCode,
    phase: job.phase, taskId: job.taskId, submissionState: 'accepted'
  });
}

function rangeOf(value, length) {
  if (value === undefined) return { start: 0, end: length - 1 };
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2]) || !length) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, length - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(length - 1, Number(match[2])) : length - 1;
  return start <= end ? { start, end } : null;
}

// Remux complete packets only. Never publish the broken transport file.
async function restoreMedia(temporary, file, kind, signal, context) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
  const run = mediaProcessRunner({ ...context, cwd: path.dirname(file), signal: deadline });
  const repaired = temporary + path.extname(file);
  try {
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-n', '-protocol_whitelist', 'file,pipe',
      '-format_whitelist', 'wav,mp3,flac,aac,ogg,mov,mp4,m4a,3gp,3g2,mj2,matroska,webm',
      '-fflags', '+discardcorrupt', '-i', temporary, '-map', kind === 'video' ? '0:v:0' : '0:a:0',
      ...(kind === 'video' ? ['-map', '0:a:0?'] : []), '-map_metadata', '-1', '-c', 'copy', repaired]);
    if ((await stat(repaired)).size > MEDIA_OUTPUT_LIMITS[kind] || !await probeMediaDuration(repaired, kind, run)) return false;
    deadline.throwIfAborted();
    await rename(repaired, file);
    return true;
  } catch {
    signal.throwIfAborted();
    return false;
  } finally {
    await unlink(repaired).catch(() => {});
  }
}

export async function saveMedia(directory, asset, kind, signal, protection) {
  const extension = String(asset?.extension || '').replace(/^\./, '').toLowerCase();
  const contentType = Object.hasOwn(FORMAT[kind], extension) && FORMAT[kind][extension];
  const { bytes, stream } = asset || {};
  const file = path.join(directory, `${kind}-${randomUUID()}.${extension}`);
  const temporary = file + '.part';
  try {
    if (!contentType || (!stream && (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MEDIA_OUTPUT_LIMITS[kind]))) {
      throw new Error('The provider returned an unsupported or oversized media file.');
    }
    signal.throwIfAborted();
    if (stream) {
      // Let pending writes drain before handing an interrupted file to the decoder.
      let interrupted;
      async function* chunks() {
        try { yield* stream; }
        catch (error) {
          if (!protection || signal.aborted || error.code !== 'media_network') throw error;
          interrupted = error;
        }
      }
      const output = createWriteStream(temporary, { flags: 'wx' });
      // On an early network error the pipeline can reject while Windows is
      // still opening the destination. Wait for close before retry or cleanup.
      const closed = new Promise(resolve => output.once('close', resolve));
      try { await pipeline(chunks(), output, { signal }); }
      finally { await closed; }
      if (interrupted) throw interrupted;
    } else await writeFile(temporary, bytes, { flag: 'wx', signal });
    signal.throwIfAborted();
    if (asset.interrupted) throw asset.interrupted;
    await rename(temporary, file);
  } catch (error) {
    if (stream && !stream.locked) await stream.cancel().catch(() => {});
    try {
      if (signal.aborted || (error !== asset?.interrupted && error.code !== 'media_network')) throw error;
      if (asset?.retryDownload && error.code === 'media_network') {
        try {
          return await saveMedia(directory, await asset.retryDownload(error), kind, signal, protection);
        } catch (retryError) {
          if (retryError.code !== 'media_network' || signal.aborted) throw retryError;
          error = retryError;
        }
      }
      if (protection && await restoreMedia(temporary, file, kind, signal, protection)) {
        return { path: file, contentType, note: RECOVERY_NOTICE };
      }
      throw error;
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }
  return { path: file, contentType };
}

async function attachGeneratedMedia(ctx, log, result) {
  let attachments;
  try { attachments = ctx.get?.('attachments'); } catch { return; }
  if (!attachments || typeof attachments.saveFile !== 'function') return;
  try {
    const name = path.basename(result.path);
    const ref = typeof attachments.saveFileStream === 'function'
      ? await attachments.saveFileStream({ data: createReadStream(result.path), name })
      : await attachments.saveFile({ data: await readFile(result.path), name });
    const bytes = Number(ref?.bytes);
    if (!ref?.attachmentId || !Number.isFinite(bytes)) return;
    result.file = {
      attachmentId: String(ref.attachmentId),
      name: String(ref.name ?? name),
      bytes
    };
  } catch (error) {
    log('media attach failed: ' + String(error && error.message ? error.message : error));
  }
}

function mediaSettingsView({ provider, model, issue, outputLimit, proactiveRead, promptDefaults, promptSelection, canvas }) {
  if (!provider) return { current: settingsSnapshot({ configured: false, outputLimit, proactiveRead, hint: issue }), resolved: null };
  const preset = MEDIA_PRESETS[provider.protocol];
  const promptPreset = selectedPromptPreset(promptDefaults, promptSelection ?? provider.modelOptions?.[model] ?? {}, preset.kind);
  const schemaModel = canvas ? canvasVideoSchema(provider, model, preset) : model;
  const resolved = mediaModelOptions(provider, model, schemaModel);
  const { audioType, autoSpec, inputBindings } = resolved;
  const promptOptimization = promptOptimizationEnabled(promptPreset, resolved.promptOptimization);
  const video = preset.kind === 'video';
  const canonicalModel = mediaModelIdOf(preset, schemaModel) || model;
  const generatorId = mediaGeneratorId(provider.protocol, audioType);
  const modelGuide = mediaPromptProfile(generatorId, preset.kind, canonicalModel, audioType, autoSpec, promptOptimization, resolved.speechDelivery);
  const modes = Object.keys(resolved.imageModes || {});
  const urlModes = modes.filter(mode => ['url', 'both'].includes(videoImageSource(resolved, mode)));
  const audioReference = resolved.referenceFields.audio;
  const sceneLimit = canvas && !video ? canvasSceneLimit(provider, model, generatorId) : 0;
  const audioCount = sceneLimit || resolved.videoAudio?.maxCount || (audioReference ? audioReference.multiple ? MAX_AUDIO_REFERENCES : 1 : 0);
  const options = Object.fromEntries(Object.entries(autoSpec).map(
    ([key, { labelZh, default: _default, defaultLabel, baselineLabel, voice, group, role, picker, excludedChoices, ...spec }]) => [key, spec]
  ));
  const modelName = (Object.hasOwn(provider.names || {}, model) && provider.names[model])
    || (Object.hasOwn(preset.catalogNames || {}, canonicalModel) && preset.catalogNames[canonicalModel]);
  const payload = {
    configured: !issue, provider: provider.name, model, ...(modelName && { modelName }),
    ...(audioType && { audioType }), promptOptimization, outputLimit, proactiveRead,
    ...(video && { imageModes: resolved.imageModes,
      ...(urlModes.length && (urlModes.length === modes.length ? { imageRequiresUrl: true } : { imageRequiresUrlModes: urlModes })) }),
    ...(resolved.videoReference && { videoReference: resolved.videoReference }),
    ...(audioCount && { audioReference: { ...resolved.videoAudio, maxCount: audioCount, source: 'url' } }),
    ...((Object.keys(options).length || Object.keys(inputBindings).length) && { options: {
      ...options, ...Object.fromEntries(Object.entries(inputBindings).map(([name, binding]) => [name, binding.spec]))
    } }),
    ...presetSettings(promptPreset),
    promptGuide: promptPreset ? presetPromptGuide(presetTemplate(promptPreset), promptOptimization, modelGuide) : modelGuide,
    ...(issue && { hint: issue })
  };
  return { current: settingsSnapshot(payload), resolved, generatorId, canonicalModel, promptPreset, schemaModel, audioCount, sceneLimit };
}

function settingsMismatch(reason) {
  return new Error('Media settings mismatch (not submitted): ' + reason);
}

function requestedMediaModel(args) {
  if (args?.model === undefined) return '';
  if (typeof args.model !== 'string' || !args.model.trim() || args.model.length > modelParameter.maxLength) {
    throw settingsMismatch('Pass a nonempty model ID from the current selection.');
  }
  return args.model.trim();
}

function chosenMediaModel(selection, requested) {
  if (!selection.provider) return '';
  if (selection.model === AUTO_MODEL) {
    return requested !== AUTO_MODEL && selection.provider.models.includes(requested) ? requested : '';
  }
  return !requested || requested === selection.model ? selection.model : '';
}

function videoRequestMode(provider, model, settings, imageCount, videoCount, requested, tail = false, audioCount = 0) {
  checkVideoReferenceCount(videoCount, settings.videoReference, model);
  const audio = audioCount && settings.videoAudio;
  if (audio) {
    if (audio.needsVisual && !imageCount && !videoCount) throw new Error('参考音频需要搭配参考图或参考视频。');
    if (audio.maxReferences && imageCount + videoCount + audioCount > audio.maxReferences) {
      throw new Error('参考图、参考视频和参考音频总数超过上限。');
    }
    if (imageCount && requested && requested !== 'reference') throw new Error('参考音频不能与首尾帧一起使用。');
    if (imageCount) requested = 'reference';
  }
  const mode = videoCount ? videoReferenceImageMode(settings.videoReference, settings.imageModes, imageCount, requested) : requested;
  return resolveVideoImageMode(provider.protocol, model, imageCount, mode, settings.imageInput,
    settings.request, settings.imageJson, settings.referenceFields.image, tail, settings);
}

function supportsMediaRequest(provider, candidate, kind, audioType, args, imageMode, defaults) {
  const settings = mediaModelOptions(provider, candidate);
  const preset = MEDIA_PRESETS[provider.protocol];
  validateMediaPrompt(renderPresetPrompt(selectedPromptPreset(defaults, provider.modelOptions?.[candidate] || {}, kind), args.prompt), mediaGeneratorId(provider.protocol, settings.audioType), mediaModelIdOf(preset, candidate) || candidate);
  if (kind === 'audio') {
    const field = settings.referenceFields.audio;
    return settings.audioType === audioType && (!args.audios || (field
      && args.audios.length <= (field.multiple ? MAX_AUDIO_REFERENCES : 1)));
  }
  const mode = videoRequestMode(provider, candidate, settings, args.images?.length || 0, args.videos?.length || 0,
    imageMode, false, args.audios?.length);
  const source = videoImageSource(settings, mode);
  if (args.audios) {
    const field = settings.referenceFields.audio;
    const limit = settings.videoAudio?.maxCount || (field?.multiple ? MAX_AUDIO_REFERENCES : field ? 1 : 0);
    if (args.audios.length > limit) return false;
  }
  if (['url', 'both'].includes(source) && args.images?.some((image) => !/^https?:\/\//i.test(image.trim()))) return false;
  return !args.videos || args.videos.every((video) => videoReferenceUrl(video, settings.videoReference)
    || (settings.videoReference.supportsLocal && path.isAbsolute(video)
      && settings.videoReference.formats.includes(path.extname(video).slice(1).toLowerCase())));
}

const autoCatalogs = new WeakMap();

function mediaAutoSettings({ provider, model, issue, outputLimit, proactiveRead, promptDefaults }) {
  let entry = autoCatalogs.get(provider);
  const preset = MEDIA_PRESETS[provider.protocol];
  const promptPresets = promptDefaults?.promptPresets?.[preset.kind];
  if (!entry || entry.promptPresets !== promptPresets) {
    const { models } = provider;
    const candidates = models.map((id) => mediaSettingsView({ provider, model: id, promptDefaults }).current);
    const candidateRevision = createHash('sha256').update(stableStringify(candidates.map(({ signature }) => signature))).digest('hex').slice(0, 16);
    const catalog = { model, models, candidateRevision };
    if (preset.kind === 'audio') {
      const byType = new Map();
      const audioIndexes = [];
      for (const [index, { payload: { audioType, audioReference } }] of candidates.entries()) {
        if (audioReference) audioIndexes.push(index);
        if (!byType.has(audioType)) byType.set(audioType, []);
        byType.get(audioType).push(index);
      }
      catalog.audioTypeIndexes = Object.fromEntries([...byType].map(([type, indexes]) =>
        [type, indexes.length === models.length ? 'all' : indexes]));
      if (audioIndexes.length) catalog.referenceAudioModelIndexes = audioIndexes.length === models.length ? 'all' : audioIndexes;
    } else {
      const indexes = [];
      const videoIndexes = [];
      const audioIndexes = [];
      for (const [index, { payload: { imageModes, videoReference, audioReference } }] of candidates.entries()) {
        if (Object.keys(imageModes).length) indexes.push(index);
        if (videoReference) videoIndexes.push(index);
        if (audioReference) audioIndexes.push(index);
      }
      catalog.referenceModelIndexes = indexes.length === models.length ? 'all' : indexes;
      if (videoIndexes.length) catalog.referenceVideoModelIndexes = videoIndexes.length === models.length ? 'all' : videoIndexes;
      if (audioIndexes.length) catalog.referenceAudioModelIndexes = audioIndexes.length === models.length ? 'all' : audioIndexes;
    }
    entry = { catalog, promptPresets };
    autoCatalogs.set(provider, entry);
  }
  const previous = entry.current?.payload;
  if (!previous || previous.hint !== issue || previous.outputLimit !== outputLimit || previous.proactiveRead !== proactiveRead) {
    entry.current = settingsSnapshot({ configured: !issue, provider: provider.name, ...entry.catalog,
      outputLimit, proactiveRead, ...(issue && { hint: issue }) });
  }
  return entry.current;
}

export function installMediaPlugin(ctx, host) {
  const { directory, log, readBody, readReferences, signPreview, resolvePreviewToken, settingsMemory } = host;
  const store = createMediaConfigStore({ directory, credentials: host.credentials, log });
  const queue = createImageQueue({ concurrency: 2, maxWaiting: 8, taskLabel: '媒体生成' });
  const calls = createCallRegistry();
  const probeQueue = createImageQueue({ concurrency: 2, maxWaiting: 8, taskLabel: '媒体时长读取' });
  const durations = new Map();

  async function playbackDuration(file, kind, info) {
    if (path.extname(file) === '.pcm') return undefined;
    info ??= await stat(file);
    if (!info.isFile() || !info.size || info.size > MEDIA_OUTPUT_LIMITS[kind]) return undefined;
    const key = JSON.stringify([file, info.size, info.mtimeMs, info.ctimeMs]);
    if (durations.has(key)) return durations.get(key);
    const signal = AbortSignal.timeout(PLAYBACK_PROBE_TIMEOUT_MS);
    const pending = probeQueue.acquire(signal).then(async (release) => {
      try {
        const run = mediaProcessRunner({ cwd: path.dirname(file), signal, subprocess: ctx.get?.('subprocess'), cacheDirectory: directory });
        return await probeMediaDuration(file, kind, run);
      } finally {
        release();
      }
    }).catch(() => {
      if (durations.get(key) === pending) durations.delete(key);
      return undefined;
    });
    if (durations.size >= PLAYBACK_DURATION_CACHE_LIMIT) durations.delete(durations.keys().next().value);
    durations.set(key, pending);
    return pending;
  }

  ctx.effect(() => registerPrivateRoute(ctx, {
    kind: 'exact', path: API + '/config',
    async handler(req, res) {
      const write = req.method === 'PUT';
      try {
        assertLocalRequest(host.imageStore, req, write);
        if (req.method !== 'GET' && !write) return sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        if (!write) return sendJson(res, 200, { ok: true, config: await store.get(), presets: MEDIA_PRESETS });
        const body = await readBody(req);
        const config = await store.save(body?.kind, body?.config);
        return sendJson(res, 200, { ok: true, config, presets: MEDIA_PRESETS });
      } catch (error) {
        const status = Number(error?.status) || (error?.localized ? 400 : 500);
        if (status === 500) log('media config request failed');
        const message = status === 500 ? 'Could not read or save the media configuration.'
          : error?.localized ? 'Invalid or oversized JSON request.' : error.message;
        return sendJson(res, status, { ok: false, error: message });
      }
    }
  }), 'mo-anything: media config route');

  ctx.effect(() => registerPrivateRoute(ctx, {
    kind: 'exact', path: API + '/models',
    async handler(req, res) {
      try {
        assertLocalRequest(host.imageStore, req, true);
        if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        const body = await readBody(req);
        const connection = await store.connection(body?.kind, body?.provider);
        const detect = body.detect === true;
        const catalog = await (detect ? probeMediaProtocols : listMediaModels)({
          ...connection, ...(detect && { probe: body.probe }), signal: AbortSignal.timeout(25_000),
          fetch: (url, init) => host.fetch(url, init, connection.baseUrl)
        });
        return sendJson(res, 200, { ok: true, ...catalog });
      } catch (error) {
        const bodyError = error?.localized?.code?.startsWith('request.');
        return sendJson(res, Number(error?.status) || 400,
          bodyError ? { ok: false, error: 'Invalid or oversized JSON request.' } : errorBody(error));
      }
    }
  }), 'mo-anything: media model catalog route');

  ctx.effect(() => registerPrivateRoute(ctx, {
    kind: 'exact', path: API + '/workflow',
    async handler(req, res) {
      try {
        assertLocalRequest(host.imageStore, req, true);
        if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        const body = await readBody(req);
        if (typeof body?.workflow !== 'string' || body.workflow.length > 256 * 1024) {
          return sendJson(res, 400, { ok: false, error: 'The workflow must be a string of at most 256 KiB.' });
        }
        const graph = parseMediaWorkflow(body.workflow);
        return sendJson(res, 200, { ok: true, graph });
      } catch (error) {
        return sendJson(res, Number(error?.status) || 400, {
          ok: false, error: error?.localized ? 'Invalid or oversized JSON request.' : error.message
        });
      }
    }
  }), 'mo-anything: media workflow route');

  ctx.effect(() => registerPrivateRoute(ctx, {
    kind: 'prefix', path: API + '/files',
    async handler(req, res) {
      if (!['GET', 'HEAD'].includes(req.method)) return sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
      const [pathname, query] = String(req.url || '').split('?', 2);
      const token = pathname.startsWith(API + '/files/') ? pathname.slice((API + '/files/').length) : '';
      const file = token && resolvePreviewToken(token);
      const filename = path.basename(file || '');
      const match = /^(audio|video)-[a-f0-9-]{36}\.([a-z0-9]+)$/.exec(filename);
      const contentType = match && Object.hasOwn(FORMAT[match[1]], match[2]) && FORMAT[match[1]][match[2]];
      if (!contentType) return sendJson(res, 404, { ok: false, error: 'Media file not found.' });
      let handle;
      try {
        handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
        const info = await handle.stat();
        if (!info.isFile()) return sendJson(res, 404, { ok: false, error: 'Media file not found.' });
        if (req.method === 'GET' && query === 'metadata=duration') {
          const durationSeconds = await playbackDuration(file, match[1], info);
          return sendJson(res, 200, { durationSeconds: durationSeconds ?? null });
        }
        const range = req.headers?.range;
        const span = rangeOf(range, info.size);
        const headers = {
          'Accept-Ranges': 'bytes', 'Content-Type': contentType, 'X-Content-Type-Options': 'nosniff',
          'Content-Disposition': `inline; filename="${filename}"`, 'Cache-Control': 'private, max-age=3600'
        };
        if (!span) {
          res.writeHead(416, { ...headers, 'Content-Range': `bytes */${info.size}` });
          return res.end();
        }
        headers['Content-Length'] = span.end - span.start + 1;
        if (range !== undefined) headers['Content-Range'] = `bytes ${span.start}-${span.end}/${info.size}`;
        res.writeHead(range === undefined ? 200 : 206, headers);
        if (req.method === 'HEAD' || !info.size) return res.end();
        const stream = handle.createReadStream(span);
        handle = undefined;
        await pipeline(stream, res);
      } catch (error) {
        if (res.headersSent || res.destroyed) {
          if (!res.destroyed) res.destroy();
          return;
        }
        if (['ENOENT', 'ENOTDIR', 'ENXIO', 'EISDIR'].includes(error?.code)) {
          return sendJson(res, 404, { ok: false, error: 'Media file not found.' });
        }
        return sendJson(res, 500, { ok: false, error: 'Could not read the generated file.' });
      } finally {
        await handle?.close().catch(() => {});
      }
    }
  }), 'mo-anything: generated media route');

  function register(tool) {
    try { ctx.tools.register(tool); }
    catch { log(`could not register ${tool.name}`); }
  }

  register(videoReadTool(ctx, host));
  register(audioReadTool(ctx, host));

  function settingsHandoff(kind, exec, current, issue) {
    const session = exec?.agent?.session;
    if (!session) return null;
    const step = toolStepOf(exec);
    if (settingsMemory.readInStep(step, current.signature, kind)) {
      return { path: '', needsSettings: true, note: issue || '这次没有生成。使用同一步返回的配置结果，在下一步重新调用。' };
    }
    const { state, reply } = settingsMemory.read(session, current, { scope: kind, step, onlyIfNeeded: true });
    if (issue) return { path: '', needsSettings: true, ...(reply && { settings: reply }), note: issue };
    if (!reply) return null;
    const note = state === 'stale' ? '配置在你上次读取后改过了，这次没有生成。'
      : state === 'refresh' ? '已重新返回完整配置，这次没有生成。' : '本会话还没读过此类媒体配置，这次没有生成。';
    return {
      path: '', needsSettings: true, settings: reply,
      note: note + (reply.changes ? '应用变更；缺少对应基线时用 refresh:true 重读。' : '使用这份 settings。')
        + (current.payload.promptPreset ? presetPromptGuide(current.payload.promptPreset.template, current.payload.promptOptimization) : '')
        + '保留仍符合设置的参数，再发起新调用。'
    };
  }

  register({
    name: 'mo_media_settings',
    description: 'Read settings for this kind before its first generation in the chat. Model Auto returns the current provider’s models and zero-based candidate indexes (or all). Pass kind and model for the selected candidate’s promptGuide, delegated options and capabilities. Reuse earlier candidate details while candidateRevision is unchanged. Only options in the selected model’s settings may be passed to generation. Afterwards use the generator directly. Apply needsSettings changes at baseRevision, delete removed keys, and replace each changed field whole. A full revision replaces the baseline. unchanged:true reuses the prior result. Use refresh:true for a missing baseline or after a local settings mismatch.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        kind: { type: 'string', enum: MEDIA_KINDS },
        model: { ...modelParameter, description: 'Exact candidate ID from models, or the fixed model ID. Specify kind when passing model.' },
        refresh: { type: 'boolean', description: 'Return full settings for the requested kind or candidate, or both kinds if omitted.' }
      }
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { audio: { type: 'object' }, video: { type: 'object' } } },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
    },
    timeoutMs: 15000,
    async execute(args, exec) {
      const requested = requestedMediaModel(args);
      if (requested && !MEDIA_KINDS.includes(args?.kind)) {
        throw settingsMismatch('Specify audio or video as kind when querying a model.');
      }
      const kinds = args?.kind ? MEDIA_KINDS.filter((kind) => kind === args.kind) : MEDIA_KINDS;
      const selections = await store.selections(kinds);
      const proactiveRead = host.proactiveRead();
      return Object.fromEntries(kinds.map((kind, index) => {
        const selection = { ...selections[index], proactiveRead, promptDefaults: host.promptDefaults?.() };
        const readOptions = { scope: kind, step: toolStepOf(exec), refresh: args?.refresh === true };
        if (requested) {
          const model = chosenMediaModel(selection, requested);
          if (!model) return [kind, { hint: 'This model is outside the current selection. Read the current settings to see available models.' }];
          const { current } = mediaSettingsView({ ...selection, model });
          const { reply } = settingsMemory.read(exec?.agent?.session, current, { ...readOptions, candidate: true });
          return [kind, reply];
        }
        const current = selection.model === AUTO_MODEL ? mediaAutoSettings(selection) : mediaSettingsView(selection).current;
        const { reply } = settingsMemory.read(exec?.agent?.session, current, readOptions);
        return [kind, reply];
      }));
    }
  });

  const generators = new Map();
  function registerMediaTool(kind, editing) {
    const { label, folder, timeoutMs } = MEDIA[kind];
    const name = `mo_${kind}_${editing ? 'edit' : 'generate'}`;
    const isVideo = kind === 'video';
    const tool = {
      name,
      description: [
        ...(isVideo && !editing ? [
          'Use this tool when the user asks to generate a new video shot or explicitly chooses a video model. Use HTML/CSS/SVG or deterministic rendering for simple page animations, titles, charts, and transitions when that fulfils the request. Handle planning, scripts and prompts directly. Use mo_video_read for visual questions about an existing video.'
        ] : []),
        editing ? `Edit or create ${kind} from supplied references. For text-only creation use mo_${kind}_generate.`
          : `Generate ${kind} from text. For reference-guided creation or editing use mo_${kind}_edit.`,
        `Call mo_media_settings with kind "${kind}" before its first use in this chat.`,
        outputLimitDescription,
        'For recovered results preserve the notice verbatim before the file or plain path.',
        'A needsSettings result submits nothing. Apply the update, preserve still-applicable inputs and call again.',
        'When settings.proactiveRead is true, inspect relevant user uploads if their contents help with the task. When false, inspect them only if the user requests reading or analysis. For preparation, use read_image, mo_video_read or mo_audio_read as appropriate. Use delivery:text for preparatory audio reads.',
        'In Model Auto, choose an exact ID from settings.models for this kind. Read its candidate details with mo_media_settings if those details are missing or candidateRevision changed. For a fixed model, omit model and follow the current selection.',
        'Follow promptGuide when drafting. When optimization is off, keep the user’s wording unless they request a rewrite.',
        'With settings.promptPreset, pass only the text for {prompt} if promptPreset.template is present, otherwise omit prompt. Otherwise preserve exact wording when requested and reuse a suitable existing prompt.',
        `Load mo-${kind}-${editing ? 'editing' : 'generation'} when needed guidance is missing from context.`,
        'Choose applicable values for the Auto parameters listed in settings.options. Leave fixed picker settings out of both options and the prompt.',
        ...(!isVideo ? [
          'When audioType is speech, prompt is the transcript. Follow promptGuide for supported delivery cues.'
        ] : []),
        ...(editing ? ['Pass reference audio HTTP(S) URLs in audios only when audioReference is enabled. Respect maxCount, needsVisual and maxReferences. In Model Auto, use referenceAudioModelIndexes to find candidates.'] : []),
        ...(isVideo && editing ? [
          'For video from images, pass the supplied attachments, previous image file paths, or HTTP(S) image URLs in images, in the user’s order. Use only the images requested for this video.',
          'Use last_frame for a single ending image only if listed. Roles in imageRequiresUrlModes require HTTP(S) URLs.',
          'Pass existing videos requested as references in videos, in the user’s order. Check the selected model’s videoReference for source types, count, and allowed image combinations. In Model Auto, select from referenceVideoModelIndexes and check the candidate. If the selected configuration cannot accept the source, report the limitation before submitting.',
          'Read settings.imageModes for the available roles and counts. Use first_last_frames for an ordered first and last pair, and reference when images guide the subject, scene, or style. If settings.imageRequiresUrl is true, supply public HTTP(S) URLs. Ask if the roles are unclear. In Model Auto, choose a candidate supporting the requested role from referenceModelIndexes, then check its detail. If the fixed model or current Auto catalog cannot accept the images, ask the user to change the DSH settings. Do not submit a text-only request for a video requested from images.',
          'For image-guided video, describe what moves and what should stay consistent. Refer to the images in order, using @Image1, @Image2 for Kling and @image1, @image2 for Ark Seedance in reference mode. Leave file paths and URLs out of the prompt.',
          'In the prompt, refer to the role of each reference clip. Use @Video1 for Kling 4.0, @video1 for Ark Seedance, and Video 1 for Wan 3.0. Keep source URLs and file paths in videos.'
        ] : []),
        'Report unresolved failures, including HTTP 404. In Auto, wait for the user to choose before switching to a listed alternative.',
        'On success, let DSH deliver the player and file. Add text or analysis only if the user asks for it.',
        'Generated media always reports its local path; when proactive reading is on, the generated file is attached to the tool result too.',
        'Do not open, transcribe, or analyze the output unless explicitly asked.'
      ].join(' '),
      parameters: {
        type: 'object', additionalProperties: false,
        ...(!isVideo && editing && { required: ['audios'] }),
        ...(isVideo && editing && { anyOf: [{ required: ['images'] }, { required: ['videos'] }, { required: ['audios'] }] }),
        properties: {
          ...outputParameters,
          prompt: { type: 'string', description: 'With promptPreset.template, provide only the slot content. With a fixed preset, omit prompt. Otherwise provide the full prompt.' },
          model: { ...modelParameter, description: 'Required in Model Auto. Use an exact ID from settings.models. Omit when a fixed model is selected.' },
          ...(editing && { audios: { type: 'array', minItems: 1, maxItems: MAX_AUDIO_REFERENCES,
            items: { type: 'string', maxLength: 8192 }, description: 'Ordered HTTP(S) reference audio URLs, when allowed by settings.audioReference.' } }),
          ...(isVideo && editing && {
            images: { type: 'array', minItems: 1, maxItems: VIDEO_IMAGE_MAX_COUNT, items: { type: 'string' },
              description: 'Ordered reference images as absolute local paths or HTTP(S) URLs. See settings.imageModes for the selected model’s limits.' },
            videos: { type: 'array', minItems: 1, maxItems: MAX_VIDEO_REFERENCES, items: { type: 'string', maxLength: 8192 },
              description: 'Ordered reference video URLs, provider asset IDs, or absolute paths, as allowed by settings.videoReference.' },
            image_mode: { type: 'string', enum: VIDEO_IMAGE_MODES,
              description: 'first_frame and last_frame use one starting or ending image. first_last_frames uses two ordered images. reference uses images as visual guidance. Check settings.imageModes for supported roles.' }
          }),
          options: { type: 'object', additionalProperties: true, description: 'Values for parameters listed in the latest settings.options. Omit a field to keep its configured value.' },
          inspect_result: { type: 'boolean', description: 'Only set when the user explicitly asks to inspect, transcribe, or analyze the generated media. Keeps the turn open and returns the file path.'
            + (isVideo ? ' To check the generated visuals, pass that path to mo_video_read. To check the soundtrack, use mo_audio_read.'
              : ' To check the generated audio, pass that path to mo_audio_read.') }
        }
      },
      output: {
        schema: {
          type: 'object', additionalProperties: false, required: ['path'],
          properties: {
            path: { type: 'string' }, model: { type: 'string' }, contentType: { type: 'string' },
            file: {
              type: 'object', additionalProperties: false, required: ['attachmentId', 'name', 'bytes'],
              properties: { attachmentId: { type: 'string' }, name: { type: 'string' }, bytes: { type: 'integer' } }
            },
            pathOnly: { type: 'boolean' }, durationSeconds: { type: 'number' }, batch_confirmation: { type: 'string' },
            needsSettings: { type: 'boolean' }, settings: { type: 'object' }, note: { type: 'string' }
          }
        },
        presentationMeta(_args, result) {
          return result.path && !result.pathOnly && !result.needsSettings
            ? { moAnythingMedia: { kind, token: signPreview(result.path), ...(result.note && { note: result.note }),
              ...(result.durationSeconds > 0 && { durationSeconds: result.durationSeconds }) } }
            : null;
        },
        render(args, result) {
          if (result.needsSettings || result.batch_confirmation) return [{ type: 'text', text: JSON.stringify(result) }];
          const blocks = result.note ? [{ type: 'text', text: result.note }] : [];
          if (result.pathOnly) return [...blocks, { type: 'text', text: result.path }];
          if (args?.inspect_result === true) blocks.push({ type: 'text', text: JSON.stringify({ path: result.path }) });
          else if (result.path) blocks.push({ type: 'text', text: `${label}本地路径：${result.path}` });
          if (result.file) blocks.push({ type: 'file', attachment: result.file });
          return blocks;
        }
      },
      timeoutMs,
      async execute(args, exec, scoped) {
        const hasAudio = args?.audios !== undefined;
        const hasVisuals = args?.images !== undefined || args?.videos !== undefined;
        const canvasVideo = scoped && isVideo ? exec.canvasVideo : undefined;
        if (!editing && (hasAudio || hasVisuals || args?.image_mode !== undefined)) {
          throw new Error(`带参考素材请使用 mo_${kind}_edit。`);
        }
        if (editing && (isVideo ? !hasAudio && !hasVisuals : !hasAudio || hasVisuals || args?.image_mode !== undefined)) {
          throw new Error(isVideo ? '视频编辑需要 images、videos 或 audios 作为参考。' : '音频编辑需要 audios 作为参考。');
        }
        const [selected] = scoped ? [scoped.selection] : await store.selections([kind]);
        const selection = { ...selected, canvas: !!scoped, promptDefaults: scoped?.defaults ?? host.promptDefaults?.(),
          promptSelection: scoped?.promptSelection, proactiveRead: host.proactiveRead() };
        const { provider, model: activeModel, apiKey, credentials, issue, outputLimit } = selection;
        const requestedModel = requestedMediaModel(args);
        const model = chosenMediaModel(selection, requestedModel);
        const auto = activeModel === AUTO_MODEL;
        const detail = auto ? (model ? mediaSettingsView({ ...selection, model }) : null) : mediaSettingsView(selection);
        const current = auto ? mediaAutoSettings(selection) : detail.current;
        const { resolved, generatorId, canonicalModel } = detail || {};
        const prompt = renderPresetPrompt(detail?.promptPreset, args?.prompt);
        const sources = isVideo ? args?.images : undefined;
        const videoSources = isVideo ? args?.videos : undefined;
        const audioSources = args?.audios;
        const requestedImageMode = isVideo ? args?.image_mode : undefined;
        let imageMode = requestedImageMode;
        const cwd = scoped?.cwd ?? host.cwd(exec);
        const output = cwd ? path.join(cwd, folder) : path.join(directory, 'out', folder);
        const run = async () => {
          if (!(model && Array.isArray(sources) && sources.length && !Object.keys(resolved.imageModes || {}).length)) {
            const handoff = settingsHandoff(kind, exec, current, issue);
            if (handoff) return handoff;
          }
          const authorization = host.authorizeOutput(kind, args, exec, outputLimit);
          if (authorization.warning) return authorization.warning;
          return authorization.submit(() => submitMedia().catch((error) => {
            if (!auto || !model || exec?.signal?.aborted || error?.submissionState !== 'rejected') throw error;
            throw autoModelFailure(error, provider, model, (candidate) => supportsMediaRequest(provider, candidate, kind, resolved.audioType, args, imageMode, selection.promptDefaults));
          }), { provider, model });
        };
        const submitMedia = async () => {
          if (issue) throw new Error(issue);
          if (!model) throw settingsMismatch(auto
            ? (requestedModel ? 'Model Auto accepts only a model ID from the current provider catalog.' : 'Model Auto requires a model ID from settings.models.')
            : 'The user has fixed the model to ' + activeModel + '. Omit model to use that selection.');
          if (detail.promptPreset && !prompt) throw new Error('当前预设包含 {prompt}，请在 prompt 中传入要填充的内容。');
          validateMediaPrompt(prompt, generatorId, canonicalModel);
          const { protocol, baseUrl, auth } = provider;
          if (sources !== undefined && (!Array.isArray(sources) || !sources.length || sources.length > VIDEO_IMAGE_MAX_COUNT
            || sources.some((source) => typeof source !== 'string'
              || !(path.isAbsolute(source.trim()) || /^https?:\/\//i.test(source.trim()))))) {
            throw new Error(`请按顺序提供 1–${VIDEO_IMAGE_MAX_COUNT} 张视频参考图，使用本地绝对路径或 HTTP(S) URL。`);
          }
          if (videoSources !== undefined && (!Array.isArray(videoSources) || !videoSources.length || videoSources.some((source) =>
            typeof source !== 'string' || !source.trim() || source.length > 8192))) {
            throw new Error('请按顺序提供参考视频来源。每一项必须是非空的地址或路径。');
          }
          const { workflow, workflowFormat, request, output: returnOutput, audioType, autoSpec,
            imageInput, imageInputJson, imageJson, videoReference, videoInput, videoInputJson, referenceFields } = resolved;
          const audioCount = canvasVideo?.audios || detail.audioCount;
          if (audioSources !== undefined && (!audioCount || !Array.isArray(audioSources) || !audioSources.length
            || audioSources.length > audioCount
            || audioSources.some((source) => typeof source !== 'string' || source.length > 8192 || !/^https?:\/\//i.test(source)))) {
            throw new Error('请按当前模型的设置提供参考音频，使用 HTTP(S) URL 并遵守数量上限。');
          }
          imageMode = videoRequestMode(provider, detail.schemaModel, resolved, sources?.length || 0, videoSources?.length || 0,
            requestedImageMode, canvasVideo?.tail, audioSources?.length);
          const imageSource = videoImageSource(resolved, imageMode);
          if (imageSource === 'both' && sources?.some((source) => !/^https?:\/\//i.test(source.trim()))) {
            throw new Error('自定义参考图 JSON 使用了 URL 占位值，请提供可访问的 HTTP(S) URL。');
          }
          let options;
          let inputOverrides;
          try {
            const inputs = resolveMediaInputOverrides(args?.options, resolved.inputBindings);
            options = { ...resolved.options, ...mediaOptions(inputs.options, scoped ? resolved.optionSpec : autoSpec) };
            inputOverrides = inputs.inputOverrides;
          }
          catch (error) {
            throw new Error('Media settings mismatch (not submitted): ' + error.message, { cause: error });
          }
          const signal = host.makeSignal(exec, timeoutMs - 5_000);
          await checkImageOutput(output);
          const release = await queue.acquire(signal);
          let submissionState;
          let job;
          const onPollRetry = host.pollProgress(exec, label);
          try {
            signal.throwIfAborted();
            const videos = videoSources ? await readVideoReferences(videoSources, videoReference, signal, host.directory) : undefined;
            const images = sources ? await readReferences(sources, signal, VIDEO_IMAGE_TOTAL_BYTES, undefined, imageSource === 'url') : undefined;
            if (imageSource === 'both') images?.forEach((image, index) => { image.url = new URL(sources[index].trim()).href; });
            const generationProtection = selection.promptDefaults?.generationProtection !== false;
            const result = await generateMedia({ generationProtection, providerId: protocol, model, audioType, prompt, baseUrl, apiKey, credentials, auth, options, optionMappings: provider.modelOptions?.[model]?.optionMappings,
              schemaModel: detail.schemaModel, sceneLimit: detail.sceneLimit, canvasVideo, speechDelivery: provider.modelOptions?.[model]?.speechDelivery,
              workflow, workflowFormat, request, output: returnOutput, inputOverrides, signal, streamOutput: true,
              onJob: (progress) => {
                job = progress;
                onPollRetry(progress.attempt, progress.limit);
              },
              images, imageMode, imageInput, imageInputJson, videos, videoInput, videoInputJson, audios: audioSources, referenceFields,
              frameInput: resolved.frameInput, imageRoles: resolved.imageRoles, referenceEnabled: resolved.referenceEnabled,
              fetch: async (url, init) => {
                // Only the initial POST can reject submission. Some providers also poll with POST.
                if (submissionState || init?.method !== 'POST') return host.fetch(url, init, baseUrl);
                submissionState = 'unknown';
                const response = await host.fetch(url, init, baseUrl);
                const { status } = response;
                if (status >= 400 && status < 500 && status !== 408) submissionState = 'rejected';
                return response;
              } });
            submissionState = 'accepted';
            if (job) job.phase = 'save';
            const saved = await saveMedia(output, result, kind, signal, generationProtection && {
              subprocess: ctx.get?.('subprocess'), cacheDirectory: directory
            });
            if (result.detectedOutput && !saved.note) await store.rememberOutput(kind, provider, model, result.detectedOutput);
            if (saved.note && !selection.proactiveRead) return { ...saved, pathOnly: true };
            host.present(exec, saved.path, saved.note || `AI ${label}`);
            const durationSeconds = await Promise.race([
              playbackDuration(saved.path, kind).catch(() => undefined),
              delay(PLAYBACK_RESULT_WAIT_MS, undefined, { ref: false })
            ]);
            const payload = { ...saved, model, ...(durationSeconds && { durationSeconds }) };
            if (selection.proactiveRead === true) await attachGeneratedMedia(ctx, host.log, payload);
            return payload;
          } catch (error) {
            if (job) throw mediaJobError(error, job, signal);
            if (submissionState && !error?.submissionState) {
              const failure = error instanceof Error ? error : new Error(error?.message || 'Media generation failed.');
              failure.submissionState = submissionState;
              throw failure;
            }
            throw error;
          } finally {
            onPollRetry(0);
            release();
          }
        };
        const key = host.invocationKey(exec, name);
        let result;
        if (key) {
          const fingerprint = createHash('sha256').update(stableStringify([
            current.signature, model || requestedModel, provider?.id, provider?.protocol, provider?.baseUrl, provider?.auth, provider?.keyRef,
            provider?.extraRef, resolved?.workflow, resolved?.request, resolved?.options, provider?.modelOptions?.[model]?.speechDelivery,
            Object.values(resolved?.optionSpec || {}).map((field) => field.default), cwd, prompt, args?.options,
            sources, requestedImageMode, resolved?.imageInputJson, videoSources, resolved?.videoInput, resolved?.videoInputJson,
            resolved?.imageInput, resolved?.referenceFields, resolved?.frameInput, resolved?.imageRoles, resolved?.referenceEnabled,
            resolved?.output, resolved?.workflowFormat,
            audioSources, args?.output_count, args?.output_index, args?.batch_confirmation
          ])).digest('hex');
          result = (await calls.run(key, fingerprint, run)).value;
        } else {
          result = await run();
        }
        if (result.path && args?.inspect_result !== true && outputLimit && args.output_count === 1) exec?.concludeTurn?.();
        return result;
      }
    };
    // Scope is a host-only argument. No tool parameter or agent execution can supply it.
    generators.set(name, tool.execute);
    register({ ...tool, execute: (args, exec) => tool.execute(args, exec) });
  }
  for (const kind of MEDIA_KINDS) {
    registerMediaTool(kind, false);
    registerMediaTool(kind, true);
  }
  return {
    catalog: store.catalog,
    describe: mediaSettingsView,
    async generate(kind, providerId, model, args, exec, scoped) {
      const selection = await store.selectModel(kind, providerId, model);
      const editing = args.images || args.audios || args.videos;
      const run = generators.get(`mo_${kind}_${editing ? 'edit' : 'generate'}`);
      return run(args, exec, { ...scoped, selection });
    }
  };
}
