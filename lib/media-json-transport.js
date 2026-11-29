import { randomUUID } from 'node:crypto';

const STREAM_THRESHOLD = 16 * 1024 * 1024;
const CHUNK_SIZE = 48 * 1024; // Whole Base64 groups until the final chunk.

export class InlineMedia {
  constructor(buffer, prefix = '') {
    this.buffer = buffer;
    this.prefix = prefix;
  }
}

export function jsonMediaInit(data) {
  if (data === undefined || typeof data === 'string') return { body: data };
  let fields;
  let rawBytes = 0;
  const json = JSON.stringify(data, (_key, value) => {
    if (!(value instanceof InlineMedia)) return value;
    fields ??= [];
    const marker = randomUUID();
    fields.push({ buffer: value.buffer, prefix: value.prefix, marker: JSON.stringify(marker) });
    rawBytes += value.buffer.length;
    return marker;
  });
  if (!fields) return { body: json };
  if (rawBytes < STREAM_THRESHOLD) {
    return { body: JSON.stringify(data, (_key, value) => value instanceof InlineMedia
      ? value.prefix + value.buffer.toString('base64') : value) };
  }

  let cursor = 0;
  let length = Buffer.byteLength(json);
  for (const field of fields) {
    field.at = json.indexOf(field.marker, cursor);
    cursor = field.at + field.marker.length;
    field.opening = JSON.stringify(field.prefix).slice(0, -1);
    length += Buffer.byteLength(field.opening) + 1 + 4 * Math.ceil(field.buffer.length / 3) - field.marker.length;
  }
  function* chunks() {
    let offset = 0;
    for (const { at, buffer, marker, opening } of fields) {
      yield Buffer.from(json.slice(offset, at) + opening);
      for (let index = 0; index < buffer.length; index += CHUNK_SIZE) {
        yield Buffer.from(buffer.toString('base64', index, Math.min(buffer.length, index + CHUNK_SIZE)), 'ascii');
      }
      yield Buffer.from('"');
      offset = at + marker.length;
    }
    yield Buffer.from(json.slice(offset));
  }
  const bytes = chunks();
  return { length, duplex: 'half', body: new ReadableStream({
    pull(controller) {
      const item = bytes.next();
      if (item.done) controller.close();
      else controller.enqueue(item.value);
    },
    cancel() { bytes.return(); }
  }) };
}
