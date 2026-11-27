# prompt-optimizer 开源项目调研报告

> 调研时间：2026-11-27  
> 主仓库：<https://github.com/linshenkx/prompt-optimizer>  
> 在线体验：<https://prompt.always200.com>

---

## 1. 项目概况

| 项目 | 信息 |
|---|---|
| 仓库 | `linshenkx/prompt-optimizer` |
| 定位 | 一站式 AI 提示词优化、测试、评估与资产沉淀工具 |
| 创建时间 | 2025-02-12 |
| 主要语言 | TypeScript |
| Star / Fork | 42,638 / 4,789（GitHub API，2026-11-27） |
| 未关闭 Issue | 7 |
| 默认分支 | `develop` |
| 最新版本 | v2.16.2（2026-11-23 发布） |
| 最近推送 | 2026-11-26 |
| 许可证 | README 声明 **AGPL-3.0**（GitHub API 的 SPDX 字段显示为 `NOASSERTION`，以仓库 LICENSE 文件为准） |
| 官网 / 文档 | always200.com / docs.always200.com |

**一句话概括**：它把"凭感觉调 Prompt"变成了一条可对比、可测试、可评估、可复用的工程化工作流。

---

## 2. 它解决什么问题

大多数人写提示词的问题是"需求在脑子里很清楚，落到输入框里却很模糊"。例如"帮我写一篇文章"——读者是谁、发在哪里、多长、什么语气，全靠模型猜。

prompt-optimizer 的做法是：

1. 从你原本那一句话出发，而不是让你先背一套提示词框架；
2. 自动补齐任务目标、约束、输出结构等缺口；
3. 把优化前后放在同一模型下并排对比，让你直观看到自己漏了什么；
4. 支持试跑 → 评估 → 继续迭代 → 收藏为可复用资产。

项目声明受 LangGPT 启发（<https://github.com/langgptai/LangGPT>）。

---

## 3. 核心功能

### 3.1 提示词优化
- 一键优化、多轮迭代改写。
- 四种模式：**系统提示词 / 用户提示词 / 变量模板 / 多消息上下文**。
- 优化前后并排对比；支持补充任务目标、约束与输出结构。

### 3.2 竞技场（Arena）
- 同一个提示词交给多个模型，对比输出效果、风格与指令遵循度。
- 各列可独立调整模型参数，用于挑选最适合当前任务的模型。

### 3.3 分析与评估
- 提示词分析、单结果评估、多结果对比评估。
- 基于评估结果的智能改写，判断"是否真的变好了"，而不只是文本变了。

### 3.4 高级测试模式
- 上下文变量管理、自定义变量、批量替换、变量预览。
- 多轮会话测试。
- 工具调用 / Function Calling（支持 OpenAI 与 Gemini）。

### 3.5 图像生成模式
- 文生图（T2I）、图生图（I2I）、多图生图（多张输入图共同约束主体关系与顺序语义）。
- 尺寸、风格等模型参数配置，实时预览与下载。
- 风格迁移：从参考图学习风格、构图与色彩。
- 图像模型包括 Gemini、Seedream、Grok。

### 3.6 提示词来源与收藏
- 来源：手写、模板、本地导入、Prompt Garden 提示词库、导入码。
- 收藏能力：版本历史、可复现示例、媒体资源、来源绑定、工作区应用、导出/导入完整备份。

### 3.7 安全与集成
- 应用数据默认保存在本地；优化和测试时提示词发往用户自己配置的模型服务。
- 支持访问密码（`ACCESS_PASSWORD`，用户名默认 `admin`）。
- **MCP Server**：Docker 部署时自动启动，走 Web 应用同端口的 `/mcp`，支持 Streamable HTTP；Claude Desktop 可用 stdio 接入。
  - 可用工具：`optimize-user-prompt`、`optimize-system-prompt`、`iterate-prompt`。

---

## 4. 支持的模型

文本模型 / 提供商：OpenAI、Gemini、DeepSeek、Grok、智谱 AI、SiliconFlow、MiniMax、Anthropic、DashScope、OpenRouter、ModelScope，以及 Custom 自定义接口（可接 Ollama 等本地模型）。

图像模型：Gemini、Seedream、Grok。

工具调用：OpenAI、Gemini。

> FAQ 中还提到可通过桌面版或 API 中转（如 OneAPI / NewAPI）连接火山、Nvidia DS 等兼容接口，这类属于跨域问题的解决思路，并非全部内置提供商。

---

## 5. 使用形态与部署

| 方式 | 入口 / 说明 |
|---|---|
| 在线 Web | `https://prompt.always200.com`，零部署，新手推荐 |
| 桌面应用 | GitHub Releases 下载：Windows `.exe`、macOS `.dmg`、Linux `.AppImage` / `.zip`；Win 与 Linux 支持应用内更新 |
| Chrome 插件 | Chrome Web Store 安装（商店审核慢，版本可能滞后） |
| Vercel | 一键部署，或 Fork 后导入以便跟随上游更新 |
| Cloudflare | Deploy to Cloudflare 按钮 / `wrangler.jsonc` 静态发布 |
| Docker | 镜像 `linshen/prompt-optimizer`，默认 `8081:80`；国内镜像 `registry.cn-guangzhou.aliyuncs.com/prompt-optimizer/prompt-optimizer` |
| Docker Compose | 仓库自带配置，Web `localhost:28081`，MCP `localhost:28081/mcp` |
| 本地开发 | Node.js **24.22.1+** 、pnpm **10.6.1**，`pnpm dev` 启动 |

**API Key 配置**：推荐在界面「模型管理」中添加提供商、填 Key、测试连接后创建；Docker 部署也可用 `VITE_OPENAI_API_KEY` 等环境变量。注意：公开前端部署**不要**预置 API Key，因为 `VITE_*` 变量会暴露在浏览器资源中。

---

## 6. 技术栈

- TypeScript 为主，前端构建产物在 `packages/web/dist`，采用 pnpm workspace（core / ui / web 分包）。
- Node.js 24 + pnpm 10.6.1 + Vite。
- Docker / Docker Compose、Vercel、Cloudflare Workers / Pages。
- MCP（Streamable HTTP + stdio）、OpenAI 兼容接口、Function Calling。
- 桌面端与浏览器扩展多端分发，发布产物带自动更新元数据。

---

## 7. 许可证与商业化边界

README 明确为 **AGPL-3.0**：

- 允许：个人使用、学习研究、公司内部使用、修改后用于商业项目、收费销售或提供服务。
- 要求：若分发软件或提供网络服务，**必须公开源代码**，并保留原作者版权声明。
- 概括：**可以商用，但不能闭源**。若你要把它嵌入自有 SaaS，需评估 AGPL 的传染性。

---

## 8. 优势与局限

**优势**
- 功能覆盖完整闭环：优化 → 测试 → 评估 → 竞技场 → 收藏复用，不只是"润色提示词"。
- 形态齐全：Web / 桌面 / 插件 / Docker / MCP，可按隐私和 network 环境选择。
- 多模型接入灵活，含本地 Ollama 与自定义兼容接口；支持图像提示词这一细分场景。
- 活跃度高：42.6k star、近期持续发版（v2.16.2 于 2026-11-23）。

**局限 / 注意事项**
- 纯前端 Web 版受浏览器 CORS 与 Mixed Content 限制：在线 HTTPS 页面访问本地 HTTP 服务会失败，可改用桌面版、HTTP Docker 部署或 Chrome 插件。
- 优化和测试会产生模型调用费用；提示词会发送给你配置的模型服务商，敏感内容需评估数据流向。
- macOS 桌面应用未做 Apple 签名，可能被系统提示"已损坏"，需手动处理隔离属性（有安全提示，操作前请确认来源可信）。
- 项目路线图中"工作区 / 项目管理"仍标记为未完成。
- 仓库 API 的 license 字段为 `NOASSERTION`，商用前建议直接核对仓库内 LICENSE 原文。

---

## 9. 注意：存在同名但不同的项目

搜索时还会看到 `Samuel-Shek/prompt-optimizer-skill`（7 star，MIT，2026-04 创建）。它是给 AI Agent 用的 **Skill**（一份 `SKILL.md` 工作说明），可装入 Claude Code / Codex，或贴进 ChatGPT GPTs、Claude Projects 的自定义指令，只负责把粗糙需求整理成可直接复制的提示词。**它与本文主项目 `linshenkx/prompt-optimizer` 不是同一个项目**，别装错。

---

## 10. 快速上手建议

1. 先打开在线版 `https://prompt.always200.com`，在「模型管理」里接入一个可用文本模型（如 DeepSeek / OpenAI）。
2. 拿一句你平时随手写的需求试一次优化，并排看优化前后差异。
3. 有稳定提示词后，用「变量模板」把可变部分抽出来复用；再用「竞技场」比较不同模型。
4. 需要连接本地 Ollama、规避跨域或处理敏感内容时，换桌面版或自建 Docker。
5. 若希望在 Claude Desktop 等 Agent 中直接调用优化能力，用 Docker Compose + `/mcp` 接入。

---

## 参考链接

- GitHub：<https://github.com/linshenkx/prompt-optimizer>
- 在线版：<https://prompt.always200.com>
- 提示词库：<https://garden.always200.com>
- 文档：<https://docs.always200.com>
- 最新 Release：<https://github.com/linshenkx/prompt-optimizer/releases/tag/v2.16.2>
- 同名 Skill 项目：<https://github.com/Samuel-Shek/prompt-optimizer-skill>
