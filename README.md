<p align="center">
  <img src="./assets/logo.svg" width="88" height="88" alt="Antigravity × Codex Workbench Logo" />
</p>

<h1 align="center">Antigravity × Codex Workbench</h1>

<p align="center">
  <strong>Gemini × Codex 联合工作台：将 Antigravity（Gemini）与本机 OpenAI Codex CLI 整合为“主控拆单 + 独立验收 + 可视化面板 + 隔离试做”的一体化插件</strong>
</p>

<p align="center">
  <b>简体中文</b> · <a href="./README_EN.md">English</a>
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981.svg" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Version-2.1.0-2563eb.svg" alt="Version 2.1.0" />
  <img src="https://img.shields.io/badge/Antigravity-Plugin%20%2B%20MCP%20App%20%2B%20Sidecar-7c3aed.svg" alt="Antigravity Plugin" />
  <img src="https://img.shields.io/badge/Node.js-20%2B-339933.svg" alt="Node.js 20+" />
  <img src="https://img.shields.io/badge/Python-3.10%2B-3776ab.svg" alt="Python 3.10+" />
</p>

---

## 项目简介

**Antigravity × Codex Workbench**（插件名 `local-codex`）是一个运行在本地的 Google Antigravity 插件，深度整合了两个社区开源项目的核心能力，并在此基础上增加了 **Gemini 独立验收经理工作台（Manager Workbench）**：

1. **可视化控制中心与底部胶囊**（整合自 [Antigravity Codex Orchestrator](https://github.com/LARIX-Studio/antigravity-codex-orchestrator)）：
   - 双栏 MCP App 控制面板与输入框底部快捷胶囊（Sidecar）；
   - 按对话 ID 严格隔离的开关、模型切换、7 档思考强度滑块、标准 / 极速 / 省额三档服务速度与实时订阅额度监控；
   - 实时任务进度、Token / 缓存命中率 / 生成速率（tok/s）遥测、手动停止与断点续跑。
2. **原生 Subagent 与临时 Worktree 试做**（整合自 [Antigravity Codex Subagent](https://github.com/IlleJiViN/antigravity-codex-subagent)）：
   - 完整保留 6 个原生 MCP 工具（`codex_check`、`codex_delegate`、`codex_resume`、`codex_review`、`codex_fork_eval`、`codex_cleanup_worktree`）；
   - 支持一次性 detached Git Worktree 候选方案试做、自动提取 diff 与自动清理；
   - 保留 `codex-worker` 子代理定义与离线备用 CLI 执行器。
3. **Gemini 经理验收闭环（整合增强）**：
   - `codex_assign` → `codex_inspect` → `codex_decide` 强制状态机与 SQLite 独立台账持久化；
   - 要求 Gemini 逐项核对真实交付物并按验收标准顺序填写实查证据，不以进程退出码或 Codex 自报结果代替验收；
   - 判定 `REVISE` 时自动在**同一 Codex 会话（`thread_id`）与同一工作树**拉起返工（默认最多 3 轮，超限进入 `escalated` 交由用户决策）；
   - 防止重复派单与并行写范围冲突；保留型隔离工作树不会自动合并覆盖主仓库；同时支持代码及论文、报告、PPT 等非编程交付物的独立验收流程。

---

## 系统架构

```mermaid
flowchart LR
    U["用户自然语言需求"] --> G["Antigravity (Gemini 主控与独立验收)"]
    CAP["底部快捷胶囊 Sidecar\nsidecars/codex_capsule"] <--> STATE[("按对话隔离状态\nsettings.json / runs/")]
    PANEL["双栏 MCP App 面板\nserver/codex_mcp_app.py"] <--> STATE
    STATE --> HOOK["PreInvocation Hook\nhooks/inject_codex_state.py"]
    HOOK -->|"注入当前对话配置\n关闭时显式撤销"| G
    G -->|"codex_assign / inspect / decide"| MGR["Bridge Manager & 台账\nserver/manager.mjs + tasks.sqlite"]
    G -->|"隔离试做 / 只读审查 / 并行子代理"| SUB["Codex Subagent MCP\nmcp/launch.mjs"]
    MGR -->|"codex_worker.py (run / resume)"| CLI["本机 OpenAI Codex CLI\n(用户现有 ChatGPT 登录)"]
    SUB -->|"codex exec / review / fork"| CLI
    CLI -->|"结构化输出 + Worktree 改动"| G
```

---

## 功能与实测状态

> 本项目核心能力已完成整合与本地验证，但并非每一项边缘交互均已做过真实线上触发测试。下表如实区分已实测项与待补充验证项：

### 一、控制面板与调度编排（Orchestrator 整合）

| 功能 | 当前状态 |
|---|---|
| 双栏可视化控制面板（MCP App） | ✅ 已实测 |
| 输入框底部快捷胶囊（Sidecar） | ✅ 已实测 |
| 七档思考强度滑块与模型切换 | ✅ 已显示并支持配置继承 |
| 订阅额度实时监控 | ✅ 已实测 |
| 标准 / 极速 / 省额三种速度档位 | ✅ 已保留 |
| 按对话 ID 独立配置与关闭撤销 | ✅ 已实测 |
| 实时任务进度、Token / 缓存命中率 / tok/s 统计 | ✅ 已实测 |
| 手动停止及 `codex_continue` 断点续跑 | ✅ 已保留（单测已覆盖） |
| 保留型 Git Worktree 隔离执行 | ✅ 已实测（主仓库零污染） |
| 额度耗尽后自动触发 Gemini 接管 | 🟡 逻辑已集成，尚未真实耗尽额度触发 |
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

### 三、Gemini 经理验收工作台（整合新增）

| 功能 | 当前状态 |
|---|---|
| Gemini 派单 → 独立核查 → `REVISE` 同线程自动返工 → 复验 `APPROVE` 完整闭环 | ✅ 已真实端到端跑通 |
| 逐项证据校验与交付物防篡改快照（SQLite 台账持久化） | ✅ 已实测 + 单元测试通过 |
| 防止重复派单、重叠写范围冲突拦截 | ✅ 单元测试通过 |
| 默认最多 3 轮返工，超限转 `escalated` 交由用户决策 | ✅ 单元测试通过（真实 3 轮超限待补测） |
| 经理模式权限收敛（仅 `read-only` / `workspace-write`，保留型工作树不自动合并） | ✅ 已实测 |

---

## 前置要求

> 当前主要在 **Windows 10/11 + Antigravity Desktop** 环境完成实测；仓库同时提供 macOS / Linux 安装脚本供参考。

1. **Google Antigravity**（支持原生插件、Hooks、MCP App 与 Sidecar）。
2. **OpenAI Codex CLI**（或 Windows Store 版 Codex Desktop）并已在本地完成登录：
   ```bash
   codex --version
   codex login status
   ```
   > 若 `codex` 不在系统 `PATH` 中，可设置环境变量 `CODEX_BIN` 指向可执行文件路径；Windows 下桥接层亦会自动探测 Microsoft Store / 扩展目录中的 `codex.exe`。
3. **Node.js 20+**（用于运行 Bridge MCP、Subagent MCP、底部胶囊 Sidecar 及 `node:sqlite`）。
4. **Python 3.10+**（安装脚本会自动在插件数据目录创建隔离虚拟环境并安装 `mcp>=1.9.0`）。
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
<summary>macOS / Linux 安装与卸载命令</summary>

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
2. **按对话配置**：在面板中开启当前对话的 ChatGPT 执行开关，选择模型、思考档位、沙箱权限与是否开启 Git Worktree 隔离。
3. **自然语言委派并验收**：
   - `交给 Codex 实现导出接口并补齐单测，你负责独立验收和返工`
   - `在隔离工作区用 codex_fork_eval 试做两种重构方案并给出对比评估，不要改当前主仓库`
   - `用 codex_review 对当前未提交改动做一次只读代码审查`
   - `检查 Codex 连接状态和订阅额度`

---

## 内置 MCP 工具一览

| MCP Server | 工具 | 用途 |
|---|---|---|
| `local-codex_bridge`（经理模式） | `codex_assign` / `codex_inspect` / `codex_decide` / `codex_continue` / `codex_tasks` | 有状态派单、实查验收、自动同线程 `REVISE` 返工、断点续跑与任务检索 |
| `local-codex_bridge`（兼容入口） | `codex_health` / `codex_backend_dev` / `codex_test` / `codex_review` / `codex_resume` / `codex_job_*` | 兼容旧版直接后端开发、测试、审查与后台作业管理 |
| `local-codex_codex-panel` | `show_codex_panel` / `codex_control_pane` / `get_codex_settings` | 双栏可视化控制面板、内嵌控制组件与配置读取 |
| `local-codex_codex-subagent` | `codex_check` / `codex_delegate` / `codex_resume` / `codex_review` / `codex_fork_eval` / `codex_cleanup_worktree` | 原生子代理调用、只读审查与一次性临时工作树试做 |

---

## 安全边界与隐私说明

- **100% 本地运行**：所有配置、运行遥测与验收台账均仅保存在本机 `~/.gemini/antigravity/plugin_data/local-codex/`，无任何第三方遥测上报。
- **零凭据代理**：直接调用本机官方 `codex` CLI 及用户现有登录态，不读取、复制或透传 OpenAI / Google OAuth Token。
- **权限收敛与敏感拦截**：经理模式限制为 `read-only` 或 `workspace-write`；`server/trial.mjs` 在采集产物快照与 Git Diff 时自动跳过 `.env`、私钥、凭证文件并拦截疑似内联密钥片段。
- **按对话隔离说明**：按对话 ID 隔离用于防止不同对话误派单，并非针对同机其他本地进程的安全沙箱边界。

---

## 目录结构与本地测试

```text
antigravity-codex-workbench/
├── plugin.json                        # Antigravity 插件元信息
├── hooks.json                         # PreInvocation 状态注入钩子模板
├── mcp_config.json                    # 三个 MCP Server 启动模板
├── requirements.txt                   # Python 依赖（mcp>=1.9.0）
├── rules/AGENTS.md                    # Gemini 经理模式与原生子代理路由规则
├── hooks/inject_codex_state.py        # 按对话隔离的开关注入与撤销钩子
├── server/                            # Bridge Manager、MCP App 面板服务端与单测
│   ├── manager.mjs                    # 状态机、防冲突、返工计数与 SQLite 台账
│   ├── trial.mjs                      # 保留型 Worktree 创建与敏感信息过滤快照
│   ├── codex-mcp-server.mjs           # Bridge MCP 入口
│   ├── codex_mcp_app.py               # 双栏面板 MCP App Server
│   ├── ui/panel.html                  # 单文件控制面板界面
│   ├── manager.test.mjs               # 经理状态机单元测试
│   └── trial.test.mjs                 # Worktree 与快照安全单元测试
├── sidecars/codex_capsule/            # 输入框底部快捷胶囊 Sidecar
├── mcp/                               # Codex Subagent MCP 启动器与打包产物
├── agents/                            # codex-worker / codex_backend_dev / codex_tester
├── skills/                            # gemini-manager / codex-worker / delegate-to-codex 等技能
├── scripts/                           # Windows & macOS/Linux 安装与卸载脚本
└── upstream/                          # 上游项目原始许可证、变更日志与参考文档
```

运行内置单元测试（无需消耗 Codex 额度）：

```bash
node --test server/manager.test.mjs server/trial.test.mjs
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
