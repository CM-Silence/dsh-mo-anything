import assert from 'node:assert/strict';
import test from 'node:test';
import { mediaModelOptions } from '../lib/media-config.js';
import { mediaPromptProfile } from '../lib/media-prompt-profiles.js';
import { MEDIA_PRESETS, mediaAudioType, mediaGeneratorId, mediaModelIdOf } from '../lib/media-providers.js';

function guide(protocol, model, delegated = {}, enabled = true) {
  const preset = MEDIA_PRESETS[protocol];
  const type = mediaAudioType(preset, model);
  return mediaPromptProfile(mediaGeneratorId(protocol, type), preset.kind, mediaModelIdOf(preset, model) || model, type, delegated, enabled);
}

test('prompt rules track the model version and the generator behind a shared audio preset', () => {
  assert.match(guide('elevenlabs', 'eleven_v4'), /\[whispers\]/);
  assert.match(guide('elevenlabs', 'gateway/eleven_v3@latest'), /\[excited\]/);
  assert.doesNotMatch(guide('elevenlabs', 'eleven_flash_v2_5'), /方括号/);
  assert.match(guide('elevenlabs', 'music_v2_5'), /配器/);
  assert.match(guide('elevenlabs', 'eleven_text_to_sound_v2'), /一个清晰的音效/);
  assert.match(guide('bailian-music', 'qwen-audio-3.1-tts-next'), /逐句标明说话人/);
  assert.match(guide('zhipu-video', 'viduq1-text'), /Vidu Q1/);
  assert.match(guide('zhipu-video', 'cogvideox-3'), /CogVideoX/);
});

test('prompt rules expose separate instruction or lyric fields only when delegated', () => {
  assert.match(guide('google-speech', 'gemini-3.8-flash-tts', { style: {} }), /options\.style/);
  assert.doesNotMatch(guide('google-speech', 'gemini-3.8-flash-tts'), /options\.style/);
  assert.match(guide('minimax-speech', 'music-3.0', { lyrics: {} }), /options\.lyrics/);
  assert.doesNotMatch(guide('minimax-speech', 'music-3.0'), /options\.lyrics/);
  assert.equal(guide('runway', 'gen4.5', {}, false), '直接使用用户给出的描述，保留原语言和措辞。');
});

test('speech guides keep exact lines and draft only open-ended scripts', () => {
  const plain = guide('openai-compatible-speech', 'gateway/plain-tts', { instructions: {} });
  assert.match(plain, /原样保留用词、语言、标点和分段/);
  assert.match(plain, /只给了主题或大意.*短句.*保留姓名、数字和事实/);
  assert.match(plain, /不要把生成要求当成台词/);
  for (const [protocol, model] of [
    ['elevenlabs', 'eleven_multilingual_v2'], ['bailian-tts', 'qwen3-tts-flash'],
    ['zhipu-speech', 'glm-tts'], ['doubao-tts', 'seed-tts-1.1'],
    ['iflytek-tts', 'online-tts'], ['iflytek-long-tts', 'long-text-tts'],
    ['google-speech', 'gateway/unknown-tts'], ['openai-compatible-speech', 'gateway/tts-1-hd'],
    ['comfyui-audio', 'workflow-tts'], ['custom-audio', 'generic-tts']
  ]) {
    assert.equal(guide(protocol, model, { style: {}, instructions: {}, emotion: {} }), plain, protocol);
  }
  assert.match(guide('elevenlabs', 'eleven_v4', {}, false), /逐字稿/);
  assert.doesNotMatch(guide('elevenlabs', 'eleven_v4', {}, false), /方括号|避免套话/);
});

test('documented speech controls stay specific to the selected model', () => {
  assert.match(guide('siliconflow-speech', 'overrides/FunAudioLLM/CosyVoice2-0.5B@latest'), /简短指令 <\|endofprompt\|>原台词/);
  assert.match(guide('google-speech', 'gemini-3.8-flash-lite-tts', { style: {} }), /options\.style/);
  assert.match(guide('openai-compatible-speech', 'gateway/gpt-4o-mini-tts-2025-12-15', { instructions: {} }), /options\.instructions/);
  assert.doesNotMatch(guide('openai-compatible-speech', 'gateway/gpt-4o-mini-tts2', { instructions: {} }), /options\.instructions/);
  assert.match(guide('minimax-speech', 'speech-2.8-turbo', { emotion: {} }), /options\.emotion/);
  assert.match(guide('doubao-tts-v3', 'seed-tts-2.0', { style: {} }), /options\.style/);
  assert.match(guide('tencent-tts', 'TextToVoice', { emotion: {} }), /601008.*options\.emotion/);
});

test('delivery is delegated by default for each supported speech model and voice', () => {
  for (const [protocol, model, option, options] of [
    ['google-speech', 'gemini-3.8-flash-tts', 'style'],
    ['openai-compatible-speech', 'gateway/gpt-4o-mini-tts-2025-12-15', 'instructions'],
    ['doubao-tts-v3', 'seed-tts-2.0', 'style'],
    ['minimax-speech', 'gateway/speech-2.8-turbo@r2', 'emotion'],
    ['tencent-tts', 'TextToVoice', 'emotion', { voice: '601008' }],
    ['tencent-tts', 'TextToVoice', 'emotion', { voice: null }]
  ]) {
    const resolved = mediaModelOptions({ protocol, modelOptions: { [model]: { options } } }, model);
    assert.equal(resolved.autoSpec[option]?.picker, false, model);
    assert.equal(Object.hasOwn(resolved.options, option), false, model);
  }
});

test('default delivery respects model capability and advanced settings with either optimization mode', () => {
  function resolve(protocol, model, entry) {
    return mediaModelOptions({ protocol, modelOptions: { [model]: entry } }, model);
  }
  const gemini = 'gemini-3.8-flash-tts';
  const automatic = resolve('google-speech', gemini, {}).autoSpec;
  assert.ok(automatic.style);
  assert.deepEqual(resolve('google-speech', gemini, { promptOptimization: false }).autoSpec, automatic);
  const verbatimGuide = guide('google-speech', gemini, automatic, false);
  assert.match(verbatimGuide, /只有用户明确要求.*否则留空。.*options\.style/);
  assert.doesNotMatch(verbatimGuide, /<short pause>|避免套话/);
  assert.deepEqual(resolve('google-speech', gemini, { hiddenParams: ['style'] }).autoSpec, {});
  const fixed = resolve('google-speech', gemini, { options: { style: 'quiet' } });
  assert.equal(fixed.options.style, 'quiet');
  assert.deepEqual(fixed.autoSpec, {});
  assert.deepEqual(resolve('tencent-tts', 'TextToVoice', { options: { emotion: null } }).autoSpec, {});
  assert.deepEqual(resolve('openai-compatible-speech', 'local-tts', { options: { instructions: null } }).autoSpec, {});
});
