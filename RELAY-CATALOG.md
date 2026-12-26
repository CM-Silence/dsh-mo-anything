# 公开模型目录核对表

核对日期为 2026-12-26 UTC。[返回输出格式与接入建议](RELAY-COMPATIBILITY.md)。

从[公开中转站索引](https://onlonl.onl/prices/api)发现站点，逐个匿名读取其 HTTPS 模型价格目录。成功读到 398 份非空模型列表，其中 194 份同时包含可辨识的 LLM、音频生成和视频生成模型。按域名末两段合并子域名（.com.cn 取末三段），下表保留 194 个站点，每类挑出一个实际出现的模型 ID。不同域名可能共用一套后端。

目录可证明站点曾列出这些 ID。目录的协议标签可能是默认值，无法据此判断响应字段、实际可用性或成功率。此处未登录、使用密钥或提交生成任务。链接仅供复核公开目录，不构成服务推荐。

复核时在该行链接的 `data[]` 中查找 `model_name`，再用同一条目的 `supported_endpoint_types[]` 查询顶层的 `supported_endpoint[类型].path`。下表仅标记能按此方法对应到下列路径的条目。模型名后无代码表示未发现下列映射，破折号表示本次未匹配到图片样例。

| 代码 | 目录声明的路径 |
| --- | --- |
| C | `/v1/chat/completions` |
| R | `/v1/responses` |
| M | `/v1/messages` |
| G | `/v1beta/models/{model}:generateContent` |
| A | `/v1/audio/speech` |
| V | `/v1/videos` |
| VG | `/v1/videos/generations` |
| VC | `/v1/video/create` |
| D | `/api/v3/contents/generations/tasks` |
| W | `/alibailian/api/v1/services/aigc/video-generation/video-synthesis` |
| K | `/kling/v1/videos/text2video` |
| I | `/v1/images/generations` |
| E | `/v1/images/edits` |
| P | `/replicate/v1/predictions` |

| 站点与原始目录 | LLM | 音频生成 | 视频生成 | 图片补充 |
| --- | --- | --- | --- | --- |
| [147ai.online](https://147ai.online/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `sora-2` C | `gpt-image-1` I/C |
| [47claude.com](https://47claude.com/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `grok-imagine-video` C | `gpt-image-2` C |
| [4zapi.com](https://4zapi.com/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [9aigc.com](https://9aigc.com/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/C |
| [agent.aigc369.com](https://agent.aigc369.com/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `grok-imagine-video` C/R/M/G | `gpt-image-2` I/C |
| [ai.beehears.com](https://ai.beehears.com/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` C/R/M/G/I |
| [ai.burncloud.com](https://ai.burncloud.com/api/pricing) | `gpt-5.4` V | `gpt-4o-mini-tts` V | `sora-2` V | `gpt-image-2` V |
| [ai.comfly.org](https://ai.comfly.org/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` C |
| [ai.cursorai.art](https://ai.cursorai.art/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [ai.hebox.net](https://ai.hebox.net/api/pricing) | `claude-sonnet-4-6` M/C/G/R | `gemini-3.8-flash-lite-tts` G/C | `grok-imagine-video` V/C/R | `gpt-image-2` C/I |
| [ai.mowen.vip](https://ai.mowen.vip/api/pricing) | `gpt-5.4` C/R/M/G | `gpt-4o-mini-tts` C | `grok-imagine-video` C | `gpt-image-2` I/C |
| [ai.nexapinode.site](https://ai.nexapinode.site/api/pricing) | `gpt-5.4` C/R | `gpt-4o-mini-tts` | `grok-imagine-video` | `gpt-image-2` |
| [ai.songsongcard.shop](https://ai.songsongcard.shop/api/pricing) | `gpt-5.4` C/R/M/G | `gpt-4o-mini-tts` C/R/M/G | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C/R/M/G |
| [ai.southoceanchina.com](https://ai.southoceanchina.com/api/pricing) | `gpt-5.4` C | `gpt-4o-audio-preview` C | `grok-imagine-video` C/R | `gpt-image-2` I/C/R/M/G |
| [ai.t8star.org](https://ai.t8star.org/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` C |
| [ai.yeadon.top](https://ai.yeadon.top/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [aiapiv2.pekpik.com](https://aiapiv2.pekpik.com/api/pricing) | `gpt-4o` C | `gpt-4o-mini-tts` C | `sora-2` C | `gpt-image-2` C |
| [aijudaoyun.com](https://aijudaoyun.com/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [aimindsky.com](https://aimindsky.com/api/pricing) | `gpt-5.4` C | `tts-1` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C |
| [aimodal.site](https://aimodal.site/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [airouter.org](https://airouter.org/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `grok-imagine-video` C/R | `gpt-image-2` I |
| [aiwuje.com](https://aiwuje.com/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [anyaigc.ai](https://anyaigc.ai/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [anyumodel.com](https://anyumodel.com/api/pricing) | `gpt-5.4` C | `gemini-3.1-flash-tts-preview` G/C | `doubao-seedance-2-0-260128` D | `gpt-image-2` I |
| [api-aimodels.com](https://api-aimodels.com/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [api-cn.zcloudapi.com](https://api-cn.zcloudapi.com/api/pricing) | `claude-sonnet-4-6` M/C | `gpt-audio` C | `veo-3.1-lite` V | `gpt-image-2` E |
| [api-x.vip](https://api-x.vip/api/pricing) | `gpt-5.4` C | `suno_music` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C |
| [api-zeno.com](https://api-zeno.com/api/pricing) | `claude-sonnet-4-6` C/M | `suno_music` C | `grok-imagine-video` C | `gpt-image-2` I |
| [api.34ku.com](https://api.34ku.com/api/pricing) | `gpt-5.4` | `gpt-4o-mini-tts` | `grok-imagine-video` VG | `gpt-image-2` |
| [api.88api.chat](https://api.88api.chat/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [api.ai-gaochao.cn](https://api.ai-gaochao.cn/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C |
| [api.airai.cc](https://api.airai.cc/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C |
| [api.apiz.vn](https://api.apiz.vn/api/pricing) | `claude-haiku-5-5` M/C | `gemini-3.1-flash-tts-preview` G/C | `grok-imagine-video` | `gpt-image-2` C/R/M |
| [api.bbww.top](https://api.bbww.top/api/pricing) | `gpt-5.4` C/R | `gpt-4o-mini-tts` C/R | `grok-imagine-video` C | `gpt-image-2` I/C/E |
| [api.cdnai.org](https://api.cdnai.org/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [api.conglab.xin](https://api.conglab.xin/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `sora-2` C | `gpt-image-2` C |
| [api.dapaoai.com](https://api.dapaoai.com/api/pricing) | `claude-opus-4-8` M/C | `suno_music` | `doubao-seedance-2.0` V | `gpt-image-2.6-sunburst-ovi` I |
| [api.deepflowapi.com](https://api.deepflowapi.com/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [api.echoflowai.cc](https://api.echoflowai.cc/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [api.eido.top](https://api.eido.top/api/pricing) | `gpt-5.4` C/M | `gpt-4o-mini-tts` C | `grok-imagine-video` C | `gpt-image-2` I/C/M |
| [api.gantriq.com](https://api.gantriq.com/api/pricing) | `claude-sonnet-5` C | `suno_music` C/R/M/G | `doubao-seedance-2-0-260128` C/R/M/G | `gpt-image-2` I/C |
| [api.hy88.my](https://api.hy88.my/api/pricing) | `gpt-5.4` | `gpt-4o-mini-tts` | `doubao-seedance-2-0-260128` | `gpt-image-2` |
| [api.ifopen.ai](https://api.ifopen.ai/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-260128` C/R/M/G | `gpt-image-2` I/C |
| [api.kuai.host](https://api.kuai.host/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [api.n1n.ai](https://api.n1n.ai/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [api.new.bi](https://api.new.bi/api/pricing) | `gpt-5.4` C | `gemini-3.8-flash-tts` C/R/M/G | `doubao-seedance-2-0-260128` C/R/M/G | `gpt-image-2` I/C/R/M/G |
| [api.nexrel.top](https://api.nexrel.top/api/pricing) | `gpt-5.4` C | `gpt-4o-audio-preview` C | `grok-imagine-video` C | `gpt-image-2` I/C |
| [api.ocoolai.com](https://api.ocoolai.com/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `sora-2` C | `gpt-image-2` I/C |
| [api.openai-hub.net](https://api.openai-hub.net/api/pricing) | `gpt-5.4` C/R | `gpt-4o-mini-tts` C | `veo3.1-fast` C | `gpt-image-2` I/E |
| [api.openai-next.com](https://api.openai-next.com/api/pricing) | `gpt-5.4` C | `tts-1` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C |
| [api.ourzhishi.top](https://api.ourzhishi.top/api/pricing) | `gpt-5.4` M/C | `tts-1` A | `doubao-seedance-2-0-260128` V | `gpt-image-2` E/I/V |
| [api.quickrouter.ai](https://api.quickrouter.ai/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [api.routeeasy.ai](https://api.routeeasy.ai/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `sora-2` C | `gpt-image-2` I/C |
| [api.tu-zi.com](https://api.tu-zi.com/api/pricing) | `gpt-5.4` M/C | `tts-1` A | `doubao-seedance-2-0-260128` V | `gpt-image-2` E/I/V |
| [api.wochirou.com](https://api.wochirou.com/api/pricing) | `gpt-5.4` C | `tts-1` C | `grok-imagine-video` C/R | `gpt-image-2` I/C |
| [api.xaix.me](https://api.xaix.me/api/pricing) | `gpt-5.4` C | `gpt-4o-audio-preview` C | `grok-imagine-video` C | `gpt-image-2` I/C |
| [api.xhuoai.com](https://api.xhuoai.com/api/pricing) | `gpt-5.4` C | `tts-1` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C |
| [api.xinliu.one](https://api.xinliu.one/api/pricing) | `gpt-5.4` C/R | `gemini-3.1-flash-tts-preview` G/C | `grok-imagine-video` C | `gpt-image-2` C/I/E |
| [api.yuboar.com](https://api.yuboar.com/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `grok-imagine-video` C/R | `gpt-image-2` I/C |
| [api.zyai.online](https://api.zyai.online/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C |
| [apilio.ai](https://apilio.ai/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` C |
| [apimaster.ai](https://apimaster.ai/api/pricing) | `claude-sonnet-4-6` M/C/R | `gemini-3.8-flash-tts` G/C | `grok-imagine-video-1.5` VG/C | `gpt-image-2` I/C |
| [apiniuma.com](https://apiniuma.com/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [apipaths.com](https://apipaths.com/api/pricing) | `gemini-2.5-flash` C/R/M/G | `gemini-2.5-pro-tts` A | `grok-imagine-video` VG | `gpt-image-2` I |
| [apistudio.vip](https://apistudio.vip/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [aws.baby](https://aws.baby/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C |
| [awsb.cc](https://awsb.cc/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C |
| [azurenewapi.bothyouandme.com](https://azurenewapi.bothyouandme.com/api/pricing) | `gpt-5.4` C | `tts-1` C | `sora-2` C | `gpt-image-2` I/C |
| [biezou.com](https://biezou.com/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C |
| [big.ppxsh.com](https://big.ppxsh.com/api/pricing) | `gpt-5.4` C/R/M/G | `gpt-4o-audio-preview` C/R/M/G | `grok-imagine-video` C/R | `gpt-image-2` I/C/R/M/G |
| [busapi.ai](https://busapi.ai/api/pricing) | `claude-haiku-5-5` R/C/M | `speech-2.8-hd` | `doubao-seedance-2-0-260128` | `gpt-image-2` I |
| [ccapi.ai](https://ccapi.ai/api/pricing) | `gpt-4o` C | `suno_music` C | `doubao-seedance-2-0-260128` V | `gpt-image-2` C |
| [cf.poloai.top](https://cf.poloai.top/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C |
| [ciyuan.today](https://ciyuan.today/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [claudecn.ai](https://claudecn.ai/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-fast-260128` C | `gpt-image-2` I/C |
| [clawpowerai.com](https://clawpowerai.com/api/pricing) | `claude-sonnet-4-6` M/C | `speech-2.8-hd` C | `seedance-2.0-mini` | `gpt-image-2` C |
| [clodex.xyz](https://clodex.xyz/api/pricing) | `claude-sonnet-4-6` M/C | `speech-2.8-hd` C | `grok-imagine-video-1.5` VG | `gpt-image-2` I/C |
| [cn.chatapi.app](https://cn.chatapi.app/api/pricing) | `gpt-4o` C | `tts-1` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C |
| [cnapi.kksj.org](https://cnapi.kksj.org/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `sora-2` C | `gpt-image-2` C |
| [code28.ccwu.cc](https://code28.ccwu.cc/api/pricing) | `gpt-5.4` C | `gemini-3.8-flash-tts` G/C | `grok-imagine-video` C | `gpt-image-2` I/C |
| [console.prompt-hubs.com](https://console.prompt-hubs.com/api/pricing) | `claude-sonnet-4-6` M/C | `gemini-3.8-flash-tts` G | `grok-imagine-video` V | `gemini-2.5-flash-image` G/C |
| [dawnnode.com](https://dawnnode.com/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [eigang.com](https://eigang.com/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `grok-imagine-video` C | `gpt-image-2` C |
| [enterprise.fishxcode.com](https://enterprise.fishxcode.com/api/pricing) | `gpt-5.4` C/R/M/G | `gpt-4o-mini-tts` C/R/M/G | `doubao-seedance-2-0-260128` C/R/M/G | `gpt-image-2` I/C/R/M/G |
| [ezrouter.dev](https://ezrouter.dev/api/pricing) | `gpt-5.4` C/R/M | `gpt-4o-audio-preview` C/R/M | `grok-imagine-video` C/R | `gpt-image-2` I/C/R/M |
| [fanliapi.vip](https://fanliapi.vip/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [fastlyai.world](https://fastlyai.world/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [fluxapi.top](https://fluxapi.top/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [funnyskill.com](https://funnyskill.com/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [gateway.webeggplant.com](https://gateway.webeggplant.com/api/pricing) | `gpt-5.4` M/C | `gpt-4o-mini-tts` M/C | `grok-imagine-video` M/C | `gpt-image-1` I/M/C |
| [goapi.gptnb.ai](https://goapi.gptnb.ai/api/pricing) | `gpt-5.4` C | `tts-1` C | `grok-imagine-video` C | `gpt-image-2` I/C |
| [gpt.achuan-2.top](https://gpt.achuan-2.top/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [gpt.gptzzz.xyz](https://gpt.gptzzz.xyz/api/pricing) | `claude-haiku-4-5` M/C | `speech-2.8-hd` C/A | `grok-imagine-video-1.5` C | `gpt-image-2` I/C |
| [gpt777.top](https://gpt777.top/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `sora-2` C | `gpt-image-2` I/C |
| [gptapi.asia](https://gptapi.asia/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` C |
| [gravityrouter.com](https://gravityrouter.com/api/pricing) | `claude-sonnet-4-6` M/C | `gemini-3.8-flash-tts` C | `grok-imagine-video` V | `gpt-image-2` C/I/E |
| [hboom.ai](https://hboom.ai/api/pricing) | `gpt-5.4` C/R | `gemini-3.1-flash-tts-preview` C | `doubao-seedance-2-0-260128` D | `gpt-image-2` E/I/R |
| [hk.hbapis.com](https://hk.hbapis.com/api/pricing) | `gpt-5.4` C/R | `gemini-3.1-flash-tts-preview` C | `doubao-seedance-2-0-260128` D | `gpt-image-2` E/I/R |
| [hohoapi.com](https://hohoapi.com/api/pricing) | `gpt-5.4` C | `tts-1` C | `viduq3-pro` C | `gpt-image-2` C |
| [hottoken.ai](https://hottoken.ai/api/pricing) | `gpt-5.4` C | `gpt-4o-audio-preview` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C |
| [ikun.love](https://ikun.love/api/pricing) | `gpt-5.4` C | `gpt-4o-audio-preview` C | `grok-imagine-video` C/R | `gpt-image-2` I/C |
| [iliu.ai](https://iliu.ai/api/pricing) | `gpt-5.4` C/R | `gemini-3.1-flash-tts-preview` G/C | `grok-imagine-video` C | `gpt-image-2` C/E/I |
| [img.yunfei.best](https://img.yunfei.best/api/pricing) | `gemini-3.1-pro-preview` G/C | `gemini-3.8-flash-tts` C | `grok-imagine-video-1.5` C/R | `gpt-image-2` I/C |
| [infai.cc](https://infai.cc/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [kapibala.asia](https://kapibala.asia/api/pricing) | `gpt-5.4` C/R/M/G | `speech-2.8-hd` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C/R/M/G |
| [kele520.com](https://kele520.com/api/pricing) | `gpt-5.4` C | `gemini-3.8-flash-tts` G/C | `grok-imagine-video` C | `gpt-image-2` I/C |
| [kfcv50.link](https://kfcv50.link/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C |
| [lanbuff.app](https://lanbuff.app/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [linoapi.com](https://linoapi.com/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [linoroute.com](https://linoroute.com/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [llm-api.dev](https://llm-api.dev/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [llm.azopenai.com](https://llm.azopenai.com/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `grok-imagine-video-1.5` C/R | `gpt-image-2` I/C |
| [llm.fur.boats](https://llm.fur.boats/api/pricing) | `gpt-5.4` C/R | `gpt-4o-audio-preview` R | `grok-imagine-video` C/R | `gpt-image-2` I/C/R |
| [llmapi.lovbrowser.com](https://llmapi.lovbrowser.com/api/pricing) | `claude-sonnet-4-6` M/C | `gpt-4o-mini-tts` R | `grok-imagine-video` VG/R/C | `gpt-image-2` I/C |
| [llmmelon.cloud](https://llmmelon.cloud/api/pricing) | `gpt-5.4` C/M | `gpt-4o-mini-tts` C | `sora-2` C | `gpt-image-2` I/C |
| [llmtokenindex.com](https://llmtokenindex.com/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `grok-imagine-video` C | `gpt-image-2` I/C |
| [luluapi.pro](https://luluapi.pro/api/pricing) | `gpt-5.4` C | `gpt-4o-audio-preview` C | `grok-imagine-video` C/R | `gpt-image-2` C |
| [main.aidaxue.club](https://main.aidaxue.club/api/pricing) | `gpt-5.4` C | `gemini-3.1-flash-tts-preview` G/C | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C |
| [makerend.com](https://makerend.com/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [matrixall.top](https://matrixall.top/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C |
| [modelsell.cc](https://modelsell.cc/api/pricing) | `gpt-5.4` C | `gemini-3.1-flash-tts-preview` G/C | `doubao-seedance-2-0-260128` D | `gpt-image-2` I |
| [moliapi.com](https://moliapi.com/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [n.lconai.com](https://n.lconai.com/api/pricing) | `gpt-4o` C/R | `suno_music` | `doubao-seedance-2-0-260128` V | `gpt-image-2` I/E |
| [napi.efur.top](https://napi.efur.top/api/pricing) | `gpt-5.4` C/R | `gpt-4o-audio-preview` R | `grok-imagine-video` C/R | `gpt-image-2` I/C/R |
| [nen.com.tw](https://nen.com.tw/api/pricing) | `gpt-5.4` M/C/R | `gemini-3.1-flash-tts-preview` G/C/A | `wan3.0-video` | `gpt-image-2` I |
| [new.yihubang.top](https://new.yihubang.top/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `grok-imagine-video` C/R | `gpt-image-2` I/C |
| [new.yunai.link](https://new.yunai.link/api/pricing) | `gpt-5.4` C/R | `gpt-4o-mini-tts` C/R | `sora-2` C/V | `gpt-image-2` I/C |
| [newapi.1234bot.com](https://newapi.1234bot.com/api/pricing) | `claude-sonnet-4-6` M/C | `gpt-4o-mini-tts` R | `grok-imagine-video` VG/R/C | `gpt-image-2` I/C |
| [newapi.ailyyzdk.xyz](https://newapi.ailyyzdk.xyz/api/pricing) | `gpt-5.4` C | `gpt-4o-audio-preview` C | `grok-imagine-video` C | `gpt-image-2` I/C |
| [newapi.aiopus.org](https://newapi.aiopus.org/api/pricing) | `gpt-5.4` C | `gemini-2.5-flash-preview-tts` G/C | `grok-imagine-video` C | `gpt-image-2` I/C |
| [newapi.aisonnet.org](https://newapi.aisonnet.org/api/pricing) | `gpt-5.4` C | `gemini-2.5-flash-preview-tts` G/C | `grok-imagine-video` C | `gpt-image-2` I/C |
| [newapi.gogogogoapp.mom](https://newapi.gogogogoapp.mom/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `grok-imagine-video` C/R | `gpt-image-2` I/C |
| [newapi.link](https://newapi.link/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `sora-2` C | `gpt-image-2` C |
| [newapi.pockgo.com](https://newapi.pockgo.com/api/pricing) | `gpt-5.4` C | `gemini-2.5-flash-preview-tts` G/C | `grok-imagine-video` C | `gpt-image-2` I/C |
| [newapi.prorisehub.com](https://newapi.prorisehub.com/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `grok-imagine-video` C | `gpt-image-2` I/C |
| [newapi.qhhengxin.top](https://newapi.qhhengxin.top/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `grok-imagine-video` C | `gpt-image-2` C |
| [newapi.ucberkeley.uk](https://newapi.ucberkeley.uk/api/pricing) | `gpt-5.4` C | `gpt-4o-audio-preview` C | `veo-3.1-fast-generate-preview` G/C | `gpt-image-2` I/C |
| [newapi.xiniuzi.com](https://newapi.xiniuzi.com/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `grok-imagine-video` C/R | `gpt-image-2` C |
| [nezhai.vip](https://nezhai.vip/api/pricing) | `claude-sonnet-4-6` C/R/M/G | `gemini-3.8-flash-tts` C | `grok-imagine-video` C | `gpt-image-2` I/C |
| [nxaiapp.com](https://nxaiapp.com/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `sora-2` C | `gpt-image-2` C/I |
| [ocool.cn](https://ocool.cn/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `sora-2` C | `gpt-image-2` I/C |
| [one.api4gpt.com](https://one.api4gpt.com/api/pricing) | `gpt-5.4` | `tts-1` | `veo3` | `gpt-image-2` |
| [one.ooo.cool](https://one.ooo.cool/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `sora-2` C | `gpt-image-2` I/C |
| [oneapi.nekomoe.cc](https://oneapi.nekomoe.cc/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `sora-2` C | `gpt-image-2` C |
| [openai-labs.com](https://openai-labs.com/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-fast-260128` C | `gpt-image-2` I/C |
| [openclawroot.com](https://openclawroot.com/api/pricing) | `gemini-2.5-flash` G/C | `speech-2.8-hd` C | `veo3.1-4k-landscape` C | `gpt-image-2` C |
| [plusx.nyxos.shop](https://plusx.nyxos.shop/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C |
| [polocn.580ai.net](https://polocn.580ai.net/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C |
| [ppwords.com](https://ppwords.com/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [proaiapi.com](https://proaiapi.com/api/pricing) | `gpt-5.4` VC | `gpt-4o-mini-tts` VC | `kling-3.0-turbo` VC | `gpt-image-2` E/I |
| [qczhuque.com](https://qczhuque.com/api/pricing) | `gpt-5.4` C | `gemini-3.1-flash-tts-preview` G/C | `doubao-seedance-2-0-260128` D | `gpt-image-2` I |
| [quanzil.com](https://quanzil.com/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [relay.fast](https://relay.fast/api/pricing) | `claude-sonnet-5-5` M/C | `gemini-3.8-flash-tts` A | `grok-imagine-video-1.5` V | `gpt-image-2` I |
| [rockapi.ai](https://rockapi.ai/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `wan3.0-video` C/M | `gpt-image-2` I/C |
| [router.aionclaw.ai](https://router.aionclaw.ai/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `wan3.0-video` C | `gpt-image-2` I/C |
| [router.cheap](https://router.cheap/api/pricing) | `claude-sonnet-5-6` M/C | `gemini-3.8-flash-tts` A | `grok-imagine-video-1.5` V | `gpt-image-2` I |
| [runapi.co](https://runapi.co/api/pricing) | `gpt-5.4` C/R | `gpt-4o-mini-tts` C/A | `veo3.1` G/C | `gpt-image-2` C/I |
| [seedrouter.net](https://seedrouter.net/api/pricing) | `gpt-5.4` C/R/M | `gpt-4o-audio-preview` C/R/M | `grok-imagine-video` C/R | `gpt-image-2` I/C/R/M |
| [site.whyapi.top](https://site.whyapi.top/api/pricing) | `gemini-2.5-flash` C/R/M/G | `gemini-3.8-flash-lite-tts` A | `grok-imagine-video-1.5` V | `gpt-image-2` I/C |
| [songsongai.com](https://songsongai.com/api/pricing) | `gpt-5.4` C/R/M/G | `gpt-4o-mini-tts` C/R/M/G | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C/R/M/G |
| [suanwuyou.com.cn](https://suanwuyou.com.cn/api/pricing) | `gpt-5.4` C | `speech-2.8-hd` C | `doubao-seedance-2-0-260128` C | `gpt-image-2.6-flare-2k` C |
| [sucloud.vip](https://sucloud.vip/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [tacklekey.com](https://tacklekey.com/api/pricing) | `gpt-5.4` C | `gpt-audio` C | `seedance-2.5-480p` V | `gpt-image-2` I/C/R/M/G |
| [thruapi.com](https://thruapi.com/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [tikbit.ai](https://tikbit.ai/api/pricing) | `claude-sonnet-4-6` M/C | `speech-2.8-hd` C | `seedance-2.6-flash` C | `gpt-image-2.6` I/C |
| [token01.net](https://token01.net/api/pricing) | `deepseek-v3.2` C | `speech-2.8-hd` A | `wan3.0-video` C | `gpt-image-2.5` I |
| [token173.net](https://token173.net/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [tokenstation.top](https://tokenstation.top/api/pricing) | `claude-sonnet-4-6` M/C | `gemini-3.8-flash-tts` G/C | `grok-imagine-video` C | `gpt-image-2` I/C |
| [trumpapi.ai](https://trumpapi.ai/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `veo3` C | `gpt-image-2` I/C |
| [tryallapi.com](https://tryallapi.com/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [us.allroute.xyz](https://us.allroute.xyz/api/pricing) | `gpt-5.4` C | `gemini-3.1-flash-tts-preview` G/C | `wan3.0-video` D/V | `gpt-image-2` |
| [us.deepkey.top](https://us.deepkey.top/api/pricing) | `gpt-5.4` C/R | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-260128` C/V | `gpt-image-2` C/I/E |
| [videocaptioner.cn](https://videocaptioner.cn/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [vip.ishuhang.top](https://vip.ishuhang.top/api/pricing) | `gpt-5.4` C/R/M/G | `gpt-4o-audio-preview` C | `seedance-2.0-yx-g-no-face` C | `gpt-image-2` I/C/R/M/G |
| [wellapi.ai](https://wellapi.ai/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [wrduai.com](https://wrduai.com/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/C |
| [xiguapi.cc](https://xiguapi.cc/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [xinfeng.best](https://xinfeng.best/api/pricing) | `claude-haiku-5-5` M/C | `suno_music` C | `doubao-seedance-2-0-260128` V | — |
| [xinsuanai.com](https://xinsuanai.com/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` C/M |
| [xinsuanliai.com](https://xinsuanliai.com/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `grok-imagine-video` C | `gpt-image-2` C |
| [xpivot.top](https://xpivot.top/api/pricing) | `gemini-2.5-flash` G/C | `gemini-3.1-flash-tts-preview` G/C | `grok-imagine-video` C/R | `gpt-image-2` I/C |
| [xtoken.xin](https://xtoken.xin/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [xy.poloapi.com](https://xy.poloapi.com/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C |
| [xyc.ai](https://xyc.ai/api/pricing) | `gpt-4o` C | `tts-1` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C |
| [xycai.us](https://xycai.us/api/pricing) | `gpt-4o` C | `tts-1` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C |
| [yhb-ai.cn](https://yhb-ai.cn/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `grok-imagine-video` C/R | `gpt-image-2` I/C |
| [yibuapi.com](https://yibuapi.com/api/pricing) | `gpt-5.4` C | `tts-1` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` I/C |
| [yinli.pro](https://yinli.pro/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `veo-2.0-generate-001` G/C | `gpt-image-2` C |
| [yinziapi.top](https://yinziapi.top/api/pricing) | `gpt-5.4` C/R | `speech-2.8-hd` | `seedance-2.0-mini` V/C | `gpt-image-2` I/C |
| [youziapi.com](https://youziapi.com/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [yuangeluyou.com](https://yuangeluyou.com/api/pricing) | `gpt-5.4` R | `gpt-4o-mini-tts` A | `doubao-seedance-2-0-260128` D | `gpt-image-2` I/E |
| [yutoapi.com](https://yutoapi.com/api/pricing) | `gpt-5.4` C | `gpt-4o-mini-tts` C | `doubao-seedance-2-0-260128` C | `gpt-image-2` C |
| [zen-ai.top](https://zen-ai.top/api/pricing) | `gpt-5.4` | `gpt-4o-mini-tts` | `sora-2` | `gpt-image-2` |
| [zl-wsr.0037wan.com](https://zl-wsr.0037wan.com/api/pricing) | `gpt-4o` M/C | `tts-1` M/C | `seedance-1-0-pro-250528` M/C | `gpt-image-1` I/M/C |
