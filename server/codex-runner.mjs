import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();
const CODEX_HOME = process.env.CODEX_HOME || path.join(HOME, '.codex');
export const DATA_DIR = path.join(HOME, '.gemini', 'antigravity', 'plugin_data', 'local-codex');
const JOBS_DIR = path.join(DATA_DIR, 'jobs');

const MAX_RECENT_EVENTS = 40;
const MAX_STDERR_BYTES = 16384;
const MAX_STORED_JOBS = 100;
const JOB_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

let cachedCodexBin = null;
const jobs = new Map();
const runningChildren = new Map();

function ensureDirs() {
  fs.mkdirSync(JOBS_DIR, { recursive: true });
}

function nowIso() {
  return new Date().toISOString();
}

function truncateText(text, maxLen = 400) {
  if (typeof text !== 'string') return '';
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen)}... [truncated ${text.length - maxLen} chars]`;
}

function readTextSafe(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function stripQuotes(val) {
  const s = val.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

/**
 * Extract non-secret top-level configuration summary from ~/.codex/config.toml.
 */
export function readCodexConfigSummary() {
  const configPath = path.join(CODEX_HOME, 'config.toml');
  const authPath = path.join(CODEX_HOME, 'auth.json');
  const raw = readTextSafe(configPath);
  const summary = {
    codex_home: CODEX_HOME,
    config_exists: raw !== null,
    auth_file_exists: fs.existsSync(authPath),
    model: null,
    model_provider: null,
    model_reasoning_effort: null,
    sandbox_mode: null,
    approval_policy: null,
    codex_cli_path_hint: null,
  };

  if (!raw) return summary;

  let currentSection = '';
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const secMatch = line.match(/^\[([^\]]+)\]$/);
    if (secMatch) {
      currentSection = secMatch[1].trim();
      continue;
    }

    const kvMatch = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/);
    if (!kvMatch) continue;
    const key = kvMatch[1];
    const val = stripQuotes(kvMatch[2]);

    if (currentSection === '') {
      if (key === 'model') summary.model = val;
      else if (key === 'model_provider') summary.model_provider = val;
      else if (key === 'model_reasoning_effort') summary.model_reasoning_effort = val;
      else if (key === 'sandbox_mode') summary.sandbox_mode = val;
      else if (key === 'approval_policy') summary.approval_policy = val;
    }
    if (key === 'CODEX_CLI_PATH' && !summary.codex_cli_path_hint) {
      summary.codex_cli_path_hint = val.replace(/\\\\/g, '\\');
    }
  }

  return summary;
}

/**
 * Dynamically locate local codex.exe / codex CLI.
 * Survives Windows Store / MSIX version upgrades without hardcoded version paths.
 */
export function resolveCodexBinary(forceRefresh = false) {
  if (!forceRefresh && cachedCodexBin && fs.existsSync(cachedCodexBin)) {
    return cachedCodexBin;
  }

  const candidates = [];

  if (process.env.CODEX_BIN) {
    candidates.push(process.env.CODEX_BIN);
  }

  // 1. Check PATH via where.exe (Windows) or which (POSIX)
  try {
    const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
    const res = spawnSync(cmd, ['codex'], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
    });
    if (res.status === 0 && res.stdout) {
      for (const line of res.stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) candidates.push(trimmed);
      }
    }
  } catch {
    // ignore
  }

  // 2. Fast zero-subprocess hint from ~/.codex/config.toml (written by Codex Desktop)
  const cfg = readCodexConfigSummary();
  if (cfg.codex_cli_path_hint) {
    candidates.push(cfg.codex_cli_path_hint);
  }

  // 3. Common global npm / pnpm / user bin locations on Windows
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || '';
    const localAppData = process.env.LOCALAPPDATA || '';
    if (appData) candidates.push(path.join(appData, 'npm', 'codex.cmd'));
    if (localAppData) candidates.push(path.join(localAppData, 'pnpm', 'codex.cmd'));
  }

  for (const c of candidates) {
    if (c && fs.existsSync(c)) {
      cachedCodexBin = c;
      return cachedCodexBin;
    }
  }

  // 4. Fallback on Windows: query AppxPackage OpenAI.Codex InstallLocation
  //    (WindowsApps forbids directory listing via scandir, but Get-AppxPackage returns the exact InstallLocation)
  if (process.platform === 'win32') {
    try {
      const psScript =
        "$p = Get-AppxPackage OpenAI.Codex -ErrorAction SilentlyContinue | Sort-Object Version -Descending | Select-Object -First 1; if ($p) { Write-Output $p.InstallLocation }";
      const res = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        { encoding: 'utf8', timeout: 8000, windowsHide: true },
      );
      if (res.status === 0 && res.stdout) {
        const loc = res.stdout.trim().split(/\r?\n/)[0]?.trim();
        if (loc) {
          const appBin = path.join(loc, 'app', 'resources', 'codex.exe');
          if (fs.existsSync(appBin)) {
            cachedCodexBin = appBin;
            return cachedCodexBin;
          }
        }
      }
    } catch {
      // ignore
    }
  }

  throw new Error(
    'Unable to locate local Codex binary. Set CODEX_BIN env var, install codex CLI on PATH, or ensure OpenAI.Codex desktop app is installed.',
  );
}

function runQuickCommand(bin, args, timeoutMs = 8000) {
  const res = spawnSync(bin, args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    shell: bin.toLowerCase().endsWith('.cmd') || bin.toLowerCase().endsWith('.bat'),
  });
  return {
    status: res.status,
    stdout: (res.stdout || '').trim(),
    stderr: (res.stderr || '').trim(),
    error: res.error ? res.error.message : null,
  };
}

function isGitRepo(cwd) {
  const res = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], {
    cwd,
    encoding: 'utf8',
    timeout: 3000,
    windowsHide: true,
  });
  return res.status === 0 && (res.stdout || '').trim() === 'true';
}

function getGitStatusSnapshot(cwd) {
  if (!isGitRepo(cwd)) return null;
  const res = spawnSync('git', ['status', '--porcelain=v1'], {
    cwd,
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true,
  });
  if (res.status !== 0) return null;
  const entries = new Map();
  for (const line of (res.stdout || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const status = line.slice(0, 2);
    const file = line.slice(3).trim();
    if (file) entries.set(file, status);
  }
  return entries;
}

function diffGitSnapshots(before, after) {
  if (!after) return null;
  const changed = [];
  for (const [file, status] of after.entries()) {
    const prev = before ? before.get(file) : undefined;
    if (prev !== status) {
      changed.push({ file, status: status.trim() || status, previous_status: prev ? prev.trim() : null });
    }
  }
  if (before) {
    for (const [file, prevStatus] of before.entries()) {
      if (!after.has(file)) {
        changed.push({ file, status: 'clean/reverted', previous_status: prevStatus.trim() });
      }
    }
  }
  return {
    changed_during_job: changed,
    total_dirty_files: after.size,
  };
}

function persistJob(job) {
  try {
    ensureDirs();
    const metaPath = path.join(JOBS_DIR, `${job.job_id}.json`);
    const snapshot = serializeJob(job, true);
    fs.writeFileSync(metaPath, JSON.stringify(snapshot, null, 2), 'utf8');
  } catch {
    // Non-fatal persistence failure
  }
}

function pruneOldJobs() {
  try {
    ensureDirs();
    const files = fs
      .readdirSync(JOBS_DIR)
      .filter((f) => f.endsWith('.json'))
      .map((f) => {
        const full = path.join(JOBS_DIR, f);
        const stat = fs.statSync(full);
        return { name: f, full, mtimeMs: stat.mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    const cutoff = Date.now() - JOB_RETENTION_MS;
    files.forEach((entry, idx) => {
      if (idx >= MAX_STORED_JOBS || entry.mtimeMs < cutoff) {
        const base = entry.name.replace(/\.json$/, '');
        for (const ext of ['.json', '.jsonl', '.last.txt']) {
          try {
            fs.unlinkSync(path.join(JOBS_DIR, `${base}${ext}`));
          } catch {
            // ignore
          }
        }
      }
    });
  } catch {
    // ignore
  }
}

export function loadPersistedJobs() {
  ensureDirs();
  pruneOldJobs();
  try {
    const files = fs
      .readdirSync(JOBS_DIR)
      .filter((f) => f.endsWith('.json'))
      .map((f) => path.join(JOBS_DIR, f));

    for (const file of files) {
      try {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!data || !data.job_id) continue;
        if (data.status === 'running' || data.status === 'queued') {
          if (data.pid) {
            try { process.kill(data.pid, 0); continue; } catch (e) { if (e.code !== 'ESRCH') continue; }
          }
          data.status = 'interrupted';
          data.ended_at = data.ended_at || nowIso();
          data.error = data.error || 'MCP server restarted while job was running';
          fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
        }
        data.commands = data.commands_run || [];
        jobs.set(data.job_id, data);
      } catch {
        // ignore corrupted job file
      }
    }
  } catch {
    // ignore
  }
}

function serializeJob(job, includeDetails = false) {
  const elapsedMs = job.ended_at
    ? new Date(job.ended_at).getTime() - new Date(job.started_at).getTime()
    : Date.now() - new Date(job.started_at).getTime();

  const base = {
    job_id: job.job_id,
    kind: job.kind,
    status: job.status,
    cwd: job.cwd,
    thread_id: job.thread_id || null,
    sandbox: job.sandbox || null,
    model: job.model || null,
    effort: job.effort || null,
    started_at: job.started_at,
    ended_at: job.ended_at || null,
    elapsed_ms: Math.max(0, elapsedMs),
    exit_code: job.exit_code ?? null,
    pid: job.pid ?? null,
    summary_preview: truncateText(job.final_message || job.last_agent_message || job.error || '', 300),
    commands_count: (job.commands || []).length,
    files_changed_count: (job.files_changed || []).length,
    log_file: job.log_file || null,
  };

  if (!includeDetails) return base;

  return {
    ...base,
    task_preview: truncateText(job.task || '', 400),
    final_message: job.final_message || job.last_agent_message || '',
    commands_run: job.commands || [],
    files_changed: job.files_changed || [],
    git_changes: job.git_changes || null,
    usage: job.usage || null,
    warnings: job.warnings || [],
    errors: job.errors || [],
    recent_events: job.recent_events || [],
    stderr_tail: job.stderr_tail || '',
    error: job.error || null,
  };
}

export function checkCodexHealth() {
  const config = readCodexConfigSummary();
  let binary = null;
  let version = null;
  let loginStatus = null;
  let healthy = false;
  let error = null;

  try {
    binary = resolveCodexBinary(true);
    const vRes = runQuickCommand(binary, ['--version'], 6000);
    version = vRes.stdout || vRes.stderr || null;

    const lRes = runQuickCommand(binary, ['login', 'status'], 6000);
    loginStatus = lRes.stdout || lRes.stderr || null;

    healthy = Boolean(binary && vRes.status === 0 && lRes.status === 0);
    if (!healthy) {
      error = vRes.error || lRes.error || `version exit=${vRes.status}, login exit=${lRes.status}`;
    }
  } catch (err) {
    error = err.message;
  }

  const allJobs = Array.from(jobs.values());
  const runningCount = allJobs.filter((j) => j.status === 'running').length;

  return {
    healthy,
    binary,
    version,
    login_status: loginStatus,
    config,
    jobs: {
      running: runningCount,
      tracked: allJobs.length,
      data_dir: JOBS_DIR,
    },
    error,
  };
}

export function buildBackendDevPrompt({ task, scope, constraints, verify_commands }) {
  const sections = [
    'You are acting as the Backend Engineering specialist delegated from Antigravity.',
    'Implement the requested backend change directly in the repository with production-grade quality.',
    '',
    '## Task',
    task.trim(),
  ];

  if (Array.isArray(scope) && scope.length > 0) {
    sections.push('', '## Owned Scope (stay within these paths unless strictly required for wiring)', ...scope.map((s) => `- ${s}`));
  }

  if (Array.isArray(constraints) && constraints.length > 0) {
    sections.push('', '## Constraints & Contracts', ...constraints.map((c) => `- ${c}`));
  }

  if (Array.isArray(verify_commands) && verify_commands.length > 0) {
    sections.push(
      '',
      '## Required Verification Commands (run these after edits and report actual results)',
      ...verify_commands.map((cmd) => `- \`${cmd}\``),
    );
  }

  sections.push(
    '',
    '## Execution Standards',
    '- Inspect existing code, architecture, types, and conventions before editing.',
    '- Make minimal, clean, idiomatic changes; handle error cases, validation, and concurrency/edge cases cleanly.',
    '- Do not modify unrelated frontend or documentation files unless explicitly requested.',
    '- Run verification/build/test commands where applicable and never fabricate execution results.',
    '',
    '## Required Final Summary Format',
    '1. **Changes Implemented**: concise summary of backend logic/API/schema changes.',
    '2. **Files Modified/Created**: exact relative file paths.',
    '3. **Verification Results**: exact commands run and pass/fail outcomes.',
    '4. **Integration Notes / Risks**: env vars, migrations, breaking changes, or unverified items.',
  );

  return sections.join('\n');
}

export function buildTestPrompt({ task, mode = 'run_and_report', test_commands, target_paths }) {
  const modeGuidance = {
    run_and_report:
      'MODE = RUN_AND_REPORT: Do NOT edit production source code. Execute the relevant tests/checks, reproduce failures if any, capture exact pass/fail counts and root causes, and provide actionable diagnostics.',
    write_tests:
      'MODE = WRITE_TESTS: Author or expand clean, deterministic unit/integration/regression tests matching the repo test framework, execute them, and report results. Do not weaken assertions to hide real product bugs.',
    fix_and_verify:
      'MODE = FIX_AND_VERIFY: Reproduce failing tests first, identify root causes, apply minimal fixes (in backend code or tests as appropriate), re-run tests until verified, and report exact before/after evidence.',
  };

  const sections = [
    'You are acting as the QA & Automated Testing specialist delegated from Antigravity.',
    modeGuidance[mode] || modeGuidance.run_and_report,
    '',
    '## Testing Objective',
    task.trim(),
  ];

  if (Array.isArray(target_paths) && target_paths.length > 0) {
    sections.push('', '## Target Paths / Modules Under Test', ...target_paths.map((p) => `- ${p}`));
  }

  if (Array.isArray(test_commands) && test_commands.length > 0) {
    sections.push('', '## Test Commands to Execute', ...test_commands.map((c) => `- \`${c}\``));
  }

  sections.push(
    '',
    '## Required Final Report Format',
    '1. **Verdict**: PASS / FAIL / PARTIAL.',
    '2. **Commands & Counts**: exact commands run, passed/failed/skipped counts, exit codes.',
    '3. **Failure Diagnostics** (if any): failing test names, concise stack/error evidence, and root cause.',
    '4. **Files Added/Modified**: exact relative paths (or "None").',
    '5. **Coverage Gaps / Next Steps**: untested paths or environment blockers.',
  );

  return sections.join('\n');
}

function validateCwd(cwd) {
  if (!cwd || typeof cwd !== 'string') {
    throw new Error('`cwd` must be a non-empty absolute directory path.');
  }
  const resolved = path.resolve(cwd);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Working directory does not exist: ${resolved}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isDirectory()) {
    throw new Error(`Working directory path is not a directory: ${resolved}`);
  }
  return resolved;
}

function appendRecentEvent(job, event) {
  if (!job.recent_events) job.recent_events = [];
  job.recent_events.push({ at: nowIso(), ...event });
  if (job.recent_events.length > MAX_RECENT_EVENTS) {
    job.recent_events.splice(0, job.recent_events.length - MAX_RECENT_EVENTS);
  }
}

function recordFileChange(job, filePath) {
  if (!filePath) return;
  if (!job.files_changed) job.files_changed = [];
  if (!job.files_changed.includes(filePath)) {
    job.files_changed.push(filePath);
  }
}

function processJsonlEvent(job, line) {
  let evt;
  try {
    evt = JSON.parse(line);
  } catch {
    return;
  }

  if (!evt || typeof evt !== 'object') return;

  if (evt.type === 'thread.started' && evt.thread_id) {
    job.thread_id = evt.thread_id;
    appendRecentEvent(job, { type: 'thread.started', thread_id: evt.thread_id });
    return;
  }

  if (evt.type === 'turn.started') {
    appendRecentEvent(job, { type: 'turn.started' });
    return;
  }

  if (evt.type === 'turn.completed') {
    if (evt.usage) job.usage = evt.usage;
    appendRecentEvent(job, { type: 'turn.completed', usage: evt.usage || null });
    return;
  }

  if (evt.type === 'turn.failed' || evt.type === 'error') {
    const msg = evt.error?.message || evt.message || JSON.stringify(evt);
    job.errors.push(msg);
    appendRecentEvent(job, { type: 'error', message: truncateText(msg, 300) });
    return;
  }

  const item = evt.item;
  if (!item || typeof item !== 'object') return;

  if (item.type === 'error') {
    const msg = item.message || '';
    if (item.severity === 'warning') {
      if (!job.warnings.includes(msg)) job.warnings.push(msg);
    } else {
      job.errors.push(msg);
      appendRecentEvent(job, { type: 'item.error', message: truncateText(msg, 300) });
    }
    return;
  }

  if (item.type === 'agent_message' && typeof item.text === 'string') {
    job.last_agent_message = item.text;
    appendRecentEvent(job, {
      type: 'agent_message',
      phase: item.phase || null,
      text: truncateText(item.text, 280),
    });
    return;
  }

  if (item.type === 'command_execution') {
    if (evt.type === 'item.completed') {
      const entry = {
        command: item.command || '',
        exit_code: item.exit_code ?? null,
        status: item.status || null,
        output_preview: truncateText(item.aggregated_output || '', 300),
      };
      job.commands.push(entry);
      appendRecentEvent(job, {
        type: 'command_completed',
        command: truncateText(entry.command, 160),
        exit_code: entry.exit_code,
      });
    } else if (evt.type === 'item.started') {
      appendRecentEvent(job, {
        type: 'command_started',
        command: truncateText(item.command || '', 160),
      });
    }
    return;
  }

  if (item.type === 'file_change' && Array.isArray(item.changes)) {
    for (const ch of item.changes) {
      if (ch && ch.path) recordFileChange(job, ch.path);
    }
    appendRecentEvent(job, {
      type: 'file_change',
      files: item.changes.map((c) => `${c.kind || 'edit'}:${c.path}`).slice(0, 10),
    });
    return;
  }

  if (item.type === 'reasoning' && typeof item.text === 'string' && evt.type === 'item.completed') {
    appendRecentEvent(job, { type: 'reasoning', text: truncateText(item.text, 200) });
  }
}

function buildCommonConfigOverrides(disableExtraMcp = false) {
  const args = [
    '-c',
    'notify=[]',
    '-c',
    'mcp_servers.node_repl.enabled=false',
  ];
  if (disableExtraMcp) {
    args.push(
      '-c',
      'mcp_servers.plaud.enabled=false',
      '-c',
      'mcp_servers.blender.enabled=false',
    );
  }
  return args;
}

function killProcessTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
    } catch {
      // ignore
    }
  } else {
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // ignore
      }
    }
  }
}

function buildArgsForJob(options, lastMessageFile) {
  const {
    kind,
    cwd,
    sandbox = 'workspace-write',
    model,
    effort = 'high',
    add_dirs = [],
    worktree = false,
    ephemeral = false,
    disable_codex_mcp = false,
    thread_id,
    uncommitted,
    base,
    commit,
    title,
    prompt,
  } = options;

  const commonOverrides = buildCommonConfigOverrides(disable_codex_mcp);

  if (kind === 'resume') {
    if (!thread_id) throw new Error('`thread_id` is required for resume.');
    const args = [
      'exec',
      'resume',
      ...commonOverrides,
      '-c',
      'approval_policy="never"',
      '--skip-git-repo-check',
      '--json',
      '-o',
      lastMessageFile,
    ];
    if (model) args.push('--model', model);
    if (effort) args.push('--effort', effort);
    args.push(thread_id, '-');
    return { args, stdinPrompt: prompt };
  }

  if (kind === 'review') {
    const args = [
      'exec',
      'review',
      ...commonOverrides,
      '-c',
      'approval_policy="never"',
      '--json',
      '-o',
      lastMessageFile,
    ];
    if (model) args.push('--model', model);
    if (effort) args.push('--effort', effort);
    if (title) args.push('--title', title);

    const hasExplicitTarget = Boolean(base || commit || uncommitted === true);
    if (base) args.push('--base', base);
    else if (commit) args.push('--commit', commit);
    else if (uncommitted !== false && (!prompt || hasExplicitTarget)) args.push('--uncommitted');

    // Codex review rejects combining --uncommitted/--base/--commit with a positional prompt in some builds;
    // only send custom prompt via stdin when no mutually-exclusive target flag is set or caller explicitly omitted flags.
    let stdinPrompt = null;
    if (prompt && !base && !commit && uncommitted === false) {
      args.push('-');
      stdinPrompt = prompt;
    } else if (prompt && (base || commit || uncommitted !== false)) {
      // If user supplied custom review instructions alongside diff flags, pass via `codex exec` read-only review instead.
      return buildReviewExecFallback(options, lastMessageFile);
    }

    return { args, stdinPrompt };
  }

  // Standard `codex exec` (backend_dev / test / exec)
  const args = [
    'exec',
    '-C',
    cwd,
    '-s',
    sandbox,
    ...commonOverrides,
    '-c',
    'approval_policy="never"',
    '--skip-git-repo-check',
    '--json',
    '-o',
    lastMessageFile,
  ];
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  if (worktree) {
    if (!isGitRepo(cwd)) {
      throw new Error(`\`worktree: true\` requires a Git repository, but \`${cwd}\` is not inside a Git repo.`);
    }
    args.push('--worktree');
  }
  if (ephemeral) args.push('--ephemeral');
  if (Array.isArray(add_dirs)) {
    for (const dir of add_dirs) {
      if (dir && typeof dir === 'string') {
        args.push('--add-dir', path.resolve(dir));
      }
    }
  }
  args.push('-');
  return { args, stdinPrompt: prompt };
}

function buildReviewExecFallback(options, lastMessageFile) {
  const { cwd, model, effort = 'high', disable_codex_mcp = false, base, commit, prompt } = options;
  const targetDesc = base
    ? `diff against base branch \`${base}\``
    : commit
      ? `commit \`${commit}\``
      : 'uncommitted changes (`git status` and `git diff`)';

  const fullPrompt = [
    'Perform a thorough, read-only code review of the repository.',
    `Target scope: ${targetDesc}.`,
    'Do not modify any repository files.',
    '',
    'Additional review instructions:',
    prompt,
    '',
    'Report findings ordered by severity (Critical / High / Medium / Low) with file paths, line numbers, impact, and concrete fix suggestions.',
  ].join('\n');

  const args = [
    'exec',
    '-C',
    cwd,
    '-s',
    'read-only',
    ...buildCommonConfigOverrides(disable_codex_mcp),
    '-c',
    'approval_policy="never"',
    '--skip-git-repo-check',
    '--json',
    '-o',
    lastMessageFile,
  ];
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  args.push('-');
  return { args, stdinPrompt: fullPrompt };
}

/**
 * Start a Codex job (either awaiting completion synchronously or running in background).
 */
export async function runCodexJob(options) {
  ensureDirs();
  const codexBin = resolveCodexBinary();
  const cwd = validateCwd(options.cwd);
  const timeoutSec = Math.min(Math.max(Number(options.timeout_sec) || 600, 15), 3600);
  const isAsync = Boolean(options.async);

  const jobId = `${options.kind || 'exec'}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const logFile = path.join(JOBS_DIR, `${jobId}.jsonl`);
  const lastMessageFile = path.join(JOBS_DIR, `${jobId}.last.txt`);

  const { args, stdinPrompt } = buildArgsForJob({ ...options, cwd }, lastMessageFile);

  const gitBefore = getGitStatusSnapshot(cwd);

  const job = {
    job_id: jobId,
    kind: options.kind || 'exec',
    status: 'running',
    cwd,
    task: options.task || options.prompt || '',
    sandbox: options.sandbox || (options.kind === 'review' ? 'read-only' : 'workspace-write'),
    model: options.model || null,
    effort: options.effort || 'high',
    thread_id: options.thread_id || null,
    started_at: nowIso(),
    ended_at: null,
    exit_code: null,
    pid: null,
    final_message: '',
    last_agent_message: '',
    commands: [],
    files_changed: [],
    git_changes: null,
    usage: null,
    warnings: [],
    errors: [],
    recent_events: [],
    stderr_tail: '',
    error: null,
    log_file: logFile,
    last_message_file: lastMessageFile,
  };

  jobs.set(jobId, job);
  persistJob(job);

  const logStream = fs.createWriteStream(logFile, { flags: 'a', encoding: 'utf8' });

  const child = spawn(codexBin, args, {
    cwd,
    windowsHide: true,
    shell: codexBin.toLowerCase().endsWith('.cmd') || codexBin.toLowerCase().endsWith('.bat'),
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
      NO_COLOR: '1',
    },
  });

  job.pid = child.pid ?? null;
  runningChildren.set(jobId, child);
  persistJob(job);

  if (stdinPrompt !== null && stdinPrompt !== undefined) {
    child.stdin.write(stdinPrompt, 'utf8');
  }
  child.stdin.end();

  let stdoutBuf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    logStream.write(chunk);
    stdoutBuf += chunk;
    let idx;
    while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
      const line = stdoutBuf.slice(0, idx).trim();
      stdoutBuf = stdoutBuf.slice(idx + 1);
      if (line) processJsonlEvent(job, line);
    }
  });

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    job.stderr_tail = (job.stderr_tail + chunk).slice(-MAX_STDERR_BYTES);
  });

  let timedOut = false;
  const timer = setTimeout(() => {
    if (job.status === 'running') {
      timedOut = true;
      job.error = `Timed out after ${timeoutSec}s`;
      killProcessTree(child.pid);
    }
  }, timeoutSec * 1000);

  const completionPromise = new Promise((resolve) => {
    let finalized = false;
    const finalize = (code, spawnErr = null) => {
      if (finalized) return;
      finalized = true;
      clearTimeout(timer);
      runningChildren.delete(jobId);

      if (stdoutBuf.trim()) {
        processJsonlEvent(job, stdoutBuf.trim());
        stdoutBuf = '';
      }

      logStream.end();

      const fromLastMsgFile = readTextSafe(lastMessageFile);
      if (fromLastMsgFile && fromLastMsgFile.trim()) {
        job.final_message = fromLastMsgFile.trim();
      } else if (job.last_agent_message) {
        job.final_message = job.last_agent_message;
      }

      const gitAfter = getGitStatusSnapshot(cwd);
      job.git_changes = diffGitSnapshots(gitBefore, gitAfter);

      job.exit_code = code;
      job.ended_at = nowIso();

      if (job.status === 'cancelled') {
        // keep cancelled status
      } else if (spawnErr) {
        job.status = 'failed';
        job.error = spawnErr.message;
      } else if (timedOut) {
        job.status = 'timed_out';
      } else if (code === 0) {
        job.status = 'completed';
      } else {
        job.status = 'failed';
        if (!job.error) {
          job.error = job.errors[job.errors.length - 1] || `Codex exited with code ${code}`;
        }
      }

      persistJob(job);
      resolve(serializeJob(job, true));
    };

    child.on('error', (err) => finalize(-1, err));
    child.on('close', (code) => finalize(code ?? -1, null));
  });

  job._completion = completionPromise;

  if (isAsync) {
    return {
      accepted: true,
      async: true,
      ...serializeJob(job, false),
      hint: 'Job is running in the background. Use codex_job_status(job_id) to monitor or wait, and codex_job_result(job_id) to retrieve the full output.',
    };
  }

  return completionPromise;
}

export async function getJobStatus(jobId, waitSec = 0) {
  if (!jobId) {
    const list = Array.from(jobs.values())
      .sort((a, b) => new Date(b.started_at).getTime() - new Date(a.started_at).getTime())
      .slice(0, 30)
      .map((j) => serializeJob(j, false));
    return {
      total: jobs.size,
      running: list.filter((j) => j.status === 'running').length,
      jobs: list,
    };
  }

  const job = jobs.get(jobId);
  if (!job) {
    throw new Error(`Unknown job_id: ${jobId}`);
  }

  const clampedWait = Math.min(Math.max(Number(waitSec) || 0, 0), 60);
  if (clampedWait > 0 && job.status === 'running' && job._completion) {
    await Promise.race([
      job._completion,
      new Promise((resolve) => setTimeout(resolve, clampedWait * 1000)),
    ]);
  }

  return {
    ...serializeJob(job, false),
    recent_events: (job.recent_events || []).slice(-12),
    commands_run: (job.commands || []).slice(-10),
    files_changed: job.files_changed || [],
    warnings_count: (job.warnings || []).length,
    errors: job.errors || [],
  };
}

export function getJobResult(jobId) {
  if (!jobId) {
    throw new Error('`job_id` is required.');
  }
  const job = jobs.get(jobId);
  if (!job) {
    throw new Error(`Unknown job_id: ${jobId}`);
  }
  return serializeJob(job, true);
}

export function cancelJob(jobId) {
  if (!jobId) {
    throw new Error('`job_id` is required.');
  }
  const job = jobs.get(jobId);
  if (!job) {
    throw new Error(`Unknown job_id: ${jobId}`);
  }
  if (job.status !== 'running') {
    return {
      cancelled: false,
      reason: `Job is already in terminal state: ${job.status}`,
      ...serializeJob(job, false),
    };
  }

  job.status = 'cancelled';
  job.error = 'Cancelled by caller';
  const child = runningChildren.get(jobId);
  killProcessTree(child?.pid || job.pid);
  persistJob(job);

  return {
    cancelled: true,
    ...serializeJob(job, false),
  };
}

export function findCwdForThread(threadId) {
  for (const job of jobs.values()) {
    if (job.thread_id === threadId && job.cwd && fs.existsSync(job.cwd)) {
      return job.cwd;
    }
  }
  return null;
}

export function shutdownAllRunningJobs() {
  for (const [jobId, child] of runningChildren.entries()) {
    const job = jobs.get(jobId);
    if (job && job.status === 'running') {
      job.status = 'cancelled';
      job.ended_at = nowIso();
      job.error = 'MCP server shutting down';
      persistJob(job);
    }
    killProcessTree(child?.pid);
  }
  runningChildren.clear();
}
