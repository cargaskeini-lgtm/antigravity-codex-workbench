import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MAX_BYTES = 16 * 1024;
const MAX_FILE = 8 * 1024 * 1024;
const bytes = value => Buffer.byteLength(JSON.stringify(value));

function git(cwd, args) {
  // Use -C so Windows does not look for git.exe in the target project.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  const result = spawnSync('git', [
    '--no-pager', '--no-optional-locks', '--literal-pathspecs', '-C', cwd,
    '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false',
    '-c', 'core.bigFileThreshold=' + MAX_FILE,
    ...args,
  ], {
    cwd: import.meta.dirname, windowsHide: true, shell: false, timeout: 30000,
    maxBuffer: 256 * 1024, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1',
      GIT_LFS_SKIP_SMUDGE: '1' },
  });
  const ok = !result.error && result.status === 0;
  return { ok, text: ok || result.error?.code === 'ENOBUFS' ? result.stdout || '' : '' };
}

const statusArgs = ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all',
  '--ignore-submodules=none', '--'];
const gitRoot = cwd => git(cwd, ['rev-parse', '--show-toplevel']).text.trimEnd();
const gitHead = cwd => git(cwd, ['rev-parse', '--verify', 'HEAD^{commit}']).text.trim();

export function createTrial(cwd, taskId) {
  if (typeof taskId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(taskId)) {
    throw new Error('Invalid trial task ID.');
  }
  const root = fs.realpathSync.native(cwd);
  const top = gitRoot(root);
  if (!top || path.relative(root, fs.realpathSync.native(top)) || path.dirname(root) === root) {
    throw new Error('A trial requires a Git project root with a writable parent directory.');
  }
  const head = gitHead(root);
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head)) {
    throw new Error('A trial requires an existing Git commit.');
  }
  const status = git(root, [...statusArgs, '.']);
  if (!status.ok || status.text) {
    throw new Error('A trial requires a clean Git worktree, including staged and untracked files.');
  }
  const dir = fs.mkdtempSync(path.join(path.dirname(root), 'codex-trial-' + taskId.slice(0, 24) + '-'));
  if (!git(root, ['worktree', 'add', '--detach', '--', dir, head]).ok) {
    throw new Error('Failed to create a detached trial. Check the reserved path: ' + dir);
  }
  return dir;
}

// Check each component, including junctions, before opening any requested artifact.
const sensitive = /^(?:\.git|\.ssh|\.aws|\.azure|\.gnupg|\.kube|\.codex|\.docker|\.env.*|\.npmrc|\.pypirc|\.netrc|_netrc|id_(?:rsa|dsa|ecdsa|ed25519).*|.*\.(?:key|pem|p12|pfx|kdbx|jks))$|(?:secret|credential|password|passwd|private[-_]?key|api[-_]?key|token|auth\.json)/i;

function inspect(root, requested) {
  if (typeof requested !== 'string' || !requested || requested.length > 2048 || requested.includes('\0')) {
    return { skipped: 'invalid' };
  }
  const file = path.resolve(root, requested);
  const rel = path.relative(root, file);
  if (path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep) || rel.includes(':')) {
    return { skipped: 'outside' };
  }
  const parts = rel ? rel.split(path.sep) : [];
  if (parts.some(p => sensitive.test(p) || /[. ]$/.test(p) || /~\d/.test(p))) {
    return { skipped: 'sensitive or ambiguous' };
  }
  let current = root;
  let st;
  for (const part of parts) {
    current = path.join(current, part);
    st = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!st) return { skipped: 'missing' };
    if (st.isSymbolicLink()) return { skipped: 'link' };
  }
  if (!st || st.isDirectory()) return { skipped: 'directory' };
  if (!st.isFile() || st.nlink !== 1 || path.relative(file, fs.realpathSync.native(file))) {
    return { skipped: 'special or linked' };
  }
  if (st.size > MAX_FILE) return { skipped: 'large', size: st.size };
  return { st, file };
}

function artifact(root, requested, budget) {
  try {
    const info = inspect(root, requested);
    if (info.skipped) return info;
    const { st, file } = info;
    if (st.size > budget.remaining) return { skipped: 'budget', size: st.size };
    budget.remaining -= st.size;
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      const current = fs.fstatSync(fd);
      if (current.dev !== st.dev || current.ino !== st.ino || current.nlink !== 1 ||
          current.size !== st.size || !current.isFile()) return { skipped: 'changed' };
      const data = Buffer.alloc(st.size);
      if (fs.readSync(fd, data) !== st.size || fs.fstatSync(fd).mtimeMs !== st.mtimeMs) {
        return { skipped: 'changed' };
      }
      return { size: st.size, mtime_ms: st.mtimeMs, sha256: createHash('sha256').update(data).digest('hex') };
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { skipped: 'unavailable' };
  }
}

function gitSnapshot(root, scope, limit) {
  const top = gitRoot(root);
  if (!top) return null;
  const head = gitHead(root) || null;
  const out = { head, status: [], diff_stat: '', diff: '', truncated: false };
  // Restrict Git before collecting output so a peer cannot consume the status budget.
  // Only an explicitly empty scope requests all paths. Git treats no pathspec as all.
  const paths = new Set();
  if (Array.isArray(scope)) {
    if (!scope.length) paths.add('.');
    if (scope.length > 100) out.truncated = true;
    for (const requested of scope.slice(0, 100)) {
      try {
        const { skipped } = inspect(root, requested);
        if (!skipped || ['directory', 'missing', 'large'].includes(skipped)) {
          paths.add(path.relative(root, path.resolve(root, requested)) || '.');
          continue;
        }
      } catch { /* Skip inaccessible targets without broadening the scope. */ }
      out.truncated = true;
    }
  }
  if (!paths.size) return { ...out, truncated: true };
  const status = git(root, [...statusArgs, ...paths]);
  if (!status.ok) out.truncated = true;
  const tracked = [];
  let pathBytes = 0;
  let remaining = 32 * 1024 * 1024;
  for (const item of status.text.split('\0').slice(0, -1)) {
    const name = path.relative(root, path.join(top, item.slice(3)));
    const entry = item.slice(0, 3) + name.split(path.sep).join('/');
    pathBytes += bytes(entry) + 1;
    if (pathBytes > 4096 || out.status.length >= 128) {
      out.truncated = true;
      break;
    }
    out.status.push(entry);
    if (item.startsWith('??')) continue;
    let info;
    try { info = inspect(root, name); } catch { info = { skipped: 'unavailable' }; }
    if ((info.skipped && info.skipped !== 'missing') || info.st?.size > remaining) {
      out.truncated = true;
      continue;
    }
    remaining -= info.st?.size || 0;
    tracked.push(name);
  }
  if (!tracked.length) return out;
  // For an unborn branch, compare against an empty tree without writing a Git object.
  const baseline = head || git(root, ['hash-object', '-t', 'tree', '--stdin']).text.trim();
  const diff = option => git(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-color',
    '--ignore-submodules=all', '--no-renames', '--relative', option, baseline, '--', ...tracked]);
  for (const [key, option] of [['diff_stat', '--stat'], ['diff', '--unified=1']]) {
    const result = diff(option);
    let text = result.text;
    if (key === 'diff') {
      // Withhold the entire excerpt when it appears to contain inline credentials.
      if (/(?:password|secret|token|api[-_]?key|authorization)\s*["']?\s*[:=]|-----BEGIN .*PRIVATE KEY|(?:sk-|ghp_)[\w-]{16,}/i.test(text)) {
        text = '[sensitive diff omitted]';
        out.truncated = true;
      }
    }
    const available = Math.min(key === 'diff_stat' ? 2048 : limit, limit - bytes(out));
    if (!result.ok || bytes(text) > available) out.truncated = true;
    text = text.slice(0, available);
    while (text && bytes(text) > available) text = text.slice(0, Math.floor(text.length * 0.8));
    out[key] = text;
  }
  return out;
}

export function snapshot(cwd, scope = []) {
  const root = fs.realpathSync.native(cwd);
  const out = { git: null, artifacts: [], truncated: false };
  const budget = { remaining: 32 * 1024 * 1024 };
  for (const requested of Array.isArray(scope) ? scope : []) {
    if (typeof requested !== 'string' || requested.length > 2048 || out.artifacts.length >= 32 ||
        bytes(out.artifacts) + bytes(requested) + 200 > 6144) {
      out.truncated = true;
      break;
    }
    out.artifacts.push({ path: requested, ...artifact(root, requested, budget) });
  }
  out.git = gitSnapshot(root, scope, MAX_BYTES - bytes(out) - 32);
  if (out.git?.truncated) out.truncated = true;
  return out;
}
