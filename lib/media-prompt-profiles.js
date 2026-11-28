const SPEECH = '逐字保留用户指定的台词和语言。已给出台词时，只对用户允许调整的部分用标点或分段改善停连。';
const VIDEO = '用自然语言描述主体、动作、场景和镜头的变化。按实际片长安排动作，保留用户指定的台词、文字和限制。';
const MUSIC = '写清曲风、情绪、速度、主要乐器和人声需求。歌词逐字保留。';
const EFFECTS = '描述可听见的声源、材质、距离、起音与尾声。时间顺序比抽象形容词更有用。';

// Notes follow the generation endpoint this plugin uses. Options such as style and
// lyrics only appear in the guide when the user has delegated those fields.
const profiles = {
  'minimax-speech': '需要明确停顿时可用 MiniMax 的 <#秒数#>，保留停顿前后的台词。情绪说明不要写进朗读文本。',
  'google-speech': 'prompt 仅放逐字稿。Gemini Interactions 用独立的语气字段控制表演。',
  'openai-compatible-speech': 'prompt 仅放逐字稿。支持语气指令的兼容模型通过独立字段接收说话要求。',
  'bailian-tts': '按目标口语组织句子和停顿，保留混合语种；prompt 直接传合成文本。',
  'siliconflow-speech': 'CosyVoice2 可按句调整韵律。保持原台词，专名或多语混读按用户给定的读法，避免其他模型的标签。',
  'zhipu-speech': 'GLM-TTS 的 prompt 是直接合成的文本，用自然标点断句，不插入导演说明。',
  'doubao-tts': '按短句组织豆包 1.1 的台词，重音和节奏靠自然标点，不加入 2.0 或 3.0 的控制标签。',
  'doubao-tts-v3': '用完整句子提供豆包 2.0 所需的语境，保留对话语气。独立的语速和音量配置留在参数里。',
  'tencent-tts': '为选定语言及音色提供台词。用户明确需要读音或停顿标记时，沿用该音色支持的腾讯云 SSML。',
  'iflytek-tts': '用简短口语句子与标点控制断句。只有明确要求并确认发音人支持时才插入讯飞的停顿标记。',
  'iflytek-long-tts': '长文按自然段和完整句组织，保留原文顺序及人名术语。',
  'elevenlabs-music': '优先明确制作年代、配器、律动和段落进展，写清人声何时进入。此接口用自然语言描述结构。',
  'minimax-music': 'prompt 写编曲、演唱与制作要求。',
  'bailian-music': 'prompt 写歌曲的使用场景、音乐风格、情绪和乐器，中文或英文均可。',
  'doubao-music': '歌曲写场景、曲风、情绪和演唱语言。纯音乐写配器、律动与段落起伏，避免歌词。',
  'tencent-mureka': '歌词谱曲和纯音乐用紧凑的曲风、速度、情绪和人声短语，提示词控制在 1024 字符内。',
  'tencent-vod-music': '通过云点播调用 MiniMax Music 时，prompt 写风格、编曲和场景。',
  'elevenlabs-sound-effects': '以一个主音效为起点，用简短自然语言写动作、场所和声学质感。',
  'bailian-scene-audio': 'Qwen 场景音频按时间顺序写人声、背景和事件音。多人物逐句标明说话人并引用原台词。',
  'doubao-scene-audio': 'Seed Audio 用一段提示词组织前景对白、周围环境和同步音效。引号内给出台词，避免一小段内塞进过多对白。',
  'kling-audio': '用简洁的“发声事件 + 环境”说明要听到什么，优先描述单个主要事件。',
  'tencent-vod-sfx': '按可灵文生音效的方式描述单个事件及发生环境，按所需顺序写出明确的声响。',
  runway: 'Gen-4.5 用积极、可见的描述，区分画面构成与运动。标明主体和镜头各自怎么动，必要时用时间顺序。',
  'runway-seedance': 'Seedance 按镜头先后写画面变化，用摄影术语描述景别和运镜。对白标明说话人并原样引用。',
  'seedance-ark': '按镜头先后描述画面与声音，动作、摄影机运动及音效尽量对应。原样引用对白并注明说话人。',
  'dashscope-video': '万相 2.7 文生视频按主体、场景、运动、运镜与美学组织，可在主体动作处写清变化过程。',
  'dashscope-wan3': 'Wan 3.0 用清楚的景别、光线和运镜，按时间顺序写动作或镜头。需要声音时标明对白、音效与画面同步点。',
  'google-video': 'Gemini Omni 用自然语言写场景、主体、动作与镜头，明确要渲染的原文和声音的时机。',
  kling: '描述主体、环境和可见动作，再写景别、运镜及视觉风格。短片优先选择能连续完成的一组动作。',
  'zhipu-video': 'CogVideoX 用简洁自然语言描述具体动作、光线及场景变化，短片集中在一个画面。',
  'minimax-video': '海螺 H3 先写场景与连续动作，再用自然语言写明运镜及其发生时机。',
  'minimax-video-fast': '海螺 H3 系列优先描述一个连续动作与一项明确运镜，避免相互冲突的镜头要求。'
};

export function mediaPromptProfile(generator, kind, model, audioType, auto, enabled) {
  const isSpeech = audioType === 'speech';
  if (!enabled) return isSpeech ? '直接使用用户给出的逐字稿。' : '直接使用用户给出的描述，保留原语言和措辞。';
  const base = isSpeech ? SPEECH : audioType === 'music' ? MUSIC : kind === 'audio' ? EFFECTS : VIDEO;
  let notes = Object.hasOwn(profiles, generator) ? profiles[generator] : '';
  if (generator === 'elevenlabs') {
    notes = ['eleven_v4', 'eleven_v3'].includes(model)
      ? '用户要求表演变化时，在相应台词前放简短的方括号语气标签。停顿用标点或标签。'
      : 'Multilingual v2 和 Flash v2.5 用自然标点组织韵律，避免 Eleven v3/v4 的方括号标签。';
  } else if (generator === 'elevenlabs-sound-effects' && model === 'eleven_text_to_sound_v2') {
    notes = '每次描述一个清晰的音效，避免一条提示词要求多层复杂声场。';
  } else if (generator === 'zhipu-video' && model === 'viduq1-text') {
    notes = 'Vidu Q1 先描述主体、背景与镜头角度，再写主体怎样移动。用清晰的画面和风格词。';
  } else if (generator === 'kling' && model === 'kling-4.0') {
    notes += '有多镜头时写清时间顺序与转场。指定语言的对白用该语言放在引号内。';
  } else if (generator === 'kling' && model === 'kling-2.6') {
    notes += '需要声音时把对白、环境音和动作对应，台词加引号。';
  } else if (generator === 'seedance-ark' && model.startsWith('doubao-seedance-2-5-')) {
    notes += '复杂镜头分段写清各段的时间、构图变化与声音。';
  } else if (generator === 'doubao-music' && model === 'doubao-music-bgm') {
    notes = '纯音乐写用途、配器、律动和段落起伏，避免歌词和人声描述。';
  }
  const options = [];
  if (Object.hasOwn(auto, 'style') && generator === 'google-speech') options.push('语气、节奏和重音写在 options.style。');
  if (Object.hasOwn(auto, 'instructions') && generator === 'openai-compatible-speech'
    && !/^tts-1(?:-hd)?$/.test(model)) options.push('模型支持时，把语速、口音和语气写在 options.instructions。');
  if (Object.hasOwn(auto, 'lyrics')) options.push(generator === 'minimax-music' || generator === 'tencent-vod-music'
    ? '歌词单独放 options.lyrics，可用 [Verse]、[Chorus] 组织段落。'
    : '歌词单独放 options.lyrics，曲风留在 prompt。');
  if (Object.hasOwn(auto, 'negativePrompt')) options.push('需排除的具体元素放在 options.negativePrompt。');
  return [base, notes, ...options].filter(Boolean).join(' ');
}
