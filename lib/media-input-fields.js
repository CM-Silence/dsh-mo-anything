import { mediaTemplateBinding, mediaWorkflowFieldKey } from './media-model-contract.js';

// Exposed inputs are bound to the configured request or workflow.
const MAX_EXPOSED_INPUTS = 64;
const MAX_OVERRIDE_BYTES = 16 * 1024;

function containsBinding(value) {
  if (typeof value === 'string') return mediaTemplateBinding.test(value);
  return value !== null && typeof value === 'object' && Object.values(value).some(containsBinding);
}

function inputSpec(value) {
  const type = value === null ? 'json' : Array.isArray(value) ? 'array' : typeof value;
  return { type, ...(type === 'string' && { maxLength: 8192 }) };
}

export function indexMediaInputFields({ request, graph }) {
  const fields = new Map();
  if (request) {
    for (const [key, value] of Object.entries(JSON.parse(request.body))) {
      fields.set(key, { key, value, order: fields.size });
    }
  } else if (graph) {
    for (const [node, step] of Object.entries(graph)) {
      for (const [key, value] of Object.entries(step.inputs || {})) {
        if (['string', 'number', 'boolean'].includes(typeof value)) {
          fields.set(mediaWorkflowFieldKey(node, key), { node, key, value, order: fields.size });
        }
      }
    }
  }
  return fields;
}

export function mediaInputBindings(keys, { request, graph, imageJson, videoJson, index }) {
  const names = Array.isArray(keys) ? [...new Set(keys.filter((key) => typeof key === 'string' && key.length <= 256))] : [];
  if (!names.length) return {};
  if (names.length > MAX_EXPOSED_INPUTS) throw new Error('Expose at most 64 media input fields per model.');
  const fields = index ?? indexMediaInputFields({ request, graph });
  const imageFields = imageJson?.template || {};
  const bindings = [];
  for (const name of names) {
    const field = fields.get(name);
    if (field && !Object.hasOwn(imageFields, name) && !Object.hasOwn(videoJson || {}, name) && !containsBinding(field.value)) {
      bindings.push([name, field]);
    }
  }
  bindings.sort(([, a], [, b]) => a.order - b.order);
  return Object.fromEntries(bindings.map(([name, { node, key, value }]) => [name, {
    ...(node !== undefined && { node }), key, spec: inputSpec(value)
  }]));
}

export function resolveMediaInputOverrides(args, bindings) {
  if (args === undefined || !Object.keys(bindings).length) return { options: args, inputOverrides: [] };
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Options must be an object.');
  const options = [];
  const inputOverrides = [];
  for (const [name, value] of Object.entries(args)) {
    if (!Object.hasOwn(bindings, name)) {
      options.push([name, value]);
      continue;
    }
    const { node, key, spec } = bindings[name];
    const type = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
    const size = typeof value === 'string' ? value.length : Buffer.byteLength(JSON.stringify(value) ?? '');
    if ((spec.type !== 'json' && spec.type !== type) || size > (spec.maxLength ?? MAX_OVERRIDE_BYTES)
      || (type === 'number' && !Number.isFinite(value))) throw new Error('Invalid value for ' + name);
    inputOverrides.push({ node, key, value });
  }
  return { options: Object.fromEntries(options), inputOverrides };
}
