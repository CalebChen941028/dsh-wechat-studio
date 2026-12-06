---
description: 打开公众号排版工作台，或把当前文案送去设计
---

打开公众号排版工作台。按用户的要求选择相应步骤。

$ARGUMENTS

- 只需打开工作台时，直接调用 `wechat_studio_open`，不填正文和版式。
- 用户提供原稿时，保持原稿内容，按需将 Markdown 交给 `wechat_studio_open`。用户在面板内确认导入。
- 用户要求设计时，先调用 `wechat_studio_design_brief`，根据正文结构生成 `custom`。将原稿、`custom` 和 `direction` 交给 `wechat_studio_review_layout`。修整能通过版式解决的问题，保留正文和图片，最后将原稿与 `custom` 一起交给 `wechat_studio_open`。
- 完成后，请用户点击工具卡片的「在侧栏打开」。在侧栏预览候选并通过三位评审后，可应用版式、保存到微信草稿箱，再展开「逐篇核对结果」检查回读校样。
