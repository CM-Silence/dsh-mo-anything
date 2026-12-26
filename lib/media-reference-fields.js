export const MEDIA_REFERENCE_TYPES = ['audio', 'image', 'video'];
export const MAX_AUDIO_REFERENCES = 10;

// Separate frame fields are optional. Existing single-image templates retain
// their original first-frame behavior until a mapping is explicitly enabled.
export function normalizeFrameInput(input) {
  if (!input) return;
  const { style = 'fields', format = 'url' } = input;
  if (typeof input !== 'object' || Array.isArray(input) ||
      !['fields', 'content', 'role', 'image_list', 'frame_images'].includes(style) ||
      !['url', 'data-url', 'base64', 'multipart'].includes(format)) throw new Error('Choose a supported frame input format.');
  if (format === 'multipart' && style !== 'fields') throw new Error('Frame uploads require separate form fields.');
  const frame = { style, format, ...(input.enabled === false && { enabled: false }) };
  if (style === 'fields') {
    for (const [key, fallback] of [['first', 'first_frame'], ['last', 'last_frame']]) {
      const name = (input[key] ?? fallback);
      if (typeof name !== 'string' || name.length > 256 || !/^[\w-]+(?:\.[\w-]+){0,7}$/.test(name.trim())
          || name.trim().split('.').some(part => ['constructor', 'prototype', '__proto__'].includes(part))) {
        throw new Error('Enter a valid frame field name.');
      }
      frame[key] = name.trim();
    }
    if (frame.first === frame.last || frame.first.startsWith(frame.last + '.') || frame.last.startsWith(frame.first + '.')) {
      throw new Error('The first and last frames require different parameter names.');
    }
  }
  return frame;
}

export function videoImageSource(settings, mode) {
  if (mode && mode !== 'reference' && settings.frameInput?.enabled !== false && settings.frameInput) {
    return settings.frameInput.format;
  }
  return settings.imageJson?.source ?? settings.imageInput;
}

export function normalizeReferenceFields(fields) {
  return Object.fromEntries(MEDIA_REFERENCE_TYPES.flatMap((kind) => {
    const field = fields?.[kind];
    if (!field) return [];
    const name = typeof field.name === 'string' ? field.name.trim() : '';
    if (!name || name.length > 256 || ['__proto__', 'prototype', 'constructor'].includes(name)) {
      throw new Error('Provide a valid reference ' + kind + ' parameter name.');
    }
    return [[kind, { name, ...(field.multiple === true && { multiple: true }) }]];
  }));
}

export function referenceValue(field, values) {
  return field.multiple ? values : values[0];
}

export function setReferenceField(body, defaultName, value, name = defaultName) {
  if (Object.hasOwn(body, name)) throw new Error('Reference parameter conflicts with an existing request field: ' + name);
  Object.defineProperty(body, name, { value, enumerable: true, configurable: true, writable: true });
  return body;
}
