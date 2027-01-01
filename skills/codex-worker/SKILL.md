---
name: codex-worker
description: >-
  Orchestrate local OpenAI Codex CLI (ChatGPT Plus subscription, e.g. gpt-6.2-sol) as a
  worker agent while Gemini in Antigravity acts as lead architect, prompt compiler, and reviewer.
  Default to gemini-manager and its integrated worker. Use the standalone runner only if explicitly requested or if the bridge is unavailable and the user asks to delegate coding/refactoring/writing/bulk execution to
  ChatGPT or Codex ("让 ChatGPT 干活", "派给 Codex", "力工模型", "多 Agent 协作"), or when
  translating casual plain-language requirements into zero-ambiguity execution specs for Codex.
---

# Codex Worker Orchestration (Gemini 主脑 + ChatGPT 力工)

本 Skill 定义了 **主控（Antigravity / Gemini 4）指挥执行者（本机 Codex CLI / ChatGPT Plus）** 的标准多 Agent 工作流。
核心目标：**用户只说大白话 → 主控消化上下文并拍板 → 编译为零歧义、反防御性的原子工单 → 派发给 Codex 执行 → 主控验收 Diff 与测试结果**。

脚本入口：[codex_worker.py](./scripts/codex_worker.py)
交卷 Schema：[worker_output_schema.json](./resources/worker_output_schema.json)

---

## 一、角色边界与原子拆分铁律

- **主控（Gemini 4）负责**：
  1. 先读清项目源码，拍板所有架构方案、文件路径、接口契约与边界条件（绝不把模糊需求原样转发给 Codex）。
  2. **原子化拆单（防超时第一铁律）**：单个工单严格聚焦 **1 个独立子模块或 ≤ 5 个相关文件**；大型改造拆成多个原子工单串行或用 `--worktree` 并行派发，避免把 5 个维度塞进一个巨无霸工单导致耗时过长。
  3. 派单后不轮询、等后台任务完成通知；收到交卷后亲自审查 `git diff` 与测试结果。
- **力工（Codex / ChatGPT）负责**：
  1. 直接落盘改动指定文件、跑指定验证命令，按 JSON Schema 返回精炼交卷。

---

## 二、反防御性工单模板（推荐写入临时 `.md` 用 `--task-file` 传入）

```markdown
## Goal
用 1-2 句祈使句说清最终要达成的精确状态（不要用“能否帮我看看”“建议优化”等试探语气）。

## Target Files (Only Modify These)
- `path/to/file_a.py`：具体修改的函数/类/行为
- `path/to/file_b.py`：具体新增或调整的内容

## Exact Contract & Constraints
- 确定的数据结构 / 接口签名 / 边界处理
- 禁止事项（不改无关文件、不新增第三方依赖）

## Reference Context
- 仅贴出最小必要上下文，避免噪音

## Verification
- 改完后必须运行的验证命令（如 `npm test` / `pytest`）
```

---

## 三、标准执行流程（零冗余步骤）

> **无需每次先跑 `status` 或 `get_codex_settings`**：开启力工模式时，`PreInvocation` 钩子已自动注入全部最新参数（`model` / `effort` / `sandbox` / `worktree`），直接进入调研与派单；仅在执行报环境/登录错误时再运行 `codex_worker.py status` 排查。

### Step 1：主控调研并写原子工单
先读清相关代码，将编译好的工单写入会话 scratch 目录下的 `.md` 文件。

### Step 2：派单给 Codex 执行
透传上下文中给出的 `--model` / `--effort` / `--sandbox`（若设置了极速/省额服务档位则加 `--service-tier fast|flex`，若开启 Worktree 则加 `--worktree`），并传入清晰的 `--title` 以便用户在实时进度面板一眼看懂当前任务：

```powershell
python "<调度脚本路径>" run `
  --cwd "<项目绝对路径>" `
  --title "<20字以内中文任务标题>" `
  --model "<面板选定模型>" `
  --effort "<面板选定档位>" `
  --sandbox "<面板选定沙箱>" `
  --task-file "<工单文件绝对路径>"
```

> 提示：`<调度脚本路径>` 由 `PreInvocation` 钩子自动注入（默认位于 `~/.gemini/config/plugins/local-codex/skills/codex-worker/scripts/codex_worker.py`）。

- **智能超时机制**：脚本已按全量思考档位自动匹配总时长上限（`low` 8 分钟、`medium` 12 分钟、`high` 20 分钟、`xhigh` 30 分钟、`max` 35 分钟、`ultra` 40 分钟、`persistent` 60 分钟）+ 分级空闲超时（常规 360s / `max`&`ultra` 480s / `persistent` 600s）；`run_command` 请设合理的 `NotificationTimeoutSeconds`（如 300~600s）丢后台等待，切勿轮询。
- **用户口头点名绕过开关**：仅当本对话开关未开、但用户**本轮明确口头说“让 ChatGPT 干这个”**时，才可追加 `--force`；其余情况严禁使用 `--force`。

### Step 3：验收、断点续跑与兜底止损
收到 `codex_worker.py` 输出的 JSON 后，按返回状态精准分流：

1. **`blocked_by_toggle: true`**：当前对话开关已关闭 → **立即停止调用 Codex**，由 Gemini 4 独立完成任务。
2. **`rate_limited: true`（订阅额度耗尽）**：**严禁重试 Codex** → 立即检查 `git_snapshot`，由 Gemini 4 接管完成剩余收尾。
3. **`status == "timeout"` 且 `resumable: true`（带 `session_id`）**：
   - 先看返回的 `files_touched` 与 `git_snapshot`——若已完成大半，直接用 `resume <session_id>` 催其收尾并跑测试，**不要推倒重来**！
   - 若超时且几乎无有效推进，缩小范围拆细或由 Gemini 4 直接接管。
4. **`status == "completed"` 但验收不达标 / 出现防御性敷衍**：用 `resume <session_id>` 附具体失败日志打回返工：
   ```powershell
   python "<调度脚本路径>" resume <session_id> `
     --cwd "<项目绝对路径>" `
     --title "返工：<简短说明>" `
     --model "<面板选定模型>" `
     --effort "<面板选定档位>" `
     --task "验收未通过：<具体报错或缺失点>。决策已确认，请直接修改 <文件路径> 修复并重新运行 <验证命令>。"
   ```
5. **止损红线**：同一子任务连续 **3 次** 返工仍未通过，立即停止消耗力工，向用户报告未通过项并等待决定。
