---
name: mo-audio-generation
description: 用文字生成语音、音效、音乐或歌曲时，上下文缺少所需的提示词模板、模型写法或调参指引才加载；已有指引直接复用。优化关闭时按工具说明调用。
whenToUse: 文字生成或重做音频时，需要当前上下文中没有的模型写法、模板或参数指引。
---

# 文字生成音频

预设含 {prompt} 时只传填空内容，否则省略。

## 确定成品数量

先看 `mo_media_settings` 返回的 `outputLimit`。关闭时省略 `output_count`、`output_index` 和 `batch_confirmation`。开启时按以下规则填写。

按用户要求独立交付的同类成品计数，每次调用填写总数 `output_count` 和本份序号 `output_index`（下例写作“序号/总数”）。“做一段含鸟鸣和雨声的音效”交付一段，填 1/1。“鸟鸣、雨声各做一段”交付两段，各次分别填 1/2、2/2。主体、声音、镜头和参考文件都可以属于同一份成品。若份数或是否分别交付不确定（如“多做几个版本”），必须先向用户问清，再调用工具。

多份首次调用会返回额度警告，尚未提交。核实需求后，在本批各次调用中带上返回的 `batch_confirmation`。如果发现用户只要一份，改用 1/1 并整合提示词。

生成或编辑明确失败时可根据错误调整输入，沿用原提供商、模型、总数、序号和确认码，每份最多重试 3 次。重试用尽后报告原因。任务进行中、已成功、已取消或结果不明时不要重发。Auto 模式下换模型须由用户选择。

本会话首次生成音频前调用 `mo_media_settings({"kind":"audio"})`。固定模型省略 `model`。Auto 从 `audioTypeIndexes` 找到任务类型，再用零基索引（或 `all`）从 `models` 取真实 ID。候选详情缺失或 `candidateRevision` 变化时，用 `kind` 和该 ID 查询详情。生成时按 `audioType`、`promptGuide` 和开放的 `options` 调用 `mo_audio_generate`。

优化开启时补足粗略需求，沿用已有成稿和用户指定语言。优化关闭时沿用原话，仅在用户要求时改写。固定的选择器参数由工具应用。用参考音频生成时，用 `mo_audio_edit` 并遵循 `mo-audio-editing` 的指引。

## 语音 · speech

`prompt` 放要说出口的逐字稿。用户说“轻声念‘船到了。’”，台词就是“船到了。”。只有请你代写时才起草台词。说话方式按当前模型分配；要求只提交原文时保留标点和分段，省略行内表演标记。

| 当前模型 | 交给模型的写法 |
|---|---|
| ElevenLabs | v3、v4 系列在 `promptGuide` 允许时可紧贴相应句子写 `[whispers]` 等短标签。Multilingual v2、Flash v2.5 用逐字稿和自然标点。[音频标签](https://elevenlabs.io/docs/help-center/product/core-capabilities/text-to-speech/how-do-audio-tags-work-with-eleven-v3-and-v4) |
| MiniMax Speech 2.8 HD / Turbo | 整段情绪选开放的 `options.emotion`。确有表演要求时，可用 `<#0.5#>` 指定半秒停顿，或在发生处写 `(laughs)`。[语音合成](https://platform.minimax.io/docs/api-reference/speech-t2a-http) |
| Gemini 3.8 Flash / Flash Lite TTS | 台词放 `prompt`，语气放开放的 `options.style`，如“压低声音，末句放慢”。局部停顿或叹气依当前指引。[Gemini TTS](https://ai.google.dev/gemini-api/docs/speech-generation) |
| OpenAI 兼容语音 | 识别为 GPT-4o mini TTS 且开放 `options.instructions` 时，用一句话说明口音、节奏或语调。其他兼容模型遵循自身指引。[语音指南](https://developers.openai.com/api/docs/guides/text-to-speech) |
| 硅基流动 CosyVoice2 | 允许指令且确需表演时，可写 `用惊喜的语气说。<|endofprompt|>原来是你！`。本地 CosyVoice-300M-SFT 使用预设音色和纯台词。[硅基流动示例](https://docs.siliconflow.cn/docs/userguide/capabilities/text-to-speech) |
| 豆包 Seed TTS 1.1 / 2.0、腾讯 TextToVoice | 1.1 用逐字稿。2.0 在当前音色支持时把语气放开放的 `options.style`。腾讯按当前音色开放的 `options.emotion` 选择枚举值。[豆包语音指令](https://docs.volcengine.com/docs/doubao-voice/unidirectional-streaming-text-to-speech-websocket?lang=zh) · [腾讯语音合成](https://cloud.tencent.com/document/api/1073/37995) |
| 百炼 Qwen3-TTS-Flash、智谱 GLM-TTS、讯飞在线和长文本、Kokoro、GPT-SoVITS | 提交原语言的可朗读正文。音色、语言、语速等只用设置开放的字段。讯飞长文本保留段落；GPT-SoVITS 另需服务端配置参考音频。[Qwen TTS](https://help.aliyun.com/zh/model-studio/qwen3-tts-flash) · [讯飞长文本](https://www.xfyun.cn/doc/tts/long_text_tts/API.html) |

## 音效与场景音频 · sound-effects

- **ElevenLabs Sound Effects v2 / v3、可灵文生音效、腾讯云点播 Kling**。写清发声动作、材质、空间和衰减。短音效集中在一个事件，例如“木抽屉猛地关上，近处一声闷响，里面的钥匙跟着轻碰两下”。循环环境音描述稳定的声底；只有 `options.loop` 开放才传循环参数。[ElevenLabs 音效](https://elevenlabs.io/docs/overview/capabilities/sound-effects) · [可灵文生音效](https://kling.ai/document-api/api/video/audio-generation/text-to-audio)
- **百炼 Qwen Audio 3.1 TTS Next、豆包 Seed Audio 1.0**。用同一段提示词按时间写前景人声、背景和同步事件，给每句对白标出说话人。例如“起初只有窗外细雨。敲门两声后，小林轻声问‘是谁？’，雨声持续”。这类场景模型可以把指令和台词放在一起。[千问场景音频指南](https://help.aliyun.com/zh/model-studio/audio-generation) · [豆包音频创作](https://docs.volcengine.com/docs/doubao-voice/model-list?lang=zh)

## 音乐与歌曲 · music

`prompt` 写曲风、律动、配器和段落变化，例如“轻快的木吉他民谣，主歌只有指弹，副歌加入手鼓与双声部和声”。有逐字歌词时保留原文和换行，使用该接口提供的歌词入口；需固定歌词但该入口被锁定时说明设置冲突。纯音乐写乐器如何承担旋律，开放 `options.instrumental` 时可选纯音乐，同时省略歌词。

| 当前模型 | 按任务填写 |
|---|---|
| Eleven Music v2 / v2.5 | 这个预设使用单段 `prompt`。先写年代感、风格和主要乐器，再写段落推进；指定歌词可在对应段落内引用并标出演唱语言。[Eleven Music 提示词指南](https://elevenlabs.io/docs/overview/capabilities/music/best-practices) |
| MiniMax Music 3.0 / 2.6、腾讯云点播 MiniMaxMusic | 风格、演唱和编曲写在 `prompt`。委托了 `options.lyrics` 时，歌词按行填写，可用 `[Verse]`、`[Chorus]` 标段。纯音乐能力看所选预设。[MiniMax 音乐生成](https://platform.minimax.io/docs/api-reference/music-generation) |
| 百炼 Fun-Music v1 / Preview | 灵感成歌写使用场景、情绪和乐器。指定歌词用开放的 `options.lyrics`。v1 同收提示词和歌词时只采用歌词；Preview 仍需提示词，指定歌词优先用于演唱。演唱性别选项仅 v1 开放。[Fun-Music](https://help.aliyun.com/zh/model-studio/fun-music/) |
| 豆包 Music Song / BGM | Song 写演唱语言、曲风与情绪，指定歌词用开放的 `options.lyrics`；BGM 写器乐、节奏与段落起伏，例如“开场只有低音拨弦，转场时加入木琴”。[豆包音乐](https://docs.volcengine.com/docs/audio-video-understanding-and-processing/product-overview-1?lang=zh) |
| 腾讯 Mureka v9 | 灵感成歌描述主题和风格；歌词谱曲把词放在开放的 `options.lyrics`。歌词谱曲和纯音乐模式的风格提示词限 1024 字符。[Mureka 调用指南](https://intl.cloud.tencent.com/zh/document/product/1300/85441) |
| ACE-Step 1.5 | 用 caption 描述曲风、速度、配器、音色和制作质感，歌词用开放的 `options.lyrics` 标明段落。ComfyUI、LocalAI、vLLM-Omni 和自定义预设按实际加载模型及工作流开放的输入填写。[ACE-Step 教程](https://github.com/ace-step/ACE-Step-1.5/blob/main/docs/en/Tutorial.md) |

收到 `needsSettings` 代表尚未提交。完整配置替换旧值；增量按 `baseRevision` 更新 `changes` 并删除 `removed`，缺基线时用 `refresh:true` 重读。参数预检不匹配时报告错误。单纯生成由 DSH 展示播放器和文件。只有用户明确要求核对成品时才传 `inspect_result:true`，将返回路径交给 `mo_audio_read`。
