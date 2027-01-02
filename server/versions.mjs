import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const MAX_FILE = 16 * 1024 * 1024;
const MAX_TOTAL = 64 * 1024 * 1024;
const MAX_FILES = 100;
const sensitive = /^(?:\.git|\.ssh|\.aws|\.azure|\.gnupg|\.kube|\.codex|\.docker|\.env.*|\.npmrc|\.pypirc|\.netrc|_netrc|id_(?:rsa|dsa|ecdsa|ed25519).*|.*\.(?:key|pem|p12|pfx|kdbx|jks))$|secret|credential|password|passwd|private[-_]?key|api[-_]?key|token|auth\.json/i;
const device = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i;
const hash = data => createHash('sha256').update(data).digest('hex');
const fold = value => process.platform === 'win32' ? value.toLowerCase() : value;
function check(ok, message) {
  if (!ok) throw new Error(message);
}

function relative(value) {
  check(typeof value === 'string' && value.length && value.length <= 2048 &&
    !/^[\\/]|[\x00-\x1f:*?"<>|]/.test(value), 'invalid path');
  const parts = value.split(/[\\/]/).filter(p => p && p !== '.');
  check(parts.every(p => !/[. ]$|~\d/.test(p) && !device.test(p)), 'ambiguous or outside path');
  return parts.join('/') || '.';
}

function normalized(paths) {
  const names = [];
  for (const p of paths) {
    try { names.push(fold(relative(p))); }
    catch { /* Invalid entries never grant access. */ }
  }
  return names;
}

function allowed(scope) {
  const roots = normalized(scope);
  return file => {
    const name = fold(file);
    return roots.some(root => root === '.' || name === root || name.startsWith(root + '/'));
  };
}

function directory(dir, create = false) {
  const abs = path.resolve(dir);
  const root = path.parse(abs).root;
  let current = root;
  for (const part of abs.slice(root.length).split(path.sep)) {
    if (!part) continue;
    current = path.join(current, part);
    if (create && !fs.existsSync(current)) fs.mkdirSync(current);
    const st = fs.lstatSync(current);
    check(st.isDirectory() && !st.isSymbolicLink(), 'linked or invalid directory');
  }
  check(!path.relative(abs, fs.realpathSync.native(abs)), 'redirected directory');
  return abs;
}

function readFile(file, limit) {
  directory(path.dirname(file));
  const st = fs.lstatSync(file);
  check(st.isFile() && st.nlink === 1 && !path.relative(file, fs.realpathSync.native(file)), 'linked or special file');
  check(st.size <= limit, 'size limit');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const same = stat => stat.isFile() && stat.nlink === 1 && stat.dev === st.dev && stat.ino === st.ino &&
      stat.size === st.size && stat.mtimeMs === st.mtimeMs && stat.ctimeMs === st.ctimeMs;
    check(same(fs.fstatSync(fd)), 'changed during read');
    const data = Buffer.alloc(st.size);
    check(fs.readSync(fd, data) === data.length && same(fs.fstatSync(fd)), 'changed during read');
    return data;
  } finally { fs.closeSync(fd); }
}

function versionDir(ledger, t, version) {
  for (const id of [t.task_id, version]) {
    check(typeof id === 'string' && /^[\w-]{1,128}$/.test(id) && !device.test(id), 'invalid version or task ID');
  }
  return path.resolve(ledger, 'versions', t.task_id, version);
}

const requested = t => t.deliverables?.length ? t.deliverables : t.scope;
function safeName(raw, owns) {
  const name = relative(raw);
  check(name !== '.' && owns(name), 'outside scope or directory');
  check(!name.split('/').some(p => sensitive.test(p)), 'sensitive path');
  return name;
}

function manifest(dir, t, version) {
  const record = JSON.parse(readFile(path.join(dir, 'manifest.json'), 2 * 1024 * 1024).toString('utf8'));
  check(record.version === version && record.task_id === t.task_id &&
    Array.isArray(record.files) && record.files.length <= MAX_FILES, 'invalid version manifest');
  return record;
}

export function checkpoint(ledger, t, version) {
  const dir = versionDir(ledger, t, version);
  const cwd = directory(t.cwd);
  const owns = allowed(t.scope);
  const targets = requested(t);
  const out = { task_id: t.task_id, version, files: [], skipped: [], truncated: targets.length > MAX_FILES };
  // The manifest is the completion marker. Repeated inspection never replaces the first copy.
  directory(path.dirname(dir), true);
  if (fs.existsSync(dir)) return manifest(dir, t, version);
  fs.mkdirSync(dir);
  const seen = new Set();
  let remaining = MAX_TOTAL;
  for (const raw of targets.slice(0, MAX_FILES)) {
    let name, data;
    try {
      name = safeName(raw, owns);
      if (seen.has(fold(name))) continue;
      seen.add(fold(name));
      data = readFile(path.join(cwd, name), Math.min(remaining, MAX_FILE));
      check(!/-----BEGIN [^\n]*PRIVATE KEY|(?:password|api[-_]?key|access[-_]?token|client[-_]?secret)["']?\s*[:=]\s*["']?[^\s"']+|(?:sk-|ghp_)[\w-]{16,}/i.test(data.toString('latin1')), 'possible credential');
    } catch (error) {
      out.skipped.push({ path: String(raw).slice(0, 2048), reason: error.code || error.message });
      if (error.message === 'size limit') out.truncated = true;
      continue;
    }
    remaining -= data.length;
    fs.writeFileSync(path.join(dir, out.files.length + '.bin'), data, { flag: 'wx' });
    out.files.push({ path: name, size: data.length, sha256: hash(data) });
  }
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(out), { flag: 'wx' });
  return out;
}

export function restore(ledger, t, version) {
  const dir = versionDir(ledger, t, version);
  const { files } = manifest(dir, t, version);
  check(files.length, 'No saved files for this version');
  const owns = allowed(t.scope);
  const targets = new Set(normalized(requested(t).slice(0, MAX_FILES)));
  let remaining = MAX_TOTAL;
  // Validate every copy before creating an output directory. Never execute restored data.
  const contents = files.map((file, index) => {
    const name = safeName(file.path, owns);
    check(name === file.path && targets.has(fold(name)), 'unexpected restore path');
    const data = readFile(path.join(dir, index + '.bin'), Math.min(remaining, MAX_FILE));
    check(file.size === data.length && hash(data) === file.sha256, 'version integrity check failed');
    remaining -= data.length;
    return data;
  });
  const parent = directory(path.dirname(t.cwd));
  const dest = fs.mkdtempSync(path.join(parent, 'codex-restore-'));
  files.forEach(({ path: name }, index) => {
    const file = path.join(dest, name);
    directory(path.dirname(file), true);
    fs.writeFileSync(file, contents[index], { flag: 'wx' });
  });
  return { directory: dest, files, version };
}

const excluded = new Set(['.git', 'node_modules', 'vendor', '.venv', 'venv', '__pycache__', '.pnpm-store']);

// Metadata only. A scan detects changes between observations, not their author.
export function inventory(cwd) {
  const root = directory(cwd);
  const files = Object.create(null);
  let count = 0, remaining = 2 * 1024 * 1024, truncated = false, unreadable = false;
  function walk(dir, prefix, depth) {
    if (depth > 64) { truncated = true; return; }
    const stream = fs.opendirSync(dir);
    try {
      let ent;
      while (!truncated && (ent = stream.readSync())) {
        const name = prefix + ent.name;
        remaining -= Buffer.byteLength(name) + 96;
        if (++count > 10000 || remaining < 0) { truncated = true; break; }
        if (ent.name.toLowerCase() === '.git' || ent.isDirectory() && excluded.has(ent.name.toLowerCase())) continue;
        const file = path.join(dir, ent.name);
        try {
          const st = fs.lstatSync(file, { bigint: true });
          if (st.isDirectory() && !st.isSymbolicLink()) walk(file, name + '/', depth + 1);
          else files[name] = [st.mode, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':');
        } catch { unreadable = true; }
      }
    } finally { stream.closeSync(); }
  }
  walk(root, '', 0);
  return { files, truncated: truncated || unreadable,
    warning: truncated ? 'Project scan limit reached (10000 entries, 2 MiB budget or 64 levels). Coverage incomplete.' :
      unreadable ? 'Some paths could not be inspected. Coverage incomplete.' : '' };
}

export function scopeDigest(cwd, scope) {
  const { files, warning } = inventory(cwd);
  const names = Object.keys(files).filter(allowed(scope)).sort();
  return hash(JSON.stringify([warning, names.map(name => [name, files[name]])]));
}

export function violations(before, after, scope, otherScopes = [], removals = []) {
  const owns = allowed(scope);
  const peer = allowed(otherScopes);
  // Legacy callers check scope only. An explicit [] authorizes no file deletions.
  const declared = arguments.length >= 5 ? new Set(normalized(removals)) : null;
  const paths = new Set([...Object.keys(before.files), ...Object.keys(after.files)]);
  return [...paths].filter(name => {
    if (peer(name)) return false;
    // Absence is only evidence when that side was completely observed.
    if (!Object.hasOwn(after.files, name)) {
      return !after.truncated && (!owns(name) || (declared !== null && !declared.has(fold(name))));
    }
    if (owns(name)) return false;
    if (!Object.hasOwn(before.files, name)) return !before.truncated;
    return before.files[name] !== after.files[name];
  }).sort();
}
