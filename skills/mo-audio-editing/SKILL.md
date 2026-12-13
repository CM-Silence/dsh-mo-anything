---
name: mo-audio-editing
description: 用参考音频生成语音、音效、音乐或歌曲时，上下文缺少所需的素材用法或模型写法才加载；已有指引直接复用。优化关闭时按工具说明调用。
whenToUse: 基于已有音频生成新音频时，需要当前上下文中没有的参考输入或提示词指引。
---

# 参考音频生成

预设含 {prompt} 时只传填空内容，否则省略。

## 确定成品数量

先看 `mo_media_settings` 返回的 `outputLimit`。关闭时省略 `output_count`、`output_index` 和 `batch_confirmation`。开启时按以下规则填写。

按用户要求独立交付的同类成品计数，每次调用填写总数 `output_count` 和本份序号 `output_index`（下例写作“序号/总数”）。“把两段录音混成一条”交付一段，填 1/1。“把两段录音分别降噪并导出”交付两段，各次分别填 1/2、2/2。主体、声音、镜头和参考文件都可以属于同一份成品。若份数或是否分别交付不确定（如“多做几个版本”），必须先向用户问清，再调用工具。

多份首次调用会返回额度警告，尚未提交。核实需求后，在本批各次调用中带上返回的 `batch_confirmation`。如果发现用户只要一份，改用 1/1 并整合提示词。

生成或编辑明确失败时可根据错误调整输入，沿用原提供商、模型、总数、序号和确认码，每份最多重试 3 次。重试用尽后报告原因。任务进行中、已成功、已取消或结果不明时不要重发。Auto 模式下换模型须由用户选择。

用户希望沿用一段录音的音色、一个音效的节奏或一首曲子的编配时，用 `mo_audio_edit`。先确定参考的是哪一项，以及新音频应说什么、发生什么或演奏什么。用户只要求转写或识别声音时用 `mo_audio_read`。

## 选择能接收素材的入口

1. 本会话首次生成音频前读 `mo_media_settings({"kind":"audio"})`。固定模型省略 `model`。Auto 下，普通 URL 参考取 `referenceAudioModelIndexes` 与目标 `audioTypeIndexes` 的交集；索引从零开始，`all` 表示全体。传真实候选 ID，候选详情缺失或 `candidateRevision` 变化时重查。
2. 选定模型的 `audioReference` 开放时，将用户指定的、服务端可访问的 HTTP(S) URL 按序放进 `audios`，遵守 `maxCount` 和上游模型限制。这个入口传 URL；本地路径、Base64 和厂商上传文件 ID 各有不同含义。若只给了本地文件且模型只收 URL，请用户提供可用链接。自定义请求按已配置的参考字段传递。
3. **GPT-SoVITS API v2** 使用服务端可读的 WAV 路径。由配置或开放的 `options.referencePath` 提供，`referenceText` 是样本中原本说的话，`referenceLanguage` 对应该样本，目标台词放 `prompt`。已有配置可直接沿用。本地聊天附件路径仅在合成服务也能访问它时有效。[GPT-SoVITS API](https://github.com/RVC-Boss/GPT-SoVITS/blob/main/api_v2.py)
4. 若选择器、当前候选或请求模板接收不了用户的素材，说明需要调整的模型输入或提供的素材。保持参考生成的任务，不把它降级为纯文字生成。仅作条件输入时直接传素材。主动读取开启时，可按需用 `mo_audio_read` 核对用户上传的音频，准备阶段用 `delivery:text`。关闭时应用户要求才读。

例如，固定的语音模型已配置 URL 音色参考，用户要求用样本音色念新稿时，可按以下结构调用。用用户提供的可访问地址替换示例 URL。

```json
{"audios":["https://example.com/speaker.wav"],"prompt":"末班车到了。"}
```

## 提示词按参考用途写

| 目标 | 如何使用参考 | 示例 |
|---|---|---|
| 语音换稿 | 普通 TTS 的 `prompt` 只放新台词。语气控制遵循 `promptGuide`。若所选 vLLM-Omni 语音模型需要样本逐字稿，将其放到开放的 `options.referenceText`。 | 上例的样本若实际说“早上好”，则样本逐字稿填“早上好”。[vLLM-Omni 语音](https://docs.vllm.ai/projects/vllm-omni/en/stable/serving/speech_api/) |
| 带对白的声景 | 千问 `qwen-audio-3.1-tts-next` 的模型语法按输入顺序用 `@voice1`、`@voice2` 绑定说话人（官方最多三条）。仅在配置确实将素材接到该模型的语音参考入口时使用。Seed Audio 按时间写对白、背景和音效，使用其自己的参考约定。 | “雨声渐弱。@voice1 轻声问‘到站了吗？’，@voice2 回答‘下一站。’” [千问参考音频指南](https://help.aliyun.com/zh/model-studio/audio-generation) |
| 音效变体 | 指定参考中的发声事件、节奏或空间感，再写新材质、距离和尾音。Stable Audio 类模型可用简短声音描述；实际工作流需接入音频条件。 | “沿用录音里先轻后重的两下敲击，改为敲空心铜管。第二下的金属余振慢慢消失。” [Stable Audio 提示词指南](https://kb.stability.ai/knowledge-base/stable-audio-3-prompt-guide) |
| 参考音乐或歌曲 | 明确借用的是律动、制作质感、配器或人声。写清新段落和演唱内容。Eleven Music v2 / v2.5 的参考轨用于引导风格与声音；DSH 中以当前接口能接收的素材为准。歌词按该模型指引放入提示词或开放的 `options.lyrics`。 | “沿用参考的切分节奏和贴耳的鼓声。主歌用低音提琴拨奏，副歌加入清亮的双声部人声。” 纯音乐版本可改为“副段让长笛接过主旋律”。[Eleven Music 音乐参考](https://elevenlabs.io/docs/overview/capabilities/music) |

优化关闭时沿用原稿，仅在用户要求时改写；素材仍按接口传入。`options` 只填当前设置开放的字段。收到 `needsSettings` 表示未提交，按 `baseRevision` 应用增量并删除 `removed`，缺基线时用 `refresh:true`。仅生成时由 DSH 展示播放器；用户明确要求检查成品时传 `inspect_result:true`，用返回路径调用 `mo_audio_read`。
