import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = path.resolve(__dirname, '..');
const SERVER_PATH = path.join(__dirname, 'codex-mcp-server.mjs');

class McpTestClient {
  constructor() {
    this.nextId = 1;
    this.pending = new Map();
    this.stderr = '';
    this.buf = '';
    this.proc = spawn(process.execPath, [SERVER_PATH], {
      cwd: __dirname,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => {
      this.buf += chunk;
      let idx;
      while ((idx = this.buf.indexOf('\n')) !== -1) {
        const line = this.buf.slice(0, idx).trim();
        this.buf = this.buf.slice(idx + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.id !== undefined && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(`RPC error ${msg.error.code}: ${msg.error.message}`));
          else resolve(msg.result);
        }
      }
    });
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (c) => {
      this.stderr += c;
    });
  }

  request(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`, 'utf8');
    });
  }

  notify(method, params = {}) {
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`, 'utf8');
  }

  async callTool(name, args = {}) {
    const res = await this.request('tools/call', { name, arguments: args });
    const text = res.content?.[0]?.text || '{}';
    return { isError: Boolean(res.isError), data: JSON.parse(text) };
  }

  async close() {
    this.proc.stdin.end();
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        this.proc.kill();
        resolve();
      }, 2000);
      this.proc.once('close', () => {
        clearTimeout(t);
        resolve();
      });
    });
  }
}

async function run() {
  // 1. Validate plugin JSON files
  const pluginJson = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'plugin.json'), 'utf8'));
  const mcpJson = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'mcp_config.json'), 'utf8'));
  assert.equal(pluginJson.name, 'local-codex');
  assert.ok(mcpJson.mcpServers?.bridge?.command);
  console.log('[PASS] plugin.json and mcp_config.json valid');

  const client = new McpTestClient();
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'local-codex-e2e-'));

  try {
    // 2. MCP handshake & tools/list
    const init = await client.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'self-test', version: '1.0.0' },
    });
    assert.equal(init.protocolVersion, '2025-03-26');
    assert.equal(init.serverInfo.name, 'local-codex-bridge');
    client.notify('notifications/initialized', {});
    await client.request('ping', {});

    const toolList = await client.request('tools/list', {});
    const toolNames = toolList.tools.map((t) => t.name);
    for (const expected of [
      'codex_health',
      'codex_backend_dev',
      'codex_test',
      'codex_review',
      'codex_resume',
      'codex_job_status',
      'codex_job_result',
      'codex_job_cancel',
    ]) {
      assert.ok(toolNames.includes(expected), `Missing tool: ${expected}`);
    }
    console.log(`[PASS] MCP handshake & tools/list (${toolNames.length} tools)`);

    // 3. Health check
    const health = await client.callTool('codex_health');
    assert.equal(health.isError, false);
    assert.equal(health.data.healthy, true, `Health check failed: ${JSON.stringify(health.data)}`);
    console.log(`[PASS] codex_health: ${health.data.version} | ${health.data.login_status} | model=${health.data.config.model}`);

    // 4. Error resilience test (invalid cwd should return isError without crashing server)
    const badRes = await client.callTool('codex_backend_dev', {
      cwd: path.join(tmpRepo, 'does-not-exist'),
      task: 'noop',
    });
    assert.equal(badRes.isError, true);
    assert.match(badRes.data.error, /does not exist/i);
    console.log('[PASS] invalid cwd returns structured isError cleanly');

    // 5. Prepare temp Git repo for real backend-dev + async job + test + review E2E
    spawnSync('git', ['init'], { cwd: tmpRepo, windowsHide: true });
    spawnSync('git', ['config', 'user.email', 'test@local.dev'], { cwd: tmpRepo, windowsHide: true });
    spawnSync('git', ['config', 'user.name', 'Local Test'], { cwd: tmpRepo, windowsHide: true });
    fs.writeFileSync(
      path.join(tmpRepo, 'package.json'),
      JSON.stringify({ name: 'codex-e2e-demo', type: 'module', scripts: { test: 'node --test' } }, null, 2),
      'utf8',
    );
    spawnSync('git', ['add', '.'], { cwd: tmpRepo, windowsHide: true });
    spawnSync('git', ['commit', '-m', 'init'], { cwd: tmpRepo, windowsHide: true });

    // 6. Async backend development job
    const t0 = Date.now();
    const devStart = await client.callTool('codex_backend_dev', {
      cwd: tmpRepo,
      task: 'Create src/math.mjs exporting add(a, b) and divide(a, b) where divide throws Error("Division by zero") when b === 0.',
      scope: ['src/math.mjs'],
      effort: 'low',
      disable_codex_mcp: true,
      async: true,
      timeout_sec: 120,
    });
    assert.equal(devStart.isError, false);
    assert.equal(devStart.data.accepted, true);
    assert.ok(devStart.data.job_id);
    console.log(`[PASS] async codex_backend_dev started in ${Date.now() - t0}ms (job_id=${devStart.data.job_id})`);

    // Poll with wait_sec until terminal
    let status;
    for (let i = 0; i < 6; i++) {
      const st = await client.callTool('codex_job_status', { job_id: devStart.data.job_id, wait_sec: 25 });
      status = st.data;
      if (status.status !== 'running') break;
    }
    assert.equal(status.status, 'completed', `Backend job did not complete: ${JSON.stringify(status)}`);

    const devResult = await client.callTool('codex_job_result', { job_id: devStart.data.job_id });
    assert.equal(devResult.isError, false);
    assert.ok(devResult.data.thread_id, 'Expected thread_id');
    assert.ok(fs.existsSync(path.join(tmpRepo, 'src', 'math.mjs')), 'Expected src/math.mjs to be created');
    console.log(
      `[PASS] backend_dev completed (thread_id=${devResult.data.thread_id}, elapsed=${devResult.data.elapsed_ms}ms, git_changes=${devResult.data.git_changes?.changed_during_job?.length ?? 0})`,
    );

    // 7. Sync testing job (write_tests)
    const testRes = await client.callTool('codex_test', {
      cwd: tmpRepo,
      mode: 'write_tests',
      task: 'Write Node built-in test file test/math.test.mjs covering add and divide including division by zero, and run `npm test`.',
      target_paths: ['src/math.mjs', 'test/math.test.mjs'],
      test_commands: ['npm test'],
      effort: 'low',
      disable_codex_mcp: true,
      timeout_sec: 120,
    });
    assert.equal(testRes.isError, false, `codex_test failed: ${JSON.stringify(testRes.data)}`);
    assert.equal(testRes.data.status, 'completed');
    assert.ok(fs.existsSync(path.join(tmpRepo, 'test', 'math.test.mjs')), 'Expected test/math.test.mjs');

    // Independently execute node --test to verify Codex's generated code + tests truly pass
    const independentRun = spawnSync('node', ['--test'], { cwd: tmpRepo, encoding: 'utf8', windowsHide: true });
    assert.equal(independentRun.status, 0, `Independent node --test failed:\n${independentRun.stdout}\n${independentRun.stderr}`);
    console.log(`[PASS] codex_test write_tests + independent node --test passed (elapsed=${testRes.data.elapsed_ms}ms)`);

    // 8. Read-only code review check
    const revRes = await client.callTool('codex_review', {
      cwd: tmpRepo,
      uncommitted: true,
      effort: 'low',
      timeout_sec: 120,
    });
    assert.equal(revRes.isError, false, `codex_review failed: ${JSON.stringify(revRes.data)}`);
    assert.equal(revRes.data.status, 'completed');
    assert.ok(revRes.data.final_message.length > 0);
    console.log(`[PASS] codex_review completed (elapsed=${revRes.data.elapsed_ms}ms)`);

    if (client.stderr.trim()) {
      console.log(`[INFO] server stderr:\n${client.stderr.trim()}`);
    }
    console.log('\nALL E2E TESTS PASSED!');
  } finally {
    await client.close();
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
