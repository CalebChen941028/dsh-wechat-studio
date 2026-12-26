# 公众号排版工作台（WeChat article studio）

[![test](https://github.com/CalebChen941028/dsh-wechat-studio/actions/workflows/test.yml/badge.svg)](https://github.com/CalebChen941028/dsh-wechat-studio/actions/workflows/test.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

在 DeepSeek Harness 或 ZCode 中编辑微信公众号文章。用 Markdown 写稿，手动编排组件或请当前会话的模型设计版式，再预览、复制 HTML 或同步到草稿箱。

完整功能清单与审计边界见 [docs/FEATURES.md](docs/FEATURES.md)。

## 打开方式

- **DeepSeek Harness**。点击左侧「公众号排版」。首次安装见下方步骤。
- **ZCode**。打开「插件市场 → 个人 → 公众号排版」，点击「打开」。工作台出现在任务右侧，无需先发消息。也可在对话中输入 `/wechat-layout`，让 Agent 打开工作台或将原稿送入面板。

在「编辑」粘贴文案，或点「上传文档」导入 Markdown、纯文本、Word 或 HTML。窄侧栏可用顶栏切换「编辑」「预览」「设计」。

## 和 AI 一起设计版式

1. 粘贴新稿或导入文档后，点「拟初始方案」。AI 会提出版式方向和两到三个问题。可修改「设计方向」、填写「必须保留的要求」，也可按需回答问题。点「确认方案并排版」生成候选。对话精修优先采用本轮明确提出的要求。跳过提案后，仍可从「AI」页重新打开。
2. 「上传风格参考图」会在本机提取开篇构图、分栏、章节卡片和留白，以及参考色。关闭「参考版式结构」可只用配色。只给某一节排版时，先选「排版范围」。
3. 在「组件」选中内容后上传本地插画。在「装饰」可上传正文开篇封面、整页背景、标题插画或分隔图。支持 12 MB 以内的 PNG、JPEG、WebP。在 AI 对话中说「隐藏开篇封面」，可隐藏正文里的开篇封面并保留原图，之后也可以请 AI 恢复显示。
4. 手机预览可在「对照原稿」和「查看候选」间切换。候选支持 320、375、414 px 审校。点「开始审美审计」后，三位评审分别看同一张手机校样。每份有效评分返回后立即显示并保存。重开工作台后，可沿用原校样和已有分数，只补缺席的评审。三位均高于 8 分时才能应用。每次最多审三轮，修订采用未过线评审的意见。评审需要支持图片输入的模型。
5. 在「发布 → 微信列表封面」可单独上传封面、预览 2.35:1 裁切，并按图片方向选择取景位置。应用候选后，点「保存到草稿箱」。
6. 点「回读微信校样」，展开「逐篇核对结果」，可查看正文、配图张数、分栏、表格和封面的核对依据。有背景图时也可查看背景与摆放位置。微信重编码封面时，校样会核对取景。发现后台改动后可另存，或核对差异后确认覆盖。上传、保存和回读均使用操作开始时选中的公众号。

模型从原文选择首屏焦点，以留白安排章节节奏。新 AI 版式默认用字重显示加粗，按需添加眉题和文末引导。「排版」可分开调整二级章节与三级小标题的字号，也可调整主标题和章节间距。在预览里选中图片后，可直接裁剪、编辑图注或替换图片。

插画支持透明线稿、渐变、半透明叠色、纸纹与印刷颗粒。标题和正文仍是可编辑文字。文字背后的插图会按字色减淡，也可转成普通插图放在文字前后。

「AI」面板会显示宿主模型。DeepSeek Harness 默认跟随宿主，可以在工作台单独选用模型支持的推理等级。ZCode 使用当前任务的模型与思考强度，可在任务的模型菜单切换。遇到输出截断、短时超时或未返回可用版式时，工作台会在同一模型上最多自动重试一次。排版重试可换用较短的全稿提纲，保留指令、原块号和锁定范围。文稿和范围仍有效时，也可手动重试上次请求。[DeepSeek Harness 模型档位](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/providers.md#reasoning-effort) · [ZCode 插件采样接口](https://github.com/zai-org/ZCode/blob/main/UI_PLUGIN.md)

## 比较不同模型的改写

「AI → 本稿 AI 风格记忆 → 按模型查看采用情况」按模型和任务统计本稿近期的全部采用、部分采用及放弃次数。部分采用和放弃的指令不会进入后续风格偏好。若想让多个模型处理相同的合成短稿，参见[离线同稿测评](docs/REWRITE_BENCHMARK.md)。

## 编辑与设计

- **正文组件。** 选中内容后打开「组件库」，可添加章节卡片、时间线、图版、图文双栏等 11 种组件。按住 Shift 点选起止内容块，调节列宽和间距，或收藏常用组件。
- **图片与表格。** 支持批量上传、拖入和粘贴图片，也可导入 Word 内嵌图和普通表格。素材库可跨稿复用图片，正文可以单独调整图注、裁剪、宽度和对齐。
- **收藏风格。** 在「设计」为已应用版式命名。套到另一篇稿件时会沿用配色、字号、留白、底纹和通用装饰，并保留目标稿的封面、目录与局部组件。
- **新稿默认规范。** 在「排版 → 编辑部规范」设置语气、禁用词、偏好词、段落上限和图注要求，点「设为新稿默认」。工作台内各账号的新稿会沿用这套规范。旧稿可点「本稿套用默认」，导入稿自带的规范优先。
- **改写校对。** AI 可改写选中段落、小节或全文。改写后点「只看重点」，核对数字、单位、引文、图片和结论措辞。要保留原文中的关键表述，点「重点处保留原文」，再勾选想采用的修改。标题和摘要可单独选择。
- **撤销与快照。** 同一批修改可以一次撤销。应用 AI 修改和保存微信草稿前会尝试保存版本快照。
- **本地保存。** 编辑区底部显示保存状态，可点「立即保存」。支持导出 HTML、Markdown 和草稿 JSON。
- **分发与发布。** 可预览手机文章、信息流、分享卡和搜一搜。发布页支持多图文草稿、分页浏览后台草稿和发布记录。

## 密钥与权限

- DeepSeek Harness 在工作台「发布 → 公众号与网络 → 新增账号」保存密钥。ZCode 在插件详情「配置」中保存。工作台仅显示脱敏的 AppID。
- 微信接口要求把它识别到的出口 IP 加进公众号后台「设置与开发 → 基本配置 → IP白名单」。出口未获准时会返回 40164。
- 发布接口要求公众号已认证；未认证账号通常只能用「保存到草稿箱」或「复制 HTML」。

### 跨网络使用固定出口

用有固定公网 IP 的 HTTP 或 HTTPS 代理，只把该代理的出口 IP 加到公众号白名单。即使电脑换网，两端向微信发请求时仍使用该代理。

- **DeepSeek Harness**。打开「发布 → 公众号与网络 → 设置固定出口代理」，选「固定代理」、填地址并保存。工作台会用新配置测试微信连接。
- **ZCode**。打开「插件市场 → 个人 → 公众号排版 → 配置」，填写「微信固定出口代理」并重新打开工作台。到「发布 → 公众号与网络」点「检测微信出口」。

这项配置只影响工作台的微信接口和出口检测。若微信拒绝访问，可直接复制它返回的出口 IP。

## 给 Agent 用的工具

DeepSeek Harness 提供 `wechat_studio_status`、`wechat_studio_ai_edit` 和 `wechat_studio_save_draft`。`save_draft` 使用工作台的渲染器和图片转存流程。

两款宿主都提供 `wechat_studio_review_layout`。传入 `markdown`、版式 `custom` 和可选设计要求 `direction`，可读取审校结果。块编号从正文第一块开始，主标题不计入。

ZCode 对话中的 Agent 可先用 `wechat_studio_design_brief` 取得版式结构，再调用审校工具，最后用 `wechat_studio_open` 把原稿与版式送入面板。点击「作为新草稿打开」后，可继续编辑、预览和保存。

## 隐私与本机数据

- 本地图直接显示。外链图片在原位置显示占位，可单张加载、失败后重试或换成本地图，也可在预览底部批量加载。裁剪外链图、开始视觉审计和保存草稿时，工作台按需下载图片。每次跳转和实际连接前都会校验地址。图片下载使用系统网络，微信固定代理用于微信接口和出口检测。
- 发起 AI 排版、改写或提案会把当前稿件的相关内容发给宿主选定的模型。链接和本机图片地址使用占位符，改写结果在本机还原原稿链接。AI 对话只带当前稿件的近期消息和采用记录。选中的图片缩略图与视觉审计截图由对应操作触发。
- DeepSeek Harness 用 IndexedDB 保存草稿、图片、对话、审计图和收藏风格。ZCode 按工作区保存到本机插件数据目录。确认删除本地草稿时，同步清理这篇稿的本地版本、校样、对话和风格采用记录。共享图片和收藏风格可在各自管理入口删除。
- 诊断报告保留存储用量及错误发生时间、来源和类型。本机接口 `POST /wechat-studio/api` 接受回环连接，校验 `Origin`、`Host`、`Sec-Fetch-Site` 和插件请求头。请求体上限 32 MiB。

## 安装

### DeepSeek Harness

把本目录作为 bundle 安装到 DeepSeek Harness 的 profile。`package.json` 中的 `dsh.bundle.patch` 注册左侧「公众号排版」入口。仓库已附 `client.js`，可直接载入。更新本地仓库后，重启 DeepSeek Harness，再打开工作台。

工作台使用 DeepSeek Harness 当前选中的模型。使用 OpenCode Go 时，直接打开工作台也能为草稿生成稳定的会话标识。[OpenCode Go 客户端要求](https://opencode.ai/docs/console/go/#where-can-i-use-it)

### ZCode

在仓库根目录运行以下命令。ZCode 安装包需要 Node.js 22.13 或更新版本。

```sh
npm ci
npm run build:zcode
```

在 ZCode 的「插件市场 → 新增」中添加 `dist/zcode-marketplace` 的绝对路径，安装并启用「公众号排版」。安装后从「个人」市场点击「打开」。通过对话打开时，可点击工具卡片的「在侧栏打开」。[ZCode 插件说明](https://zcode.z.ai/cn/docs/plugin) · [ZCode 应用插件接口](https://github.com/zai-org/ZCode/blob/main/UI_PLUGIN.md)

「只排版」和审美审计使用 ZCode 当前任务的模型。侧栏调用失败时，可点「复制 ZCode 排版请求」，把带原稿和要求的 `/wechat-layout` 请求粘到 ZCode 对话。方案送回工作台后，可打开新草稿，预览并审计候选版式。保存公众号草稿前，请在插件详情的「配置」填 AppID 和 AppSecret，再重新打开工作台。

## 微信草稿回归（测试公众号）

先用 `WX_FIDELITY_DRY_RUN=1 WX_FIDELITY_ALL=1 npm run e2e:wechat` 检查本地 HTML。用有草稿权限的测试号配置 `WX_APPID` 与 `WX_SECRET` 后，可以逐项核验。

```sh
npm run e2e:wechat -- --connection-only  # 验证密钥和草稿权限，只读取草稿总数
npm run e2e:wechat -- --artwork          # 新建、回读并清理两篇临时测试稿
```

背景测试对比整页与局部背景的图片、位置、尺寸和平铺方式，也检查转成普通插图后正文和图片是否保留。脚本会生成测试封面，并报告本轮草稿与封面的清理结果。草稿回读用于核对后台保存的 HTML，微信手机端显示要通过预览确认。[新增草稿](https://developers.weixin.qq.com/doc/subscription/api/draftbox/draftmanage/api_draft_add.html) · [获取草稿总数](https://developers.weixin.qq.com/doc/subscription/api/draftbox/draftmanage/api_draft_count.html)

## 开发

```
npm ci                    # 安装测试与构建依赖（jsdom、fake-indexeddb、react、@napi-rs/canvas 等）
npm run build             # src/*.mjs -> client.js
npm run build:check       # 校验已提交的 client.js 与 src/*.mjs 是否同步
npm test                  # 解析、编排、渲染、Host 服务、AI、图片注册表、docx 解析测试
```

打 `v*` tag 会触发 `.github/workflows/release.yml`：跑测试、打源码包、创建 GitHub Release。

`client.js` 是构建产物，不要手改。浏览器侧源码按块拆在 `src/ui-shell.mjs`、`ui-editor.mjs`、`ui-design.mjs`、`ui-misc.mjs`，`build.mjs` 按顺序拼接；改完跑 `npm test` 和 `npm run build`。

## 已知限制

- 真实发布需要公众号凭据与 IP 白名单。整页和局部背景、普通插图已在测试公众号验证草稿回读。微信手机端仍需通过官方预览核验。
- 长稿按模型上下文和输出容量处理。篇幅合适时模型读取全文。超出输入预算时，工作台从全文选取小节、图注和摘句，保留它们的原始块号。全文改写需要足够空间返回完整文稿，空间不足时可改选一节或开启「长文分段改写」。工作台单次输入预算上限为 120,000 tokens，输出预算上限为 32,768 tokens，实际值随模型和推理等级调整。
- 正文图片来自本地粘贴/上传、预览里的「插入图片」、外链，或上传 `.docx` 时自动提取；超过 240KB 的文档内嵌图会先压缩再写入正文。
- 微信草稿接口要求正文 HTML 少于 20,000 字符且小于 1 MB。工作台会压缩重复样式，在转存图片前预检，拿到微信 CDN 地址后复核。标题（64 字）、作者（8 字）和摘要（120 字）超长时会截断并提示。[微信新增草稿文档](https://developers.weixin.qq.com/doc/subscription/api/draftbox/draftmanage/api_draft_add.html)
- 复杂合并单元格会转为普通表格单元格。Word 单元格内的图片放在表格下方。嵌套列表、公式按普通内容处理。
- `.docx` 解析在浏览器里完成：正文、标题层级和常用内嵌图片会带过来；页眉页脚、批注、文本框里的图不处理。PDF 与旧版 `.doc` 不支持。

## 许可

MIT，见 [LICENSE](LICENSE)。
