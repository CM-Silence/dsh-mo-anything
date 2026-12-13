---
name: mo-video-editing
description: 用参考图或参考视频生成镜头、续写或修改画面时，上下文缺少所需的素材角色、分镜模板或模型写法才加载；已有指引直接复用。优化关闭时按工具说明调用。
whenToUse: 依据参考图、参考视频或两者生成视频时，需要当前上下文中没有的参考用法或模型指引。
---

# 参考图与参考视频生成

预设含 {prompt} 时只传填空内容，否则省略。

## 确定成品数量

先看 `mo_media_settings` 返回的 `outputLimit`。关闭时省略 `output_count`、`output_index` 和 `batch_confirmation`。开启时按以下规则填写。

按用户要求独立交付的同类成品计数，每次调用填写总数 `output_count` 和本份序号 `output_index`（下例写作“序号/总数”）。“用这两张图做首尾帧”交付一条，填 1/1。“把两段视频分别调色导出”交付两条，各次分别填 1/2、2/2。主体、声音、镜头和参考文件都可以属于同一份成品。若份数或是否分别交付不确定（如“多做几个版本”），必须先向用户问清，再调用工具。

多份首次调用会返回额度警告，尚未提交。核实需求后，在本批各次调用中带上返回的 `batch_confirmation`。如果发现用户只要一份，改用 1/1 并整合提示词。

生成或编辑明确失败时可根据错误调整输入，沿用原提供商、模型、总数、序号和确认码，每份最多重试 3 次。重试用尽后报告原因。任务进行中、已成功、已取消或结果不明时不要重发。Auto 模式下换模型须由用户选择。

调用 `mo_video_edit`。把用户指定的图片按序放进 `images`，视频按序放进 `videos`。素材路径或链接留在对应数组里，提示词里通过编号交代各素材的用途。主动读取开启时，可按需用 `mo_video_read` 看用户上传的视频。关闭时应用户要求才读。

## 确定素材角色

| 用户需要 | 传参 | 提示词重点 |
|---|---|---|
| 让这张照片动起来 | 一张图，`image_mode:"first_frame"` | 从当前姿态如何起动、镜头怎样跟随、最后落在哪里。例如“纸船从左下角随水流漂远，镜头停在岸边”。 |
| 从图一过渡到图二 | 两张图依首、尾顺序传入，`image_mode:"first_last_frames"` | 写两个状态之间可见的过程，例如“纸船穿过桥影，镜头随船转向下游，最终停在第二张图的低机位”。 |
| 参考人物、产品、环境或风格 | 按角色顺序传图，`image_mode:"reference"` | 明确图一提供谁的外观、图二提供什么环境，以及在新画面里发生什么。单张图也可明确作为外观参考。 |
| 参考运镜、动作、节奏，或修改原片 | 源视频放 `videos`；有图时加 `images` 和允许的 `image_mode` | 区分编辑源片、借用动作和续接结尾。分别描述要改的元素、要沿用的轨迹，或结尾后发生的第一件事。 |

本会话首次生成视频前读 `mo_media_settings({"kind":"video"})`。固定模型省略 `model`。Auto 用 `referenceModelIndexes` 找可接图的候选，用 `referenceVideoModelIndexes` 找可接视频的候选，同时传图和视频时取交集。由零基索引（或 `all`）取 `models` 中的真实 ID；候选详情缺失或 `candidateRevision` 变化时用 `kind` 和该 ID 查询。

- **图片**按选中模型的 `imageModes` 核对角色和张数。`imageRequiresUrl:true` 时提供可公开访问的 HTTP(S) URL，否则使用工具接受的用户附件路径、本地绝对路径或 URL。两张图也可能是两份外观参考，用途不明时再询问。
- **视频**核对 `videoReference.maxCount`、允许的来源、格式、单段及总时长。本地绝对路径需要 `supportsLocal`，并需满足字节数上限。仅在该模型允许时使用 HTTPS、`asset://`、`runway://` 或 `mm_file://` 等来源。混用素材还要核对 `videoReference.imageModes` 和 `requiredImages`。若当前配置无法接收指定素材或角色，先说明缺哪一项，请用户调整输入或设置，保留原任务。
- 按当前 `promptGuide` 写提示词；`options` 只传委托项。优化关闭时保留用户原文，仍按正确的数组、顺序和角色交付素材。

## 按模型指代参考素材

例如，固定选择方舟 Seedance、素材组合支持参考图和参考视频时，下列调用让外观与动作分别来自用户提供的两个素材。示例 URL 替换为实际素材地址。

```json
{
  "images": ["https://example.com/actor.jpg"],
  "image_mode": "reference",
  "videos": ["https://example.com/steps.mp4"],
  "prompt": "让 @image1 中的人物跟随 @video1 的步伐。沿用图中人物的服装与外观，镜头固定在侧面。"
}
```

| 模型 | 写法与示例 |
|---|---|
| Runway Gen-4.5 | 原生图生入口用单张首帧。图已给出构图与外观，提示词集中写主体、环境与摄影机的运动。例如“人物向镜头走近两步，镜头平稳后移，背景树枝随风摆动”。[Runway 图生视频指南](https://help.runwayml.com/hc/en-us/articles/48324313115155-Image-to-Video-Prompting-Guide) |
| Seedance | 方舟 2.0 / 2.5 参考模式用小写 `@image1`、`@video1`，如上例。首尾帧模式写中间动作。Runway 托管的 2.5 / Flash 按其入口和素材顺序描述角色与镜头，数量和来源看候选详情。[方舟参考指南](https://docs.volcengine.com/docs/ark/seedance-2-0-prompt-guide?lang=zh) · [Runway 素材约定](https://docs.dev.runwayml.com/assets/inputs/) |
| 可灵 Kling | 4.0 用 `@Image1`、`@Video1`。借运镜时写“沿用 @Video1 的环绕轨迹拍摄 @Image1 的水壶”；定向修改时明确说“Edit @Video1”，再指定替换对象与保留项。2.6 动作控制需一张角色图作 `first_frame` 加一段动作视频；图给外观，视频给动作。2.5 Turbo 按开放的首帧或首尾帧写过渡。[可灵 4.0 编辑指南](https://kling.ai/quickstart/kling-4-model-user-guide) |
| Wan 3.0 Video / Prime | 用“图1 / 视频1”或 `Image 1 / Video 1`，写明哪份提供角色、运动或景别。例如“借用 Video 1 从俯拍降到平视的运镜，跟拍 Image 1 的小车驶过雨后的街口”。Wan 2.7 T2V 预设按实际开放的角色判断。[万相 3.0 参考与运动指南](https://help.aliyun.com/zh/model-studio/wan3-video-generation-prompt-guide) |
| Gemini Omni 1.2 Flash | 用自然语言逐一指明图片中的主体、片段提供的动作及本次变化。续接时从上一段结尾的状态开始写下一动作。[Google DeepMind 视频参考指南](https://deepmind.google/models/gemini-omni/prompt-guide/) |
| MiniMax H3 系列 | 首尾帧描述从起点到终点的连续过程。多素材可用 `<Picture 1>`、`<Video 1>` 命名来源，`<Subject 1>` 指跨镜头重复的角色。写清从哪份素材保留外观、从哪段转移动作，以及这些特征在哪个镜头出现。[H3 多参考指南](https://github.com/MiniMax-AI/MiniMax-H3/blob/main/skills/h3-prompt-writing/references/ref-en.txt) |
| 智谱与本地工作流 | CogVideoX-3 原生支持首帧及首尾帧，-2 / -Flash 使用首帧。Vidu Q1 Text 是文生预设。LocalAI、vLLM-Omni、SGLang 的部分 I2V 模型只收首帧。自定义入口按实际 `imageModes`、`videoReference` 写，文件数量以工具为准。 |

`needsSettings` 表示尚未提交。按返回值替换完整设置或在 `baseRevision` 上应用 `changes`、清除 `removed`，缺基线时用 `refresh:true`；保留仍适用的参考顺序和提示词。预检不匹配时报告错误。生成成功由 DSH 展示视频。用户明确要求核对成片时才传 `inspect_result:true`，画面交给 `mo_video_read`，音轨交给 `mo_audio_read`。
