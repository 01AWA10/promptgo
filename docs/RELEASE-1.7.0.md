# PromptGo v1.7.0 发布说明（办公文种 MVP）

> 2026-12-03 · **正式版（内部可用，未做灰度）** · 版本唯一来源 `engine.__version__`，组件 `VERSION` 同步（有测试守） · 上一版 v1.6.0
>
> v1.7.0 新增 **office 意图 + 6 个办公文种**的后端增强；组件功能代码零改动，仅版本号同步。
> API 新增可选 `scenario`，meta 只增加 `office` 意图，**不下发文种清单**。

## 1. 一句话

办公请求不再被误判成 `writing` / `plan` / `general`：邮件、会议纪要、周报、通知、汇报、PPT 大纲现在各有独立角色、步骤、成品骨架与必问槽位。

## 2. 新增能力

| 文种 id | 触发示例 | 成品骨架 | 必问信息 |
| --- | --- | --- | --- |
| `email` | 写一封客户道歉邮件 | 主题 → 称呼 → 结论/请求 → 背景 → 行动项/截止 → 落款 | 对象、目的、事实、截止 |
| `minutes` | 整理会议纪要，列决议和待办 | 会议信息 → 议题结论 → 决议 → 待办表 → 未决问题 | 事实、截止/会议时间 |
| `weekly` | 写本周周报，含进展/风险/下周计划 | 周期目标 → 已完成 → 进行中 → 风险 → 下周计划 → 需协调 | 事实、截止/周期 |
| `notice` | 写部门年会通知 | 标题 → 主送 → 事由 → 安排 → 要求 → 联系人/落款 | 对象、事实、生效时间 |
| `report` | 写季度经营汇报 | 结论先行 → 目标 → 数据 → 问题/原因 → 方案 → 需决策 | 对象、事实、截止 |
| `presentation` | 做季度汇报 PPT 大纲 | 封面/总论点 → 背景 → 结论 → 论据 → 方案 → 行动 → 附录 | 对象、目的、事实、截止 |

自动识别同时支持中英文；`scenario` 显式传入时以调用方为准。

## 3. API 与契约

请求新增可选字段：

```json
{
  "text": "写一封给客户的道歉邮件",
  "scenario": "email"
}
```

- 合法值：`email` / `minutes` / `weekly` / `notice` / `report` / `presentation`
- 非法值静默忽略，回落到自动识别
- 未传时按“产出动词 + 文种名词 + 负向词”自动判定
- JSON 与 SSE 两条链路均透传
- 有文种时，`analysis.scenario` / `analysis.scenario_label` 可选下发
- 有文种时，`changes.confirmed.scenario` / `scenario_label` 可选下发
- 旧字段只增不改，宿主不升级也不会报错
- meta 只增加 `office` 意图，不新增 `office_scenarios` 清单

误判保护：营销邮件仍走 `marketing`，钓鱼邮件走 `writing` + `security`，邮件发送脚本走 `coding`，总结/分析周报保持 `summarize` / `analysis`。

## 4. 验收

| 项 | 结果 |
| --- | --- |
| 测试 | `python tests/run.py --strict`：**366 通过 / 0 跳过** |
| 巡检 | `python tools/drift_check.py`：**30/30** |
| 语料 | `python tools/image_eval.py`：**120/120** |
| 矩阵 | `python tools/style_matrix_check.py`：**100/100** |
| 性能 | 图像 500 字 P95 **2.64 ms**；文本 320 字 P95 **2.12 ms**（门槛 30 ms） |
| meta | **10,228 B**（预算 12,288 B；仅 +office 意图） |
| 组件 | **41,802 B**（gzip 12,126 B）；功能代码零改动，仅版本号同步 |
| 出网 | 组件内 `fetch(` 仍为 **5 处** |
| HTTP 冒烟 | `/v1/enhance` 传 `scenario=email` 返回 `intent=office / scenario=email / label=邮件` |
| CI | 四组合（ubuntu/windows × py3.11/3.13）全绿（run 47039782185） |

## 5. 交付矩阵

| 形态 | 状态 | 产物 |
| --- | --- | --- |
| A 源码 + Python | ✅ 本版主交付 | `server/` `web/` `start.bat` `start.sh` |
| B 单文件 exe | ✅ 已打并验启动 | `dist/promptgo.exe`（8,131,837 B，含 `web/`）；未签名 |
| C zipapp | ✅ 已打并验启动 | `dist/promptgo.pyz`（92,538 B）+ `dist/web/` |

**校验值（SHA-256）**

```
promptgo.exe           8,131,837 B  ccb2904648ec6066cdf20d1c89d4abf81490144a7129b53649d6e0bd916bc961
promptgo.pyz              92,538 B  674c297a8bebe755c9bb02effa9c09f079393af5d7f66864557c1032e3b18d95
web/prompt-enhancer.js    41,802 B  3fd48fb7c1bbbee11de17fa56fc9b9ce6784998527426a4ef516e0ec6ccb1b4b
```

发布包不含 `logs/`、`dist/`、`.git/`；`dist/` 已在 `.gitignore` 中。

## 6. 升级步骤（A → A）

1. 停服务（`Ctrl+C`）。
2. 覆盖 `server/` 与 `web/`；无配置变更、无数据迁移。
3. 启动：`python server/app.py --port 7317`；确认 `/v1/health` 的 `version=1.7.0`。
4. 冒烟：`python tests/run.py --strict` 应 366 通过；巡检 30/30；语料 120/120；矩阵 100/100；
   组件 41,802 B / meta 10,228 B / P95 ≤30 ms。
5. 办公样例：分别输入邮件、纪要、周报、通知、汇报、PPT 大纲各 1 条，确认 `analysis.scenario` 与成品骨架匹配。

## 7. 回滚

| 场景 | 操作 | 结果 |
| --- | --- | --- |
| 只需关闭办公识别 | 用 v1.6.0 的 `server/engine/` 覆盖 | 自动回落到旧意图；无数据迁移 |
| 整体退回 v1.6.0 | 用上一版 `server/` 与 `web/` 覆盖 | `localStorage` 历史保留 |
| 回滚演练 | `python -m unittest tests.test_gray_release` | 12 例，覆盖开启/回滚两端行为 |

## 8. 已知限制

1. 文种识别是规则启发式：极短或混合多文种请求可能落到 `office.general`，建议用 `scenario` 显式指定。
2. 显式 `scenario` 会强制走办公模板，即使原文更像营销/代码请求；这是 API 控制权的有意取舍。
3. 本轮只做后端 MVP：组件没有文种选择控件，也没有新增文种 chip；组件体积保持 41,802 B。
4. 汇报/PPT 大纲输出的是“写文档的元提示词”，不是直接生成完整汇报或幻灯片。
5. 未做 Excel 公式、采购方案、述职报告等文种；留待后续按使用样本扩展。
6. meta 暂不下发文种清单，宿主若需枚举文种，需自行按本页 id 维护。
