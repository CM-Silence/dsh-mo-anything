export const MEDIA_REFERENCE_TYPES = ['audio', 'image', 'video'];
export const MAX_AUDIO_REFERENCES = 10;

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
