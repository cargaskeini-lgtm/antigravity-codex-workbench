<p align="center">
  <img src="./assets/logo.svg" width="96" height="96" alt="Antigravity Codex Orchestrator Logo" />
</p>

<h1 align="center">Antigravity Codex Orchestrator（ChatGPT 力工）</h1>

<p align="center">
  <strong>让 Antigravity (Gemini 4) 指挥本机 ChatGPT (Codex CLI) 干活的多 Agent 调度插件</strong>
</p>

<p align="center">
  <b>简体中文</b> · <a href="./README_EN.md">English</a>
</p>

<p align="center">
  <a href="https://github.com/LARIX-Studio/antigravity-codex-orchestrator/releases"><img src="https://img.shields.io/github/v/release/LARIX-Studio/antigravity-codex-orchestrator?color=2563eb&label=release" alt="Release" /></a>
  <a href="https://github.com/LARIX-Studio/antigravity-codex-orchestrator/stargazers"><img src="https://img.shields.io/github/stars/LARIX-Studio/antigravity-codex-orchestrator?color=f59e0b" alt="Stars" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-10b981.svg" alt="License" /></a>
  <img src="https://img.shields.io/badge/Antigravity-Plugin%20%2B%20MCP%20App%20%2B%20Sidecar-7c3aed.svg" alt="Antigravity Plugin" />
  <img src="https://img.shields.io/badge/Python-3.10%2B-3776ab.svg" alt="Python 3.10+" />
  <img src="https://img.shields.io/badge/Node.js-18%2B-339933.svg" alt="Node.js 18+" />
  <img src="https://img.shields.io/badge/OpenAI-Codex%20CLI-0f172a.svg" alt="Codex CLI" />
</p>

<p align="center">
  <em>Gemini 主脑负责架构调研、拍板拆单与审查验收；本机 Codex CLI 力工负责高频落盘实现与跑测交卷。<br/>内置底部快捷胶囊、按对话独立隔离的 MCP App 双栏面板、动态订阅额度感知与 7 档星尘思考滑块。</em>
</p>

---

## 界面预览

### 1. 宽屏双栏控制中心（暗色主题）
左栏实时监控 **ChatGPT 订阅额度、tok/s 生成速度、Prompt 缓存命中率、上下文占比与 7 档星尘思考滑块**；右栏实时追踪 **Codex 执行时间线、修改文件列表、Session ID 断点续跑与一键安全停止**。

<p align="center">
  <img src="./docs/screenshots/panel-dual-dark.png" alt="宽屏双栏控制中心暗色预览" width="100%" />
</p>

### 2. 底部快捷胶囊与侧边栏自适应视图

<table>
  <tr>
    <th width="62%">输入框底部胶囊 &amp; 毛玻璃悬浮卡片</th>
    <th width="38%">右侧辅助栏（浅色自适应主题）</th>
  </tr>
  <tr>
    <td align="center" valign="top">
      <img src="./docs/screenshots/capsule-popover.png" alt="底部快捷胶囊与悬浮卡片" width="100%" />
    </td>
    <td align="center" valign="top">
      <img src="./docs/screenshots/panel-sidebar-light.png" alt="浅色侧边栏模式" width="100%" />
    </td>
  </tr>
</table>

---

## 为什么做这个插件？

日常重度编码时，同时拥有 **Antigravity (Gemini 4)** 和 **ChatGPT 订阅（Plus / Pro 100 / Pro 200 / Team）** 的开发者常遇到两个痛点：
- 两个工具各自为战，需要在终端里反复复制粘贴上下文与 Diff；
- 手动把模糊需求扔给 Codex CLI 时，模型容易出现反复追问、只给建议不动手或超时丢现场的问题。

**Antigravity Codex Orchestrator** 将两者整合成一条标准化的 **主控 + 力工（Orchestrator + Worker）** 流水线：

| 角色 | 职责定位 | 解决什么问题 |
| :--- | :--- | :--- |
| **主控 · Gemini 4** | 读清源码、拍板技术方案、编译反防御原子工单、审查 `git diff` 与测试结果 | 把用户大白话翻译成零歧义契约，彻底消除力工来回追问与跑偏 |
| **力工 · Codex CLI** | 在受控沙箱或独立 Git Worktree 内直接落盘改代码、跑验证命令、按 JSON Schema 交卷 | 充分利用你本机的 ChatGPT 订阅额度承担繁重编码、批量重构与补单测 |

---

## 核心特性

- **底部快捷胶囊 Sidecar**：通过独立 Node.js Sidecar 自动在 Antigravity 聊天输入框底部栏挂载轻量 Shadow DOM 胶囊，实时显示当前对话开关、运行耗时与紧凑剩余额度，点击即展开毛玻璃快捷控制台。
- **按对话 ID 严格隔离（Settings v2）**：每个对话拥有独立的开启状态、模型、思考档位、服务速度、沙箱权限、Worktree 选项、任务记录与遥测数据；关闭开关时 `PreInvocation` 钩子自动注入显式撤销消息，杜绝历史上下文串台。
- **7 档星尘能量思考滑块**：完整支持 `low` / `medium` / `high` / `xhigh` / `max` / `ultra` / `persistent` 及未来扩展档位；右键滑块区可自定义动效速度、刻度点样式与「星尘 / 点阵」主题。
- **动态订阅套餐与额度感知**：自动解析本机 Codex 会话日志，适配 Plus 双窗口（5h + 本周）、Pro 100 / Pro 200、Team / Enterprise 或无限额度；额度逼近上限时自动触发预警并在限流时无缝交还 Gemini 接管。
- **Codex Service Tier 原生透传**：支持 `标准 (default)`、`极速 (fast)`、`省额 (flex)` 三档服务速度队列调节。
- **反防御工单与断点续跑**：内置执行信封模板、JSON Schema 结构化交卷、按思考档位自适应的硬超时与空闲卡死看门狗（最高支持 `persistent` 60 分钟深度任务）；超时或手动中止后完整保留 `session_id`、改动文件清单与 `git_snapshot`，支持直接 `resume` 续跑或精准打回返工。
- **多任务并发隔离**：一键开启 **Git Worktree 隔离执行**，让多个原子工单在独立分支目录并行推进互不冲突。
- **静默按需触发**：未开启当前对话的力工开关时完全静默，不向主模型注入任何噪音，不浪费额外上下文 Token。

---

## 系统架构与工作流

```mermaid
flowchart LR
    U["用户自然语言需求"] --> AGY["Antigravity (Gemini 4 主控)"]
    CAP["底部胶囊 Sidecar\n(sidecars/codex_capsule)"] <--> STATE[("按对话隔离状态\nsettings.json / runs/")]
    PANEL["MCP App 双栏面板\n(server/codex_mcp_app.py)"] <--> STATE
    STATE --> HOOK["PreInvocation Hook\n(hooks/inject_codex_state.py)"]
    HOOK -->|"仅开启对话注入最新参数\n关闭对话显式撤销激活态"| AGY
    AGY -->|"编译反防御原子工单"| DISPATCH["codex_worker.py\n运行期开关门禁 + 看门狗"]
    DISPATCH -->|"codex exec --json"| CLI["本机 OpenAI Codex CLI\n(ChatGPT 订阅)"]
    CLI -->|"流式事件 + Rollout 遥测"| STATE
    CLI -->|"JSON Schema 结构化交卷\n+ git_snapshot"| AGY
    AGY -->|"审查 Diff 与单测验收"| DONE["交付最终结果"]
```

---

## 前置要求

使用前请确保本机已准备好以下环境：

1. **Antigravity Desktop 或 Antigravity IDE**（已支持原生插件、Hooks、MCP App 与 Sidecar）。
2. **OpenAI Codex CLI** 并已完成本机 ChatGPT 账号登录：
   ```bash
   codex login
   codex login status
   ```
   > Windows 用户若安装了 Microsoft Store 版 Codex 应用或 VS Code ChatGPT 扩展，调度器会自动探测最新版 `codex.exe`，无需手动配置 PATH（也可通过环境变量 `CODEX_BIN` 显式指定）。
3. **Python 3.10+** 及 `mcp` 运行库（安装脚本会自动尝试安装 `mcp>=1.9.0`）。
4. **Node.js 18+**（用于运行输入框底部胶囊 Sidecar）。

---

## 快速安装

### 方式一：一行命令在线安装（推荐）

**Windows (PowerShell)：**
```powershell
irm https://raw.githubusercontent.com/LARIX-Studio/antigravity-codex-orchestrator/main/scripts/install.ps1 | iex
```

如需镜像加速（例如中国大陆网络环境）：
```powershell
$env:CODEX_ORCH_MIRROR = "https://gh-proxy.com/"
irm https://gh-proxy.com/https://raw.githubusercontent.com/LARIX-Studio/antigravity-codex-orchestrator/main/scripts/install.ps1 | iex
```

**macOS / Linux：**
```bash
curl -fsSL https://raw.githubusercontent.com/LARIX-Studio/antigravity-codex-orchestrator/main/scripts/install.sh | bash
```

### 方式二：克隆仓库本地安装

```bash
git clone https://github.com/LARIX-Studio/antigravity-codex-orchestrator.git
cd antigravity-codex-orchestrator
```

- **Windows**：`powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1`
- **macOS / Linux**：`bash ./scripts/install.sh`

### 方式三：手动部署

将仓库中的插件核心目录与配置文件复制到 Antigravity 插件目录：
- Windows：`%USERPROFILE%\.gemini\config\plugins\codex-orchestrator`
- macOS / Linux：`~/.gemini/config/plugins/codex-orchestrator`

然后安装 Python MCP 依赖：
```bash
pip install -r requirements.txt
```

安装完成后，**重启或重载 Antigravity**，在 Plugins Manager 中确认启用 **「Codex 力工调度」** 即可。

---

## 快速上手

1. **打开控制界面（二选一）**：
   - 直接点击聊天输入框底部自动挂载的 **ChatGPT 力工胶囊**，弹出毛玻璃快捷卡片；
   - 或在 Antigravity 右侧辅助栏打开 **「ChatGPT 力工」**，亦或在对话中直接发送：`打开 ChatGPT 力工控制面板`。
2. **按需配置当前对话**：
   - 打开右上角总开关（仅对当前对话生效，新开对话默认关闭，绝不误触发）；
   - 选择模型（自动从 `~/.codex/models_cache.json` 同步你当前订阅可用模型）、拖动 7 档星尘思考滑块、选择服务速度档位与沙箱权限；
   - 如需多任务并行改造，顺手打开 **Git Worktree 隔离执行**。
3. **像平时一样提需求**：
   - 直接用大白话说清楚想做的事（如“帮我重构认证模块并补齐边界单测”）；
   - Gemini 4 会先读清代码、拍板架构与接口契约，自动将原子工单派发给 Codex 执行，并在进度面板实时推送命令、改文件记录与 Token 速度；
   - 完成后 Gemini 4 会亲自检查 `git diff` 和测试结果，不满意则自动用 `resume <session_id>` 精准打回返工，达到上限自动接管兜底。
4. **随时切回独立模式**：
   - 在底部胶囊或控制面板关闭开关即可立即撤销当前对话的力工状态，下一轮自动切回 Gemini 4 独立完成。

<details>
<summary>进阶：直接通过命令行调用 <code>codex_worker.py</code></summary>

```powershell
# 检查本机 Codex CLI 路径、版本与登录状态
python ~/.gemini/config/plugins/codex-orchestrator/skills/codex-worker/scripts/codex_worker.py status

# 派发一个原子工单（支持 --worktree 与 --service-tier）
python ~/.gemini/config/plugins/codex-orchestrator/skills/codex-worker/scripts/codex_worker.py run `
  --cwd "/path/to/your/project" `
  --title "补齐认证中间件单测" `
  --model "gpt-6.3-astra" `
  --effort "high" `
  --sandbox "workspace-write" `
  --service-tier "fast" `
  --task-file "./task.md" `
  --force

# 对已有会话断点续跑或打回返工
python ~/.gemini/config/plugins/codex-orchestrator/skills/codex-worker/scripts/codex_worker.py resume <session_id> `
  --cwd "/path/to/your/project" `
  --title "修复测试断言" `
  --task "请修复 test_auth_middleware.py 第 48 行超时断言并重跑 pytest。" `
  --force
```

</details>

---

## 卸载方式

- **Windows**：`powershell -ExecutionPolicy Bypass -File .\scripts\uninstall.ps1`（追加 `-PurgeData` 同时清空历史配置与运行记录）
- **macOS / Linux**：`bash ./scripts/uninstall.sh`（追加 `--purge-data` 同时清空历史数据）

---

## 项目目录结构

```text
antigravity-codex-orchestrator/
├── plugin.json                        # Antigravity 插件元信息
├── hooks.json                         # PreInvocation 钩子声明
├── mcp_config.json                    # MCP App Server 启动配置
├── requirements.txt                   # Python 依赖清单
├── assets/
│   └── logo.svg                       # 插件图标
├── rules/
│   └── AGENTS.md                      # 静默按需触发规则
├── hooks/
│   └── inject_codex_state.py          # 按对话隔离的状态注入与关闭撤销钩子
├── server/
│   ├── codex_mcp_app.py               # MCP App Server（面板状态、遥测、额度、任务控制）
│   └── ui/panel.html                  # 编译后的单文件内联控制面板
├── sidecars/
│   └── codex_capsule/                 # 输入框底部胶囊 Sidecar（Node.js + Shadow DOM）
│       ├── sidecar.json
│       ├── server.mjs
│       └── effort_upstream.mjs
├── skills/
│   └── codex-worker/                  # 主控拆单、派发、验收与返工标准 Skill
│       ├── SKILL.md
│       ├── resources/worker_output_schema.json
│       └── scripts/codex_worker.py    # 流式调度器、看门狗、Worktree 与断点续跑
├── ui-src/                            # 控制面板前端源码（esbuild 打包至 server/ui/panel.html）
├── scripts/                           # Windows / macOS / Linux 一键安装与卸载脚本
└── docs/screenshots/                  # 真实界面预览截图
```

---

## 二次开发与构建

修改 `ui-src/` 下的面板界面（`index.html`、`styles.css`、`app.js`）后，执行以下命令重新生成单文件产物 `server/ui/panel.html`：

```bash
cd ui-src
npm install
npm run build
```

修改 `sidecars/codex_capsule/server.mjs` 后，Sidecar 内置文件热重载监听，保存后会自动优雅重启并重新挂载胶囊。

更多代码检查与提交流程请查看 [CONTRIBUTING.md](./CONTRIBUTING.md)。

---

## 常见问题 (FAQ)

<details>
<summary><strong>Q1: 面板显示「未检测到 Codex CLI」或登录异常？</strong></summary>

1. 确认已安装 OpenAI Codex CLI 并在终端执行过 `codex login` 登录 ChatGPT 账号；
2. 在终端运行 `codex --version` 和 `codex login status` 验证输出正常；
3. 如果 Codex 安装在自定义路径，可设置系统环境变量 `CODEX_BIN` 指向 `codex` / `codex.exe` 可执行文件后重启 Antigravity。

</details>

<details>
<summary><strong>Q2: 为什么没有看到输入框底部的快捷胶囊，但右侧面板可用？</strong></summary>

底部胶囊依赖独立 Node.js Sidecar 通过本地 `DevToolsActivePort` 连接 Antigravity 前端页面：
1. 请确认本机已安装 Node.js 18+ 且 `node` 在系统 PATH 中；
2. 若当前 Antigravity 实例未暴露 `DevToolsActivePort`，你仍可无障碍使用右侧辅助栏 **「ChatGPT 力工」** 或在对话中输入 `打开 ChatGPT 力工控制面板`，所有核心功能完全一致。

</details>

<details>
<summary><strong>Q3: 订阅额度用尽了怎么办？插件会一直死循环重试吗？</strong></summary>

不会。钩子层会在派单前读取本机 Codex rollout 中的剩余额度发出预警；调度器在捕获 `rate_limited` / `usage limit` 时会立即标记状态、保留已改动文件与 `git_snapshot`，并指示 Gemini 4 停止重试并亲自接管完成收尾工作。

</details>

<details>
<summary><strong>Q4: 插件会上传我的代码或隐私数据到任何第三方服务器吗？</strong></summary>

不会。插件 100% 在本机运行：所有设置与任务记录仅保存在你本机的 `~/.gemini/antigravity/plugin_data/codex-orchestrator/` 目录中，仅通过官方 Antigravity 与本机官方 Codex CLI 通信，无任何第三方统计或遥测上报。

</details>

---

## 免责声明

- 本项目为个人维护的开源第三方插件，与 **Google / Antigravity** 及 **OpenAI / ChatGPT** 无任何官方关联、背书或从属关系。
- 插件仅调用你本机已安装并授权登录的官方 Codex CLI，不绕过任何身份验证、订阅限制或安全边界；使用 `danger-full-access` 沙箱权限前请充分评估本地命令风险。
- 7 档星尘思考滑块包含动态光效与粒子动画，对闪光敏感的使用者可通过右键滑块面板将动效切换为「简洁」或更换为点阵风格。

---

## 致谢与开源协议

- 星尘思考滑块交互与物理动效引擎 (`effort_upstream.mjs`) 改编自开源项目 **[LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider](https://github.com/LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider)**（Copyright (c) 2026 月上寒，MIT License）。详细第三方许可声明请参阅 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)。
- 本项目基于 **[MIT License](./LICENSE)** 开源，欢迎 Star、Fork 与 PR！
