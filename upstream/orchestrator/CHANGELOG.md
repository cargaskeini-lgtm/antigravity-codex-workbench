# Changelog

All notable changes to **Antigravity Codex Orchestrator** are documented in this file.

## [2.0.0] - 2026-12-29

### Added
- **Per-Conversation Isolation (`settings.json` v2)**: Independent enable switch, model selection, reasoning effort, service tier, sandbox boundary, worktree flag, active tasks, and telemetry per Antigravity conversation ID.
- **Composer Footer Capsule Sidecar (`sidecars/codex_capsule`)**: Lightweight Shadow DOM capsule mounted directly into the Antigravity composer footer with live status dot, compact quota badge, interactive popover card, and one-click task stop.
- **MCP App Dual-Pane Control Panel (`server/codex_mcp_app.py` + `ui-src`)**: Responsive dual-column (wide) and tabbed (sidebar) control center with live progress timeline, token/speed/cache/context telemetry, and `Current Conversation / All` scope switcher.
- **7-Tier Starfield Reasoning Effort Slider**: Supports `low`, `medium`, `high`, `xhigh`, `max`, `ultra`, and `persistent` tiers with right-click customization for motion mode, ticks, and visual theme (starfield / dot-matrix).
- **Dynamic Subscription & Quota Detection**: Auto-detects ChatGPT Plus, Pro 100, Pro 200, Team, Business, Enterprise, and unlimited credit windows from local Codex session rollouts, with automatic exhaustion warning and graceful fallback to Gemini.
- **Codex Service Tier Support**: Supports `default`, `fast` (low-latency), and `flex` (quota-saving) passthrough via `--service-tier`.
- **Resilient Worker Dispatcher (`codex_worker.py`)**:
  - Automatic Codex CLI discovery (Windows Store MSIX packages, PATH, VS Code ChatGPT extension).
  - Runtime toggle gate + `PreInvocation` explicit cancellation message when disabled.
  - Effort-aware hard timeout and idle-stall watchdog, preserving `session_id`, `files_touched`, and `git_snapshot` for seamless `resume`.
  - Optional Git Worktree isolation (`--worktree`) for conflict-free parallel task execution.
- **Cross-Platform Installers & Open-Source Packaging**: Added `scripts/install.ps1`, `scripts/install.sh`, bilingual READMEs, and issue templates.
