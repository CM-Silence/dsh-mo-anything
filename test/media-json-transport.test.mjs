import assert from 'node:assert/strict';
import test from 'node:test';
import { InlineMedia, jsonMediaInit } from '../lib/media-json-transport.js';

test('large media JSON streams exact bytes, including escaped text and padded Base64', async () => {
  const first = Buffer.alloc(16 * 1024 * 1024 + 2, 0xae);
  const second = Buffer.from([10, 20]);
  const prefix = 'data:video/mp4;base64,';
  const payload = { prompt: '中文 \"文本\"', fields: [new InlineMedia(first), { url: new InlineMedia(second, prefix) }] };
  const init = jsonMediaInit(payload);
  assert.equal(init.duplex, 'half');
  assert.ok(init.body instanceof ReadableStream);
  const body = await new Response(init.body).text();
  assert.equal(Buffer.byteLength(body), init.length);
  assert.equal(body, JSON.stringify({ prompt: payload.prompt, fields: [first.toString('base64'), { url: prefix + second.toString('base64') }] }));
});
