<p align="center">
  <img src="./assets/logo.svg" width="88" height="88" alt="Antigravity × Codex Workbench Logo" />
</p>

<h1 align="center">Antigravity × Codex Workbench</h1>

<p align="center">
  <strong>Gemini × Codex 联合工作台 3.0：将 Antigravity（Gemini）与本机 OpenAI Codex CLI 整合为“协作分流 + 异议裁决 + 独立盲审 + 实证门禁 + 可视化面板 + 隔离试做”的一体化插件</strong>
</p>

<p align="center">
  <b>简体中文</b> · <a href="./README_EN.md">English</a>
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981.svg" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Version-3.0.0-2563eb.svg" alt="Version 3.0.0" />
  <img src="https://img.shields.io/badge/Antigravity-Plugin%20%2B%20MCP%20App%20%2B%20Sidecar-7c3aed.svg" alt="Antigravity Plugin" />
  <img src="https://img.shields.io/badge/Node.js-20%2B-339933.svg" alt="Node.js 20+" />
  <img src="https://img.shields.io/badge/Python-3.10%2B-3776ab.svg" alt="Python 3.10+" />
</p>

---

## 项目简介

**Antigravity × Codex Workbench**（插件名 `local-codex`，当前版本 **3.0.0**）是一个运行在本地的 Google Antigravity 插件，深度整合了两个社区开源项目的核心能力，并构建了面向工程与科研交付的 **Gemini 经理验收工作台（Manager Workbench v3）**：

1. **可视化控制中心与底部胶囊**（整合自 [Antigravity Codex Orchestrator](https://github.com/LARIX-Studio/antigravity-codex-orchestrator)）：
   - 双栏 MCP App 控制面板与输入框底部快捷胶囊（Sidecar），v3.0 新增当前会话的协同工作台视图（只读展示最近至多 50 条经理任务、阶段回执、争议与统计）；
   - 按对话 ID 严格隔离的开关、**8 种协作模式**、模型切换、7 档思考强度滑块、标准 / 极速 / 省额三档服务速度与实时订阅额度监控；
   - 实时任务进度、Token / 缓存命中率 / 生成速率（tok/s）遥测、协同暂停与断点续跑。
2. **原生 Subagent 与临时 Worktree 试做**（整合自 [Antigravity Codex Subagent](https://github.com/IlleJiViN/antigravity-codex-subagent)）：
   - 完整保留 6 个原生 MCP 工具（`codex_check`、`codex_delegate`、`codex_resume`、`codex_review`、`codex_fork_eval`、`codex_cleanup_worktree`）；
   - 支持一次性 detached Git Worktree 候选方案试做、自动提取 diff 与自动清理；
   - 保留 `codex-worker` 子代理定义与离线备用 CLI 执行器。
3. **Gemini 经理验收工作台 v3.0（核心升级）**：
   - **8 种协作模式**：`auto`、`quick`、`economy`、`standard`、`parallel`、`rigorous`、`research`、`expert`，按任务复杂度与风险自动或手动选择角色、返工上限与盲审要求；
   - **Codex 异议与争议裁决（`disputed` / `codex_resolve`）**：允许 Codex 在发现指令矛盾或反例时提出质疑，由 Gemini 独立复现证据后裁决 `KEEP` / `CHANGE` / `ESCALATE`；
   - **独立只读盲审（`codex_blind_review`）**：`rigorous` / `research` / `expert` 模式强制新建无前情偏见的只读 Codex 会话复核原始文件与验收标准（每版最多 2 次）；
   - **客观检查与防篡改门禁**：内置 `contains` / `equals` / `json` / `sha256` / `size` / `csv` / `office`（DOCX/XLSX/PPTX）/ `pdf` 独立文件结构检查与 `required_commands` 精确命令校验，检查范围越界与未声明删除；文件变动会令旧 `review_id` 自动失效，`APPROVE` 强制要求逐条提交 `PASS | 实查方法 | 观察结果` 与最新 `review_id`；
   - **同线程返工与根因诊断**：`REVISE` 自动沿用原 `thread_id` 与工作区返工（默认最多 3 轮，第二次起须提供 `diagnosis` 且禁止原样重复反馈），额度耗尽时自动进入 `quota_limited` 停止重试并交由 Gemini 接管；
   - **版本检查点、依赖编排、对比评分、项目记忆与统计**：新增 `codex_restore`（复制到新目录，不覆盖原工作区）、`codex_pause` / `codex_continue`、`depends_on` + `codex_dispatch`、`codex_compare`、`codex_memory` 与 `codex_metrics`，并保留对 2.1 历史台账的只读兼容。

---

## 协作模式一览

| 模式 | 默认处理策略 |
|---|---|
| `auto` | 含文件删除（`removals`）或验收标准超过 5 条时切 `rigorous`；`role=candidate` 切 `parallel`；只读且仅 1 条标准切 `quick`；其余走 `standard` |
| `quick` / `economy` | 默认低思考档位、最多 1 次返工 |
| `standard` | 常规交付与 Gemini 实查验收（默认最多 3 次返工） |
| `parallel` | 供 Gemini 拆分互斥写范围任务或候选方案，配合 `depends_on` 与 `codex_dispatch` 顺序放行 |
| `rigorous` / `research` / `expert` | 强制启用 `codex_blind_review` 独立只读盲审；`research` / `expert` 默认研究角色（`researcher`），专家模式推荐更高思考档位 |

> 面板中已显式设置的思考档位优先于模式推荐档位；自动分流、并行安排和返工均需当前经理会话推进，不会在关闭 Antigravity 后无人值守续跑。

---

## 系统架构

```mermaid
flowchart LR
    U["用户自然语言需求"] --> G["Antigravity (Gemini 主控、独立复核与裁决)"]
    CAP["底部快捷胶囊 Sidecar\nsidecars/codex_capsule"] <--> STATE[("按对话隔离状态\nsettings.json / runs/")]
    PANEL["双栏 MCP App 面板 + 协同台账视图\nserver/codex_mcp_app.py"] <--> STATE
    STATE --> HOOK["PreInvocation Hook\nhooks/inject_codex_state.py"]
    HOOK -->|"注入当前对话配置与协作模式\n关闭时显式撤销"| G
    G -->|"assign / inspect / blind_review\nresolve / decide / restore / dispatch"| MGR["Bridge Manager v3\nmanager.mjs + policy / quality / versions\n+ tasks.sqlite"]
    PANEL -.->|"只读当前对话最近 50 条"| MGR
    G -->|"隔离试做 / 只读审查 / 并行子代理"| SUB["Codex Subagent MCP\nmcp/launch.mjs"]
    MGR -->|"codex_worker.py (run / resume)"| CLI["本机 OpenAI Codex CLI\n(用户现有 ChatGPT 登录)"]
    SUB -->|"codex exec / review / fork"| CLI
    CLI -->|"结构化回执 + 交付物 + 异议"| G
```

---

## 功能与实测状态

> 本项目 3.0.0 核心逻辑均已通过本地自动化单元测试验证，但并非所有高阶协作分支都在真实线上长链路任务中逐一触发过。下表如实区分已验证项与待补测项：

### 一、控制面板与调度编排（Orchestrator 整合 + v3.0 扩展）

| 功能 | 当前状态 |
|---|---|
| 双栏可视化控制面板（MCP App）与当前对话协同台账视图 | ✅ 已实测 |
| 输入框底部快捷胶囊（Sidecar）与 `mode` 协作模式保存 | ✅ 已实测 |
| 七档思考强度滑块与模型切换 | ✅ 已显示并支持配置继承 |
| 订阅额度实时监控 | ✅ 已实测 |
| 标准 / 极速 / 省额三种速度档位 | ✅ 已保留 |
| 按对话 ID 独立配置与关闭撤销 | ✅ 已实测 |
| 实时任务进度、Token / 缓存命中率 / tok/s 统计 | ✅ 已实测 |
| 额度耗尽触发 `quota_limited` 停止重试并交由 Gemini 接管 | ✅ 已真实触发并验证 |
| 手动暂停（`codex_pause`）与断点续跑（`codex_continue`） | 🟡 单元测试已覆盖，真实长任务中断续跑待补测 |
| 保留型 Git Worktree 隔离执行 | ✅ 已实测（主仓库零污染） |
| 滑块动效速度与主题自定义 | 🟡 已保留，尚未逐项界面核验 |

### 二、子代理与隔离评估（Subagent 整合）

| 功能 | 当前状态 |
|---|---|
| 原生 6 个 MCP 工具（`codex-subagent`） | ✅ 全部保留 |
| Codex CLI 路径探测、登录与健康检查 | ✅ 已实测 |
| 原会话继续修改（`codex_resume`） | ✅ 已实测 |
| 只读代码审查（`codex_review`） | ✅ 已保留 |
| 临时工作树试做、差异提取与自动清理（`codex_fork_eval`） | ✅ 已实测 |
| 结构化评估结果与 `APPROVE` / `REVISE` / `REJECT` 机制 | ✅ 已实测 |
| 独立备用 CLI 执行器（`codex-delegate.mjs` / `codex-cli.mjs`） | ✅ 已保留 |
| 多子代理并行派单 | 🟡 已集成，尚未真实高并发联调 |

### 三、Gemini 经理验收工作台 v3.0

| 功能 | 当前状态 |
|---|---|
| `codex_assign` → `codex_inspect` → 实查证据 → `REVISE` 同线程返工 → `APPROVE` 闭环 | ✅ 已端到端跑通 + 单元测试通过 |
| 8 种协作模式分流、`review_id` 防篡改、`PASS \| 方法 \| 结果` 格式门禁与二轮 `diagnosis` 校验 | ✅ 单元测试全覆盖（`manager.test.mjs`） |
| 客观检查（`contains` / `equals` / `json` / `sha256` / `size` / `csv` / `office` / `pdf` / `required_commands`） | ✅ 单元测试全覆盖（`quality.test.mjs`） |
| 版本检查点、`codex_restore` 安全恢复、范围巡检与未声明删除拦截 | ✅ 单元测试全覆盖（`versions.test.mjs`） |
| 独立只读盲审（`codex_blind_review`）与异议争议裁决（`disputed` / `codex_resolve`） | 🟡 单元测试已覆盖，真实线上长链路待补测 |
| 任务依赖放行（`depends_on` / `codex_dispatch`）、候选评分（`codex_compare`）、项目记忆（`codex_memory`）、质量统计（`codex_metrics`） | 🟡 单元测试已覆盖，真实多任务场景待补测 |
| 经理模式权限收敛（仅 `read-only` / `workspace-write`，保留型工作树与恢复目录均不自动覆盖主仓库） | ✅ 已实测 + 单元测试通过 |

---

## 前置要求与平台说明

> **平台说明**：v3.0.0 主要在 **Windows 10/11 + Antigravity Desktop** 环境开发并实测。仓库同时提供 macOS / Linux 安装脚本与跨平台胶囊探测逻辑供参考，但需注意：`server/manager.mjs` 调度子进程与 `server/quality.mjs` 的隔离 CSV / Office 结构检查目前默认按 Windows 虚拟环境布局（`runtime-2.4.1/Scripts/python.exe`）调用 Python，在非 Windows 平台上使用经理模式或 CSV / Office 校验前需先适配该路径。

1. **Google Antigravity**（支持原生插件、Hooks、MCP App 与 Sidecar）。
2. **OpenAI Codex CLI**（或 Windows Store 版 Codex Desktop）并已在本地完成登录：
   ```bash
   codex --version
   codex login status
   ```
   > 若 `codex` 不在系统 `PATH` 中，可设置环境变量 `CODEX_BIN` 指向可执行文件路径；Windows 下桥接层亦会自动探测 Microsoft Store / 扩展目录中的 `codex.exe`。
3. **Node.js 20+**（用于运行 Bridge MCP、Subagent MCP、底部胶囊 Sidecar 及 `node:sqlite`）。
4. **Python 3.10+**（安装脚本会自动在插件数据目录创建隔离虚拟环境并安装 `mcp>=1.9.0`；v3.0 的 CSV / Office 结构检查仅使用 Python 标准库，无额外第三方包依赖）。
5. **Git**（使用 Git Worktree 隔离执行或 `codex_fork_eval` 时需要）。

---

## 快速安装

### Windows（PowerShell，推荐）

```powershell
git clone https://github.com/cargaskeini-lgtm/antigravity-codex-workbench.git
cd antigravity-codex-workbench
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

安装脚本会自动完成以下工作，且**不会覆盖你已有的 `settings.json` 或任务台账**：
1. 将插件运行文件安装到 `%USERPROFILE%\.gemini\config\plugins\local-codex`；
2. 在 `%USERPROFILE%\.gemini\antigravity\plugin_data\local-codex\runtime-2.4.1` 创建独立 Python 虚拟环境并安装 `requirements.txt`（`mcp>=1.9.0`）；
3. 自动将 `hooks.json`、`mcp_config.json` 与 `sidecars\codex_capsule\sidecar.json` 渲染为本机实际的 `node.exe`、虚拟环境 `python.exe` 与插件路径。

完成后，**重启 Antigravity** 并在 **Plugins / Customizations** 页面启用 `local-codex`（**Gemini × Codex · 联合工作台**）即可。

<details>
<summary>macOS / Linux 安装与卸载命令（参考）</summary>

```bash
git clone https://github.com/cargaskeini-lgtm/antigravity-codex-workbench.git
cd antigravity-codex-workbench
bash ./scripts/install.sh
```

卸载：
- **Windows**：`powershell -ExecutionPolicy Bypass -File .\scripts\uninstall.ps1`（追加 `-PurgeData` 同时清空数据与虚拟环境）
- **macOS / Linux**：`bash ./scripts/uninstall.sh`（追加 `--purge-data` 同时清空数据与虚拟环境）

</details>

---

## 快速上手

1. **打开控制面板**：点击输入框底部胶囊，或直接对 Antigravity 说 `打开 Codex 控制面板`。
2. **按对话配置**：在面板中开启当前对话的 ChatGPT 执行开关，选择协作模式（默认 `auto`）、模型、思考档位、沙箱权限与是否开启 Git Worktree 隔离。
3. **自然语言委派并验收**：
   - `交给 Codex 修复 CSV 导出中文乱码，先用样本复现并保留列顺序与空值；请你亲自打开输出核验，发现问题给证据再退回`
   - `用严谨模式交给 Codex 重构配置解析模块，开启独立盲审并逐条核查测试与差异`
   - `在隔离工作区用 codex_fork_eval 并行试做两种方案并用 codex_compare 对比评分，不要改当前主仓库`
   - `检查 Codex 连接状态和订阅额度`

---

## 内置 MCP 工具一览

| MCP Server | 工具（共 30 个） | 用途 |
|---|---|---|
| `local-codex_bridge`（经理模式，13 个） | `codex_assign` / `codex_inspect` / `codex_blind_review` / `codex_resolve` / `codex_decide` / `codex_pause` / `codex_continue` / `codex_dispatch` / `codex_restore` / `codex_tasks` / `codex_memory` / `codex_compare` / `codex_metrics` | v3.0 完整协同工作台：分流派单、客观门禁检视、独立只读盲审、争议裁决、实证验收与同线程返工、暂停续跑、依赖放行、版本恢复、项目记忆、候选对比与质量统计 |
| `local-codex_bridge`（兼容入口，8 个） | `codex_health` / `codex_backend_dev` / `codex_test` / `codex_review` / `codex_resume` / `codex_job_status` / `codex_job_result` / `codex_job_cancel` | 兼容旧版直接健康检查、后端开发、测试、审查与后台作业管理 |
| `local-codex_codex-panel`（3 个） | `show_codex_panel` / `codex_control_pane` / `get_codex_settings` | 双栏可视化控制面板（含当前对话协同任务台账视图）、内嵌控制组件与配置读取 |
| `local-codex_codex-subagent`（6 个） | `codex_check` / `codex_delegate` / `codex_resume` / `codex_review` / `codex_fork_eval` / `codex_cleanup_worktree` | 原生子代理调用、只读审查与一次性临时工作树试做 |

---

## 安全边界与隐私说明

- **100% 本地运行**：所有配置、运行遥测、版本检查点与验收台账均仅保存在本机 `~/.gemini/antigravity/plugin_data/local-codex/`，无任何第三方遥测上报；面板清空运行记录不会删除经理台账。
- **零凭据代理**：直接调用本机官方 `codex` CLI 及用户现有登录态，不读取、复制或透传 OpenAI / Google OAuth Token。
- **权限收敛与敏感拦截**：经理模式限制为 `read-only` 或 `workspace-write`；`server/trial.mjs`、`server/quality.mjs`、`server/versions.mjs` 与 `server/policy.mjs` 会拒绝符号链接/硬链接与越界路径，自动跳过 `.env`、私钥、凭证文件并拦截疑似内联密钥片段写入快照或项目记忆。
- **版本恢复与巡检限制**：`codex_restore` 每版最多保存 100 个文件（单文件上限 16 MiB，总计 64 MiB）并恢复至项目旁新目录，不自动覆盖原文件；目录巡检上限为 10,000 项 / 2 MiB / 64 层，跳过 `.git` 与常见依赖缓存目录，超限或不可读时会阻止自动通过。
- **按对话隔离说明**：按对话 ID 隔离用于防止不同对话误派单，并非针对同机其他本地进程的安全沙箱边界。

---

## 目录结构与本地测试

```text
antigravity-codex-workbench/
├── plugin.json                                     # Antigravity 插件元信息（v3.0.0）
├── hooks.json                                      # PreInvocation 状态注入钩子模板
├── mcp_config.json                                 # 三个 MCP Server 启动模板
├── requirements.txt                                # Python 依赖（mcp>=1.9.0）
├── rules/AGENTS.md                                 # Gemini 经理模式 v3 与原生子代理路由规则
├── hooks/inject_codex_state.py                     # 按对话隔离的开关与协作模式注入/撤销钩子
├── server/                                         # Bridge Manager v3、MCP App 面板与单测
│   ├── manager.mjs                                 # 任务状态机、盲审、争议、依赖与 SQLite 台账
│   ├── policy.mjs                                  # 13 个经理工具契约、8 模式分流、记忆/对比/统计
│   ├── quality.mjs                                 # 交付物契约、CSV/Office/PDF 与命令客观检查
│   ├── versions.mjs                                # 版本检查点、codex_restore 与范围越界巡检
│   ├── trial.mjs                                   # 保留型 Worktree 创建与敏感信息过滤快照
│   ├── codex-mcp-server.mjs                        # Bridge MCP 入口（21 个工具）
│   ├── codex_mcp_app.py                            # 双栏面板与只读协同台账 MCP App Server
│   ├── ui/panel.html                               # 单文件控制面板界面
│   ├── manager.test.mjs                            # 经理状态机与门禁单元测试
│   ├── quality.test.mjs                            # 客观文件与结构校验单元测试
│   ├── versions.test.mjs                           # 检查点、恢复与越界巡检单元测试
│   └── trial.test.mjs                              # Worktree 与快照安全单元测试
├── sidecars/codex_capsule/                         # 输入框底部快捷胶囊 Sidecar
├── mcp/                                            # Codex Subagent MCP 启动器与打包产物
├── agents/                                         # codex-worker / codex_backend_dev / codex_tester
├── skills/                                         # gemini-manager / codex-worker / delegate-to-codex 等技能
│   └── codex-worker/resources/
│       ├── worker_output_schema.json               # 通用执行回执 Schema
│       └── managed_output_schema.json              # 经理模式结构化回执与异议 Schema
├── scripts/                                        # Windows & macOS/Linux 安装与卸载脚本
└── upstream/                                       # 上游项目原始许可证、变更日志与参考文档
```

运行内置单元测试（无需消耗 Codex 额度）：

```bash
node --test server/manager.test.mjs server/trial.test.mjs server/quality.test.mjs server/versions.test.mjs
```

---

## 免责声明

- 本项目为独立开源社区整合项目，与 **Google / Antigravity** 及 **OpenAI / ChatGPT** 无任何官方关联、背书或赞助关系。
- 插件仅在用户主动触发下调用本机已登录的官方 Codex CLI，不绕过任何认证、权限或平台条款；请勿将其用于无人值守批量刷任务或违反订阅条款的自动化流水线。

---

## 上游致谢与开源协议

本项目基于以下 MIT 协议开源项目整合与扩展，所有原始版权与许可文件均完整保留于 [`upstream/`](./upstream/) 及 [`THIRD-PARTY-NOTICES.md`](./THIRD-PARTY-NOTICES.md)：

- **[LARIX-Studio/antigravity-codex-orchestrator](https://github.com/LARIX-Studio/antigravity-codex-orchestrator/tree/7576177c872ae28bc1a297132a2abf2af571050d)**（Copyright (c) 2026 LARIX, MIT License）
- **[IlleJiViN/antigravity-codex-subagent](https://github.com/IlleJiViN/antigravity-codex-subagent/tree/06d6e4f2faab2ca5c2cb4b05cfcb8f17da89c183)**（Copyright (c) 2026 IlleJiViN, MIT License）
- **[LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider](https://github.com/LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider)**（Copyright (c) 2026 月上寒, MIT License）

本仓库整体采用 **[MIT License](./LICENSE)** 开源。
