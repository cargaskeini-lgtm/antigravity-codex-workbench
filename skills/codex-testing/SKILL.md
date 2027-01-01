---
name: codex-testing
description: >-
  Legacy tool only when explicitly requested. Otherwise use gemini-manager. Delegate automated test execution, unit/integration/regression test authoring,
  failure root-cause diagnosis, and read-only code review to the locally
  authenticated OpenAI Codex CLI via the `local-codex_bridge` MCP server. Use
  when testing backend or full-stack changes, writing test suites, reproducing
  and fixing failing tests, or running Codex code reviews (synchronously or in
  the background).
---

# Local Codex Automated Testing & Review

Use the `local-codex_bridge` MCP server to run testing, verification, and code review through local OpenAI Codex.

## Choosing the Right Tool & Mode

1. **Run & diagnose existing tests** (`codex_test` with `mode: "run_and_report"`):
   - Use to execute existing test suites, reproduce bugs, and produce root-cause diagnostics without modifying production code.
   - Pass exact `test_commands` (e.g., `["pytest -q"]`, `["npm test"]`) and `target_paths` when known.

2. **Author new tests** (`codex_test` with `mode: "write_tests"`):
   - Use to write unit, integration, API, or regression tests matching the repository's existing test framework and execute them.
   - Require Codex to keep assertions strict and never weaken tests to mask real defects.

3. **Fix failing tests / bugs and re-verify** (`codex_test` with `mode: "fix_and_verify"`):
   - Use when Codex should reproduce the failure first, fix the root cause with minimal changes, and re-run tests until green.

4. **Read-only code review** (`codex_review`):
   - Runs `codex exec review` against uncommitted changes (`uncommitted: true`), a branch diff (`base: "main"`), or a commit (`commit: "<sha>"`), with optional custom `prompt` instructions.

5. **Background execution** (`async: true`):
   - Launch long-running test suites or reviews in the background with `async: true`, then poll/await with `codex_job_status(job_id, wait_sec)` and fetch complete evidence with `codex_job_result(job_id)`.

## Verification Discipline

- Always inspect `commands_run` and `exit_code` in the returned JSON payload.
- Report exact PASS/FAIL/PARTIAL verdicts, executed commands, and any unverified areas or coverage gaps.
- When tests expose backend defects, either resume the backend Codex session via `codex_resume(thread_id, ...)` with the failure diagnostics or launch a targeted `codex_backend_dev` fix, then re-run `codex_test`.
