# 在 Anything 里配置聊天图片编辑器与 InfCanvas 的模型能力

## 先从一个提供商开始

1. 在 DSH 设置里打开「生图模型」「视频模型」或「音频模型」，编辑一个提供商。先选对协议，确认模型 ID、地址和参数映射。自建部署如 `ep-123` 可以把别名填成 `Seedance 2.5 Flash`。
2. 展开 **自定义设置 → 模型目录**，点 **批量匹配能力**。也可以在单个模型的 **输入设置 → 特殊输入与能力 → 模型能力** 里核对建议，点 **一键匹配**。图片模型的参考图、蒙版重绘和扩图各有一个设置框。手动调整编辑器开关后，模型会切换为手动设置。
3. 保存提供商。切换对话中的生图模型，悬停或右键点击图片，查看可用的编辑操作。使用 InfCanvas 时，在生成节点的 **能力** 中查看入口。

匹配只读取本地模型信息，不发送测试请求、不读取密钥、不消耗额度。设置仍保存在提供商的 `modelOptions[模型 ID].canvasCapabilities`。它不会切换当前提供商、模型或提示词预设。

| 方式 | 含义 |
| --- | --- |
| 跟随协议 | 不写入覆盖值。聊天图片编辑器识别已知模型的原生蒙版接口，也可以显式开启蒙版字段。画布保留协议默认行为。 |
| 自动匹配 | 保存 `mode: auto`。读取目录和实际生成时重新匹配。若原已匹配的模型后来无法识别，画布会将它标为不可用，需重新选择或确认。 |
| 手动设置 | 在参考图框里填写上限。仅用于改图的模型可勾选「必须提供参考图」，画布会要求先连接原图。时长留空沿用协议限制。批量匹配会保留手动设置。 |

## 识别和实际生效范围

规则核对日期为 2026-12-17。Anything 随附的图片 46 条、视频 21 条、音频 35 条预设都能获得建议，合计 102 条、100 个不同模型 ID。加上音频服务共享目录里的重复项，另按设置页的 125 组「协议、模型、显示名」做交叉检查。这个数字统计的是本地规则覆盖，未调用收费服务。按图片、视频、音频分别识别，兼容大小写、全角字符、平台路径、空格、下划线、连字符、版本小数点、部分渠道标记和日期快照。例如 `proxy/Google:Gemini_3.1_Flash_Image_Preview` 与 `Nano Banana 2` 归为一组。模型 ID 与明确的别名冲突、多个家族混用、只有通用名称或未知版本时跳过。显示名省略用途时，只有明确的模型 ID 才能补足，例如 `wan2.7-t2v` 搭配 `Wan 2.7`。不会用简单包含关系把 `2.50` 当成 `2.5`，也不会猜测工作流插槽。别名可帮助识别独立的部署 ID，请求仍发送原 ID。

**模型建议、协议能传的字段、已开启的输入三者共同决定入口。** 下面是规则的上限，不是账号授权、区域、接口可用性或服务质量的保证。部分供应商对输入总像素、分辨率、时长、文件体积等还有附加约束。禁用编辑、只允许 URL、字段设为不发送、所选协议不支持或旧网关缺失能力时，需先核对实际配置。不会改写地址、认证或 ComfyUI 工作流。无法确认时请使用手动设置。

## 接口的可用时间

- [OpenAI 停用公告](https://developers.openai.com/api/docs/deprecations)显示，官方 `gpt-image-1` 于 2026-10-23 停用，`gpt-image-1-mini`、`gpt-image-1.5` 和 `chatgpt-image-latest` 于 2026-12-01 停用。在 `api.openai.com` 跳过这些型号。官方 `gpt-image-2` 计划于 2027-02-10 停用，`tts-1`、`tts-1-hd`、`gpt-4o-mini-tts` 计划于 2027-01-06 停用。
- [Google 停用公告](https://ai.google.dev/gemini-api/docs/deprecations)显示，`gemini-3-pro-image-preview` 和 `gemini-3.1-flash-image-preview` 于 2026-06-25 停用。在 `generativelanguage.googleapis.com` 跳过这两个预览 ID。正式版单独识别。Gemini 2.5 Flash Image 计划于 2027-03-15 停用。[ElevenLabs](https://elevenlabs.io/docs/overview/models/) 的 `eleven_text_to_sound_v2` 计划于 2027-03-01 停用。
- 已确认停用的官方型号会在单个模型的设置中标出日期，不会自动改选另一个模型。兼容网关可能使用同名别名，按实际部署核实。已公布的未来日期可能调整，当前规则只跳过已确认下线的项目。别名匹配不会让已停用的官方服务重新可用。

## 图片

| 模型或通道 | 画布匹配策略与依据 |
| --- | --- |
| [GPT Image](https://developers.openai.com/api/reference/python/resources/images/methods/edit) | 2、2.5 / 2.6 Sunburst 与 Flare 等。兼容网关也识别 1、1 Mini、1.5 等旧 ID。按插件上限 16 张。OpenAI Images 文件编辑接口可用透明 PNG 蒙版。使用同一 JSON 生成端点时关闭蒙版。 |
| [Gemini 2.5 Flash Image](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/models/gemini/2-5-flash-image) 和 [Gemini 3 Pro Image、3.1 Flash Image、Nano Banana](https://aistudio.google.com/docs/image-generation#use-14-images) | 前者最多 3 张，后者匹配的 Pro、2、2.1、3 等版本最多 14 张。[3.1 Flash Lite Image / Nano Banana 2 Lite](https://aistudio.google.com/docs/models/gemini-3.1-flash-lite-image) 保守按单图。提示词编辑本身不等于能传像素蒙版。 |
| [Qwen Image](https://help.aliyun.com/zh/model-studio/qwen-image-generation-and-editing-api-reference) 和 [图像编辑](https://help.aliyun.com/zh/model-studio/qwen-image-edit-api) | 2.1 系列最多 10 张，2.0、3.0 与 Edit Plus / Max、2509、[2511](https://huggingface.co/Qwen/Qwen-Image-Edit-2511) 最多 3 张，原始 Edit 1 张。Edit 需要输入图。基础版、Plus、Max、2512 仅按文生图。即使[原生模型](https://help.aliyun.com/zh/model-studio/qwen-image-2-1-pro)支持蒙版，也不会自动套用 OpenAI 蒙版格式。百炼的兼容接口明确不接受 `mask`，2.1 系列也关闭负向提示词。 |
| [Seedream 4.0 / 4.5 / 5.0 Lite](https://docs.byteplus.com/en/docs/modelark/image-generation-api?redirect=1) 和 [5.0 Pro / Flash / 5.5](https://docs.volcengine.com/docs/ark/image-generation-tutorial?lang=zh) | 分别按 14 张和 10 张上限。 |
| [万相](https://help.aliyun.com/zh/model-studio/wan-image-edit)、[混元](https://cloud.tencent.com/document/product/1823/135744)、[MiniMax](https://platform.minimax.io/docs/guides/image-generation.md) | Wan 2.6 Image 普通编辑 1 至 4 张，2.7 Image / Pro 最多 9 张，T2I 只用文字。混元 3.5 Preview 和 MiniMax H3 Image 按插件上限 16 张。 |
| [FLUX.1 Kontext](https://docs.bfl.ai/kontext/kontext_image_editing)、[FLUX.2](https://docs.bfl.ai/flux_2/flux2_image_editing)、[Klein](https://docs.bfl.ai/api-reference/models/generate-or-edit-an-image-with-flux2-%5Bklein%5D-4b)、[FLUX 3 Image](https://docs.bfl.ml/flux_3/flux3_image_layout.md) | Kontext 保守按 1 张，FLUX.2 Pro / Max / Flex 默认按 BFL 的 8 张，[fal 的 Pro 编辑端点](https://fal.ai/models/fal-ai/flux-2-pro/edit)按 9 张，Klein 4 张，FLUX 3 Image 10 张。FLUX.1 [Schnell](https://huggingface.co/black-forest-labs/FLUX.1-schnell) 和 [Dev](https://huggingface.co/black-forest-labs/FLUX.1-dev) 按文生图。不会把专用 [Fill](https://docs.bfl.ai/flux_tools/flux_1_fill) 请求发给普通接口。 |
| [Ideogram](https://developer.ideogram.ai/ideogram-api/models)、[Recraft](https://www.recraft.ai/blog/ai-image-from-another-image)、[Stability](https://platform.stability.ai/docs/api-reference/) | Ideogram 4.5 / 4.6 最多 5 张，3 / 4 / Transparent 保留文生图。Recraft V3、V4、V4.1 及 SD3 / 3.5 采用单图，Recraft V2 与 Stable Image Core 按文生图。 |
| [Grok Imagine Image 2.0](https://docs.grok.com/developers/model-capabilities/images/multi-image-editing.md) 和 [MOSS Image](https://huggingface.co/OpenMOSS-Team/MOSS-Image-Base) | Grok 模型侧 5 张，禁用编辑的预设仍只显示生成。MOSS Base 和 SFT 可用文字生成，以及[实验性布局提示](https://github.com/OpenMOSS/MOSS-Image/blob/main/USERGUIDE.md)。选择实际出图尺寸后框选对象或文字区，画布生成以中心为原点、按 yxyx 排列的 JSON。布局是一种提示，模型可能偏离框选位置。 |
| [Z-Image 与 Turbo](https://huggingface.co/Tongyi-MAI/Z-Image) | 都按文生图匹配。Turbo 关闭负向提示，基础版以接口提供的字段为准。 |

如果接口把负向要求追加到正向描述，能力面板会标出「负向词并入主提示词」，例如 Gemini。模型将它当成自然语言指令处理。带独立负向字段的协议仍按字段发送。自定义字段、模型版本和服务端实现均可能改变处理效果。

### 聊天中的区域构图

从输入框的图像菜单或 `mo_image_edit` 的 `editor: "layout"` 打开。可传一张背景图，也可留空。每个框可填写描述、添加一张本地参考图，或同时使用两者。所有区域共享一段整体画面描述。只有确认后才提交一次编辑请求。

编辑器按实际添加的图片计数。背景算一张，每个配图的区域算一张，区域数量没有固定上限。模型设置、适配器和编辑接口共同决定图片上限。需要支持本地图片编辑和提示词。原有的图片体积与提示词长度限制仍然适用。

有背景时传未标注的背景原图。空白画布有空余名额时附加一张编号构图示意图，名额用满时只传区域参考图。提示词包含各框的相对坐标、描述和对应的图片序号。位置由模型理解，不能保证像素级定位。InfCanvas 的 MOSS 布局提示仍使用原有协议。

### 聊天图片的多角度编辑

图片工具栏、右键菜单和聊天的 `mo_image_edit` 工具（`editor: "camera"`）共用多角度编辑器。选择机位预设，或按住右键拖动参考图调整水平角与俯仰角。W/S 控制距离，A/D 左右转动。触屏可以直接拖动。当前机位按原图视角计算，0° 为正面。

参考图按实际角度连续旋转，侧面显示薄边，背面显示灰色网格。右下角的小图同步标出摄像机的方位、高度与距离。上下翻转越过正上方或正下方时，编辑器会换算水平角和俯仰角，并在生成指令中加入绕镜头轴旋转 180° 的要求。提交时只使用原图和提示词，网格和机位图不会写入图片。

编辑接口需要能接收一张本地参考图和提示词。仅接收网址的接口和要求多个输入的工作流不显示此入口。使用提示词预设时，需保留 `{prompt}` 供机位描述填入。生成使用原图和文字指令，无需蒙版或专用的相机参数。一次确认生成一个视角，模型可能无法精确还原角度或不可见区域。

### 局部重绘和扩图

在聊天图片左上角或右键菜单中，选 **蒙版重绘** 可涂抹或框选矩形。移动工具可以逐笔移动选区，拖动矩形的边角手柄还可以缩放。橡皮擦只影响画笔笔迹。选 **扩图** 可拖动外框四边或四角，也可直接输入新增像素。两种编辑器都支持撤销和重做。

蒙版重绘就是使用蒙版指定局部重绘区域。它和扩图可以分别开启，两者共用的参数只填一次。聊天的 `mo_image_edit` 工具可以通过 `editor` 参数给出 `inpaint` 或 `outpaint` 入口。编辑器在确认后才提交原图和同尺寸 PNG 蒙版，输出尺寸与原图保留程度仍由服务决定。

模型设为「自动」时，使用当前提供商目录里首个支持所选功能的模型。明确关闭蒙版、关闭参考图、编辑接口不可用或字段仅接收 URL 时，不显示对应编辑操作。聊天工具直接传入现成蒙版仍要求显式配置蒙版字段。

图片工具栏发起的编辑结果显示在原会话轮次下方，关联记录保存在当前浏览器中，成品保存在 DSH 主机的 `mo-anything/out/generated-images`。助手给出的编辑入口沿用该会话的工作目录。引用图片会把它添加到输入框中，供下一条消息使用。

- **OpenAI Images** 使用透明区域表示要改的部分。蒙版小于 4 MiB，必须与底图等大。
- **Ideogram [4.5](https://developer.ideogram.ai/v2/api-reference/images/generate/ideogram-4-5) / [4.6](https://developer.ideogram.ai/v2/api-reference/images/generate/ideogram-4-6)** 使用黑色表示改动、白色表示保留。请求省略尺寸。
- **[A1111](https://github.com/AUTOMATIC1111/stable-diffusion-webui/blob/master/modules/api/api.py)** 匹配的是标准 img2img 通道，白色为改动区。具体质量取决于检查点与服务配置。
- **ComfyUI** 仅手动启用。编辑工作流须恰好有两个图像槽，先放原图，第二个用途命名为 `Mask` 或「蒙版」。手动参考图上限设为 2。工作流需要按亮度读取黑白 PNG，白色为改动区。仅取透明通道的节点需要另行转换。普通双图风格参考不会自动获得蒙版。

## 视频

| 模型 | 规则上限与条件 |
| --- | --- |
| [Seedance](https://docs.volcengine.com/docs/ark/seedance-2-5?lang=zh) | 2.5 最多 30 图、10 视频，2.5 Flash 10 图、5 视频，2.0 为 9 图、3 视频。2.5 最长 30 秒，2.0 最长 15 秒。[方舟音频参考](https://docs.volcengine.com/docs/ark/create-video-generation-task-api?lang=zh&redirect=1)的上限依次是 10、5、3 条。2.0 的音频必须与图或视频同传。Runway 的 Seedance 通道不复用方舟的音频字段。 |
| [万相 3.0 Video / Prime](https://help.aliyun.com/zh/model-studio/wan3-video-generation-api-reference) | 10 图、5 视频、5 音频。音频总长最多 15 秒。百炼协议还会校验生成时长与参考视频数量之和。 |
| [万相 2.7](https://help.aliyun.com/zh/model-studio/video-generate-edit-model)、[Wan 2.2 I2V](https://huggingface.co/Wan-AI/Wan2.2-I2V-A14B) | T2V、I2V、TI2V 分开识别。I2V 要求有图。2.7 I2V 只有协议提供相应输入时才开放首尾帧。 |
| [Gemini Omni 1.2 Flash](https://aistudio.google.com/docs/omni) | 6 图、3 视频，最长 15 秒。首尾帧、多视频参考两种情况下最长 10 秒。 |
| [MiniMax H3](https://platform.minimax.io/docs/api-reference/video-generation-v2-create.md) | 含 Highspeed、Lite、Max。9 图、3 视频、3 音频，合计最多 12 个素材，最长 15 秒。可单独传尾帧。 |
| [可灵](https://help.aliyun.com/zh/model-studio/kling-video-generation-api-reference/)、[CogVideoX](https://docs.bigmodel.cn/cn/guide/models/video-generation/cogvideox-3)、[Runway](https://docs.dev.runwayml.com/guides/models/) | 按当前插件协议收窄。Kling 4.0 至多 10 图、5 视频，2.6 的视频引用要求同时提供首帧，2.6 / 2.5 Turbo 的首尾帧需 1080p。CogVideoX 3 提供首尾帧，2 / Flash 与 Gen 4.5 只提供首帧。 |
| [Vidu Q1 Text](https://platform.vidu.com/docs/text-to-video) | `viduq1-text` 按文生视频处理，不自动设置首帧、尾帧或多参考。 |

参考音频入口接受上游服务可访问的 HTTP(S) 链接。单帧、首尾帧和音频参考不能混用。远程文件的真实时长、编码或大小由提供商检查。首帧、首尾帧、多图参考是不同用途。功能面板允许切换用途，图片顺序按输入列表决定。视频、图片能否混用以协议目录为准。仅有模型名而无传输通道时不会创建输入。

## 音频

- [千问场景音频](https://help.aliyun.com/zh/model-studio/audio-generation-api)的 `qwen-audio-3.1-tts-next` 使用 `input.references[].audio_url`，提示词用 `@voice1` 等编号。[豆包 Seed Audio 1.0](https://docs.volcengine.com/docs/ark/migrate-from-seed-audio-1-0?lang=zh) 使用 `references[].audio_url`，提示词用 `@音频1` 等编号。各自原生协议最多 3 条，单条最长 30 秒、10 MB。请使用有授权的、上游可访问的链接。未主动配置时不会影响聊天。手动关闭输入优先，已指定的自定义字段仍按用户的字段发送。
- [OpenAI TTS](https://developers.openai.com/api/reference/python/resources/audio/subresources/speech/methods/create)、[Gemini TTS](https://ai.google.dev/gemini-api/docs/speech-generation)、[CosyVoice](https://help.aliyun.com/zh/model-studio/tts-model/)、[Qwen3 TTS Flash](https://help.aliyun.com/zh/model-studio/qwen3-tts-flash)、[MiniMax Speech](https://platform.minimax.io/docs/api-reference/speech-t2a-websocket)、[ElevenLabs 语音、音乐与音效](https://elevenlabs.io/docs/overview/models/)保守启用文本生成。音色 ID、克隆注册素材、既有歌曲 ID 与通用音频 URL 语义不同。自定义参考字段请先确认供应商格式，再用手动设置。

- [MiniMax 音乐](https://platform.minimax.io/docs/api-reference/music-generation.md)、[Fun Music](https://help.aliyun.com/zh/model-studio/fun-music-api)、[Mureka](https://cloud.tencent.com/document/product/1823/138805)、[豆包音乐](https://docs.volcengine.com/docs/audio-video-understanding-and-processing/product-overview-1?lang=zh)、[可灵音效](https://cloud.tencent.com/document/product/266/42048)及[腾讯云 VOD](https://cloud.tencent.com/document/api/266/131376)只开启文本生成。MiniMax 文档说明部分服务仅对既有付费账户开放。
- [CosyVoice SFT](https://huggingface.co/FunAudioLLM/CosyVoice-300M-SFT)、[硅基流动](https://docs.siliconflow.cn/docs/userguide/capabilities/text-to-speech)、[GLM TTS](https://huggingface.co/zai-org/GLM-TTS)、[豆包 TTS](https://docs.volcengine.com/docs/doubao-voice/unidirectional-streaming-text-to-speech-http?lang=zh)、[腾讯云 TTS](https://cloud.tencent.com/document/product/1073/37986)、[讯飞在线合成](https://www.xfyun.cn/doc/tts/online_tts/API.html)与[长文本](https://static.xfyun.cn/doc/tts/long_text_tts/API.html)、[Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) 和 [GPT-SoVITS](https://github.com/RVC-Boss/GPT-SoVITS/blob/main/api_v2.py) 使用各自的语音设置。仅靠名称无法推断本地资源路径、脚本或音色注册参数。类似 `Kling`、`TextToVoice`、`online-tts` 等通用标签仅在相应协议内匹配。

## 专用工作流

一键配置不会为普通模型猜测 LoRA 加载、指定角色替换、视频超分、3D 重建或专用草稿模式。即使模型能做其中一步，也需要接口或工作流公开相应插槽、权重和任务格式。现有 ComfyUI 工作流可按自己的输入设置配置素材。缺少专用适配时不显示独立按钮。

## 维护和验证

规则只在 Anything 的 `lib/canvas-capabilities.js` 维护，客户端由 `node scripts/build-client-contract.mjs` 同步。桥接层 `lib/canvas-bridge.js` 合并实际协议限制，并在发出请求前校验。更新规则时补充 `test/canvas-capabilities.test.mjs` 的正反例，运行 `node --test`。InfCanvas 读取可选的能力版本 1，不保存另一份模型名规则。旧客户端不显示能力菜单，旧服务不接收蒙版任务。
