// The web client embeds this factory so it can stay compatible with the host's classic script loader.
export function createMediaModelContract() {
  const defaultOptionTextLimit = 2048;
  const mediaTemplateBinding = /\{\{\s*(prompt|model|images?\w*|videos?(?:_url)?)\s*\}\}/;
  const hasOwn = (record, key) => Object.prototype.hasOwnProperty.call(record, key);
  const matcherTests = new WeakMap();

  function mediaModelIdOf(preset, id) {
    const raw = String(id || '').trim();
    if (!preset || !raw) return undefined;
    const catalog = preset.catalogModels || preset.models || [];
    if (catalog.includes(raw)) return raw;
    let tests = matcherTests.get(preset);
    if (!tests) {
      tests = (preset.modelMatchers || []).map((rule) => ({ ...rule, test: new RegExp(rule.pattern, 'i') }));
      matcherTests.set(preset, tests);
    }
    let hit;
    for (const rule of tests) {
      if (hit && rule.weight < hit.weight) break;
      if (!rule.test.test(raw)) continue;
      if (hit) return undefined;
      hit = rule;
    }
    return hit?.supported ? hit.model : undefined;
  }

  function inferMediaAudioType(preset, model) {
    const canonical = mediaModelIdOf(preset, model) || model;
    return Object.keys(preset?.audioTypes || {}).find((type) => preset.audioTypes[type].models.includes(canonical))
      || preset?.defaultAudioType;
  }

  function mediaOptionSpec(preset, model, audioType) {
    const options = preset?.audioTypes?.[audioType]?.options || preset?.options || {};
    const overrides = preset?.modelOptionOverrides || {};
    const canonical = mediaModelIdOf(preset, model);
    if (!hasOwn(overrides, canonical)) return options;
    return Object.fromEntries(Object.entries({ ...options, ...overrides[canonical] }).filter(([, field]) => field !== null));
  }

  function mediaMappedSpec(spec, mappings = []) {
    if (!mappings.length) return spec;
    const excludedChoices = mappings.filter((row) => row.hidden).map((row) => row.value);
    const excluded = new Set(excludedChoices);
    const excludedLabels = new Set(excludedChoices.map(String));
    const choices = spec.choices?.filter((value) => !excluded.has(value));
    const labels = Object.fromEntries(Object.entries(spec.labels || {}).filter(([value]) =>
      !excludedLabels.has(value)));
    const custom = mappings.filter((row) => !row.hidden && row.value !== '');
    for (const row of custom) {
      Object.defineProperty(labels, row.value, {
        value: row.label || (hasOwn(labels, row.value) ? labels[row.value] : String(row.value)),
        enumerable: true, configurable: true, writable: true
      });
    }
    const fallback = choices || [...Object.keys(labels), ...custom.map((row) => row.value)];
    return { ...spec, labels, excludedChoices, ...(choices && { choices }),
      default: excluded.has(spec.default) ? fallback[0] : spec.default };
  }

  function mediaSpeechDelivery(preset, model, saved) {
    const rule = preset?.speechDelivery;
    if (!rule) return { mode: 'none', modes: ['none'] };
    const id = mediaModelIdOf(preset, model) || model;
    const recognized = rule.models?.includes(id) || (rule.pattern && new RegExp(rule.pattern, 'i').test(id));
    const modes = recognized || rule.manual ? ['none', ...(rule.voices ? [] : [rule.mode]), 'voices'] : ['none'];
    const defaultMode = recognized ? (rule.voices ? 'voices' : rule.mode) : 'none';
    const mode = modes.includes(saved?.mode) ? saved.mode : defaultMode;
    const voices = mode === 'voices' ? (Array.isArray(saved?.voices) ? saved.voices : rule.voices || []) : undefined;
    return { mode, modes, defaultMode, voices, option: rule.option };
  }

  function mediaVoiceIds(spec, ...values) {
    if (!spec?.voice) return [];
    if (spec.choices) return spec.choices;
    return [...new Set([spec.default, ...Object.keys(spec.labels || {}), ...values])]
      .filter((value) => typeof value === 'string' && value && validMediaOption(value, spec));
  }

  function validMediaOption(value, spec) {
    if (!spec || typeof value !== spec.type || spec.excludedChoices?.includes(value) || (spec.choices && !spec.choices.includes(value))) return false;
    if (spec.type === 'string') return value.length <= (spec.maxLength ?? defaultOptionTextLimit);
    if (spec.type === 'number') return Number.isFinite(value) && !(value < spec.min || value > spec.max)
      && (!spec.integer || Number.isInteger(value));
    return spec.type === 'boolean';
  }

  function mediaWorkflowFieldKey(node, input) {
    const escape = (value) => value.replaceAll('%', '%25').replaceAll('.', '%2E');
    return escape(node) + '.' + escape(input);
  }

  return {
    defaultOptionTextLimit, mediaModelIdOf, inferMediaAudioType, mediaOptionSpec, mediaMappedSpec, validMediaOption,
    mediaWorkflowFieldKey, mediaTemplateBinding, mediaSpeechDelivery, mediaVoiceIds
  };
}

export const {
  defaultOptionTextLimit, mediaModelIdOf, inferMediaAudioType, mediaOptionSpec, mediaMappedSpec, validMediaOption,
  mediaWorkflowFieldKey, mediaTemplateBinding, mediaSpeechDelivery, mediaVoiceIds
} = createMediaModelContract();
