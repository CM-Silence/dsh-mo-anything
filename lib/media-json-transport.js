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

// Paths are data, never code. Allow both data.0.url and data[0].url, an
// array wildcard and ordered alternatives. Never search input/preview URLs.
export function validMediaOutputPath(path) {
  return typeof path === 'string' && path.length <= 256 && path.split('|').every(part =>
    /^(?:[\w-]+|\*)(?:\[\d*\])*(?:\.(?:[\w-]+|\*)(?:\[\d*\])*)*$/.test(part.trim()));
}

function* mediaValues(root, keys, index = 0) {
  if (index === keys.length) {
    if (root != null && root !== '') yield root;
    return;
  }
  // Some job services return a JSON string rather than an object in resultJson.
  if (index && typeof root === 'string' && root.length <= 1024 * 1024 && /^\s*[{[]/.test(root)) {
    try { root = JSON.parse(root); } catch { return; }
  }
  if (!root || typeof root !== 'object') return;
  const key = keys[index];
  if (key === '*') {
    for (const child of Object.values(root)) yield* mediaValues(child, keys, index + 1);
  } else if (Object.hasOwn(root, key)) yield* mediaValues(root[key], keys, index + 1);
}

export function mediaValue(root, path, accept = value => typeof value === 'string' && value.trim()) {
  for (const item of Array.isArray(path) ? path : path.split('|')) {
    const keys = item.trim().replace(/\[(\d*)\]/g, (_, n) => '.' + (n || '*')).split('.');
    for (const value of mediaValues(root, keys)) if (accept(value)) return value;
  }
}

// Only unwrap documented output envelopes. In particular, content[] and
// metadata can also contain the original image, source video or cover art.
const containers = ['', 'data.', 'output.', 'result.', 'data.output.', 'data.result.', 'data.data.', 'data.data.data.', 'task.', 'job.'];
const expanded = paths => paths.flatMap(path => containers.map(prefix => prefix + path));
export const mediaTaskPaths = {
  id: expanded(['task_id', 'taskId', 'job_id', 'jobId', 'remote_id', 'prediction_id', 'generation_id', 'id', 'request_id', 'requestId']),
  poll: expanded(['polling_url', 'status_url', 'poll_url', 'urls.get', 'pollingUrl', 'statusUrl']),
  status: [...expanded(['task_status', 'taskStatus']), 'data.state', 'data.data.status', 'data.status',
    'output.status', 'result.status', 'task.status', 'job.status', 'task.state', 'job.state', 'state', 'status', 'done'],
  via: ['response_url', 'data.response_url']
};
const mediaPaths = Object.fromEntries(['audio', 'video'].map(kind => [kind, [
  ...expanded([kind + '_url', kind + 'Url', kind + '.url', kind + '[].url', kind + 's[].url', 'content.' + kind + '_url',
    'task_result.' + kind + 's[].url', 'task_result.' + kind + 's[].url_mp3']),
  ...(kind === 'audio' ? ['data.data[].audio_url', 'data.response.sunoData[].audioUrl', 'data[].audio_url',
    'data[].audioUrl', 'data.result.music[].audio_url',
    'result.fileInfo.mp3Url', 'data.output.tracks[].audioUrl', 'data.output.tracks[].audio_url'] :
    ['data[].video_url', 'data[].videoUrl', 'data[].outputs[].url', 'video_result[].url', 'output.results[].video_url',
      'response.generateVideoResponse.generatedSamples[].video.uri', 'response.videos[].uri', 'outputs[].content_url',
      'fastrouter_assets.urls[]', 'metadata.video_url']),
  ...expanded(['result_url', 'resultUrl', 'resultUrls[]', 'resultJson.resultUrls[]', 'download_url', 'downloadUrl',
    'output_url', 'unsigned_urls[]', 'metadata.url', 'url', 'file_url']),
  'data[].url', 'outputs[].download_url', 'outputs[].url', 'data.outputs[].url', 'output[].url', 'results[].url',
  'data.outputs[].' + kind + '_url', 'outputs[].' + kind + '_url', 'data.result.urls[]', 'result.urls[]', 'urls[]', 'data.urls[]',
  'output[]', 'data.output[]', 'result[]', 'outputs[]', 'data.outputs[]', 'data.response.resultUrls[]',
  'result', 'output', 'data.result', 'data.output', kind, 'data.' + kind, 'content'
]]));

export function mediaLink(value, kind) {
  if (typeof value !== 'string') return;
  const text = value.trim();
  if (text.length <= 16384 && !/^\/9j\//.test(text)) {
    if (/^(?:https?:\/\/|\/(?!\/)|\.\/)[^\s<>"\\]+$/i.test(text)) return text;
    if (/^[\w.-][^\s<>"\\:]*\.(?:mp3|wav|m4a|flac|ogg|opus|aac|mp4|mov|webm)(?:[?#][^\s<>"\\]*)?$/i.test(text)) return text;
  }
  if (text.slice(0, 12).toLowerCase().startsWith('data:' + kind + '/')) return text;
}

export function mediaResultLink(value, kind) {
  const url = mediaLink(value, kind);
  if (!url || /^data:/i.test(url)) return url;
  const other = kind === 'audio' ? /\.(?:mov|mp4|webm)$/i : /\.(?:mp3|wav|m4a|flac|ogg|opus|aac)$/i;
  const path = url.split(/[?#]/, 1)[0];
  if (!other.test(path) && !/\.(?:png|jpe?g|webp|gif)$/i.test(path)) return url;
}

// Reuse only known output paths, including metadata.url. A generic recursive
// search must still ignore metadata because it can contain input files.
export function knownMediaPath(result, kind, value) {
  return mediaPaths[kind].find(path => mediaValue(result, path)?.trim() === value);
}

const CLIP_SUCCESS = 'complete,completed,success,succeeded,done';
const clipReady = new Set(CLIP_SUCCESS.split(','));

// Pick by status, not by position. The same field names drive the first
// extraction and the editable rule saved for subsequent jobs.
export function mediaClipResult(result, kind) {
  const clips = result?.clips ?? result?.data?.clips;
  if (!Array.isArray(clips) || !clips.length) return;
  const names = [kind + 'Url', kind + '_url', 'url'];
  for (const clip of clips) {
    if (clip?.error || clip?.success === false) continue;
    const state = clip?.state ?? clip?.status;
    const conditional = state != null && state !== '';
    if (conditional && !clipReady.has(String(state).trim().toLowerCase())) continue;
    const url = mediaResultLink(mediaValue(clip, names), kind);
    if (!url) continue;
    if (!conditional) return { url };
    const keys = fields => fields.filter(name => clips.some(item => item?.[name] != null)).join(' | ');
    return { url, fields: {
      listPath: result.clips ? 'clips' : 'data.clips', statusPath: keys(['state', 'status']),
      successStatus: CLIP_SUCCESS, responsePath: keys(names)
    } };
  }
}

export function relayMediaLink(result, kind) {
  const clip = mediaClipResult(result, kind);
  if (clip) return clip.url;
  const direct = mediaResultLink(result, kind) || mediaValue(result, mediaPaths[kind], value => mediaResultLink(value, kind));
  return direct?.trim() || chatMediaLink(result, kind);
}

export function chatMediaLink(result, kind) {
  const message = result?.choices?.[0]?.message ?? result?.choices?.[0]?.delta;
  if (/^(?:user|system|developer|tool)$/i.test(message?.role)) return;
  const content = message?.content;
  const pieces = [];
  for (const item of Array.isArray(content) ? content : []) {
    if (item?.type === 'text' && typeof item.text === 'string') pieces.push(item.text);
    if (![kind, kind + '_url', 'output_' + kind].includes(item?.type)) continue;
    const value = item[kind + '_url'] ?? item[kind] ?? item.url;
    const url = mediaResultLink(value?.url ?? value, kind);
    if (url) return url;
  }
  const field = message?.[kind + '_url'];
  const url = mediaResultLink(field?.url ?? field, kind);
  if (url) return url;
  const text = typeof content === 'string' ? content : typeof result === 'string' ? result
    : typeof result?.output_text === 'string' ? result.output_text : pieces.join('');
  const plain = mediaResultLink(text, kind);
  if (plain) return plain;
  // A link in prose must identify itself as the requested media type.
  const extension = kind === 'audio' ? /\.(?:mp3|wav|m4a|flac|ogg|opus|aac)(?:[?#]|$)/i : /\.(?:mp4|mov|webm)(?:[?#]|$)/i;
  for (const [match] of text.matchAll(/https?:\/\/[^\s"'<>()[\]]+/gi)) {
    if (extension.test(match) && mediaLink(match, kind)) return match;
  }
}

// Skip keep-alives without allocating an array of all lines. Some relays
// omit the blank between complete packets; others split one JSON over data: lines.
function* eventData(text) {
  let event, pending = [], count = 0;
  for (const [raw] of text.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)) {
    if (++count > 400000) throw new Error('Too many media stream lines.');
    const line = raw.trim();
    if (!line) {
      if (pending.length) yield [event, pending.join('\n')];
      pending = [];
      event = undefined;
      continue;
    }
    if (line.startsWith(':') || /^(?:id|retry):/.test(line)) continue;
    if (line.startsWith('event:')) {
      event = line.slice(6).trim();
      if (event === 'error') throw new Error('Media generation stream reported an error.');
      continue;
    }
    const data = line.replace(/^data:\s*/, '');
    if (line.startsWith('data:') && (pending.length || !/[}\]]$/.test(data))) pending.push(data);
    else yield [event, data];
  }
  if (pending.length) yield [event, pending.join('\n')];
}

// Assemble only the first choice and final image events. Partial previews,
// reasoning and unrelated choices never become additional paid outputs.
export function readMediaEvents(text, kind, allowPartial = false) {
  const audio = [], hex = [], content = [], blocks = [];
  let result, audioMime, complete = false, frames = 0;
  for (const [event, data] of eventData(text)) {
    if (data === '[DONE]') { complete = true; break; }
    let packet;
    try { packet = JSON.parse(data); } catch {
      if (allowPartial && (audio.length || hex.length)) { complete = false; break; }
      throw new Error('Invalid media stream event.');
    }
    if (++frames > 100000) throw new Error('Too many media stream events.');
    const type = packet?.type || event;
    const candidate = packet?.candidates?.[0];
    const end = candidate?.finishReason ?? candidate?.finish_reason;
    if (packet?.error || packet?.base_resp?.status_code > 0 || packet?.promptFeedback?.blockReason ||
        ['error', 'response.failed', 'response.incomplete'].includes(type) || (end && end !== 'STOP')) {
      throw new Error('Media generation stream reported an error.');
    }
    const choice = Array.isArray(packet?.choices) && packet.choices.find(item => item?.index === 0 || item?.index == null);
    const delta = choice?.delta || choice?.message;
    if (choice?.finish_reason === 'content_filter') throw new Error('Media stream was filtered.');
    if (choice?.finish_reason === 'length') throw new Error('Media stream was truncated.');
    if (choice?.finish_reason === 'stop' || end === 'STOP') complete = true;
    if (typeof delta?.content === 'string') content.push(delta.content);
    if (Array.isArray(delta?.content)) {
      for (const item of delta.content) {
        if (item?.type === 'text' && typeof item.text === 'string') content.push(item.text);
        if ([kind, kind + '_url', 'output_' + kind].includes(item?.type)) blocks.push(item);
      }
    }
    if (delta?.[kind + '_url']) blocks.push({ type: kind + '_url', [kind + '_url']: delta[kind + '_url'] });
    if (type === 'response.output_text.delta' && typeof packet.delta === 'string') content.push(packet.delta);
    if (type === 'response.completed') complete = true;
    const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
    if (kind === 'audio') {
      const bytes = delta?.audio?.data ?? (type === 'response.audio.delta' ? packet.delta : undefined);
      if (typeof bytes === 'string' && bytes) audio.push(bytes);
      for (const part of parts) {
        const inline = part?.inlineData ?? part?.inline_data;
        const mime = inline?.mimeType ?? inline?.mime_type;
        if (part?.thought || !inline?.data || (mime && !/^audio\//i.test(mime))) continue;
        if (mime && audioMime && mime !== audioMime) throw new Error('Audio format changed during generation.');
        audioMime ||= mime;
        audio.push(inline.data);
      }
      if (type === 'response.audio.done') complete = true;
      if (packet?.data?.status === 1 || packet?.data?.status === 2) {
        const { audio: chunk, status } = packet.data;
        if (typeof chunk === 'string' && chunk) {
          // A final packet can contain the entire audio again.
          if (status === 2 && hex.length && chunk.startsWith(hex.join(''))) hex.length = 0;
          hex.push(chunk);
        }
        if (status === 2) complete = true;
      }
    } else if (kind === 'image') {
      if (parts.some(part => !part?.thought && (part?.inlineData || part?.inline_data || part?.fileData || part?.file_data))) result = packet;
      if (delta?.images?.[0]) result = { choices: [{ message: { images: delta.images } }] };
      if (type === 'response.completed' && packet.response?.output?.some?.(item =>
        item?.type === 'image_generation_call' && item.result && (!item.status || item.status === 'completed'))) {
        result = packet.response;
      } else if (type === 'response.output_item.done' && packet.item?.type === 'image_generation_call' &&
          packet.item.result && (!packet.item.status || packet.item.status === 'completed')) {
        result ??= { output: [packet.item] };
        complete = true;
      } else if (/^image_(?:generation|edit)\.completed$/.test(type) && packet.b64_json) {
        complete = true;
        result = { data: [{ b64_json: packet.b64_json }] };
      }
    }
  }
  if (!complete && !(allowPartial && (audio.length || hex.length))) {
    throw Object.assign(new Error('Media stream ended before completion.'), { code: 'stream_incomplete' });
  }
  const message = { content: blocks.length ? blocks : content.join('') };
  return { result: result || { choices: [{ message }] }, audio, audioMime, hex, complete };
}
