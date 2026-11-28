import { createHash, createHmac } from 'node:crypto';

// 这些厂商的鉴权不是在 Key 前面加个前缀就完事：要么按请求内容现算签名（腾讯 TC3、火山引擎），
// 要么按时间戳现算 query（讯飞）。放在这里，preset 表里只留一个 signer 名字。

const hex = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const hmac = (key, value) => createHmac('sha256', key).update(value, 'utf8').digest();

/**
 * 腾讯云 API 3.0 的 TC3-HMAC-SHA256。只覆盖本插件用到的形态：POST、根路径、空 query。
 * 注意 date 必须是 UTC 日期（东八区凌晨会差一天），canonicalHeaders 结尾的换行不能省。
 */
export function tc3Headers({ secretId, secretKey, host, body, service, action, version, timestamp = Math.floor(Date.now() / 1000), region, contentType = 'application/json; charset=utf-8' }) {
  if (typeof secretId !== 'string' || !secretId.trim()) throw new Error('Tencent Cloud requires a Secret ID');
  if (typeof secretKey !== 'string' || !secretKey.trim()) throw new Error('Tencent Cloud requires a Secret Key');
  if (typeof body !== 'string') throw new Error('Tencent Cloud requests need a JSON body');
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const signed = 'content-type;host';
  const canonicalHeaders = `content-type:${contentType}\nhost:${host}\n`;
  const canonicalRequest = ['POST', '/', '', canonicalHeaders, signed, hex(body)].join('\n');
  const scope = `${date}/${service}/tc3_request`;
  const toSign = ['TC3-HMAC-SHA256', timestamp, scope, hex(canonicalRequest)].join('\n');
  const signingKey = hmac(hmac(hmac('TC3' + secretKey, date), service), 'tc3_request');
  const signature = createHmac('sha256', signingKey).update(toSign, 'utf8').digest('hex');
  const headers = {
    Host: host, 'Content-Type': contentType,
    Authorization: `TC3-HMAC-SHA256 Credential=${secretId}/${scope}, SignedHeaders=${signed}, Signature=${signature}`,
    'X-TC-Action': action, 'X-TC-Version': version, 'X-TC-Timestamp': String(timestamp)
  };
  if (region) headers['X-TC-Region'] = region;
  return headers;
}

/** 火山引擎 OpenAPI 的 POST 请求签名，查询串由调用端按参数名排序。 */
export function volcengineHeaders({ accessKey, secretKey, host, pathname, query, body, service, region, now = Date.now() }) {
  if (!accessKey?.trim() || !secretKey?.trim()) throw new Error('Volcengine music requires both an Access Key ID and a Secret Access Key');
  const time = new Date(now).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const date = time.slice(0, 8);
  const payloadHash = hex(body);
  const contentType = 'application/json';
  const signed = 'content-type;host;x-content-sha256;x-date';
  const canonicalHeaders = `content-type:${contentType}\nhost:${host}\nx-content-sha256:${payloadHash}\nx-date:${time}\n`;
  const canonical = ['POST', pathname, query, canonicalHeaders, signed, payloadHash].join('\n');
  const scope = `${date}/${region}/${service}/request`;
  const toSign = ['HMAC-SHA256', time, scope, hex(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(secretKey, date), region), service), 'request');
  return {
    Host: host, 'Content-Type': contentType, 'X-Content-Sha256': payloadHash, 'X-Date': time,
    Authorization: `HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signed}, Signature=${hmac(key, toSign).toString('hex')}`
  };
}

/**
 * 讯飞开放平台的 query 签名：待签串固定是 host / date / 请求行三行，date 是 RFC1123 GMT。
 */
export function xfyunSignedUrl({ url, apiKey, apiSecret, now = Date.now(), method = 'GET' }) {
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('iFlytek requires an API Key');
  if (typeof apiSecret !== 'string' || !apiSecret.trim()) throw new Error('iFlytek requires an API Secret');
  const target = new URL(url);
  const date = new Date(now).toUTCString();
  // 长文本接口用 POST 做创建与查询，待签串的请求行必须跟着换，否则签名对不上。
  const origin = `host: ${target.host}\ndate: ${date}\n${method} ${target.pathname} HTTP/1.1`;
  const signature = createHmac('sha256', apiSecret).update(origin, 'utf8').digest('base64');
  const authorization = Buffer.from(
    `api_key="${apiKey}",algorithm="hmac-sha256",headers="host date request-line",signature="${signature}"`, 'utf8'
  ).toString('base64');
  target.searchParams.set('host', target.host);
  target.searchParams.set('date', date);
  target.searchParams.set('authorization', authorization);
  return target.toString();
}

/** 把 https 基址换成 wss，保留路径。 */
export function webSocketUrl(baseUrl, path) {
  const url = new URL(baseUrl);
  url.protocol = url.protocol === 'http:' ? 'ws:' : 'wss:';
  url.pathname = path;
  url.search = '';
  return url.toString();
}
