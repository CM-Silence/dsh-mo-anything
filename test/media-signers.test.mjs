import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import test from 'node:test';

import { tc3Headers, webSocketUrl, xfyunSignedUrl } from '../lib/media-signers.js';

const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const hmac = (key, value) => createHmac('sha256', key).update(value, 'utf8').digest();
const signatureOf = (headers) => /Signature=([a-f0-9]{64})$/.exec(headers.Authorization)?.[1];

test('TC3 signs the same bytes Tencent Cloud expects', () => {
  const body = '{"Text":"你好","SessionId":"abc"}';
  const timestamp = 1_735_689_600; // 2025-01-01T00:00:00Z
  const headers = tc3Headers({
    secretId: 'AKIDtest', secretKey: 'secret', host: 'tts.tencentcloudapi.com', body,
    service: 'tts', action: 'TextToVoice', version: '2019-08-23', timestamp, region: 'ap-guangzhou'
  });
  // 按文档公式重新走一遍，确认我们没有少一个换行或算错 scope。
  const contentType = 'application/json; charset=utf-8';
  const canonicalHeaders = `content-type:${contentType}\nhost:tts.tencentcloudapi.com\n`;
  const canonicalRequest = ['POST', '/', '', canonicalHeaders, 'content-type;host', sha256(body)].join('\n');
  const scope = '2025-01-01/tts/tc3_request';
  const toSign = ['TC3-HMAC-SHA256', timestamp, scope, sha256(canonicalRequest)].join('\n');
  const key = hmac(hmac(hmac('TC3secret', '2025-01-01'), 'tts'), 'tc3_request');
  const expected = createHmac('sha256', key).update(toSign, 'utf8').digest('hex');
  assert.equal(signatureOf(headers), expected);
  assert.equal(headers.Authorization.startsWith('TC3-HMAC-SHA256 Credential=AKIDtest/2025-01-01/tts/tc3_request, SignedHeaders=content-type;host, Signature='), true);
  assert.deepEqual(Object.keys(headers).sort(), ['Authorization', 'Content-Type', 'Host', 'X-TC-Action', 'X-TC-Region', 'X-TC-Timestamp', 'X-TC-Version']);
  assert.equal(headers['X-TC-Timestamp'], '1735689600');
  assert.equal(headers['X-TC-Version'], '2019-08-23');
});

test('TC3 uses the UTC date, so signing near midnight in UTC+8 still matches', () => {
  const late = tc3Headers({
    secretId: 'AKID', secretKey: 'secret', host: 'tts.tencentcloudapi.com', body: '{}',
    service: 'tts', action: 'TextToVoice', version: '2019-08-23', timestamp: 1_735_689_000 // 2024-12-31T23:50:00Z
  });
  assert.match(late.Authorization, /Credential=AKID\/2024-12-31\/tts\/tc3_request/);
  assert.throws(() => tc3Headers({ secretId: '', secretKey: 'secret', host: 'h', body: '{}', service: 'tts', action: 'a', version: 'v' }),
    /Secret ID/);
  assert.throws(() => tc3Headers({ secretId: 'a', secretKey: 'secret', host: 'h', body: {}, service: 'tts', action: 'a', version: 'v' }),
    /JSON body/);
});

test('iFlytek puts the HMAC signature in the query string, not in a header', () => {
  const url = xfyunSignedUrl({
    url: 'wss://tts-api.xfyun.cn/v2/tts', apiKey: 'key', apiSecret: 'secret',
    now: Date.parse('2025-01-01T00:00:00Z')
  });
  const parsed = new URL(url);
  const date = parsed.searchParams.get('date');
  assert.equal(date, new Date(Date.parse('2025-01-01T00:00:00Z')).toUTCString());
  const origin = `host: tts-api.xfyun.cn\ndate: ${date}\nGET /v2/tts HTTP/1.1`;
  const signature = createHmac('sha256', 'secret').update(origin, 'utf8').digest('base64');
  const authorization = Buffer.from(
    `api_key="key",algorithm="hmac-sha256",headers="host date request-line",signature="${signature}"`, 'utf8'
  ).toString('base64');
  assert.equal(parsed.searchParams.get('host'), 'tts-api.xfyun.cn');
  assert.equal(parsed.searchParams.get('authorization'), authorization);
  assert.equal(parsed.protocol, 'wss:');
});

test('the iFlytek signature covers the method line of POST requests', () => {
  const now = Date.parse('2025-01-01T00:00:00Z');
  const url = xfyunSignedUrl({
    url: 'https://api-dx.xf-yun.com/v1/private/dts_create', apiKey: 'key', apiSecret: 'secret', now, method: 'POST'
  });
  const parsed = new URL(url);
  const date = parsed.searchParams.get('date');
  const origin = `host: api-dx.xf-yun.com\ndate: ${date}\nPOST /v1/private/dts_create HTTP/1.1`;
  const signature = createHmac('sha256', 'secret').update(origin, 'utf8').digest('base64');
  const authorization = Buffer.from(
    `api_key="key",algorithm="hmac-sha256",headers="host date request-line",signature="${signature}"`, 'utf8'
  ).toString('base64');
  assert.equal(parsed.searchParams.get('host'), 'api-dx.xf-yun.com');
  assert.equal(parsed.searchParams.get('authorization'), authorization);
  // 同一个 URL 用 GET 签会得到不同的签名——请求行是待签串的一部分。
  assert.notEqual(xfyunSignedUrl({
    url: 'https://api-dx.xf-yun.com/v1/private/dts_create', apiKey: 'key', apiSecret: 'secret', now
  }), url);
});

test('the websocket URL keeps the host and swaps the scheme', () => {  assert.equal(webSocketUrl('https://tts-api.xfyun.cn', '/v2/tts'), 'wss://tts-api.xfyun.cn/v2/tts');
  assert.equal(webSocketUrl('http://127.0.0.1:9000/base', '/v2/tts'), 'ws://127.0.0.1:9000/v2/tts');
});
