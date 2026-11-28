import assert from 'node:assert/strict';
import test from 'node:test';
import { mediaPromptProfile } from '../lib/media-prompt-profiles.js';
import { MEDIA_PRESETS, mediaAudioType, mediaGeneratorId } from '../lib/media-providers.js';

function guide(protocol, model, delegated = {}, enabled = true) {
  const preset = MEDIA_PRESETS[protocol];
  const type = mediaAudioType(preset, model);
  return mediaPromptProfile(mediaGeneratorId(protocol, type), preset.kind, model, type, delegated, enabled);
}

test('prompt rules track the model version and the generator behind a shared audio preset', () => {
  assert.match(guide('elevenlabs', 'eleven_v4'), /台词前放简短的方括号/);
  assert.match(guide('elevenlabs', 'eleven_flash_v2_5'), /避免 Eleven v3\/v4/);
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
