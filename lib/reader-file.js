import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { access, mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createGunzip } from 'node:zlib';

export const pluginRoot = fileURLToPath(new URL('../', import.meta.url));
const verified = new Map();

// Check old caches without needing their original manifests. Avoid hashing a large model on every segment.
export async function verifiedFile({ target, bytes, sha256, executable }, signal) {
  signal?.throwIfAborted();
  try {
    const info = await stat(target);
    if (!info.isFile() || info.size !== bytes) return false;
    if (executable) await access(target, constants.X_OK);
    const key = [info.ino, info.mtimeMs, info.ctimeMs, sha256].join('/');
    if (verified.get(target) !== key) {
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(target, { signal })) hash.update(chunk);
      if (hash.digest('hex') !== sha256) return false;
      verified.set(target, key);
    }
    return true;
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EACCES') return false;
    throw error;
  }
}

export async function writeAsset(asset, openPart, signal) {
  const { target, bytes, sha256, executable, gzip, parts } = asset;
  if (await verifiedFile(asset, signal)) return target;
  async function* source() {
    for (const part of parts) {
      signal?.throwIfAborted();
      yield* await openPart(part);
    }
  }
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const staged = `${target}.${randomUUID()}.tmp`;
  const hash = createHash('sha256');
  let size = 0;
  const validate = new Transform({
    transform(chunk, _encoding, done) {
      size += chunk.length;
      if (size > bytes) return done(Object.assign(new Error('媒体组件超过预期大小。'), { code: 'INVALID_ASSET' }));
      hash.update(chunk);
      done(null, chunk);
    }
  });
  try {
    await pipeline(Readable.from(source()), ...(gzip ? [createGunzip()] : []), validate,
      createWriteStream(staged, { flags: 'wx', mode: executable ? 0o700 : 0o600 }), { signal });
    if (size !== bytes || hash.digest('hex') !== sha256) {
      throw Object.assign(new Error(`媒体组件校验失败：${path.basename(target)}`), { code: 'INVALID_ASSET' });
    }
    signal?.throwIfAborted();
    try { await rename(staged, target); }
    catch (error) { if (!await verifiedFile(asset, signal)) throw error; }
  } finally {
    await rm(staged, { force: true });
  }
  return target;
}

// Only local files are consulted here. Downloads are confined to the approved installation path.
export async function localAsset(asset, signal, root = pluginRoot) {
  if (await verifiedFile(asset, signal)) return asset.target;
  const legacy = (part) => path.join(root, part);
  // Preserve available legacy files outside the replaceable package, including encoder and tokens.
  try {
    for (const part of asset.parts) await access(legacy(part));
    return await writeAsset(asset, (part) => createReadStream(legacy(part), { signal }), signal);
  } catch (error) {
    if (['ENOENT', 'Z_DATA_ERROR', 'Z_BUF_ERROR', 'INVALID_ASSET'].includes(error.code)) return undefined;
    throw error;
  }
}
