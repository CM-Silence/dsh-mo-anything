const TEMPLATE_VARIABLE = /\{\{\s*(\w+)\s*\}\}/g;
const EXACT_IMAGE_VARIABLE = /^\{\{\s*(image\w*)\s*\}\}$/;
const CUSTOM_MEDIA_BODY_LIMIT = 64 * 1024 * 1024;

function templateString(value, variables, useImageVariables, join) {
  if (useImageVariables) {
    const exact = EXACT_IMAGE_VARIABLE.exec(value);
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

export function fillMediaTemplate(value, variables, useImageVariables = false, join = joinStrings) {
  if (typeof value === 'string') return templateString(value, variables, useImageVariables, join);
  if (Array.isArray(value)) return value.map((item) => fillMediaTemplate(item, variables, useImageVariables, join));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) =>
      [key, fillMediaTemplate(item, variables, useImageVariables, join)]));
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

function mergeImageFields(body, fields) {
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof DeferredString);
  return { ...body, ...Object.fromEntries(Object.entries(fields).map(([key, value]) => {
    const original = Object.hasOwn(body, key) ? body[key] : undefined;
    return [key, object(original) && object(value) ? mergeImageFields(original, value) : value];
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

export function customMediaBody({ body, model, prompt, images, imageFormat, imageJson, inputOverrides }) {
  const variables = { model: deferredLiteral(model), prompt: deferredLiteral(prompt) };
  if (imageFormat) {
    variables.images = deferredImages(images, imageFormat);
    variables.image = variables.images[0] ?? null;
  }
  const data = { ...fillMediaTemplate(JSON.parse(body), variables, Boolean(imageFormat), joinDeferredStrings),
    ...Object.fromEntries(inputOverrides.map(({ key, value }) => [key, value])) };
  if (!imageJson || !images.length) return serializeCustomBody(data);

  for (const [encoding, [single, array]] of imageJson.formats) {
    variables[array] = deferredImages(images, encoding);
    variables[single] = variables[array][0];
  }
  return serializeCustomBody(mergeImageFields(data, fillMediaTemplate(imageJson.template, variables, true, joinDeferredStrings)));
}
