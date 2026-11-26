# dsh-mo-anything

给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 用的多媒体生成插件。在同一个对话里生成图片、语音、音乐或视频，三类模型各自保存提供商、模型目录和当前选择。

## 安装

需要 DSH `0.2.1-rc.2` 或更新版本。桌面端先启动一次 DeepSeek Harness Desktop 初始化配置，再完全退出。用桌面版自带的 `dsh` 命令安装 GitHub 发布版。

```powershell
dsh plugin --profile desktop add github:CM-Silence/dsh-mo-anything#v0.1.0-rc1
```

开发时可以在仓库目录中链接本地插件。

```powershell
dsh plugin --profile desktop add link:.
```

使用命令行版时，把 `desktop` 换成 `web` 或实际使用的 profile。如果之前启用了 `dsh-mo-image`，请先在同一 profile 中停用它，再启用 `dsh-mo-anything`，避免重复注册生图工具和设置页。重启后在「设置」中可以看到「生图模型」「音频模型」「视频模型」。版本变动见 [更新日志](CHANGELOG.md)。

新版直接读取已有的 `$DSH_HOME/mo-image`，包括生图提供商、凭据引用和当前选择，无需导出再导入。已有插件集成也可以继续通过 `ctx.get('moImageStatus')` 查询生图状态。

## 配置模型

1. 打开对应的模型设置页，添加提供商。
2. 按接入方式选择「第三方模型提供商」「本地模型」或「自定义模型 API」，并核对模型 ID。
3. 保存后，点击对话输入框右侧的多媒体图标，先选「图像」「音频」或「视频」，再选「模型」打开列表。类型菜单也提供当前模型支持的设置，例如质量、尺寸、音色和时长。

### 生图

可以继续使用原有生图提供商、OpenAI Images 兼容网关和 ComfyUI、AUTOMATIC1111、SwarmUI 等本地服务。尺寸、质量、提示词优化、参考图编辑和自定义模型 API 均在「生图模型」分类下。提供商协议、模型选项和 ComfyUI 工作流的详细设置见 [dsh-mo-image 上游指南](https://github.com/CM-Silence/dsh-mo-image#readme)。

生图 API 选择「自定义」协议时，文生图、图生图和模型列表端点紧跟在协议下方。填写文生图或图生图端点后，要为该操作选择返回格式。选择「自定义 JSON」时，表单会显示兼容 OpenAI Images 的响应示例。

在 ComfyUI 的模型选项中导入工作流，再点「解析工作流」。插件会识别提示词、宽高、可识别的质量档位和可用的参考图输入。用生图选择器设置尺寸和质量，用「常规」参数表设置采样步数、CFG、种子等。选择「自动」时，对话模型可按需要指定尺寸或质量，省略时沿用工作流原值。

改图时，插件可自动识别连接到输出链路的唯一 `LoadImage` 图像输入，也可根据 ComfyUI 节点定义识别自定义上传控件。用 `{{image}}` 可显式指定一张参考图的输入。

多参考图工作流使用 `{{image_1}}`、`{{image_2}}` 等占位符，从 1 连续编号，最多 16 张。`{{image}}` 等同于 `{{image_1}}`，同一编号可在多个节点复用，未标记的图像输入保留工作流原值。给节点命名为「主体图」「风格图」等，可让对话模型通过 `mo_image_settings` 获知图片用途，按编号传图。

### 音频和视频

音频与视频各有自己的模型目录。同一提供商在不同分类里的配置可以分别管理。「第三方模型提供商」提供预设、官网和对应协议。每组预设右上角的「获取 API Key」直接落在该厂商的密钥页，点进去就能拿到要填的值。

| 分类 | 提供商 | 预设模型 | 官方文档 |
|---|---|---|---|
| 语音 | ElevenLabs | `eleven_v4`、`eleven_multilingual_v2`、`eleven_flash_v2_5`、`eleven_v3` | [语音合成 API](https://elevenlabs.io/docs/api-reference/text-to-speech/convert) |
| 语音 | Google Gemini | `gemini-3.8-flash-tts`、`gemini-3.8-flash-lite-tts` | [Gemini 语音生成](https://aistudio.google.com/docs/speech-generation) |
| 语音 | MiniMax | `speech-2.8-hd`、`speech-2.8-turbo` | [MiniMax 同步语音合成](https://platform.minimax.io/docs/api-reference/speech-t2a-http) |
| 语音 | 阿里云百炼 · 千问语音 | `qwen3-tts-flash` | [百炼 Qwen-TTS API](https://help.aliyun.com/zh/model-studio/qwen-tts-api) |
| 语音 | 硅基流动 | `FunAudioLLM/CosyVoice2-0.5B` | [SiliconFlow 文本转语音](https://docs.siliconflow.com/cn/userguide/capabilities/text-to-speech) |
| 语音 | 智谱 · GLM-TTS | `glm-tts` | [GLM-TTS API](https://docs.bigmodel.cn/cn/guide/models/sound-and-video/glm-tts) |
| 语音 | 火山引擎 · 豆包语音 | `seed-tts-1.1` | [语音技术文档](https://www.volcengine.com/docs/6561) |
| 语音 | 腾讯云 · 语音合成 | `TextToVoice` | [语音合成 API](https://cloud.tencent.com/document/product/1073) |
| 语音 | 火山引擎 · 豆包语音 V3 | `seed-tts-2.0` | [豆包语音 V3 HTTP 流式](https://www.volcengine.com/docs/6561/1329505) |
| 语音 | 讯飞 · 语音合成 | `online-tts` | [在线语音合成 API](https://www.xfyun.cn/doc/tts/online_tts/API.html) |
| 语音 | 讯飞 · 长文本语音合成 | `long-text-tts` | [长文本语音合成 API](https://www.xfyun.cn/doc/tts/long_text_tts/API.html) |
| 音乐 | ElevenLabs | `music_v2_5`、`music_v2` | [ElevenLabs 音乐生成](https://elevenlabs.io/docs/api-reference/music/compose) |
| 音乐 | MiniMax | `music-3.0`、`music-2.6` | [MiniMax 音乐生成](https://platform.minimax.io/docs/api-reference/music-generation) |
| 音效 | ElevenLabs | `eleven_text_to_sound_v3`、`eleven_text_to_sound_v2` | [ElevenLabs 音效生成](https://elevenlabs.io/docs/api-reference/text-to-sound-effects/convert) |
| 视频 | Runway | `gen4.5` | [Runway 文生视频 API](https://docs.dev.runwayml.com/api/#tag/Start-generating/paths/~1v1~1text_to_video/post) |
| 视频 | Runway · Seedance | `seedance2_5`、`seedance2_5_flash` | [Runway 文生视频指南](https://docs.dev.runwayml.com/guides/using-the-api/#text-to-video-without-an-input-image) |
| 视频 | Google Gemini Omni | `gemini-omni-1.2-flash` | [Gemini Omni 视频生成](https://aistudio.google.com/docs/omni) |
| 视频 | 阿里云百炼 · 通义万相 | `wan2.7-t2v`、`wan2.7-t2v-2026-06-12` | [百炼 Wan2.7 文生视频 API](https://docs.modelstudio.console.alibabacloud.com/en/model-studio/text-to-video-api-reference) |
| 视频 | 阿里云百炼 · Wan3.0 | `wan3.0-video`、`wan3.0-video-prime` | [百炼 Wan3.0 视频生成 API](https://help.aliyun.com/zh/model-studio/wan3-video-generation-api-reference) |
| 视频 | 火山方舟 · Seedance | `doubao-seedance-2-5-260628`、`doubao-seedance-2-0-260128` | [方舟 创建视频生成任务](https://docs.volcengine.com/docs/ark/create-video-generation-task-api?lang=zh) |
| 视频 | 可灵 Kling | `kling-4.0`、`kling-2.6`、`kling-2.5-turbo` | [Kling 文生视频](https://klingai.com/document-api/api/video/4-0/text-to-video) |
| 视频 | 智谱 · CogVideoX | `cogvideox-3`、`cogvideox-2`、`cogvideox-flash`、`viduq1-text` | [CogVideoX 视频生成](https://docs.bigmodel.cn/cn/guide/models/video-generation/cogvideox-3) |
| 视频 | MiniMax · 海螺 | `MiniMax-H3` | [MiniMax 视频生成 V2](https://platform.minimax.cn/docs/api-reference/video-generation-v2-create) |
| 视频 | MiniMax · 海螺 极速 | `MiniMax-H3-Highspeed`、`MiniMax-H3-Lite`、`MiniMax-H3-Max` | [MiniMax 视频生成 V2](https://platform.minimax.cn/docs/api-reference/video-generation-v2-create) |

MiniMax 音乐预设需要已有对应付费 API 权限的账号。百炼 API Key 与地域绑定。选用 Wan3.0 时，「自定义设置」会自动展开，在其中填写百炼控制台提供的工作空间 API 根地址，例如 `https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api/v1`。Wan2.7 迁到工作空间后，也在「自定义设置」里填写新地址。[MiniMax 音乐 API](https://platform.minimax.io/docs/api-reference/music-generation) · [百炼 Wan3.0 API 地址](https://help.aliyun.com/zh/model-studio/wan3-video-generation-api-reference) · [百炼 Wan2.7 迁移说明](https://help.aliyun.com/zh/model-studio/text-to-video-api-reference)

可灵 Kling 预设共用 1080p/720p、16:9/9:16/1:1 和 5/10 秒。MiniMax 海螺 H3 的分辨率是 768P/2K，极速预设的三个型号使用 480P/768P。海螺 V2 用 `api.minimax.cn`，语音和音乐预设用 `platform.minimax.io`。方舟 Seedance 2.0 支持 4–15 秒，2.5 支持 4–30 秒。智谱按型号显示参数，Vidu Q1 文生视频固定 5 秒，可选宽高比、风格与运动幅度。[方舟视频生成](https://console.volcengine.com/ark/region:cn-beijing/docs/create-video-generation-task-api) · [智谱 OpenAPI](https://docs.bigmodel.cn/openapi/openapi.json)

豆包语音、腾讯云语音合成、讯飞语音合成需要 API Key 之外的凭据，插件把它们和密钥一起收在「提供商设置」里，按需各占一格：

| 提供商 | 需要填 | 说明 |
|---|---|---|
| 豆包语音 | API Key（access_token）+ 应用 ID | 请求头是 `Authorization: Bearer;<token>`（分号），凭据由预设声明，无需手写 |
| 豆包语音 V3 | 只需 API Key | 用新版控制台的 Key，放在 `X-Api-Key`；`X-Api-Resource-Id` 跟着所选模型走（2.0 只能配 uranus 音色） |
| 腾讯云语音合成 | SecretKey + SecretId | 请求头由 TC3-HMAC-SHA256 现场签名，时间戳、UTC 日期和签名范围都按官方算法算 |
| 讯飞语音合成 | API Key + 应用 ID + API Secret | 走 WebSocket，鉴权参数（host / date / authorization）在建立连接前算好 |
| 讯飞长文本语音合成 | API Key + 应用 ID + API Secret | 同一套签名放 query，但请求行是 `POST`；创建任务后轮询，音频链接（base64）再下载一次 |

每个凭据输入框的标签右侧跟着一个「前往获取」，直接跳到该值所在的控制台页面。豆包 V3 用 SSE 返回音频分块，适合一次合成一段话；超长文本（十万字符级）用讯飞长文本，它走异步任务，生成完再取文件。

这些值都只存在凭据库里，配置文件里只有引用，界面回显也只有一个「已保存」；要换人只需重新填并保存，或勾「清除已保存的附加凭据」。讯飞的发音人要在控制台单独开通，腾讯和讯飞的可用音色列表以控制台为准（预设里给的是常见的几个）。

在音频模型的「模型选项 → 输入设置」中可以选择语音、音乐或音效。ElevenLabs 和 MiniMax 各用一个提供商预设列出支持的模型，生成时按所选模型的类型调用对应的接口。对话中的模型列表会在模型名右侧显示音频类型。

「本地模型」支持 ComfyUI 音频和视频工作流。在「自定义设置 → 模型目录」添加模型 ID，展开该行的「模型选项 → 输入设置」。在 ComfyUI 中将提示词输入设为 `{{prompt}}`，导出 API 格式的 JSON 并粘贴到输入设置。工作流需要有保存音频或视频文件的输出节点。无鉴权的本地服务可以留空 API Key。

「自定义模型 API」可选已有协议，例如连接兼容 `/audio/speech` 的语音服务。选择「自定义 JSON」后，在协议下方填写生成端点和可选的模型列表端点，再配置请求体和响应类型。支持直接返回文件、JSON 下载链接或 Base64。可在单个模型的「输出设置」中覆盖结果格式。在 JSON 字符串中用 `{{prompt}}` 和 `{{model}}` 引用当前请求的提示词和模型 ID。兼容服务支持 `GET /models` 时，可以直接获取可用模型。

自定义 JSON 音频模型可以在「模型请求设置」中单独覆盖 POST 路径和请求体。例如同一个 API 地址下，语音、音乐和音效模型可以分别使用自己的生成路径。

## 在对话中使用

| 需求 | 示例 | 工具 |
|---|---|---|
| 文生图 | 画一张白色背景的方形电商主图，把产品放在画面中央。 | `mo_image_generate` |
| 图片编辑 | 参考这张图，把背景换成浅灰色，保留产品和文字。 | `mo_image_edit` |
| 语音合成 | 用当前音频模型朗读「欢迎来到周末展览」。 | `mo_audio_generate` |
| 音乐生成 | 用当前音乐模型生成一段纯器乐爵士配乐，只有钢琴、低音提琴和刷子鼓。 | `mo_audio_generate` |
| 文生视频 | 生成一段短视频。清晨的海边，一道浪推上沙滩，镜头缓慢贴近水面。 | `mo_video_generate` |

生成时使用对应分类中选定的提供商和模型。生图模型设为「自动」时，允许对话模型在当前提供商的目录中选择候选。

- `mo_image_settings` 查询生图设置，包括可用的尺寸、质量、提示词优化和候选模型。
- `mo_media_settings` 查询当前音频和视频模型及各自支持的参数。可以传 `kind: "audio"` 或 `kind: "video"` 单独查询一类。
- `mo_audio_generate` 和 `mo_video_generate` 接收 `prompt` 和可选的 `options`。参数以当前模型所选预设为准，例如语音合成使用朗读文本和声音参数，视频生成使用场景提示词和上游支持的画面比例或时长。

## 文件保存位置

| 数据 | 位置 |
|---|---|
| 生成的图片 | 会话工作目录内的 `generated-images/` |
| 生成的音频 | 会话工作目录内的 `generated-audio/` |
| 生成的视频 | 会话工作目录内的 `generated-videos/` |
| 生图配置 | `$DSH_HOME/mo-image/config.json` |
| 音频和视频配置 | `$DSH_HOME/mo-anything/config.json` |

工具在对话中返回文件链接。宿主未提供会话工作目录时，图片、音频和视频分别保存到 `$DSH_HOME/mo-anything/out/generated-images/`、`$DSH_HOME/mo-anything/out/generated-audio/` 和 `$DSH_HOME/mo-anything/out/generated-videos/`。设置、更新、图片预览和媒体文件链接需要 DSH 登录。登录后，`$DSH_HOME/mo-image/out/` 中的历史图片仍可通过原有预览链接打开。API Key 由 DSH 凭据服务管理，配置文件保存凭据引用。

## 开发

```powershell
npm test
npm run check:locales
```

设置页和选择器的翻译保存在 [`locale/messages.csv`](locale/messages.csv)。修改后运行 `npm run build:locales` 更新客户端字典。

音频与视频共用配置、工具注册和结果保存流程。添加提供商时，在 [`lib/media-providers.js`](lib/media-providers.js) 声明分类、默认模型、鉴权和可用参数，并实现对应的请求与结果解析。宿主使用同一份预设驱动设置表单和生成工具。

## 许可

MIT。生图实现源自 `dsh-mo-image`，保留上游版权与许可。见 [LICENSE](LICENSE) 和 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
