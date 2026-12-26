# 改写模型同稿测评

用相同的六篇合成短稿比较模型版本。运行 `node scripts/rewrite-benchmark.mjs` 可查看题目和输出模板。对每道题使用独立会话，统一推理档位，给每个模型相同指令。

> 请精简这段文字，保留原意和 Markdown 结构。逐字保留 keep 中的片段，去掉 remove 中的表达。只输出改写后的正文。

把每道题的 text、keep 和 remove 一并提供给模型。将返回的正文填入模板数组中对应的 outputs，模型标识包含版本和档位。每个模型用一个对象。将数组保存到本地忽略目录，例如 `dist/runs.json`。运行 `node scripts/rewrite-benchmark.mjs dist/runs.json`。

- passed 表示满足字面要求且没有触发本地差异规则。仍需人工检查可读性和语义。
- failed 表示遗漏必保留片段或仍含要求删除的表达。review 表示满足字面要求，但有数字、引用、图片或措辞变化需要核实。
- missing 表示未作答。所有模型使用同一分母，不剔除漏答。
- 退出码 0 表示所有检查通过，1 表示存在非通过项，2 表示输入无效。

脚本不联网，不会向模型发送稿件。输出只包含模型标识、统计和逐题标记。六道题用于发现版本回退，不能代表真实文章质量或用户偏好。

## 同稿盲评与成本对照

在每组结果中可选填本轮六题的实际总费用，例如 `"cost": 0.42, "currency": "CNY"`。未填费用显示 null。不同币种不直接比较。

1. 准备至少两组完整输出。运行 `node scripts/blind-review.mjs prepare dist/runs.json dist/round1`，目标目录须不存在。
2. 只把 sheet.json 交给评审，另存 key.json。每题随机排列，模型自报身份的文字须在准备前移除。只填 meaning（原意保留）、clarity（清晰度）、voice（语气合适度）。每项 1–5 分，1 分表示需重写，3 分表示需局部修改，5 分表示可以直接采用。
3. 收回评分表后运行 `node scripts/blind-review.mjs reveal dist/round1/sheet.json dist/round1/key.json`。分别看三个均分、规则检查和费用。一次盲评只代表一位评审对这批样例的判断。
