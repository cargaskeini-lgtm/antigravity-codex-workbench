import {
  buildBackendDevPrompt,
  buildTestPrompt,
  cancelJob,
  checkCodexHealth,
  findCwdForThread,
  getJobResult,
  getJobStatus,
  loadPersistedJobs,
  runCodexJob,
} from './codex-runner.mjs';

loadPersistedJobs();

function parseArgs(argv) {
  const cmd = argv[0];
  const flags = {};
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      flags[key] = true;
    } else {
      if (flags[key] !== undefined) {
        flags[key] = Array.isArray(flags[key]) ? [...flags[key], next] : [flags[key], next];
      } else {
        flags[key] = next;
      }
      i++;
    }
  }
  return { cmd, flags };
}

function asArray(v) {
  if (!v) return [];
  return Array.isArray(v) ? v : [v];
}

async function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  let result;

  switch (cmd) {
    case 'health':
      result = checkCodexHealth();
      break;

    case 'backend-dev': {
      const prompt = buildBackendDevPrompt({
        task: flags.task,
        scope: asArray(flags.scope),
        constraints: asArray(flags.constraint),
        verify_commands: asArray(flags.verify),
      });
      result = await runCodexJob({
        kind: 'backend_dev',
        cwd: flags.cwd || process.cwd(),
        task: flags.task,
        prompt,
        sandbox: flags.sandbox || 'workspace-write',
        model: flags.model,
        effort: flags.effort || 'high',
        worktree: Boolean(flags.worktree),
        disable_codex_mcp: Boolean(flags['disable-codex-mcp']),
        async: false,
        timeout_sec: flags.timeout ? Number(flags.timeout) : 600,
      });
      break;
    }

    case 'test': {
      const mode = flags.mode || 'run_and_report';
      const prompt = buildTestPrompt({
        task: flags.task,
        mode,
        test_commands: asArray(flags['test-cmd']),
        target_paths: asArray(flags.target),
      });
      result = await runCodexJob({
        kind: 'test',
        cwd: flags.cwd || process.cwd(),
        task: flags.task,
        prompt,
        sandbox: flags.sandbox || 'workspace-write',
        model: flags.model,
        effort: flags.effort || 'high',
        disable_codex_mcp: Boolean(flags['disable-codex-mcp']),
        async: false,
        timeout_sec: flags.timeout ? Number(flags.timeout) : 600,
      });
      break;
    }

    case 'review':
      result = await runCodexJob({
        kind: 'review',
        cwd: flags.cwd || process.cwd(),
        prompt: flags.prompt,
        base: flags.base,
        commit: flags.commit,
        title: flags.title,
        uncommitted: flags.uncommitted === 'false' ? false : undefined,
        sandbox: 'read-only',
        model: flags.model,
        effort: flags.effort || 'high',
        async: false,
        timeout_sec: flags.timeout ? Number(flags.timeout) : 600,
      });
      break;

    case 'resume':
      result = await runCodexJob({
        kind: 'resume',
        cwd: flags.cwd || findCwdForThread(flags['thread-id']) || process.cwd(),
        thread_id: flags['thread-id'],
        prompt: flags.prompt,
        model: flags.model,
        effort: flags.effort || 'high',
        async: false,
        timeout_sec: flags.timeout ? Number(flags.timeout) : 600,
      });
      break;

    case 'status':
      result = await getJobStatus(flags['job-id'], flags.wait ? Number(flags.wait) : 0);
      break;

    case 'result':
      result = getJobResult(flags['job-id']);
      break;

    case 'cancel':
      result = cancelJob(flags['job-id']);
      break;

    default:
      console.error(
        'Usage: node codex-cli.mjs <health|backend-dev|test|review|resume|status|result|cancel> [--cwd DIR] [--task TEXT] ...',
      );
      process.exit(2);
  }

  console.log(JSON.stringify(result, null, 2));
}

main().catch((err) => {
  console.error(JSON.stringify({ error: err.message }, null, 2));
  process.exit(1);
});
