# 中转接口适配核对

核对日期为 2026-12-26 UTC。优先按实际响应选输出格式。模型名、接口名和响应字段之间没有稳定的一一对应关系。

## 核对范围与结论

- [逐站模型目录和接口标签](RELAY-CATALOG.md)列出 194 个同时公开 LLM、音频和视频模型的站点，附每站的原始目录和具体模型 ID。目录用于发现模型和接口。下方另列 144 条响应文档记录，来自 133 个文档主机，包含中转服务及用于对照的上游接口。两组样本有重合，不能相加计算站点数量。
- 旧版能处理多种专用协议、直接返回文件和已知字段里的链接或 Base64。遇到同名模型的多层结果、流式音频、只有任务 ID 的回执及独立下载步骤时仍有缺口。本次把共用的格式补到已有选择器，保留已有提供商列表，未按站点增加配置。
- 用公开响应结构构造本地用例，重点覆盖结果提取、状态变化、下载、权限边界和失败情形。没有向各站发送付费生成请求。文档里的路径可能因分区、通道和版本改变，不能据此推算全市场成功率。
- 纯文本 LLM 的路由与文字展示由 DeepSeek Harness 负责。本插件读取 Chat、Responses、Gemini 等返回体中的**媒体结果**。不会把普通文本、思考片段或工具调用当成图片、声音或视频文件。

| 样例类别 | 有对应输出预设 | 需填写自定义轮询或结果字段（T） | 部分适配（P） | 合计 |
| --- | ---: | ---: | ---: | ---: |
| 视频 | 34 | 22 | 1 | 57 |
| 音频 | 27 | 9 | 1 | 37 |
| 图片 | 27 | 0 | 1 | 28 |
| 媒体合计 | 88 | 31 | 3 | 122 |

另有 22 条纯文本响应（L）。计数单位是文档记录。预设匹配只表示能找到该形状的读取方式，仍需配置接口、输入、鉴权及模型可用参数。三项部分适配分别涉及 [OpenPix 的独立回执](https://openpix.cc/docs/video-v2.html)、[OmnAPI 的多片段状态](https://docs.omnapi.com/quickstarts/suno/)和 [BulkImagen 的多任务交付](https://bulkimagen.com/zh/docs/api)。多片段响应能过滤未完成的片段，插件仍按单次成品交付，不对每个候选片段分别管理任务。

## 选择输出格式

接口按所选 API 协议正常返回时，选**跟随协议**即可。协议、输入设置和返回格式仍然分别配置。

不清楚接口会返回什么时，可以选**自动识别**。插件复用下一次正常生成的响应，拿到成品并成功保存后，优先记住匹配的返回预设。只有自定义字段能读取时，就保存字段路径和读取方式。例如视频在 `envelope.clips[0].asset`，会选「JSON 中的下载链接」并填入 `envelope.clips.0.asset`。无法确认时保留自动识别。识别无需额外提交生成请求，异步查询和成品下载照常进行。

音视频的常见返回可以直接选下列预设。自动识别也会保存相应选项。

| 接口实际返回的内容 | 返回格式 | 读取方式 |
| --- | --- | --- |
| 整个响应是一条下载地址 | 纯文本下载链接（URL） | 支持直接返回的 URL、相对地址和 JSON 字符串。 |
| 整个响应是编码后的文件 | 纯文本 Base64 / Data URL | 支持纯 Base64、带媒体类型的 Data URL 和 JSON 字符串。 |
| 对话回复里含有成品链接 | 对话媒体链接（JSON / Markdown / SSE） | 支持消息正文、媒体内容块、Markdown 链接和跨多个流式事件的地址。 |
| 音频列表中混有生成中和已完成的片段 | 自定义（按状态筛选 JSON 列表） | 按每项的状态筛选，读取第一项匹配的成品。支持链接、Base64 和十六进制音频。 |

例如 `data.clips` 里每条音轨都有 `state` 和 `audio_url`，可以把列表路径填为 `data.clips`，状态字段填为 `state`，成功状态填为 `complete,completed,success`，成品字段填为 `audio_url`。下次生成时，即使音轨顺序和临时下载地址变化，插件也会重新按状态选取。这里的字段相对于每一项填写，多个候选路径可用 `|` 分隔。

下表的代码仅供查阅文档。请按次序查看提交回执、查询状态和最终文件。

| 代码 | 在输出设置里选择 | 适用结构与限制 |
| --- | --- | --- |
| R | 自动识别 | 音视频文件、成品链接、常见嵌套 JSON、Chat 消息及 SSE 中的媒体。自定义请求若返回同源 `polling_url`、`status_url`、`urls.get` 或 HTTP 202 的 `Location`，可继续查询。仅返回 ID 时按已知任务预设匹配，无法确定查询地址时需配置轮询路径。 |
| B | 文件二进制 | 响应体就是音频或视频字节。若接口误标成文本，必须能从文件头识别出对应的媒体类型。 |
| H | 十六进制音频（JSON / SSE） | 常见路径为 `data.audio`。支持缺少流式响应头的 SSE 和重复发送完整音频的结束包。 |
| B 的裸音频变体 | 裸音频（PCM16 → WAV） | 用于 16 位有符号单声道采样。可选择小端或大端，按实际情况填写采样率。独立的 `audio/L16` 响应会自动保存大端字节序。 |
| G | Gemini 音频（inlineData） | `candidates[0].content.parts[].inlineData.data` 或同类蛇形命名，支持音频文件 URI。裸 PCM 按采样率封装为 WAV。 |
| V | 视频任务（Videos ID → 链接或 content） | 以提交路径为前缀，查询 `/{taskId}`。完成后优先读取成品，无地址时请求 `/{taskId}/content`。 |
| S | 音乐任务（Suno fetch） | 同前缀的 `/submit/…` 对应 `/fetch/{taskId}`，常见成品在 `data.data[].audio_url`。 |
| K | 异步任务（Kie recordInfo） | `createTask` 对应 `recordInfo?taskId={taskId}`。按 `data.state` 确认完成，再解开 `data.resultJson` 里的 `resultUrls[]`。图片选择同名图片任务。 |
| T | 异步任务（自定义轮询） | 自定义音视频协议可设置 GET 查询路径、ID、状态、成功／失败／进行中状态值、成品字段或独立下载路径。需要按站点文档填写。 |
| I | 中转图片（JSON / 对话 / SSE） | 支持 URL、Base64、Markdown、图片消息、Gemini、Responses 图片生成结果与完成事件。仅有预览时不作为正常成品。 |
| J | 图片任务（/v1/images/tasks） | 提交 ID 后按 `/v1/images/tasks/{taskId}` 查询，读取 `result_url` 等成品字段。 |
| L | 宿主的 LLM 会话 | 纯文本 Chat 或 Responses 可做格式对照。若同一接口返回媒体，按媒体结构选 R、I 或 Chat Completions 音频。 |
| P | 部分适配 | 包含附加步骤、独立片段状态或批量事件。需按实际接口单独确认，不能视为已完整接入。 |

### 常见差异

- [OpenRouter 音频](https://openrouter.ai/docs/guides/overview/multimodal/audio)的 `choices[0].delta.audio.data` 是分片。选「Chat Completions 音频（JSON / SSE）」，与一次性返回的 `choices[0].message.audio.data` 共用一项。裸 PCM 默认按 24000 Hz、单声道、16 位处理，可设置采样率。压缩音频保留文件本身。
- [Gemini 语音输出](https://ai.google.dev/gemini-api/docs/speech-generation)的内联 `audio/L16` 按小端 PCM 读取。独立 HTTP 文件如明确声明 [标准 audio/L16](https://www.rfc-editor.org/rfc/rfc2586)，自动识别按网络字节序处理。若站点实际按小端发送，选择裸音频预设。
- [OpenRouter 视频](https://www.openrouter.ai/docs/api_reference/videos)可返回 `polling_url` 和 `unsigned_urls[]`。[fal 队列](https://fal.ai/docs/documentation/model-apis/inference/queue)可能先给 `status_url`，完成后再读 `response_url`。这些地址用于带鉴权的任务查询时须与所配地址同源。跨域的最终文件使用原下载规则，不转发提供商的密钥。
- [Kie 任务详情](https://docs.kie.ai/market/common/get-task-detail)的结果字段可为序列化 JSON。[Suno 查询示例](https://s.apifox.cn/apidoc/docs-site/3593080/api-188576747)把音频地址放在数组内。按层级取值，避免把封面和输入回显当成成品。
- [Responses 图片事件](https://docs.klong.lat/en/docs/image/openai-chat-responses)可能以 `response.output_item.done` 交付图片。[另一类图片任务](https://icodeeasy.ai/docs/image-generation/)用查询接口交付结果。前者使用 I，后者使用 J。

### 自定义任务示例

设提交接口为 `/create`，返回 `{"job":{"ticket":24}}`。查询 `/check?id=24` 会返回 `{"phase":{"value":2},"media":[{"items":[{"file":"…"}]}]}`。以下设置只影响输出读取。

| 设置 | 值 |
| --- | --- |
| 轮询路径 | `/check?id={taskId}` |
| 任务 ID 字段 | `job.ticket` |
| 状态字段 | `phase.value` |
| 进行中、成功、失败 | 分别填 `0,1`、`2`、`-1`，按站点的实际含义调整 |
| 任务结果格式 | 若 `file` 为文件地址则选 URL，若为编码字符串则选 Base64 |
| 成品字段 | `media[0].items[].file`，可用 `|` 分隔备选路径 |
| 独立下载 | 若成品须按 ID 获取，选择「用任务 ID 下载文件」，填 `/out/{taskId}` |

路径基于所配 API 地址，留意已包含的版本前缀。内置协议仍使用各自的任务生命周期，自定义音视频任务预设在自定义协议下可用。仅回调、需另行签名的分步上传、专用 WebSocket、多个任务的合并交付及私有文件 URI 需要相应协议支持。插件沿用单次工具调用的结果数量约定。

## 输入和协议的边界

- API 协议决定地址、鉴权与传输。自定义 HTTP 请求可从路径输入框的候选列表里选常见路径，按接口选择 JSON 或 multipart/form-data。路径中的 `{model}` 会替换为编码后的模型 ID。输出格式独立决定读取方式，修改模型输入不替换提供商默认输出。
- 在模型的「输入设置」中选请求体结构。常见结构包括 `model + prompt`、`input.prompt`、`messages[].content`、`content[].text`、`input` 和 `text`。只对可识别的模板切换预设，保留其他字段，遇到同名冲突时可直接编辑原 JSON。
- 在「输入设置 → 特殊输入与能力」中声明蒙版、首帧、尾帧、首尾帧组合、参考图、参考视频和参考音频。可用项取决于协议和模型。InfCanvas 也在这里配置。旧设置按原有默认能力读取，模型未声明的新增能力不会自动开启。
- [首尾帧字段示例](https://4stoken.cn/docs/reference/video-generations/)可以配置 `start_image_url`、`end_image_url` 或 `content[].role`。[其他接口](https://www.xingshengstudio.com/docs)使用数组中的帧类型或文件上传。参考视频、音频和普通参考图各自映射，避免首尾帧重复落入普通图列表。
- 图片编辑蒙版使用与底图同尺寸的 PNG。根据接口选择透明、白色或黑色重绘区。自定义 JSON 可映射嵌套路径和编码，文件表单使用单独字段名。

## 本地验证

- Windows 环境下将 `MO_VIDEO_FFMPEG` 与 `MO_VIDEO_FFPROBE` 指向项目已有的本地可执行文件，运行 `node --test`。本次 1,870 项均通过，零跳过。另用 `node scripts/build-locales.mjs --check` 核对 8 种语言的翻译。未改动发布清单或提供商目录。
- [响应测试](test/relay-output.test.mjs)与[输入测试](test/relay-input.test.mjs)使用脱敏构造的 HTTP 响应和请求体。可用 `node --test test/relay-output.test.mjs test/relay-input.test.mjs test/two-step-flow.test.mjs` 重放关键链路。
- 本地 HTTP 服务另做了实际文件传输验证。0.5 秒的 MP4 经 multipart 上传、轮询和下载后逐字节相同。将 0.5 秒的静音 PCM 拆成独立的 Base64 事件后，WAV 的有效音频字节与源数据相同。ffprobe 检测到 24 kHz、单声道，时长为 0.5 秒。

## 逐条响应依据

以下为公开文档里的代表性字段及适配建议。一个文档站可同时覆盖几类接口。相同模型在不同站点会重复出现。

### 视频（57 条）

| 文档 | 选择 | 示例中值得核对的字段或限制 |
| --- | --- | --- |
| [console.prompt-hubs.com](https://console.prompt-hubs.com/docs) | V | outputs[].content_url 或 download_url |
| [www.xingshengstudio.com](https://www.xingshengstudio.com/docs) | V | video_url、result_url 或 /content |
| [doc.lwaigc.cn](https://doc.lwaigc.cn/) | V | GET /v1/videos/{task_id}/content |
| [www.tidenx.com](https://www.tidenx.com/docs) | V | video_url 或 /content |
| [apipaths.com](https://apipaths.com/docs/api-video-video-api-standard) | V | url、video_url、result_url |
| [docs.moonapix.com](https://docs.moonapix.com/api/videos/query) | V | content.video_url 或 /content |
| [docs.straitapi.com](https://docs.straitapi.com/zh/docs/api/video-generation) | V | metadata.url |
| [docs.link-ai.tech](https://docs.link-ai.tech/platform/api/video-generation) | V | completed → video_url |
| [docs.newapiai.com](https://docs.newapiai.com/) | V | video_url 或 /content |
| [docs.tongyoua.com](https://docs.tongyoua.com/) | V | video_url、url、content 或 /content |
| [1d0omvxd82.apifox.cn](https://1d0omvxd82.apifox.cn/86100411f0) | V | url、video_url |
| [portal.aiin1.ai](https://portal.aiin1.ai/docs/api-videos) | V | video_url 或 /content |
| [www.minduruici.com](https://www.minduruici.com/docs) | V | /content |
| [manyou.ink](https://manyou.ink/docs/CN/video/tasks) | V | SUCCESS → result_url |
| [docs.shuntianchuang.cn](https://docs.shuntianchuang.cn/tokenhub/api/video/kling-video/query.html) | V | SUCCESS → result_url |
| [www.xyc.ai](https://www.xyc.ai/docs/video?lang=zh) | V | result_url 或 /content |
| [qsqs.org](https://qsqs.org/docs.html) | V | video_url 或 /content |
| [docs.jimu.chat](https://docs.jimu.chat/docs/media/video) | V | metadata.url |
| [docs.beeftv.cn](https://docs.beeftv.cn/docs/backend/video-model-contracts) | T | /content?delivery=backup 为独立备用下载，可配置直取，未实现专属重试策略 |
| [4stoken.cn](https://4stoken.cn/docs/reference/video-generations/) | T | task_id 或 taskId → data[].video_url 或 data[].url |
| [docs.qiuqiutoken.net](https://docs.qiuqiutoken.net/api/video-generation/) | T | data.result_url |
| [kaienapi.com](https://kaienapi.com/docs/api-reference/%E8%A7%86%E9%A2%91%E4%BB%BB%E5%8A%A1/%E9%80%9A%E7%94%A8%E8%A7%86%E9%A2%91%E4%BB%BB%E5%8A%A1%E6%8E%A5%E5%8F%A3) | V | /content |
| [doc.shuyanai.com](https://doc.shuyanai.com/doc-9230064) | T | output.task_id → SUCCEEDED → video_url |
| [tuzi-api.apifox.cn](https://tuzi-api.apifox.cn/359269905e0) | V | video_url |
| [developer.qiniu.com](https://developer.qiniu.com/products/aitokenapi/audio-video-api/0-new-video-generate-kling-api) | T | task_result.videos[] 中的地址 |
| [doc.ezmodel.cloud](https://doc.ezmodel.cloud/kling/text2video-status.html) | T | data.data.data.task_result.videos[].url |
| [s.apifox.cn](https://s.apifox.cn/apidoc/docs-site/5076588/540899450e0) | T | data[0].outputs[].url 或 task_result.videos[].url |
| [www.zj-xingye.com](https://www.zj-xingye.com/docs.html?doc=first-api-call) | T | succeeded → output.video_url，排除 last_frame_url |
| [www.wuyeai.cn](https://www.wuyeai.cn/docs/) | V | /content |
| [openpix.cc](https://openpix.cc/docs/video-v2.html) | P | remote_id → /content，额外回执阶段需另行处理 |
| [sub.ap-sub.com](https://sub.ap-sub.com/docs/video-generation) | V | request_id → /content |
| [cresily.cn](https://cresily.cn/docs/api) | T | content.video_url |
| [www.apimall.ai](https://www.apimall.ai/docs/model-guides/video-models/kling26) | T | data.video_url |
| [fluxmodel.ai](https://fluxmodel.ai/docs/api-reference/seedance-2/parameters) | T | content.video_url |
| [doc.routerhub.ai](https://doc.routerhub.ai/video-generation.html) | T | content.video_url |
| [modelgo.ai](https://modelgo.ai/docs/models/video/unified) | T | polling_url → /v1/videos/{task_id}/content，按需配置下载路径 |
| [vezapi.com](https://vezapi.com/docs/models/veo-3-1/get-veo3-1-4k-video/) | T | data.resultUrls[] |
| [docs.liangxin.ai](https://docs.liangxin.ai/market/common/get-task-details) | K | data.resultJson → resultUrls[] |
| [openapis.io](https://openapis.io/api-docs) | K | resultJson → resultUrls[] |
| [www.withone.ai](https://www.withone.ai/knowledge/kie-ai/conn_mod_def%3A%3AGK8MRZWi3pg%3A%3AvWNCeW7JRY-s5ayzrPyOWw) | T | data.response.resultUrls[] |
| [wavespeed.ai](https://wavespeed.ai/docs/docs-api/vidu/q4/start-end-to-video) | T | data.outputs[] |
| [docs.routero.dcsmartvision.com](https://docs.routero.dcsmartvision.com/inference-apis/videos.html) | V | /content |
| [www.guid.ai](https://www.guid.ai/docs/api/videos) | V | /content |
| [apiframe.ai](https://apiframe.ai/docs/videos) | T | videoUrl |
| [docs.llmgateway.io](https://docs.llmgateway.io/features/video-generation) | V | /content |
| [docs.fastrouter.ai](https://docs.fastrouter.ai/api-reference/video) | V | fastrouter_assets.urls[] |
| [fairstack.ai](https://fairstack.ai/docs/api-reference/video) | V | url |
| [www.atlascloud.ai](https://www.atlascloud.ai/docs/en/models/video) | T | data.outputs[] |
| [yunzhiapi.cn](https://yunzhiapi.cn//?page=document) | V | /content |
| [apizero.cn](https://apizero.cn/aidocs/ai-video) | R | choices 中的视频链接，纯任务描述要另配查询 |
| [docs.modelsell.com](https://docs.modelsell.com/docs/api-reference/%E8%A7%86%E9%A2%91%E7%B3%BB%E5%88%97/createVideoGeneration) | V | task_id、status、video_url，另有 metadata 中的参考素材字段 |
| [docs.corerouter.cloud](https://docs.corerouter.cloud/api/video-tasks) | V | 标准通道 GET /v1/videos/{task_id}/content，兼容通道 ID 和状态在 data 内 |
| [docs.aimlapi.com](https://docs.aimlapi.com/api-references/video-models/google/veo-3-1-text-to-video) | T | /v2/video/generations?generation_id={taskId} → video.url，ID 可含模型命名空间 |
| [docs.relaygpu.com](https://docs.relaygpu.com/endpoints/video) | T | result.urls[]，部分地址无扩展名 |
| [docs.siraya.ai](https://docs.siraya.ai/docs/api-reference/generative-model-api/text-to-video/) | T | /v1/videos/generations 提交，/v1/videos/{taskId} 查询 → output_url，同步模式也可用 R |
| [xzzgm.cn](https://xzzgm.cn/docs/api) | T | succeeded → video_url，按接口选择查询路径 |
| [aipaiai.cn](https://aipaiai.cn/docs/) | V | /v1/videos/{task_id}/content 下载 MP4，支持 content 数组声明素材角色 |

### 音频（37 条）

| 文档 | 选择 | 示例中值得核对的字段或限制 |
| --- | --- | --- |
| [zyhelp.apifox.cn](https://zyhelp.apifox.cn/376948074e0) | S | audio_url |
| [www.routeapi.ai](https://www.routeapi.ai/docs/zh/relay/audio/suno/) | S | audio_url |
| [open.suno.cn](https://open.suno.cn/api-guide) | T | result.fileInfo.mp3Url |
| [www.ziptop-ai.com](https://www.ziptop-ai.com/docs) | S | data.data[].audio_url |
| [docs.openveer.com](https://docs.openveer.com/cn/api-reference/audios/suno/overview.html) | T | data.result.music[].audio_url |
| [www.suno-api.io](https://www.suno-api.io/docs/current-music-query/) | T | 只取终态的 audio_url |
| [www.modelsell.cc](https://www.modelsell.cc/zh/docs/api-reference/suno/integration) | T | data.audio_url 或 data.data[].audio_url，按通道设置数字终态 |
| [goldflow.cc](https://goldflow.cc/zh/docs/api-reference/suno/integration) | T | data.audio_url 或 data.data[].audio_url |
| [www.aimofa.store](https://www.aimofa.store/zh/docs/api-reference/suno/integration) | T | data.audio_url 或 data.data[].audio_url |
| [apimax.ai](https://apimax.ai/zh/docs/new-api-suno) | S | audio_url |
| [docs.yoy-ai.com](https://docs.yoy-ai.com/services/) | S | audio_url |
| [platform.acedata.cloud](https://platform.acedata.cloud/documents/suno-audios-integration?lang=zh-CN) | R | 同步 data[].audio_url，异步需按 task_id 查询 |
| [business.tu-zi.com](https://business.tu-zi.com/docs/api/suno) | S | audio_url |
| [doc.bailian.dev](https://doc.bailian.dev/suno-music/) | S | audio_url |
| [cloud.tencent.com.cn](https://cloud.tencent.com.cn/document/product/1823/135796) | H | data.audio 十六进制，流式要区分分片与完整包 |
| [api.polariscore.ai](https://api.polariscore.ai/docs/api/ai-model/audio/minimax/t2a-http.html) | H | data.audio 十六进制或 URL |
| [docs.lmuai.ai](https://docs.lmuai.ai/cn/docs/api/minimax-tts) | H | data.audio 十六进制 |
| [docs.tokentosea.com](https://docs.tokentosea.com/api/audio-speech/) | B | 语音文件字节 |
| [docs.link-ai.tech](https://docs.link-ai.tech/platform/api/voice-speech) | B | 语音文件字节 |
| [docs.shuntianchuang.cn](https://docs.shuntianchuang.cn/tokenhub/api/audio/tts.html) | B | 语音文件或 Chat 中的 Base64 |
| [limapi.com](https://limapi.com/docs/guide/tts) | B | TTS 文件 |
| [suno.code-go.com](https://suno.code-go.com/en/docs/current-music-create/) | T | audio_url |
| [www.apimall.ai](https://www.apimall.ai/docs/model-guides/audio-models/suno) | T | data.output.tracks[].audioUrl 或 data.audio_url |
| [docs.omnapi.com](https://docs.omnapi.com/quickstarts/suno/) | P | clips[].audioUrl，有多个独立状态时要选已完成片段 |
| [app.yuexin.ai](https://app.yuexin.ai/docs/api/reference/) | B | 语音文件字节 |
| [docs.silicogrove.com](https://docs.silicogrove.com/zh-cn/api/) | G | Gemini inlineData 或 fileData.fileUri，文件需为可下载的 HTTP(S) 地址 |
| [doc.quickrouter.ai](https://doc.quickrouter.ai/docs/gemini-native-tts.html) | G | candidates[].content.parts[].inlineData.data |
| [docs.codaapi.com](https://docs.codaapi.com/api-gateway/gemini) | G | audio/L16，24 kHz PCM |
| [docs.brioi.com](https://docs.brioi.com/2552251m0) | G | 24 kHz PCM |
| [docs.oairegbox.cc](https://docs.oairegbox.cc/) | B | 音频文件 |
| [new.ip233.com](https://new.ip233.com/docs/api) | T | HTTP 202 → id → data[0].audio_url 或 result_url |
| [doc.ruoyiai.chat](https://doc.ruoyiai.chat/en/guide/features/multimodal.html) | B | 二进制语音 |
| [docs.oairegbox.cc](https://docs.oairegbox.cc/) | R | choices[0].message.content 中的 MP3 链接 |
| [onerouter.com](https://onerouter.com/docs/api/audio) | B | 语音文件 |
| [aisoui.com](https://aisoui.com/docs) | R | audio[0].data 内的 WAV Base64 |
| [tokenrouter.cheap](https://tokenrouter.cheap/docs/multimodal/audio) | B | 文件输出，返回 PCM 时选裸音频并设置采样率 |
| [docs.easyrouter.io](https://docs.easyrouter.io/en/docs/api/ai-model/audio/speech) | B | 同步返回音频字节流 |

### 图片（28 条）

| 文档 | 选择 | 示例中值得核对的字段或限制 |
| --- | --- | --- |
| [docs.klong.lat](https://docs.klong.lat/en/docs/image/openai-chat-responses) | I | SSE response.output_item.done → item.result |
| [docs.tongyoua.com](https://docs.tongyoua.com/) | I | choices 中的内容或 data[].url、b64_json |
| [www.shyfai.cn](https://www.shyfai.cn/) | I | url 或 b64_json |
| [docs.taleapi.asia](https://docs.taleapi.asia/models/novelai-openai-api.html) | I | data:image 或 b64_json |
| [www.matpool.com](https://www.matpool.com/supports/doc-API-token-models) | I | 地址或 b64_json，流式须有终态 |
| [docs.code0.ai](https://docs.code0.ai/8604901m0) | I | choices[0].message.content 中的 Markdown |
| [6l0ket291i.apifox.cn](https://6l0ket291i.apifox.cn/447357296e0) | I | b64_json |
| [docs.newapiai.com](https://docs.newapiai.com/) | I | Markdown 相对地址 |
| [docs.yuanqiaoyun.com](https://docs.yuanqiaoyun.com/zh/docs/api/images) | I | data[].url 或 b64_json |
| [dtkr1wfspz.apifox.cn](https://dtkr1wfspz.apifox.cn/%E7%94%9F%E5%9B%BE%E6%8E%A5%E5%8F%A3%E8%B0%83%E7%94%A8-9340240m0) | I | URL 或 data:image |
| [docs.yuqitoken.cn](https://docs.yuqitoken.cn/) | I | url 或 b64_json |
| [huiquyunapi.apifox.cn](https://huiquyunapi.apifox.cn/547601960e0) | I | url |
| [platform.agentsky.dev](https://platform.agentsky.dev/docs/gateway) | I | run.output.output.choices[].message.content[].image，音频另有 run.output.data |
| [www.truefoundry.com](https://www.truefoundry.com/docs/ai-gateway/openai) | I | b64_json 或 url |
| [docs.migeapi.com](https://docs.migeapi.com/) | J | result_url |
| [icodeeasy.ai](https://icodeeasy.ai/docs/image-generation/) | J | /v1/images/tasks/{task_id} → result_url，多结果取首个 |
| [bulkimagen.com](https://bulkimagen.com/zh/docs/api) | P | batch.done → resultUrls，未接入批任务事件 |
| [www.zzbei.cc](https://www.zzbei.cc/docs/) | I | inlineData.data 或 b64_json |
| [docs.kk-vibe.top](https://docs.kk-vibe.top/guides/image-api-guide) | I | data:image |
| [emooo.cc](https://emooo.cc/assets/api-docs-30d753cb3f29698e4a5f7e84e413543597a68a78ed44589391db4a7536c89e9f/index.html) | I | url 或 b64_json，实际按渠道返回 |
| [docs.elonai.cc](https://docs.elonai.cc/api/images) | I | Base64 |
| [doc.z5api.com](https://doc.z5api.com/image-api.html) | I | url、b64_json 或 inlineData |
| [api.dwchainless.com](https://api.dwchainless.com/docs/zh/apps/api/images/) | I | data[].url 或 Base64 |
| [docs.oairoute.com](https://docs.oairoute.com/api/image/gemini-native) | I | Gemini inlineData |
| [api.tianjinlinghang.com](https://api.tianjinlinghang.com/docs/image/) | I | b64_json 或 inline_data |
| [yyds.seqnode.com](https://yyds.seqnode.com/api-docs/banana-2-pro-api.html) | I | URL 或 b64_json |
| [miyang.cn](https://miyang.cn/model/docs) | I | data[0].url |
| [api.limaxai.com](https://api.limaxai.com/docs/api/images-tasks/) | I | 同步 data[].url，异步另有 state、assets[].url、data.results[] |

### LLM（22 条）

| 文档 | 选择 | 示例中值得核对的字段或限制 |
| --- | --- | --- |
| [api.0ki.cn](https://api.0ki.cn/api_docs.php) | L | choices[0].message.content 或 delta.content |
| [star.xhyqcc.com](https://star.xhyqcc.com/api-docs) | L | choices[0].message.content |
| [llm.rooyai.com](https://llm.rooyai.com/docs) | L | message.content 或 delta.content |
| [docs.strongly.ai](https://docs.strongly.ai/docs/api/ai-inference/) | L | delta.content 与 [DONE] |
| [www.ming.store](https://www.ming.store/key/llm_api_docs.php) | L | choices[0].message.content |
| [developer.qiniu.com](https://developer.qiniu.com/products/aitokenapi/inference-api/1-real-time-ai-interface-api) | L | message.content 或 delta.content |
| [docs.ai.lmuai.com](https://docs.ai.lmuai.com/docs/api/chat-completions) | L | message.content 或 delta.content |
| [aidocs.t1qq.com](https://aidocs.t1qq.com/guide/api-quickstart.html) | L | choices[0].message.content |
| [www.yiboot.com](https://www.yiboot.com/article/userguide/gemini-3-0-pro-api-3.html) | L | choices[0].message.content |
| [blog.4sapi.com](https://blog.4sapi.com/zh/blog/chat-completions-to-responses-api-relay) | L | Chat SSE 或 response.output_text.delta |
| [docs.aliy.ai](https://docs.aliy.ai/zh/docs/api/chat-completions/) | L | choices[].message.content、finish_reason |
| [xkrelay.com](https://xkrelay.com/landing/docs/chat-completions.html) | L | choices[].delta.content |
| [llm-router.org](https://llm-router.org/docs/guides/streaming) | L | choices[].delta 与 finish_reason |
| [runware.ai](https://runware.ai/docs/tools/compatible-apis) | L | Chat 流式分片与 finish_reason |
| [inferbase.ai](https://inferbase.ai/blog/ai-gateway-streaming-openai-compatible-clients) | L | delta.content 或路由事件 |
| [modelgates.ai](https://modelgates.ai/docs/guides/features/tool-calling) | L | choices[0].message |
| [apipaths.com](https://apipaths.com/docs/api-chat-openai-chat) | L | choices[].delta.content |
| [cresily.cn](https://cresily.cn/docs/api) | L | delta.content，另有 Responses |
| [limapi.com](https://limapi.com/docs/guide/chat-completions) | L | message.content 或 delta.content |
| [api.0ki.cn](https://api.0ki.cn/api_docs.php) | L | message.content 或 delta.content |
| [doc.nexapi.org](https://doc.nexapi.org/doc) | L | choices[].delta.content |
| [easyx.ai](https://easyx.ai/docs/api/openai/chat-completions) | L | choices[] 消息 |
