import { referenceValue, setReferenceField } from './media-reference-fields.js';

const TEMPLATE_VARIABLE = /\{\{\s*(\w+)\s*\}\}/g;
const EXACT_MEDIA_VARIABLE = /^\{\{\s*((?:image|video)\w*)\s*\}\}$/;
const CUSTOM_MEDIA_BODY_LIMIT = 64 * 1024 * 1024;

function templateString(value, variables, preserveMediaValues, join) {
  if (preserveMediaValues) {
    const exact = EXACT_MEDIA_VARIABLE.exec(value);
    if (exact && Object.hasOwn(variables, exact[1])) return variables[exact[1]];
  }
  const parts = [];
  let start = 0;
  for (const match of value.matchAll(TEMPLATE_VARIABLE)) {
    const key = match[1];
    if (!Object.hasOwn(variables, key) || Array.isArray(variables[key])) continue;
    parts.push(value.slice(start, match.index), variables[key] ?? '');
    start = match.index + match[0].length;
  }
  return start ? join([...parts, value.slice(start)]) : value;
}

const joinStrings = (parts) => parts.join('');

export function fillMediaTemplate(value, variables, preserveMediaValues = false, join = joinStrings) {
  if (typeof value === 'string') return templateString(value, variables, preserveMediaValues, join);
  if (Array.isArray(value)) return value.map((item) => fillMediaTemplate(item, variables, preserveMediaValues, join));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) =>
      [key, fillMediaTemplate(item, variables, preserveMediaValues, join)]));
  }
  return value;
}

// Delay encoding and interpolation until the merged request fits the byte budget.
class DeferredString {
  constructor(bytes, render) {
    this.bytes = bytes;
    this.render = render;
  }

  toJSON() {
    return this.render();
  }
}

const jsonStringBytes = (value) => Buffer.byteLength(JSON.stringify(value));
const deferredLiteral = (value) => new DeferredString(jsonStringBytes(value) - 2, () => value);

function joinDeferredStrings(parts) {
  // Counting the segments separately also bounds adjacent escaped surrogate halves.
  const bytes = parts.reduce((total, part) => total + (part instanceof DeferredString ? part.bytes : jsonStringBytes(part) - 2), 0);
  return new DeferredString(bytes, () => parts.map((part) => part instanceof DeferredString ? part.toJSON() : part).join(''));
}

function deferredImages(images, format) {
  return images.map((image) => {
    if (format === 'url') return deferredLiteral(image.url);
    const prefix = format === 'data-url' ? `data:${image.contentType};base64,` : '';
    let encoded;
    return new DeferredString(jsonStringBytes(prefix) - 2 + 4 * Math.ceil(image.buffer.byteLength / 3),
      () => encoded ??= prefix + image.buffer.toString('base64'));
  });
}

function mergeInputFields(body, fields, combineReferenceFields = false) {
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof DeferredString);
  return { ...body, ...Object.fromEntries(Object.entries(fields).map(([key, value]) => {
    const original = Object.hasOwn(body, key) ? body[key] : undefined;
    if (object(original) && object(value)) return [key, mergeInputFields(original, value, combineReferenceFields)];
    if (combineReferenceFields && original !== undefined) {
      if (Array.isArray(original) && Array.isArray(value)) return [key, [...original, ...value]];
      throw new Error('参考图和参考视频的 JSON 映射使用了相同字段，请分别设置字段。');
    }
    return [key, value];
  })) };
}

function serializeCustomBody(data) {
  let bytes = 0;
  const add = (size) => {
    bytes += size;
    if (bytes > CUSTOM_MEDIA_BODY_LIMIT) throw new Error('Custom media request body exceeds 64 MiB');
  };
  function count(value) {
    if (value instanceof DeferredString) add(value.bytes + 2);
    else if (typeof value === 'string') add(jsonStringBytes(value));
    else if (Array.isArray(value)) {
      add(2 + Math.max(0, value.length - 1));
      for (const item of value) count(item);
    } else if (value && typeof value === 'object') {
      add(2);
      let separator = 0;
      for (const [key, item] of Object.entries(value)) {
        if (item === undefined) continue;
        add(separator + jsonStringBytes(key) + 1);
        count(item);
        separator = 1;
      }
    } else add(JSON.stringify(value)?.length ?? 4);
  }
  count(data);
  return JSON.stringify(data);
}

function appendFrameFields(body, mapping, mode, frames) {
  const roleOf = index => index || mode === 'last_frame' ? 'last_frame' : 'first_frame';
  if (mapping.style === 'fields') {
    for (const [index, frame] of frames.entries()) {
      const keys = (roleOf(index) === 'first_frame' ? mapping.first : mapping.last).split('.');
      const name = keys.pop();
      let target = body;
      for (const key of keys) {
        if (!Object.hasOwn(target, key)) setReferenceField(target, key, {});
        target = target[key];
        if (!target || Object.getPrototypeOf(target) !== Object.prototype) {
          throw new Error('Frame input conflicts with an existing parameter: ' + key);
        }
      }
      setReferenceField(target, name, frame);
    }
    return;
  }
  const key = mapping.style === 'role' ? 'content' : mapping.style;
  if (!Object.hasOwn(body, key)) setReferenceField(body, key, []);
  if (!Array.isArray(body[key])) throw new Error('Frame input requires an array: ' + key);
  frames.forEach((url, index) => {
    const role = roleOf(index);
    body[key].push(mapping.style === 'image_list' ? { image: url, type: role === 'last_frame' ? 'end_frame' : role }
      : mapping.style === 'content' ? { type: role, url }
        : { type: 'image_url', image_url: { url }, [mapping.style === 'role' ? 'role' : 'frame_type']: role });
  });
}

// The active frame mapping replaces ordinary image placeholders. Drop their
// argument (including a dedicated array item) without changing the saved body.
function omitImageSlots(value) {
  if (typeof value === 'string' && /^\{\{\s*images?\s*\}\}$/.test(value)) return undefined;
  if (Array.isArray(value)) return value.map(omitImageSlots).filter(item => item !== undefined);
  if (!value || typeof value !== 'object') return value;
  const entries = Object.entries(value).map(([key, item]) => [key, omitImageSlots(item)]);
  const kept = entries.filter(([, item]) => item !== undefined);
  if (entries.length && (!kept.length || (kept.length < entries.length && kept.every(([key]) => ['role', 'type'].includes(key))))) return;
  return Object.fromEntries(kept);
}

function mediaForm(json, files) {
  const form = new FormData();
  const data = JSON.parse(json);
  for (const [key, value] of Object.entries(data)) {
    if (value == null) continue;
    form.append(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
  }
  let total = Buffer.byteLength(json);
  for (const [name, items] of files) {
    if (!name || form.has(name)) throw new Error('Missing or conflicting upload field: ' + (name || ''));
    for (const [index, item] of items.entries()) {
      total += item.buffer.length;
      if (total > CUSTOM_MEDIA_BODY_LIMIT) throw new Error('Custom media request body exceeds 64 MiB');
      const extension = item.contentType === 'video/quicktime' ? 'mov' : item.contentType.split('/')[1];
      form.append(name, new Blob([item.buffer], { type: item.contentType }), 'reference-' + (index + 1) + '.' + extension);
    }
  }
  return form;
}

export function customMediaBody({ body, transport, model, prompt, images, imageFormat, imageJson, frameInput, imageMode, videos = [], videoInput, videoJson, inputOverrides,
  audios = [], referenceFields = {} }) {
  const variables = { model: deferredLiteral(model), prompt: deferredLiteral(prompt) };
  const frames = frameInput && frameInput.enabled !== false && imageMode && imageMode !== 'reference';
  const imageValues = imageFormat && imageFormat !== 'multipart' && !frames ? deferredImages(images, imageFormat) : [];
  Object.assign(variables, { images: referenceFields.image ? [] : imageValues, image: referenceFields.image ? null : imageValues[0] ?? null });
  const videoValues = videoInput === 'multipart' ? [] : deferredImages(videos, ['base64', 'data-url'].includes(videoInput) ? videoInput : 'url');
  const videoVariables = { video: videoValues[0] ?? null, videos: videoValues, video_url: videoValues[0] ?? null, videos_url: videoValues };
  const simpleVideo = ['url', 'base64', 'data-url'].includes(videoInput);
  if (simpleVideo && !referenceFields.video) Object.assign(variables, videoVariables);
  else if (videoInput) Object.assign(variables, { video: null, videos: [], video_url: null, videos_url: [] });
  const template = JSON.parse(body);
  const files = [];
  const upload = (kind, pattern, items) => {
    const slots = Object.keys(template).filter(key => typeof template[key] === 'string' && pattern.test(template[key]));
    for (const key of slots) delete template[key];
    if (!items.length) return;
    const name = referenceFields[kind]?.name || (slots.length === 1 && slots[0]);
    if (!name) throw new Error('File uploads require a single top-level ' + kind + ' field.');
    files.push([name, items]);
  };
  if (!frames && imageFormat === 'multipart') upload('image', /^\{\{\s*images?\s*\}\}$/, images);
  if (videoInput === 'multipart') upload('video', /^\{\{\s*videos?(?:_url)?\s*\}\}$/, videos);
  const data = { ...fillMediaTemplate(frames ? omitImageSlots(template) : template, variables, true, joinDeferredStrings),
    ...Object.fromEntries(inputOverrides.map(({ key, value }) => [key, value])) };
  let references;
  if (imageJson && images.length && !frames) {
    for (const [encoding, [single, array]] of imageJson.formats) {
      variables[array] = deferredImages(images, encoding);
      variables[single] = variables[array][0];
    }
    references = fillMediaTemplate(imageJson.template, variables, true, joinDeferredStrings);
  }
  if (videoJson && videos.length) {
    const videoFields = fillMediaTemplate(videoJson, { ...variables, ...videoVariables }, true, joinDeferredStrings);
    references = references ? mergeInputFields(references, videoFields, true) : videoFields;
  }
  const merged = references ? mergeInputFields(data, references) : data;
  if (frames && frameInput.format === 'multipart') {
    images.forEach((item, index) => files.push([index || imageMode === 'last_frame' ? frameInput.last : frameInput.first, [item]]));
  } else if (frames) appendFrameFields(merged, frameInput, imageMode, deferredImages(images, frameInput.format));
  for (const [kind, values] of [['audio', audios], ['image', imageValues], ['video', simpleVideo ? videoValues : []]]) {
    const field = referenceFields[kind];
    if (field && values.length) setReferenceField(merged, field.name, referenceValue(field, values));
  }
  const json = serializeCustomBody(merged);
  if (transport === 'multipart') return mediaForm(json, files);
  if (files.length) throw new Error('File uploads require multipart/form-data.');
  return json;
}
