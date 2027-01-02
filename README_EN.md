<p align="center">
  <img src="./assets/logo.svg" width="88" height="88" alt="Antigravity × Codex Workbench Logo" />
</p>

<h1 align="center">Antigravity × Codex Workbench</h1>

<p align="center">
  <strong>Unified Antigravity (Gemini) × local OpenAI Codex CLI plugin (v3.0) combining a visual control panel, composer capsule, disposable fork-eval subagents, independent blind review, dispute resolution, objective artifact gates, version recovery, and evidence-gated Gemini supervision</strong>
</p>

<p align="center">
  <a href="./README.md">简体中文</a> · <b>English</b>
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981.svg" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Version-3.0.0-2563eb.svg" alt="Version 3.0.0" />
  <img src="https://img.shields.io/badge/Antigravity-Plugin%20%2B%20MCP%20App%20%2B%20Sidecar-7c3aed.svg" alt="Antigravity Plugin" />
  <img src="https://img.shields.io/badge/Node.js-20%2B-339933.svg" alt="Node.js 20+" />
  <img src="https://img.shields.io/badge/Python-3.10%2B-3776ab.svg" alt="Python 3.10+" />
</p>

---

## Overview

**Antigravity × Codex Workbench** (plugin ID: `local-codex`, version **3.0.0**) integrates two community Antigravity–Codex plugins and adds a full **Gemini Manager Workbench v3** on top:

1. **Visual Orchestrator Panel & Composer Capsule** (from [Antigravity Codex Orchestrator](https://github.com/LARIX-Studio/antigravity-codex-orchestrator)):
   - Dual-pane MCP App control panel and lightweight composer footer capsule sidecar, extended in v3.0 with a per-conversation read-only coordination ledger view (up to the 50 most recent manager tasks);
   - Strictly per-conversation settings (`enabled`, **8 collaboration modes**, model picker, 7-level reasoning effort slider, `default` / `fast` / `flex` service tiers, sandbox mode, and Git Worktree toggle);
   - Live subscription quota telemetry, token/cache/tok-per-sec metrics, cooperative pause, and session continuation.
2. **Guarded Codex Subagent & Disposable Trials** (from [Antigravity Codex Subagent](https://github.com/IlleJiViN/antigravity-codex-subagent)):
   - All 6 native MCP tools (`codex_check`, `codex_delegate`, `codex_resume`, `codex_review`, `codex_fork_eval`, `codex_cleanup_worktree`);
   - Disposable detached Git worktree trials with structured output, diff capture, and automatic cleanup;
   - `codex-worker` subagent definition and standalone fallback CLI runner.
3. **Gemini Manager Workbench v3.0 (Major Upgrade)**:
   - **8 Collaboration Modes**: `auto`, `quick`, `economy`, `standard`, `parallel`, `rigorous`, `research`, and `expert` controlling role defaults, revision caps, and mandatory blind review;
   - **Worker Challenges & Dispute Resolution (`disputed` / `codex_resolve`)**: Codex can challenge flawed instructions with counterexamples; Gemini independently reproduces evidence and resolves via `KEEP`, `CHANGE`, or `ESCALATE`;
   - **Independent Read-Only Blind Review (`codex_blind_review`)**: Mandatory for `rigorous`, `research`, and `expert` modes—spawns a fresh read-only Codex session with only deliverables and criteria (no prior verdict/reasoning, up to 2 runs per round);
   - **Objective Checks & Anti-Tamper Review Gates**: Independently checks deliverables (`contains`, `equals`, `json`, `sha256`, `size`, `csv`, `office` for DOCX/XLSX/PPTX, `pdf`), exact `required_commands` exit codes, scope violations, and undeclared deletions; file mutations invalidate stale `review_id` tokens, and `APPROVE` requires current `review_id` plus `PASS | method | observation` per criterion;
   - **Same-Thread Rework & Diagnosis**: `REVISE` automatically resumes the original Codex `thread_id` (up to 3 rounds, requiring `diagnosis` and non-duplicate feedback from the second retry onward); quota exhaustion halts retries cleanly in `quota_limited` for Gemini takeover;
   - **Checkpoints, Dependencies, Comparison, Memory & Metrics**: Adds `codex_restore` (copies saved snapshots to a new sibling directory without overwriting), `codex_pause` / `codex_continue`, `depends_on` + `codex_dispatch`, `codex_compare`, `codex_memory`, and `codex_metrics`, while keeping v2.1 ledger history readable.

---

## Collaboration Modes

| Mode | Default Behavior |
|---|---|
| `auto` | Routes to `rigorous` when `removals` are present or `criteria.length > 5`, `parallel` when `role=candidate`, `quick` for single-criterion read-only tasks, and `standard` otherwise |
| `quick` / `economy` | Recommends `low` reasoning effort and caps revisions at 1 |
| `standard` | Standard delivery with Gemini independent verification (up to 3 revisions) |
| `parallel` | Designed for disjoint write scopes or parallel candidates gated by `depends_on` / `codex_dispatch` |
| `rigorous` / `research` / `expert` | Enforces `codex_blind_review`; `research` and `expert` default to `researcher` role (`expert` recommends `xhigh` effort) |

> Explicit effort settings in the control panel take precedence over mode recommendations.

---

## Architecture

```mermaid
flowchart LR
    U["User Request"] --> G["Antigravity (Gemini Architect, Verifier & Arbiter)"]
    CAP["Composer Capsule Sidecar\nsidecars/codex_capsule"] <--> STATE[("Per-Conversation State\nsettings.json / runs/")]
    PANEL["Dual-Pane MCP App + Ledger View\nserver/codex_mcp_app.py"] <--> STATE
    STATE --> HOOK["PreInvocation Hook\nhooks/inject_codex_state.py"]
    HOOK -->|"Inject active config & mode\nor explicit revoke when off"| G
    G -->|"assign / inspect / blind_review\nresolve / decide / restore / dispatch"| MGR["Bridge Manager v3\nmanager.mjs + policy / quality / versions\n+ tasks.sqlite"]
    PANEL -.->|"Read-only last 50 tasks"| MGR
    G -->|"Fork-Eval / Review / Subagents"| SUB["Codex Subagent MCP\nmcp/launch.mjs"]
    MGR -->|"codex_worker.py (run / resume)"| CLI["Local OpenAI Codex CLI\n(Existing ChatGPT Login)"]
    SUB -->|"codex exec / review / fork"| CLI
    CLI -->|"Structured Output + Deliverables + Challenges"| G
```

---

## MCP Tools Overview (30 Total)

| MCP Server | Tools | Purpose |
|---|---|---|
| `local-codex_bridge` (Manager v3, 13) | `codex_assign`, `codex_inspect`, `codex_blind_review`, `codex_resolve`, `codex_decide`, `codex_pause`, `codex_continue`, `codex_dispatch`, `codex_restore`, `codex_tasks`, `codex_memory`, `codex_compare`, `codex_metrics` | Stateful delegation, objective gate inspection, independent blind review, dispute resolution, evidence-gated verdicts, pause/continue, dependency dispatch, version restore, project memory, candidate scoring, and metrics |
| `local-codex_bridge` (Legacy/Compat, 8) | `codex_health`, `codex_backend_dev`, `codex_test`, `codex_review`, `codex_resume`, `codex_job_status`, `codex_job_result`, `codex_job_cancel` | Direct health checks, backend dev, test authoring/execution, code review, and async job management |
| `local-codex_codex-panel` (3) | `show_codex_panel`, `codex_control_pane`, `get_codex_settings` | Dual-pane control panel (with per-conversation coordination ledger), inline control pane, and settings lookup |
| `local-codex_codex-subagent` (6) | `codex_check`, `codex_delegate`, `codex_resume`, `codex_review`, `codex_fork_eval`, `codex_cleanup_worktree` | Native subagent delegation, read-only review, and disposable detached worktree evaluation |

---

## Verification Status & Known Boundaries

- **Verified live on Windows + Antigravity Desktop**:
  - Dual-pane control panel (including v3.0 ledger view), composer footer capsule with `mode` persistence, live quota display, per-conversation config inheritance;
  - Gemini manager loop (`codex_assign` → `codex_inspect` → independent verification → `REVISE` same-thread rework → `APPROVE`), preserved Git Worktree isolation, and live `quota_limited` halt with clean Gemini takeover;
  - Native `codex-subagent` health checks, `codex_resume`, and `codex_fork_eval` diff capture & cleanup.
- **Covered by automated unit tests (not yet exhaustively live-tested end-to-end)**:
  - All 4 Node test suites (`server/manager.test.mjs`, `server/trial.test.mjs`, `server/quality.test.mjs`, `server/versions.test.mjs`) cover 8-mode routing, `codex_blind_review` gates, `disputed` / `codex_resolve`, `review_id` staleness, `PASS | method | observation` enforcement, `diagnosis` requirements, CSV/Office/PDF/command checks, `codex_restore` snapshots, out-of-scope and undeclared deletion detection, `depends_on` / `codex_dispatch`, `codex_compare`, `codex_memory`, `codex_metrics`, and pause/continue recovery;
  - Multi-subagent concurrent fan-out under heavy load and exhaustive UI animation/theme combinations remain to be tested live.

---

## Prerequisites & Platform Notes

> **Platform note**: v3.0.0 is developed and tested on **Windows 10/11 with Antigravity Desktop**. POSIX install scripts (`scripts/install.sh`) and cross-platform capsule Python detection are included for reference, but note that the manager worker launcher (`server/manager.mjs`) and the isolated CSV/Office parser (`server/quality.mjs`) currently resolve the Windows venv path (`runtime-2.4.1/Scripts/python.exe`). Non-Windows users intending to run Manager v3 or CSV/Office checks will need to adapt that path.

1. **Google Antigravity** (App, IDE, or CLI with plugin, hook, MCP App, and sidecar support).
2. **OpenAI Codex CLI** authenticated locally (`codex login` & `codex login status`). Optional override: `CODEX_BIN`.
3. **Node.js 20+** (required for `node:sqlite`, Bridge MCP, Subagent MCP, and Capsule Sidecar).
4. **Python 3.10+** (installer provisions an isolated venv with `mcp>=1.9.0`; v3.0 CSV/Office checks rely strictly on Python stdlib).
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

### macOS / Linux (Reference)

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
node --test server/manager.test.mjs server/trial.test.mjs server/quality.test.mjs server/versions.test.mjs
```

---

## Security & Privacy

- Runs **100% locally**; settings, telemetry, version checkpoints, and review ledgers stay in `~/.gemini/antigravity/plugin_data/local-codex/`.
- Invokes your local official `codex` CLI directly; never copies, logs, or proxies OAuth tokens or API keys.
- Manager mode is clamped to `read-only` or `workspace-write`; `server/trial.mjs`, `server/quality.mjs`, `server/versions.mjs`, and `server/policy.mjs` reject symlinks/hardlinks and out-of-scope edits, omit sensitive files (`.env`, private keys, credentials), and block inline credential patterns from snapshots or project memory.
- `codex_restore` checkpoints up to 100 files per version (16 MiB per file, 64 MiB total) and restores into a new sibling directory without overwriting the workspace.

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
