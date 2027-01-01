---
name: codex-backend-dev
description: >-
  Legacy tool only when explicitly requested. Otherwise use gemini-manager. Delegate backend development (APIs, services, databases, workers, CLI tools,
  refactoring, backend bug fixes) to the locally authenticated OpenAI Codex CLI
  via the `local-codex_bridge` MCP server, supporting both synchronous runs and
  background async execution. Use when implementing, modifying, or fixing
  backend/server-side code with local Codex, or when running backend dev in the
  background while working on frontend/orchestration in parallel.
---

# Local Codex Backend Development

Use the `local-codex_bridge` MCP server to delegate backend engineering tasks to the locally installed OpenAI Codex runtime (`codex exec`).

## Pre-flight Check (when unsure of connectivity)

Call `codex_health` on `local-codex_bridge` to verify the resolved `codex.exe` binary, version, login status, and configured default model.

## Execution Modes

1. **Synchronous backend implementation** (default, `async: false`):
   Call `codex_backend_dev` with:
   - `cwd`: Absolute path to the target project root.
   - `task`: Clear backend spec, expected API/data behavior, and acceptance criteria.
   - `scope`: Files or directories Codex owns (e.g., `["backend/", "server/"]`) so it stays cleanly separated from frontend changes.
   - `constraints`: API contracts, compatibility rules, or non-modification boundaries.
   - `verify_commands`: Build/lint/unit-test commands Codex must run after editing.
   - `sandbox`: `"workspace-write"` (default) or `"danger-full-access"` only when explicitly authorized.
   - `worktree`: `true` if isolating changes in a separate Git worktree.

2. **Background async backend development** (`async: true`):
   Use when you want local Codex to implement backend changes in the background while Antigravity works on frontend, planning, or docs in parallel:
   - Launch `codex_backend_dev` with `async: true` -> record the returned `job_id`.
   - Monitor progress or wait briefly using `codex_job_status(job_id, wait_sec)`.
   - Collect the full diff summary, commands run, and `thread_id` with `codex_job_result(job_id)`.
   - Abort a runaway job with `codex_job_cancel(job_id)`.

3. **Iterative follow-up on the same Codex session**:
   Call `codex_resume(thread_id, prompt)` to send follow-up tweaks or address review/test findings while preserving Codex's full thread context.

## Verification & Handoff

After `codex_backend_dev` finishes:
- Inspect `git_changes` and `files_changed` in the tool output to confirm edits stayed within `scope`.
- Verify `commands_run` actually executed and succeeded (do not rely on prose alone).
- Follow up with the `codex-testing` skill (`codex_test` / `codex_review`) as supporting evidence for Gemini’s independent regression verification when the change is non-trivial.
