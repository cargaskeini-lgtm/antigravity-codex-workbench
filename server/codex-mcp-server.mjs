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
  shutdownAllRunningJobs,
} from './codex-runner.mjs';

import { managerTools, manage } from './manager.mjs';

const SERVER_INFO = {
  name: 'local-codex-bridge',
  version: '3.0.0',
};

const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  '2024-11-05',
  '2025-03-26',
  '2025-06-18',
  '2025-11-25',
]);

const SERVER_INSTRUCTIONS = [
  'For Codex delegation, use codex_assign, poll codex_inspect, and personally verify the deliverable before codex_decide. Require current review_id and PASS | method | observation per criterion for approval. Never bypass gates. REVISE resumes the original thread. For disputed results use codex_resolve. Do not use legacy tools to bypass the manager or replace Gemini review.',
  'Local Codex bridge exposing the locally installed and authenticated OpenAI Codex CLI.',
  'Use `codex_backend_dev` to delegate backend/server-side engineering (APIs, services, DB, refactoring, bug fixes).',
  'Use `codex_test` to write, execute, and diagnose automated tests (modes: run_and_report, write_tests, fix_and_verify).',
  'Use `codex_review` for read-only code review of uncommitted changes, commits, or branch diffs.',
  'Set `async: true` on any execution tool to launch it in the background while continuing other work, then inspect with `codex_job_status` / `codex_job_result` or iterate via `codex_resume`.',
].join(' ');

const TOOLS = [
  ...managerTools,
  {
    name: 'codex_health',
    description:
      'Check local Codex CLI binary discovery, version, ChatGPT/API auth status, active model config, and background job status.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'codex_backend_dev',
    description:
      'Delegate a backend development task (API routes, services, data layer, workers, config, refactoring, bug fixes) to local Codex. Supports both synchronous execution and background async execution (`async: true`).',
    inputSchema: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          description: 'Detailed backend engineering requirement, expected behavior, and acceptance criteria.',
        },
        cwd: {
          type: 'string',
          description: 'Absolute path to the target project/repository root directory.',
        },
        scope: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of backend files or directories owned by Codex for this task.',
        },
        constraints: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional architecture, API contract, or non-modification constraints (e.g., do not touch frontend/).',
        },
        verify_commands: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional build, lint, or test commands Codex should run after implementing.',
        },
        sandbox: {
          type: 'string',
          enum: ['read-only', 'workspace-write', 'danger-full-access'],
          description: 'Codex sandbox mode. Defaults to "workspace-write".',
        },
        model: {
          type: 'string',
          description: 'Optional model override. Omit to use ~/.codex/config.toml default.',
        },
        effort: {
          type: 'string',
          enum: ['low', 'medium', 'high', 'xhigh'],
          description: 'Reasoning effort level. Defaults to "high".',
        },
        add_dirs: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional additional writable directories alongside cwd.',
        },
        worktree: {
          type: 'boolean',
          description: 'Run Codex in a new managed Git worktree (requires cwd to be a Git repo). Defaults to false.',
        },
        disable_codex_mcp: {
          type: 'boolean',
          description: 'Disable extra desktop MCP servers (plaud, blender) inside Codex for faster headless runs. Defaults to false.',
        },
        async: {
          type: 'boolean',
          description: 'If true, start Codex in the background and return a job_id immediately. Defaults to false.',
        },
        timeout_sec: {
          type: 'integer',
          minimum: 15,
          maximum: 3600,
          description: 'Maximum execution time in seconds. Defaults to 600.',
        },
      },
      required: ['task', 'cwd'],
      additionalProperties: false,
    },
  },
  {
    name: 'codex_test',
    description:
      'Delegate testing, regression verification, test authoring, or test failure diagnosis/fixing to local Codex. Supports synchronous and background async execution (`async: true`).',
    inputSchema: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          description: 'What to test, verify, reproduce, or write tests for.',
        },
        cwd: {
          type: 'string',
          description: 'Absolute path to the target project/repository root directory.',
        },
        mode: {
          type: 'string',
          enum: ['run_and_report', 'write_tests', 'fix_and_verify'],
          description:
            'run_and_report (default): run tests & diagnose without editing production code; write_tests: author & run new tests; fix_and_verify: reproduce, fix root cause, and re-run until verified.',
        },
        test_commands: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional exact test commands to run (e.g., ["pytest -q", "npm test"]).',
        },
        target_paths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional files, modules, or endpoints under test.',
        },
        sandbox: {
          type: 'string',
          enum: ['read-only', 'workspace-write', 'danger-full-access'],
          description: 'Codex sandbox mode. Defaults to "workspace-write" (needed by most test runners for cache/temp files).',
        },
        model: {
          type: 'string',
          description: 'Optional model override. Omit to use ~/.codex/config.toml default.',
        },
        effort: {
          type: 'string',
          enum: ['low', 'medium', 'high', 'xhigh'],
          description: 'Reasoning effort level. Defaults to "high".',
        },
        add_dirs: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional additional writable directories alongside cwd.',
        },
        disable_codex_mcp: {
          type: 'boolean',
          description: 'Disable extra desktop MCP servers inside Codex for faster runs. Defaults to false.',
        },
        async: {
          type: 'boolean',
          description: 'If true, start testing in the background and return a job_id immediately. Defaults to false.',
        },
        timeout_sec: {
          type: 'integer',
          minimum: 15,
          maximum: 3600,
          description: 'Maximum execution time in seconds. Defaults to 600.',
        },
      },
      required: ['task', 'cwd'],
      additionalProperties: false,
    },
  },
  {
    name: 'codex_review',
    description:
      'Run a non-interactive read-only code review using local Codex (`codex exec review`) against uncommitted changes, a base branch, or a specific commit.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: {
          type: 'string',
          description: 'Absolute path to the target Git repository root.',
        },
        uncommitted: {
          type: 'boolean',
          description: 'Review staged, unstaged, and untracked changes. Default true when base and commit are omitted.',
        },
        base: {
          type: 'string',
          description: 'Review changes against this base branch (e.g., "main").',
        },
        commit: {
          type: 'string',
          description: 'Review changes introduced by a specific commit SHA.',
        },
        title: {
          type: 'string',
          description: 'Optional title displayed in the review summary.',
        },
        prompt: {
          type: 'string',
          description: 'Optional custom focus instructions for the review (e.g., security, concurrency, API compatibility).',
        },
        model: {
          type: 'string',
          description: 'Optional model override.',
        },
        effort: {
          type: 'string',
          enum: ['low', 'medium', 'high', 'xhigh'],
          description: 'Reasoning effort level. Defaults to "high".',
        },
        async: {
          type: 'boolean',
          description: 'Run review in the background and return job_id immediately. Defaults to false.',
        },
        timeout_sec: {
          type: 'integer',
          minimum: 15,
          maximum: 3600,
          description: 'Maximum execution time in seconds. Defaults to 600.',
        },
      },
      required: ['cwd'],
      additionalProperties: false,
    },
  },
  {
    name: 'codex_resume',
    description:
      'Resume a previous local Codex thread (`codex exec resume <thread_id>`) to send follow-up instructions, fixes, or verification requests while preserving full session context.',
    inputSchema: {
      type: 'object',
      properties: {
        thread_id: {
          type: 'string',
          description: 'Codex thread_id returned by a previous codex_backend_dev / codex_test / codex_review call.',
        },
        prompt: {
          type: 'string',
          description: 'Follow-up instruction to send to the existing Codex thread.',
        },
        cwd: {
          type: 'string',
          description: 'Optional working directory. Auto-reuses the original job cwd if omitted.',
        },
        model: {
          type: 'string',
          description: 'Optional model override for the resumed turn.',
        },
        effort: {
          type: 'string',
          enum: ['low', 'medium', 'high', 'xhigh'],
          description: 'Reasoning effort level. Defaults to "high".',
        },
        async: {
          type: 'boolean',
          description: 'Run resumed turn in the background. Defaults to false.',
        },
        timeout_sec: {
          type: 'integer',
          minimum: 15,
          maximum: 3600,
          description: 'Maximum execution time in seconds. Defaults to 600.',
        },
      },
      required: ['thread_id', 'prompt'],
      additionalProperties: false,
    },
  },
  {
    name: 'codex_job_status',
    description:
      'List all tracked background/recent Codex jobs, or inspect live progress and recent events of a specific job_id (optionally waiting up to 60 seconds for completion).',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: {
          type: 'string',
          description: 'Specific job_id to inspect. Omit to list recent and active jobs.',
        },
        wait_sec: {
          type: 'integer',
          minimum: 0,
          maximum: 60,
          description: 'Optional seconds to wait for the job to complete before returning status (0-60).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'codex_job_result',
    description:
      'Retrieve the complete result of a Codex job, including final_message, thread_id, commands_run, files_changed, git_changes, usage, and diagnostics.',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: {
          type: 'string',
          description: 'The job_id returned by an async Codex tool call.',
        },
      },
      required: ['job_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'codex_job_cancel',
    description: 'Terminate a running background Codex job and its child process tree.',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: {
          type: 'string',
          description: 'The job_id of the running Codex job to cancel.',
        },
      },
      required: ['job_id'],
      additionalProperties: false,
    },
  },
];

async function handleToolCall(name, args = {}) {
  if (managerTools.some(t => t.name === name)) return manage(name, args);
  switch (name) {
    case 'codex_health':
      return checkCodexHealth();

    case 'codex_backend_dev': {
      const prompt = buildBackendDevPrompt({
        task: args.task,
        scope: args.scope,
        constraints: args.constraints,
        verify_commands: args.verify_commands,
      });
      return runCodexJob({
        kind: 'backend_dev',
        cwd: args.cwd,
        task: args.task,
        prompt,
        sandbox: args.sandbox || 'workspace-write',
        model: args.model,
        effort: args.effort || 'high',
        add_dirs: args.add_dirs,
        worktree: Boolean(args.worktree),
        disable_codex_mcp: Boolean(args.disable_codex_mcp),
        async: Boolean(args.async),
        timeout_sec: args.timeout_sec,
      });
    }

    case 'codex_test': {
      const mode = args.mode || 'run_and_report';
      const prompt = buildTestPrompt({
        task: args.task,
        mode,
        test_commands: args.test_commands,
        target_paths: args.target_paths,
      });
      return runCodexJob({
        kind: 'test',
        cwd: args.cwd,
        task: args.task,
        prompt,
        sandbox: args.sandbox || 'workspace-write',
        model: args.model,
        effort: args.effort || 'high',
        add_dirs: args.add_dirs,
        disable_codex_mcp: Boolean(args.disable_codex_mcp),
        async: Boolean(args.async),
        timeout_sec: args.timeout_sec,
      });
    }

    case 'codex_review': {
      return runCodexJob({
        kind: 'review',
        cwd: args.cwd,
        task: args.prompt || `Review (${args.base ? `base:${args.base}` : args.commit ? `commit:${args.commit}` : 'uncommitted'})`,
        prompt: args.prompt,
        uncommitted: args.uncommitted,
        base: args.base,
        commit: args.commit,
        title: args.title,
        sandbox: 'read-only',
        model: args.model,
        effort: args.effort || 'high',
        async: Boolean(args.async),
        timeout_sec: args.timeout_sec,
      });
    }

    case 'codex_resume': {
      const cwd = args.cwd || findCwdForThread(args.thread_id) || process.cwd();
      return runCodexJob({
        kind: 'resume',
        cwd,
        thread_id: args.thread_id,
        task: args.prompt,
        prompt: args.prompt,
        model: args.model,
        effort: args.effort || 'high',
        async: Boolean(args.async),
        timeout_sec: args.timeout_sec,
      });
    }

    case 'codex_job_status':
      return getJobStatus(args.job_id, args.wait_sec);

    case 'codex_job_result':
      return getJobResult(args.job_id);

    case 'codex_job_cancel':
      return cancelJob(args.job_id);

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// --- JSON-RPC 2.0 stdio transport (NDJSON default + Content-Length auto-detect) ---

let useContentLength = false;

function sendMessage(msg) {
  const payload = JSON.stringify(msg);
  if (useContentLength) {
    const len = Buffer.byteLength(payload, 'utf8');
    process.stdout.write(`Content-Length: ${len}\r\n\r\n${payload}`);
  } else {
    process.stdout.write(`${payload}\n`);
  }
}

function sendResult(id, result) {
  sendMessage({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  sendMessage({ jsonrpc: '2.0', id, error });
}

async function handleRequest(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;

  // Notifications have no id
  if (id === undefined || id === null) {
    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return;
    }
    return;
  }

  try {
    if (method === 'initialize') {
      const requestedVersion = params?.protocolVersion;
      const negotiatedVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requestedVersion)
        ? requestedVersion
        : '2025-03-26';
      sendResult(id, {
        protocolVersion: negotiatedVersion,
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: SERVER_INFO,
        instructions: SERVER_INSTRUCTIONS,
      });
      return;
    }

    if (method === 'ping') {
      sendResult(id, {});
      return;
    }

    if (method === 'tools/list') {
      sendResult(id, { tools: TOOLS });
      return;
    }

    if (method === 'resources/list') {
      sendResult(id, { resources: [] });
      return;
    }

    if (method === 'prompts/list') {
      sendResult(id, { prompts: [] });
      return;
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      try {
        const result = await handleToolCall(toolName, toolArgs);
        const failed =
          result &&
          typeof result === 'object' &&
          (result.status === 'failed' || result.status === 'timed_out' || result.healthy === false);
        sendResult(id, {
          content: [
            {
              type: 'text',
              text: JSON.stringify(result, null, 2),
            },
          ],
          isError: Boolean(failed && toolName !== 'codex_health'),
        });
      } catch (err) {
        sendResult(id, {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  error: err instanceof Error ? err.message : String(err),
                  tool: toolName,
                },
                null,
                2,
              ),
            },
          ],
          isError: true,
        });
      }
      return;
    }

    sendError(id, -32601, `Method not found: ${method}`);
  } catch (err) {
    sendError(id, -32603, err instanceof Error ? err.message : String(err));
  }
}

loadPersistedJobs();

let inputBuffer = Buffer.alloc(0);

function drainBuffer() {
  while (inputBuffer.length > 0) {
    // Strip leading whitespace / blank lines between frames
    let start = 0;
    while (start < inputBuffer.length && (inputBuffer[start] === 0x0d || inputBuffer[start] === 0x0a)) {
      start++;
    }
    if (start > 0) {
      inputBuffer = inputBuffer.subarray(start);
      if (inputBuffer.length === 0) return;
    }

    const prefix = inputBuffer.subarray(0, Math.min(32, inputBuffer.length)).toString('ascii');
    if (/^Content-Length:/i.test(prefix)) {
      useContentLength = true;
      const headerEnd = inputBuffer.indexOf('\r\n\r\n');
      const altHeaderEnd = headerEnd === -1 ? inputBuffer.indexOf('\n\n') : headerEnd;
      const sepLen = headerEnd !== -1 ? 4 : 2;
      if (altHeaderEnd === -1) return;

      const headerStr = inputBuffer.subarray(0, altHeaderEnd).toString('ascii');
      const match = headerStr.match(/Content-Length:\s*(\d+)/i);
      if (!match) {
        inputBuffer = inputBuffer.subarray(altHeaderEnd + sepLen);
        continue;
      }
      const bodyLen = Number.parseInt(match[1], 10);
      const totalLen = altHeaderEnd + sepLen + bodyLen;
      if (inputBuffer.length < totalLen) return;

      const body = inputBuffer.subarray(altHeaderEnd + sepLen, totalLen).toString('utf8');
      inputBuffer = inputBuffer.subarray(totalLen);
      dispatchRawJson(body);
      continue;
    }

    // Standard MCP stdio NDJSON framing
    const nlIdx = inputBuffer.indexOf(0x0a);
    if (nlIdx === -1) return;

    const line = inputBuffer.subarray(0, nlIdx).toString('utf8').trim();
    inputBuffer = inputBuffer.subarray(nlIdx + 1);
    if (line) dispatchRawJson(line);
  }
}

function dispatchRawJson(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    process.stderr.write(`[local-codex-bridge] Invalid JSON input: ${err.message}\n`);
    return;
  }

  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      void handleRequest(item);
    }
  } else {
    void handleRequest(parsed);
  }
}

process.stdin.on('data', (chunk) => {
  inputBuffer = Buffer.concat([inputBuffer, chunk]);
  drainBuffer();
});

process.stdin.on('end', () => {
  shutdownAllRunningJobs();
  process.exit(0);
});

process.on('SIGINT', () => {
  shutdownAllRunningJobs();
  process.exit(0);
});

process.on('SIGTERM', () => {
  shutdownAllRunningJobs();
  process.exit(0);
});

process.on('uncaughtException', (err) => {
  process.stderr.write(`[local-codex-bridge] Uncaught exception: ${err.stack || err.message}\n`);
});

process.on('unhandledRejection', (reason) => {
  process.stderr.write(`[local-codex-bridge] Unhandled rejection: ${String(reason)}\n`);
});
