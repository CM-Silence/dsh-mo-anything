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

export function customMediaBody({ body, model, prompt, images, imageFormat, imageJson, videos = [], videoInput, videoJson, inputOverrides,
  audios = [], referenceFields = {} }) {
  const variables = { model: deferredLiteral(model), prompt: deferredLiteral(prompt) };
  const imageValues = imageFormat ? deferredImages(images, imageFormat) : [];
  Object.assign(variables, { images: referenceFields.image ? [] : imageValues, image: referenceFields.image ? null : imageValues[0] ?? null });
  const videoValues = videos.map(({ url }) => deferredLiteral(url));
  const videoVariables = { video: videoValues[0] ?? null, videos: videoValues, video_url: videoValues[0] ?? null, videos_url: videoValues };
  if (videoInput === 'url' && !referenceFields.video) Object.assign(variables, videoVariables);
  else if (videoInput) Object.assign(variables, { video: null, videos: [], video_url: null, videos_url: [] });
  const data = { ...fillMediaTemplate(JSON.parse(body), variables, true, joinDeferredStrings),
    ...Object.fromEntries(inputOverrides.map(({ key, value }) => [key, value])) };
  let references;
  if (imageJson && images.length) {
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
  for (const [kind, values] of [['audio', audios], ['image', imageValues], ['video', videoInput === 'url' ? videoValues : []]]) {
    const field = referenceFields[kind];
    if (field && values.length) setReferenceField(merged, field.name, referenceValue(field, values));
  }
  return serializeCustomBody(merged);
}
