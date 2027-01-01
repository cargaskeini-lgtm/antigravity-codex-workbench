<p align="center">
  <img src="./assets/logo.svg" width="88" height="88" alt="Antigravity × Codex Workbench Logo" />
</p>

<h1 align="center">Antigravity × Codex Workbench</h1>

<p align="center">
  <strong>Unified Antigravity (Gemini) × local OpenAI Codex CLI plugin combining a visual control panel, composer capsule, disposable fork-eval subagents, and evidence-gated Gemini review with automatic same-thread rework</strong>
</p>

<p align="center">
  <a href="./README.md">简体中文</a> · <b>English</b>
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981.svg" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Version-2.1.0-2563eb.svg" alt="Version 2.1.0" />
  <img src="https://img.shields.io/badge/Antigravity-Plugin%20%2B%20MCP%20App%20%2B%20Sidecar-7c3aed.svg" alt="Antigravity Plugin" />
  <img src="https://img.shields.io/badge/Node.js-20%2B-339933.svg" alt="Node.js 20+" />
  <img src="https://img.shields.io/badge/Python-3.10%2B-3776ab.svg" alt="Python 3.10+" />
</p>

---

## Overview

**Antigravity × Codex Workbench** (plugin ID: `local-codex`) brings together two community Antigravity–Codex plugins and adds a stateful **Gemini Manager Workbench** on top:

1. **Visual Orchestrator Panel & Composer Capsule** (from [Antigravity Codex Orchestrator](https://github.com/LARIX-Studio/antigravity-codex-orchestrator)):
   - Dual-pane MCP App control panel and lightweight composer footer capsule sidecar;
   - Strictly per-conversation settings (`enabled`, model picker, 7-level reasoning effort slider, `default` / `fast` / `flex` service tiers, sandbox mode, and Git Worktree toggle);
   - Live subscription quota telemetry, token/cache/tok-per-sec metrics, manual stop, and session continuation.
2. **Guarded Codex Subagent & Disposable Trials** (from [Antigravity Codex Subagent](https://github.com/IlleJiViN/antigravity-codex-subagent)):
   - All 6 native MCP tools (`codex_check`, `codex_delegate`, `codex_resume`, `codex_review`, `codex_fork_eval`, `codex_cleanup_worktree`);
   - Disposable detached Git worktree trials with structured output, diff capture, and automatic cleanup;
   - `codex-worker` subagent definition and standalone fallback CLI runner.
3. **Gemini Manager Workbench (Added in This Integration)**:
   - Stateful `codex_assign` → `codex_inspect` → `codex_decide` lifecycle backed by a local SQLite ledger (`tasks.sqlite`);
   - Enforces independent, per-criterion verification evidence from Gemini before `APPROVE` (exit code 0 or worker self-reports are never sufficient);
   - `REVISE` automatically resumes the **same Codex `thread_id`** in the same worktree (up to 3 revision rounds before transitioning to `escalated` for user decision);
   - Prevents duplicate dispatches and overlapping write-scope conflicts, keeps preserved worktrees unmerged by default, and supports non-coding deliverables (papers, reports, slides) alongside code.

---

## Architecture

```mermaid
flowchart LR
    U["User Request"] --> G["Antigravity (Gemini Architect & Reviewer)"]
    CAP["Composer Capsule Sidecar\nsidecars/codex_capsule"] <--> STATE[("Per-Conversation State\nsettings.json / runs/")]
    PANEL["Dual-Pane MCP App\nserver/codex_mcp_app.py"] <--> STATE
    STATE --> HOOK["PreInvocation Hook\nhooks/inject_codex_state.py"]
    HOOK -->|"Inject active config\nor explicit revoke when off"| G
    G -->|"codex_assign / inspect / decide"| MGR["Bridge Manager & Ledger\nserver/manager.mjs + tasks.sqlite"]
    G -->|"Fork-Eval / Review / Subagents"| SUB["Codex Subagent MCP\nmcp/launch.mjs"]
    MGR -->|"codex_worker.py (run / resume)"| CLI["Local OpenAI Codex CLI\n(Existing ChatGPT Login)"]
    SUB -->|"codex exec / review / fork"| CLI
    CLI -->|"Structured Output + Worktree Diff"| G
```

---

## Verification Status & Known Boundaries

- **Verified end-to-end on Windows + Antigravity Desktop**:
  - Dual-pane control panel, composer footer capsule, live quota display, per-conversation config inheritance;
  - Complete Gemini manager loop: `codex_assign` → `codex_inspect` → Gemini independent verification → `codex_decide(REVISE)` automatic same-thread rework → independent re-verification → `codex_decide(APPROVE)` with preserved detached Git Worktree isolation (main repo untouched) and persisted ledger history;
  - Native `codex-subagent` health checks, `codex_resume`, `codex_fork_eval` diff capture & cleanup;
  - Unit tests (`server/manager.test.mjs`, `server/trial.test.mjs`) covering revision caps (`escalated`), overlapping-writer blocking, stale decision guards, sensitive file/diff redaction, and pause/continue recovery.
- **Integrated but not yet live-tested end-to-end**:
  - Real multi-subagent concurrent fan-out under load;
  - Real quota-exhaustion fallback trigger to Gemini;
  - Exhaustive UI checks for every effort-slider animation/theme customization option;
  - Live 3-round revision cap escalation (covered by unit tests, not yet triggered in a live 4-run session).

---

## Prerequisites

> Primary tested platform: **Windows 10/11 with Antigravity Desktop**. POSIX install scripts are included for macOS/Linux.

1. **Google Antigravity** (App, IDE, or CLI with plugin, hook, MCP App, and sidecar support).
2. **OpenAI Codex CLI** authenticated locally (`codex login` & `codex login status`). Optional override: `CODEX_BIN`.
3. **Node.js 20+** (required for `node:sqlite`, Bridge MCP, Subagent MCP, and Capsule Sidecar).
4. **Python 3.10+** (installer provisions an isolated venv with `mcp>=1.9.0`).
5. **Git** (required for preserved worktree isolation and `codex_fork_eval`).

---

## Installation

### Windows (PowerShell — Recommended)

```powershell
git clone https://github.com/cargaskeini-lgtm/antigravity-codex-workbench.git
cd antigravity-codex-workbench
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

The installer copies plugin runtime files to `%USERPROFILE%\.gemini\config\plugins\local-codex`, provisions `%USERPROFILE%\.gemini\antigravity\plugin_data\local-codex\runtime-2.4.1` with `mcp>=1.9.0`, and writes machine-resolved `hooks.json`, `mcp_config.json`, and `sidecars\codex_capsule\sidecar.json` without overwriting existing settings or task records.

Restart Antigravity and enable `local-codex` in **Plugins**.

### macOS / Linux

```bash
git clone https://github.com/cargaskeini-lgtm/antigravity-codex-workbench.git
cd antigravity-codex-workbench
bash ./scripts/install.sh
```

### Uninstall

- **Windows**: `powershell -ExecutionPolicy Bypass -File .\scripts\uninstall.ps1` (add `-PurgeData` to remove data & venv)
- **macOS / Linux**: `bash ./scripts/uninstall.sh` (add `--purge-data` to remove data & venv)

---

## Running Local Tests

No Codex quota is consumed by the unit test suite:

```bash
node --test server/manager.test.mjs server/trial.test.mjs
```

---

## Security & Privacy

- Runs **100% locally**; settings, telemetry, and review ledgers stay in `~/.gemini/antigravity/plugin_data/local-codex/`.
- Invokes your local official `codex` CLI directly; never copies, logs, or proxies OAuth tokens or API keys.
- Manager mode is clamped to `read-only` or `workspace-write`, and `server/trial.mjs` omits sensitive files (`.env`, private keys, credentials) and redacts inline secret patterns from diff snapshots.

---

## Disclaimer

This is an independent community integration project and is **not** affiliated with, endorsed by, or sponsored by Google, Antigravity, or OpenAI.

---

## Credits & License

Built upon and preserving full upstream notices under [`upstream/`](./upstream/) and [`THIRD-PARTY-NOTICES.md`](./THIRD-PARTY-NOTICES.md):

- **[LARIX-Studio/antigravity-codex-orchestrator](https://github.com/LARIX-Studio/antigravity-codex-orchestrator/tree/7576177c872ae28bc1a297132a2abf2af571050d)** — Copyright (c) 2026 LARIX (MIT License)
- **[IlleJiViN/antigravity-codex-subagent](https://github.com/IlleJiViN/antigravity-codex-subagent/tree/06d6e4f2faab2ca5c2cb4b05cfcb8f17da89c183)** — Copyright (c) 2026 IlleJiViN (MIT License)
- **[LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider](https://github.com/LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider)** — Copyright (c) 2026 月上寒 (MIT License)

Licensed under the **[MIT License](./LICENSE)**.
