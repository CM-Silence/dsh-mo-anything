import { constants } from 'node:fs';
import { open, rename, unlink, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

import { assertLocalRequest } from './config-store.js';
import { createCallRegistry } from './image-jobs.js';
import { createImageQueue } from './image-queue.js';
import { checkImageOutput } from './image-service.js';
import { stableStringify } from './image-execution.js';
import { createMediaConfigStore, MEDIA_KINDS, mediaOptions, mediaModelOptions } from './media-config.js';
import { generateMedia, listMediaModels, MEDIA_PRESETS } from './media-providers.js';
import { registerPrivateRoute, sendJson } from './web-route.js';

const API = '/api/mo-anything';
const FORMAT = {
  audio: { mp3: 'audio/mpeg', wav: 'audio/wav', pcm: 'audio/pcm', ogg: 'audio/ogg', opus: 'audio/ogg',
    flac: 'audio/flac', m4a: 'audio/mp4', aac: 'audio/aac', webm: 'audio/webm' },
  video: { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/mp4' }
};
const MEDIA = {
  audio: { folder: 'generated-audio', label: '生成音频', timeoutMs: 240_000, bytes: 32 * 1024 * 1024 },
  video: { folder: 'generated-videos', label: '生成视频', timeoutMs: 900_000, bytes: 128 * 1024 * 1024 }
};

function rangeOf(value, length) {
  if (value === undefined) return { start: 0, end: length - 1 };
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2]) || !length) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, length - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(length - 1, Number(match[2])) : length - 1;
  return start <= end ? { start, end } : null;
}

async function saveMedia(directory, asset, kind, signal) {
  const extension = String(asset?.extension || '').replace(/^\./, '').toLowerCase();
  const contentType = Object.hasOwn(FORMAT[kind], extension) && FORMAT[kind][extension];
  const bytes = asset?.bytes;
  if (!contentType || !(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MEDIA[kind].bytes) {
    throw new Error('The provider returned an unsupported or oversized media file.');
  }
  const file = path.join(directory, `${kind}-${randomUUID()}.${extension}`);
  const temporary = file + '.part';
  try {
    signal.throwIfAborted();
    await writeFile(temporary, bytes, { flag: 'wx', signal });
    await rename(temporary, file);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
  return { path: file, contentType };
}

function mediaDescription(config, kind) {
  const { active, providers } = config[kind];
  const provider = providers.find((item) => item.id === active.providerId);
  if (!provider) return { configured: false, hint: `Choose a ${kind} model in DSH settings.` };
  const preset = MEDIA_PRESETS[provider.protocol];
  const { audioType, optionSpec, options } = mediaModelOptions(provider, active.model);
  return {
    configured: provider.keyConfigured || preset.optionalKey === true || provider.auth?.mode === 'none',
    provider: provider.name, model: active.model, ...(audioType && { audioType }), options: optionSpec, defaults: options
  };
}

export function installMediaPlugin(ctx, host) {
  const { directory, log, readBody, publicOrigin, signPreview, resolvePreviewToken } = host;
  const store = createMediaConfigStore({ directory, credentials: host.credentials, log });
  const queue = createImageQueue({ concurrency: 2, maxWaiting: 8, taskLabel: '媒体生成' });
  const calls = createCallRegistry();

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
        const catalog = await listMediaModels({
          ...connection, signal: AbortSignal.timeout(25_000),
          fetch: (url, init) => host.fetch(url, init, connection.baseUrl)
        });
        return sendJson(res, 200, { ok: true, ...catalog });
      } catch (error) {
        return sendJson(res, Number(error?.status) || 400, {
          ok: false, error: error?.localized ? 'Invalid or oversized JSON request.' : error.message
        });
      }
    }
  }), 'mo-anything: media model catalog route');

  ctx.effect(() => registerPrivateRoute(ctx, {
    kind: 'prefix', path: API + '/files',
    async handler(req, res) {
      if (!['GET', 'HEAD'].includes(req.method)) return sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
      const pathname = String(req.url || '').split('?')[0];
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

  register({
    name: 'mo_media_settings',
    description: 'Read the active audio and video model selections and their supported generation options. Use this before generating when you need to choose options. Never switch the user-selected model.',
    parameters: { type: 'object', additionalProperties: false, properties: { kind: { type: 'string', enum: MEDIA_KINDS } } },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { audio: { type: 'object' }, video: { type: 'object' } } },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
    },
    timeoutMs: 15000,
    async execute(args) {
      const config = await store.get();
      const kinds = args?.kind ? MEDIA_KINDS.filter((kind) => kind === args.kind) : MEDIA_KINDS;
      return Object.fromEntries(kinds.map((kind) => [kind, mediaDescription(config, kind)]));
    }
  });

  for (const kind of MEDIA_KINDS) {
    const { label, folder, timeoutMs } = MEDIA[kind];
    const name = `mo_${kind}_generate`;
    register({
      name,
      description: `Generate ${kind} from text with the active DSH model. For speech, pass the exact words to speak. For music, sound effects or video, describe the intended result. Read mo_media_settings for model type and supported options. Return the file link and preserve the user-selected model.`,
      parameters: {
        type: 'object', additionalProperties: false, required: ['prompt'],
        properties: { prompt: { type: 'string' }, options: { type: 'object', additionalProperties: true } }
      },
      output: {
        schema: {
          type: 'object', additionalProperties: false, required: ['path', 'model', 'contentType'],
          properties: { path: { type: 'string' }, model: { type: 'string' }, contentType: { type: 'string' } }
        },
        render(_args, result) {
          const link = publicOrigin() + API + '/files/' + signPreview(result.path);
          return [{ type: 'text', text: `[${label}](${link})` }];
        }
      },
      timeoutMs,
      async execute(args, exec) {
        const prompt = args?.prompt;
        if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 32_000) {
          throw new Error('Provide a nonempty prompt of at most 32,000 characters.');
        }
        const signal = host.makeSignal(exec, timeoutMs - 5_000);
        const { provider, model, apiKey, credentials } = await store.selection(kind);
        const { protocol, baseUrl, auth } = provider;
        const resolved = mediaModelOptions(provider, model);
        const { workflow, request, audioType, optionSpec } = resolved;
        const options = { ...resolved.options, ...mediaOptions(args.options, optionSpec) };
        const cwd = host.cwd(exec);
        const output = cwd ? path.join(cwd, folder) : path.join(directory, 'out', folder);
        const run = async () => {
          await checkImageOutput(output);
          const release = await queue.acquire(signal);
          let submitted = false;
          try {
            signal.throwIfAborted();
            const result = await generateMedia({ providerId: protocol, model, audioType, prompt, baseUrl, apiKey, credentials, auth, options, workflow, request, signal,
              fetch: (url, init) => {
                if (String(init?.method || 'GET').toUpperCase() === 'POST') submitted = true;
                return host.fetch(url, init, baseUrl);
              } });
            const saved = await saveMedia(output, result, kind, signal);
            if (cwd) host.present(exec, saved.path, `AI ${label}`);
            return { ...saved, model };
          } catch (error) {
            // A transport failure after handing off a POST cannot establish that no job was created.
            if (submitted && !error?.submissionState) {
              throw Object.assign(new Error(error?.message || 'Media generation failed.'), { submissionState: 'unknown' });
            }
            throw error;
          } finally {
            release();
          }
        };
        const key = host.invocationKey(exec, name);
        if (!key) return run();
        const fingerprint = createHash('sha256')
          .update(stableStringify([provider.id, protocol, baseUrl, provider.keyRef, auth, model, audioType, cwd, prompt, options, workflow, request])).digest('hex');
        return (await calls.run(key, fingerprint, run)).value;
      }
    });
  }
}
