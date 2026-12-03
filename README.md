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

1. 导入文章，打开「AI」，说出想要的画风和位置。例如「整页用淡米色纸纹，章首右侧放一枚红色版画印记，第二节引用背后画浅灰水纹」。点「发送」或「只排版」。想做插画海报时可用同名按钮。
2. 比较当前稿和方案 A/B，可选一版继续对话微调。每篇稿件保留自己的对话，可翻看、跳到最新，或复制单条消息和整篇对话。切回 AI 页会保留阅读位置。候选也会保留，重开默认显示已应用版式。
3. 候选按 320 px 审校，可定位正文或点「让 AI 修整版式」。应用方案后，可在「排版」用 320、375 或 414 px 复查。要重排单个小节，先在预览中选中它，再点「重排本节」。
4. 在「装饰」展开一处插画，调整放置位置、宽度或背景浓淡。整页背景可单独改为页首或页尾插图。组件插画在「组件」里调整。
5. 应用候选或切回已应用版式后，可复制、导出 HTML，或到「发布」顶部的「保存与校样」保存测试稿或正式稿。背景图和正文配图会一起转存。
6. 草稿保存后，点「回读微信校样」，核对后台保存的篇数、标题、正文、配图、背景、分栏、表格和封面。差异按篇提示，读取失败可以重试。重新打开侧栏后，可用当前关联草稿的存档校样复查。

模型按文章设计字体、留白、配色和插画。绘制支持透明线稿、渐变、半透明叠色、纸纹与印刷颗粒。标题和正文可选中、复制和编辑，文字背后的插图会按字色控制浓淡。若微信端过滤背景样式，可以在「装饰」把背景转成文字前后的普通插图。

## 编辑与设计

- **正文组件。** 选中内容后打开「组件库」，可添加章节卡片、时间线、图版、图文双栏等 11 种组件。按住 Shift 点选起止内容块，调节列宽和间距，或收藏常用组件。
- **图片与表格。** 支持批量上传、拖入和粘贴图片，也可导入 Word 内嵌图和普通表格。素材库可跨稿复用图片，正文可以单独调整图注、裁剪、宽度和对齐。
- **收藏风格。** 在「设计」为已应用版式命名。套到另一篇稿件时会沿用配色、字号、留白、底纹和通用装饰，并保留目标稿的封面、目录与局部组件。
- **修订与快照。** AI 可改写选中段落、小节或全文，应用前可查看增删行。手动编辑可撤销；应用 AI 修改和保存微信草稿前会留版本快照。
- **本地保存。** 编辑区底部显示保存状态，可点「立即保存」。支持导出 HTML、Markdown 和草稿 JSON。
- **分发与发布。** 可预览手机文章、信息流、分享卡和搜一搜。发布页支持多图文草稿、分页浏览后台草稿和发布记录。

## 密钥与权限

- DeepSeek Harness 在工作台「发布 → 公众号与网络 → 新增账号」保存密钥。ZCode 在插件详情「配置」中保存。工作台仅显示脱敏的 AppID。
- 调用微信接口需要把本机出口 IP 加进公众号后台「设置与开发 → 基本配置 → IP白名单」，否则会返回 40164。
- 发布接口要求公众号已认证；未认证账号通常只能用「保存到草稿箱」或「复制 HTML」。

## 给 Agent 用的工具

DeepSeek Harness 提供 `wechat_studio_status`、`wechat_studio_ai_edit` 和 `wechat_studio_save_draft`。`save_draft` 使用工作台的渲染器和图片转存流程。

两款宿主都提供 `wechat_studio_review_layout`。传入 `markdown`、版式 `custom` 和可选设计要求 `direction`，可读取审校结果。块编号从正文第一块开始，主标题不计入。

ZCode 对话中的 Agent 可先用 `wechat_studio_design_brief` 取得版式结构，再调用审校工具，最后用 `wechat_studio_open` 把原稿与版式送入面板。点击「作为新草稿打开」后，可继续编辑、预览和保存。

## 安全

- HTTP 路由只接受 POST，要求 `x-wechat-studio: 1`，并校验 `Origin` / `Host` / `Sec-Fetch-Site`，拒绝跨站请求。
- 转存外链图片时会拒绝本机、内网、链路本地和云元数据地址，并校验重定向后的最终地址。
- DeepSeek Harness 用 IndexedDB 保存草稿、图片、对话和收藏风格。ZCode 按工作区将它们写入本机的插件数据目录。若另一面板已保存新版本，旧面板会保留当前修改并提示导出草稿。

## 本地 HTTP 接口

Host 半部注册一条同源路由 `POST /wechat-studio/api`，供页面调用微信接口。它只接受 POST JSON，要求自定义请求头 `x-wechat-studio: 1`，并拒绝跨站 `Origin` / `Sec-Fetch-Site` 请求；请求体上限 32 MiB。

## 安装

### DeepSeek Harness

把本目录作为 bundle 安装到 DeepSeek Harness 的 profile。`package.json` 中的 `dsh.bundle.patch` 注册左侧「公众号排版」入口。仓库已附 `client.js`，可直接载入。链接本地仓库的安装可以在更新后重新打开工作台。

工作台使用 DeepSeek Harness 当前选中的模型。使用 OpenCode Go 时，直接打开工作台也能为草稿生成稳定的会话标识。[OpenCode Go 客户端要求](https://opencode.ai/docs/console/go/#where-can-i-use-it)

### ZCode

在仓库根目录运行以下命令。ZCode 安装包需要 Node.js 22.13 或更新版本。

```sh
npm ci
npm run build:zcode
```

在 ZCode 的「插件市场 → 新增」中添加 `dist/zcode-marketplace` 的绝对路径，安装并启用「公众号排版」。安装后从「个人」市场点击「打开」。通过对话打开时，可点击工具卡片的「在侧栏打开」。[ZCode 插件说明](https://zcode.z.ai/cn/docs/plugin) · [ZCode 应用插件接口](https://github.com/zai-org/ZCode/blob/main/UI_PLUGIN.md)

「只排版」使用 ZCode 当前任务的模型。侧栏调用失败时，可点「复制 ZCode 排版请求」，把带原稿和要求的 `/wechat-layout` 请求粘到 ZCode 对话。方案送回工作台后，可作为新草稿预览。保存公众号草稿前，请在插件详情的「配置」填 AppID 和 AppSecret，再重新打开工作台。

## 真实发布回归（仅测试公众号）

先用 `WX_FIDELITY_DRY_RUN=1 WX_FIDELITY_ALL=1 npm run e2e:wechat` 检查本地 HTML。用有草稿权限的测试号配置 `WX_APPID` 与 `WX_SECRET` 后，可以逐项核验。

```sh
npm run e2e:wechat -- --connection-only  # 验证密钥和草稿权限，只读取草稿总数
npm run e2e:wechat -- --artwork          # 新建、回读并清理两篇临时测试稿
```

背景测试对比整页与局部背景的图片、位置、尺寸和平铺方式，也检查转成普通插图后正文和图片是否保留。脚本会生成测试封面，并报告本轮草稿与封面的清理结果。草稿回读用于核对后台保存的 HTML，微信手机端显示要通过预览确认。[新增草稿](https://developers.weixin.qq.com/doc/subscription/api/draftbox/draftmanage/api_draft_add.html) · [获取草稿总数](https://developers.weixin.qq.com/doc/subscription/api/draftbox/draftmanage/api_draft_count.html)

```bash
WX_APPID=... WX_SECRET=... WX_COVER_PATH=/path/cover.png WX_ALLOW_PUBLISH=1 npm run e2e:publish
```

会建一篇临时草稿、提交 `freepublish/submit`、轮询状态、读取 `article_id` 后删除刚发布的文章。**这会真实通知关注者**，只应在测试公众号上运行；默认不带 `WX_ALLOW_PUBLISH=1` 会直接拒绝执行。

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
- 超过约 7,000 字的文章，默认只允许改版式，不替换正文，避免长文被截断；输出 token 预算会随正文字数上调，上限 8,192。要改长文正文，打开「长文分段改写」，或手动拆成几篇。
- 正文图片来自本地粘贴/上传、预览里的「插入图片」、外链，或上传 `.docx` 时自动提取；超过 240KB 的文档内嵌图会先压缩再写入正文。
- 微信草稿接口要求正文 HTML 少于 20,000 字符且小于 1 MB。工作台会压缩重复样式，在转存图片前预检，拿到微信 CDN 地址后复核。标题（64 字）、作者（8 字）和摘要（120 字）超长时会截断并提示。[微信新增草稿文档](https://developers.weixin.qq.com/doc/subscription/api/draftbox/draftmanage/api_draft_add.html)
- 复杂合并单元格会转为普通表格单元格。Word 单元格内的图片放在表格下方。嵌套列表、公式按普通内容处理。
- `.docx` 解析在浏览器里完成：正文、标题层级和常用内嵌图片会带过来；页眉页脚、批注、文本框里的图不处理。PDF 与旧版 `.doc` 不支持。

## 许可

MIT，见 [LICENSE](LICENSE)。
