# PromptGo v1.6.0 发布说明（组件瘦身）

> 2026-12-02 · **正式版（内部可用，未做灰度）** · 版本唯一来源 `engine.__version__`，组件 `VERSION` 与之同步（有测试守） · 上一版 v1.5.0-alpha
>
> v1.6.0 只做减法：组件 **44,853 → 41,802 B**（gzip 12,127 B），44 KB 预算下余量 **3,254 B**；
> 功能不删、接口不变、`fetch(` 仍为 5 处。升级覆盖 `server/` 与 `web/` 即可。

## 1. 一句话

组件体积压缩 3,051 B，余量从 203 B 回升到 3,254 B；摘要、建议、详情、历史四项用户可见能力全部保留，
并通过自动门槛与系统 Edge 真实浏览器点检。

## 2. 改动清单

| # | 项 | 实际变化 | 说明 |
| --- | --- | --- | --- |
| 1 | CSS 收敛 | −278 B | 去缩进与空行、合并等价选择器、内联只用一次的半径变量 |
| 2 | 中文文案收敛 | −531 B | 错误提示共用 `_hint` 模板、chip 拼装收敛、toast 只留主句 |
| 3 | 注释收敛 | −2,020 B | 保留嵌入契约、出图分支契约与本地-only 契约，删除实现说明 |
| 4 | SVG 公共属性收进 CSS | −225 B | 4 个图标的 `fill/stroke/stroke-width/stroke-linecap` 合并为一条规则，观感不变 |
| 5 | 建议行边界语义修正 | +9 B | 保持原分支语义：`items[0].action` 为空时不误用 fallback |
| 6 | 版本号缩短 | −6 B | `1.5.0-alpha` → `1.6.0` |
|  | **合计** | **−3,051 B** | 44,853 → **41,802 B** |

未做项：结果区 DOM 懒注入（预估收益低、风险中）与渲染函数合并（已达标即停）。

## 3. 门槛与验收

| 项 | 结果 |
| --- | --- |
| 组件体积 | **41,802 B**（gzip 12,127 B）｜预算 45,056 B，余量 3,254 B |
| 测试 | `python tests/run.py --strict`：**350 通过 / 0 跳过** |
| 巡检 | `python tools/drift_check.py`：**30/30** |
| 语料 | `python tools/image_eval.py`：**120/120（100%）** |
| 矩阵 | `python tools/style_matrix_check.py`：**100/100（100%）** |
| 性能 | 图像 500 字 P95 **2.6 ms**（门槛 30 ms）；meta 10,154 B；image_* 3,383 B |
| 出网 | 组件内 `fetch(` **5 处**，未新增 |
| 人工点检 | M3 摘要、M4 建议、M5 详情、M7 历史，系统 Edge 真实浏览器复跑通过 |
| CI | 四组合（ubuntu/windows × py3.11/3.13）全绿（run 46851436551） |

浏览器点检实测：摘要显示「补 1 段 · 图像提示词 · 通用 · 海报展板 · 16:9」；建议有且仅 1 条；
详情展开 5 条维度条（完备度 28→31）；连续 3 次增强后显示「3 条历史」，点最早一条可完整回填第一段原文。

## 4. 交付矩阵

| 形态 | 状态 | 产物 |
| --- | --- | --- |
| A 源码 + Python | ✅ 本版主交付 | `server/` `web/` `start.bat` `start.sh` |
| B 单文件 exe | ✅ 已打并验启动 | `dist/promptgo.exe`（8,122,288 B / 7.7 MB，含 `web/`）；未签名，启用 WDAC/AppLocker 的机器仍可能被拦 |
| C zipapp | ✅ 已打并验启动 | `dist/promptgo.pyz`（84,265 B）+ `dist/web/` |

**校验值（SHA-256）**

```
promptgo.exe           8,122,288 B  0ce50a935ebf6d95e21d6be4506170ed9f6ca82f9fa1925f344b8f6611aae08c
promptgo.pyz              84,265 B  b5aa2d683394051a96ea3b502054a0673587fb061feafac9351a88e0afe29979
web/prompt-enhancer.js    41,802 B  261dee0c9c36732f960ab5da400d9a81fc7e5bb697109f042b64562ac29947df
```

发布包不含 `logs/`、`dist/`、`.git/`；`dist/` 已在 `.gitignore` 中。

## 5. 升级步骤（A → A）

1. 停服务（`Ctrl+C`）。
2. 覆盖 `server/` 与 `web/`（无配置变更、无数据迁移）。
3. 启动：`python server/app.py --port 7317`；确认 `/v1/health` 的 `version=1.6.0`。
4. 冒烟：`python tests/run.py --strict` 应 350 通过；巡检 30/30；`image_eval` 120/120；
   矩阵 100%；组件 41,802 B / meta 10,154 B / P95 ≤30 ms。

## 6. 回滚

| 场景 | 操作 | 结果 |
| --- | --- | --- |
| 只想关闭图像能力 | 重启加 `--enable-image off` | 回落纯文本；`/v1/meta` 无 `image_*` |
| 要整体退回 v1.5.0-alpha | 用上一版 `server/` 与 `web/` 覆盖 | 无数据迁移；`localStorage` 历史保留 |
| 回滚演练 | `python -m unittest tests.test_gray_release` | 12 例，覆盖开启/回滚两端行为 |

## 7. 已知限制

1. 组件余量 3,254 B，仍低于 v1.3.2 的 3,527 B；后续新增 UI 前先按 `test_component_within_v16_headroom` 核算。
2. 本轮按 v1.6 验收口径复跑 M3/M4/M5/M7；M1/M2/M6/M8/M9/M10 未复跑，沿用 2026-12-01 全过记录。
3. 未做灰度：无真实使用者样本，复制率 / 好评率仍无数据；对外只能宣称「内部可用」。
4. `platform` 标签别名归一仍顺延（原 P2-1），历史记录仍不支持单条删除。
5. exe 未签名；启用 WDAC/AppLocker 的目标机建议改用 zipapp。
