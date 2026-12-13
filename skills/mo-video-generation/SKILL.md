---
name: mo-video-generation
description: 文字生成或重做视频时，上下文缺少所需的分镜模板、模型写法或调参指引才加载；已有指引直接复用。优化关闭时按工具说明调用。
whenToUse: 无参考素材生成视频时，需要当前上下文中没有的分镜、运镜或模型指引。
---

# 文字生成视频

预设含 {prompt} 时只传填空内容，否则省略。

## 确定成品数量

先看 `mo_media_settings` 返回的 `outputLimit`。关闭时省略 `output_count`、`output_index` 和 `batch_confirmation`。开启时按以下规则填写。

按用户要求独立交付的同类成品计数，每次调用填写总数 `output_count` 和本份序号 `output_index`（下例写作“序号/总数”）。“做一个含三个镜头的视频”交付一条，填 1/1。“每个镜头分别导出一条，共三条”交付三条，各次分别填 1/3、2/3、3/3。主体、声音、镜头和参考文件都可以属于同一份成品。若份数或是否分别交付不确定（如“多做几个版本”），必须先向用户问清，再调用工具。

多份首次调用会返回额度警告，尚未提交。核实需求后，在本批各次调用中带上返回的 `batch_confirmation`。如果发现用户只要一份，改用 1/1 并整合提示词。

生成或编辑明确失败时可根据错误调整输入，沿用原提供商、模型、总数、序号和确认码，每份最多重试 3 次。重试用尽后报告原因。任务进行中、已成功、已取消或结果不明时不要重发。Auto 模式下换模型须由用户选择。

用户要生成新镜头或明确指定视频模型时，用 `mo_video_generate`。只写脚本、分镜或提示词时直接交付文字。若用户要依据已有图片或视频生成，将素材传给 `mo_video_edit`，遵循 `mo-video-editing` 的参考写法。

本会话首次生成视频前调用 `mo_media_settings({"kind":"video"})`。固定模型省略 `model`。Auto 从当前 `models` 取真实 ID，详情缺失或 `candidateRevision` 变化时用 `kind`、`model` 查询。遵循 `promptGuide`，仅传 `settings.options` 开放的选项。固定画幅、时长、分辨率由选择器应用。优化开启时补足粗略想法；已有合适成稿直接复用。优化关闭时使用原话，用户要求改写时才改写。

## 写一个能拍出来的镜头

先交代开场让观众看到什么，再写动作的起点、方向与结果，最后补摄影机如何跟随。短片通常一个连续动作就够。多镜头按播放顺序写，每一段给出可见的变化；需要声音且模型支持时，把台词、环境声或音效放到对应动作旁。画面文字与台词都保留原语言。

单镜头示例：“清晨的码头，侧面中景。船工松开湿麻绳，小船缓缓离岸。镜头留在岸边，绳尾从前景滑入水中。” 若用户要求音画同步，可补“绳结落水时一声轻响，随后只听见远处的汽笛”。

## 按当前预设调整

| 模型 | 提示词写法 |
|---|---|
| Runway Gen-4.5 | 用肯定句分别交代画面和运动。把“别晃”写成“固定机位”；明确是主体靠近镜头，还是镜头推近主体。一次用一组相容的动作。[Runway Gen-4.5](https://help.runwayml.com/hc/en-us/articles/46974685288467-Creating-with-Gen-4-5) |
| Seedance 2.0 / 2.5（火山方舟，或 Runway 的 2.5 / Flash） | 单镜头依次写动作、运镜和落点。复杂场面按时间段写出景别、人物动作与转场。把“谁说哪句台词”“哪一下伴随什么声音”放在相应段落，时长依当前预设。[Seedance 2.0](https://docs.volcengine.com/docs/ark/seedance-2-0-prompt-guide?lang=zh) · [Seedance 2.5](https://docs.volcengine.com/docs/ark/seedance-2-5-prompt-guide?lang=zh) |
| 万相 Wan 2.7 T2V、Wan 3.0 Video / Prime | 先写主体、场景、运动，再补光线、景别和美学风格。3.0 的多镜头可按“时段、变化、同步声”组织。2.7 含日期的 T2V 预设沿用文生写法；反向词只在设置开放 `options.negativePrompt` 时传。[万相文生指南](https://help.aliyun.com/en/model-studio/text-to-video-prompt) · [Wan 3.0 指南](https://help.aliyun.com/zh/model-studio/wan3-video-generation-prompt-guide) |
| 可灵 Kling 4.0 / 2.6 / 2.5 Turbo | 从主体动作与环境变化入手。4.0 的多镜头按先后描述视点和转场；2.6 的有声镜头标明说话人、逐字台词和同步声；2.5 Turbo 重点写可见运动。[可灵 4.0](https://kling.ai/quickstart/kling-4-model-user-guide) · [可灵 2.6 声画指南](https://kling.ai/quickstart/klingai-video-26-audio-user-guide) |
| Gemini Omni 1.2 Flash | 用自然语言做导演说明，例如“摄影机与骑车人并排前进，越过路牌时切到车轮近景”。需要对白或画面文字时给出原句及出现时机。[Google DeepMind 提示词指南](https://deepmind.google/models/gemini-omni/prompt-guide/) |
| 智谱 CogVideoX-3 / -2 / -Flash、Vidu Q1 Text | CogVideoX 聚焦一个画面中的具体动作和光线变化。Vidu Q1 Text 先定主体、背景、镜头角度，再写运动方向；有需要才用开放的 `options.movementAmplitude`、`options.style`。[CogVideoX](https://github.com/zai-org/CogVideo) · [Vidu 文生视频](https://platform.vidu.com/docs/text-to-video) |
| MiniMax H3 / Highspeed / Lite / Max | 简单镜头写动作与运镜的发生时机。复杂声画可按官方模板，用 `integrated_multimodal_description` 按 `[Shot 1]` 等写可见动作、台词及同步声，`overall_soundscape` 总结环境声，`non_diegetic_music` 描述画外配乐。这些标题属于提示词正文。[H3 文生与关键帧指南](https://github.com/MiniMax-AI/MiniMax-H3/blob/main/skills/h3-prompt-writing/references/base-en.txt) |
| ComfyUI、LocalAI、vLLM-Omni、SGLang、自定义视频接口 | 它们承载不同模型。已知底模时沿用相应模型写法；未知时用清楚的场景和连续动作。参数跟随当前工作流的名称和取值。 |

`needsSettings` 表示尚未生成。用完整设置替换旧配置，或在 `baseRevision` 上应用 `changes` 并清除 `removed`。缺基线时用 `refresh:true`。预检不匹配或上游返回 404 时报告错误。单纯生成由 DSH 展示视频。只有明确要求检查成片时才传 `inspect_result:true`，画面用 `mo_video_read`，声音用 `mo_audio_read`。
