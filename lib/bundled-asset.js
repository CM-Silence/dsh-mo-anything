import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { access, mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

export async function fileSize(file) {
  try { return (await stat(file)).size; }
  catch (error) { if (error.code !== 'ENOENT') throw error; return 0; }
}

async function* compressedParts(parts) {
  for (const part of parts) yield* createReadStream(part);
}

export async function materializeGzip({ parts, target, bytes, sha256, executable = false }, signal) {
  const ready = async () => {
    if (await fileSize(target) !== bytes) return false;
    if (executable) {
      try { await access(target, constants.X_OK); }
      catch (error) {
        if (error.code === 'ENOENT' || error.code === 'EACCES') return false;
        throw error;
      }
    }
    return true;
  };
  signal?.throwIfAborted();
  if (await ready()) return target;

  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const staged = `${target}.${randomUUID()}.tmp`;
  const hash = createHash('sha256');
  const validate = new Transform({
    transform(chunk, _encoding, done) { hash.update(chunk); done(null, chunk); }
  });
  try {
    await pipeline(Readable.from(compressedParts(parts)), createGunzip(), validate,
      createWriteStream(staged, { flags: 'wx', mode: executable ? 0o700 : 0o600 }), { signal });
    if (await fileSize(staged) !== bytes || hash.digest('hex') !== sha256) throw new Error('内置资源校验失败。');
    try { await rename(staged, target); }
    catch (error) { if (!await ready()) throw error; }
  } finally {
    await rm(staged, { force: true });
  }
  return target;
}
