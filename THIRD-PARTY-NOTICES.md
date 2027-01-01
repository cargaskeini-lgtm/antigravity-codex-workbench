# Third-Party Notices

**Antigravity × Codex Workbench** integrates and extends the following open-source projects. All original copyright notices, licenses, and reference documents are preserved in this repository under [`upstream/`](./upstream/).

---

## 1. Antigravity Codex Orchestrator

- **Upstream Repository**: [LARIX-Studio/antigravity-codex-orchestrator](https://github.com/LARIX-Studio/antigravity-codex-orchestrator/tree/7576177c872ae28bc1a297132a2abf2af571050d)
- **Pinned Commit**: `7576177c872ae28bc1a297132a2abf2af571050d`
- **Copyright**: Copyright (c) 2026 LARIX
- **License**: MIT License ([`upstream/orchestrator/LICENSE`](./upstream/orchestrator/LICENSE))
- **Components Incorporated**: Dual-pane MCP App control panel (`server/codex_mcp_app.py`, `server/ui/panel.html`), composer footer capsule sidecar (`sidecars/codex_capsule/`), per-conversation `PreInvocation` hook (`hooks/inject_codex_state.py`), and `codex-worker` execution runtime (`skills/codex-worker/`).

---

## 2. Antigravity Codex Subagent

- **Upstream Repository**: [IlleJiViN/antigravity-codex-subagent](https://github.com/IlleJiViN/antigravity-codex-subagent/tree/06d6e4f2faab2ca5c2cb4b05cfcb8f17da89c183)
- **Pinned Commit**: `06d6e4f2faab2ca5c2cb4b05cfcb8f17da89c183`
- **Copyright**: Copyright (c) 2026 IlleJiViN
- **License**: MIT License ([`upstream/subagent/LICENSE`](./upstream/subagent/LICENSE))
- **Components Incorporated**: Native 6-tool Codex Subagent MCP server (`mcp/dist/server.cjs`, `mcp/launch.mjs`), `codex-worker` subagent definition (`agents/codex-worker.md`), `delegate-to-codex` skill and fallback CLI runner (`skills/delegate-to-codex/`), and patch/governance docs (`upstream/subagent/`).

---

## 3. Effort Slider UI & Motion Engine

- **Upstream Repository**: [LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider](https://github.com/LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider) (via `agy-capsule` / `antigravity-codex-orchestrator`)
- **Copyright**: Copyright (c) 2026 月上寒
- **License**: MIT License ([`upstream/orchestrator/THIRD-PARTY-NOTICES.md`](./upstream/orchestrator/THIRD-PARTY-NOTICES.md))
- **Components Incorporated**: 7-level effort slider interaction and motion engine (`sidecars/codex_capsule/effort_upstream.mjs`, embedded panel UI assets).
