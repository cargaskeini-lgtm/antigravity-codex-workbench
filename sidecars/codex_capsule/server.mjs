import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUpstreamEffort, UPSTREAM_EFFORT_CSS } from './effort_upstream.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PLUGIN_ROOT = resolve(__dirname, '..', '..');
const INSTANCE_TS = Date.now();
const RUN_ID = /^run_[0-9]{8}_[0-9]{6}_[a-f0-9]{6}$/;
const CODEX_HOME = process.env.CODEX_HOME || join(homedir(), '.codex');
const RUNTIME_DATA_DIR =
  process.env.PLUGIN_DATA && !process.env.PLUGIN_DATA.includes('$')
    ? resolve(process.env.PLUGIN_DATA)
    : join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'local-codex');
const RUNTIME_PYTHON = join(
  RUNTIME_DATA_DIR,
  process.platform === 'win32' ? 'runtime-2.4.1\\Scripts\\python.exe' : 'runtime-2.4.1/bin/python',
);
const WORKER_PYTHON =
  process.env.LOCAL_CODEX_PYTHON ||
  (existsSync(RUNTIME_PYTHON) ? RUNTIME_PYTHON : (process.platform === 'win32' ? 'python' : 'python3'));
const BINDING_SAVE = '__localCodexSave';
const BINDING_REFRESH = '__localCodexRefresh';
const BINDING_STOP = '__localCodexStopRun';

const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
const EFFORT_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const VALID_SANDBOXES = new Set(['workspace-write', 'read-only', 'danger-full-access']);
const VALID_SERVICE_TIERS = new Set(['default', 'fast', 'flex']);

const PLAN_LABELS = {
  prolite: 'Pro 100',
  pro_100: 'Pro 100',
  pro100: 'Pro 100',
  pro: 'Pro 200',
  pro_200: 'Pro 200',
  pro200: 'Pro 200',
  plus: 'Plus',
  team: 'Team',
  business: 'Business',
  enterprise: 'Enterprise',
  edu: 'Edu',
  go: 'Go',
  free: 'Free',
};

function formatPlanLabel(planType) {
  const key = String(planType || '').trim().toLowerCase();
  if (!key) return 'ChatGPT';
  if (PLAN_LABELS[key]) return PLAN_LABELS[key];
  return key.replace(/[_-]+/g, ' ').replace(/\b\w/g, ch => ch.toUpperCase());
}

function formatWindowMeta(windowMinutes) {
  const mins = Math.max(1, Math.round(Number(windowMinutes) || 0));
  if (mins <= 60) return { shortLabel: `${mins}m`, label: `${mins} 分钟剩余`, icon: 'clock' };
  if (mins < 1440) {
    const hrs = Math.round(mins / 60);
    return { shortLabel: `${hrs}h`, label: `${hrs} 小时剩余`, icon: 'clock' };
  }
  if (mins === 1440) return { shortLabel: '24h', label: '24 小时剩余', icon: 'calendar' };
  if (mins >= 8640 && mins <= 11520) return { shortLabel: '本周', label: '本周剩余', icon: 'calendar' };
  const days = Math.max(1, Math.round(mins / 1440));
  return { shortLabel: `${days}天`, label: `${days} 天剩余`, icon: 'calendar' };
}

const MODEL_ZH_HINTS = {
  'gpt-6.3-astra': { tag: '最新', desc: '最新旗舰 · 深度直觉推理，支持 7 档含持久模式' },
  'gpt-6.2-astra': { tag: '旗舰', desc: '上代旗舰 · 复杂工程与深度推理（6 档）' },
  'gpt-6.2-sol': { tag: '主力', desc: '快速均衡 · 日常编码与通用开发（6 档）' },
  'gpt-6.1-terra': { tag: '视觉', desc: '高效多模态 · 视觉理解与桌面操作（6 档）' },
  'gpt-6.1-sol': { tag: '上代', desc: '上代日常编码与通用模型（6 档）' },
  'gpt-6-astra': { tag: '上代', desc: '上代复杂工程推理模型（6 档）' },
  'gpt-6-sol': { tag: '经典', desc: '经典编码与日常任务模型（6 档）' },
  'gpt-6-luna': { tag: '轻量', desc: '高速低耗 · 简单快速任务（5 档）' },
  'gpt-5.6-sol': { tag: '旧版', desc: '旧版日常编码模型' },
  'gpt-5.6-terra': { tag: '旧版', desc: '旧版均衡 Agent 编码模型' },
  'gpt-5.6-luna': { tag: '旧版', desc: '旧版轻量快速模型' },
};

const DEFAULT_MODEL_META = [
  { slug: 'gpt-6.3-astra', displayName: 'GPT-6.3-Astra', tag: '最新', desc: '最新旗舰 · 深度直觉推理，支持 7 档含持久模式', efforts: EFFORT_LEVELS },
  { slug: 'gpt-6.2-sol', displayName: 'GPT-6.2-Sol', tag: '主力', desc: '快速均衡 · 日常编码与通用开发（6 档）', efforts: EFFORT_LEVELS.slice(0, 6) },
  { slug: 'gpt-6.2-astra', displayName: 'GPT-6.2-Astra', tag: '旗舰', desc: '上代旗舰 · 复杂工程与深度推理（6 档）', efforts: EFFORT_LEVELS.slice(0, 6) },
  { slug: 'gpt-6.1-terra', displayName: 'GPT-6.1 Terra', tag: '视觉', desc: '高效多模态 · 视觉理解与桌面操作（6 档）', efforts: EFFORT_LEVELS.slice(0, 6) },
];

const PORT_FILE =
  process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort')
    : process.platform === 'win32'
      ? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Antigravity', 'DevToolsActivePort')
      : join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'Antigravity', 'DevToolsActivePort');

function installEpipeGuard() {
  const isEpipe = err => err?.code === 'EPIPE';
  for (const stream of [process.stdout, process.stderr]) {
    stream?.on?.('error', err => { if (!isEpipe(err)) throw err; });
  }
  const fatal = err => {
    if (isEpipe(err)) return;
    try { console.error('[codex-capsule] fatal:', err); } catch {}
    process.exit(1);
  };
  process.on('uncaughtException', fatal);
  process.on('unhandledRejection', fatal);
}

function resolveProductRoots() {
  const roots = [];
  const dataDir = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR;
  if (dataDir) {
    const root = resolve(dataDir);
    let found = false;
    for (let dir = root; dir !== dirname(dir); dir = dirname(dir)) {
      if (basename(dir) === 'sidecar_data') {
        roots.push(dirname(dir));
        found = true;
        break;
      }
    }
    if (!found) roots.push(root);
  }
  for (const product of ['antigravity', 'antigravity-ide', 'antigravity-cli']) {
    const candidate = join(homedir(), '.gemini', product);
    if (!roots.includes(candidate)) roots.push(candidate);
  }
  return roots;
}

function resolveSettingsPath() {
  const envData = process.env.PLUGIN_DATA?.trim();
  if (envData && !envData.includes('${PLUGIN_DATA}')) {
    mkdirSync(envData, { recursive: true });
    return join(envData, 'settings.json');
  }
  const primaryRoot = resolveProductRoots()[0] || join(homedir(), '.gemini', 'antigravity');
  const dir = join(primaryRoot, 'plugin_data', 'local-codex');
  mkdirSync(dir, { recursive: true });
  return join(dir, 'settings.json');
}

const PRODUCT_ROOTS = resolveProductRoots();
const SETTINGS_PATH = resolveSettingsPath();
const FOCUS_PATH = join(dirname(SETTINGS_PATH), 'focus.json');
const RUNS_DIR = join(dirname(SETTINGS_PATH), 'runs');
const RUNS_INDEX_PATH = join(RUNS_DIR, 'index.json');

let lastWrittenFocus = null;
function writeFocusConversation(convId) {
  const clean = typeof convId === 'string' ? convId.trim() : '';
  if (clean === lastWrittenFocus) return;
  try {
    mkdirSync(dirname(FOCUS_PATH), { recursive: true });
    const tmp = FOCUS_PATH + '.' + process.pid + '.tmp';
    writeFileSync(tmp, JSON.stringify({ conversation_id: clean, updated_at: Math.floor(Date.now() / 1000) }, null, 2), 'utf8');
    renameSync(tmp, FOCUS_PATH);
    lastWrittenFocus = clean;
  } catch {}
}

function readRun(runId, convId) {
  if (!convId || typeof runId !== 'string' || !RUN_ID.test(runId)) return null;
  const file = join(RUNS_DIR, runId + '.json');
  if (lstatSync(RUNS_DIR).isSymbolicLink() || lstatSync(file).isSymbolicLink()) return null;
  const detail = JSON.parse(readFileSync(file, 'utf8'));
  return detail?.run_id === runId && detail.conversation_id === convId ? detail : null;
}

function stopRunById(runId, convId) {
  try {
    const detail = readRun(runId, convId);
    if (detail?.status !== 'running' || !isPidAlive(detail.pid)) return;
    writeFileSync(join(RUNS_DIR, runId + '.cancel'), String(Date.now() / 1000), { flag: 'wx' });
  } catch {}
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function readRunsSummaryFor(convId) {
  try {
    if (!existsSync(RUNS_INDEX_PATH) || lstatSync(RUNS_DIR).isSymbolicLink() || lstatSync(RUNS_INDEX_PATH).isSymbolicLink()) return { active: null, activeCount: 0, otherActiveCount: 0, last: null, sessionIds: [] };
    const items = JSON.parse(readFileSync(RUNS_INDEX_PATH, 'utf8'));
    if (!Array.isArray(items) || !items.length) return { active: null, activeCount: 0, otherActiveCount: 0, last: null, sessionIds: [] };
    const nowSec = Date.now() / 1000;
    const activeList = [];
    const sessionIds = [];
    let otherActiveCount = 0;
    let lastFinished = null;

    for (const row of items) {
      if (!row || typeof row.run_id !== 'string' || !RUN_ID.test(row.run_id)) continue;
      const rowConv = String(row.conversation_id || '').trim();
      const running = row.status === 'running' && isPidAlive(row.pid);
      const matched = Boolean(convId) && rowConv === convId;
      if (!matched) {
        if (running) otherActiveCount += 1;
        continue;
      }
      if (typeof row.session_id === 'string' && row.session_id && !sessionIds.includes(row.session_id)) {
        sessionIds.push(row.session_id);
      }
      if (running) {
        const elapsed = typeof row.started_epoch === 'number' && row.started_epoch > 0
          ? Math.max(0, Math.round((nowSec - row.started_epoch) * 10) / 10)
          : (row.elapsed_sec || 0);
        let detail = row;
        try {
          detail = readRun(row.run_id, convId) || row;
        } catch {}
        activeList.push({
          runId: detail.run_id || row.run_id,
          title: detail.title || row.title || 'Codex 任务',
          phase: detail.phase || row.phase || '执行中',
          currentDetail: detail.current_detail || row.current_detail || '',
          model: detail.model || row.model || '',
          effort: detail.effort || row.effort || '',
          elapsedSec: elapsed,
          stats: detail.stats || row.stats || {},
          recentEvents: (Array.isArray(detail.timeline) ? detail.timeline : (row.recent_events || [])).slice(-4),
        });
      } else if (!lastFinished) {
        lastFinished = {
          runId: row.run_id,
          title: row.title || 'Codex 任务',
          status: row.status === 'running' ? 'interrupted' : (row.status || 'completed'),
          phase: row.phase || '',
          summary: row.summary || row.current_detail || '',
          model: row.model || '',
          effort: row.effort || '',
          elapsedSec: row.elapsed_sec || 0,
          filesCount: row.files_count ?? row.stats?.files_changed ?? 0,
          recentEvents: (row.recent_events || []).slice(-4),
        };
      }
    }
    return {
      active: activeList[0] || null,
      activeCount: activeList.length,
      otherActiveCount,
      last: lastFinished,
      sessionIds,
    };
  } catch {
    return { active: null, activeCount: 0, otherActiveCount: 0, last: null, sessionIds: [] };
  }
}

function readCodexDefaultModel() {
  try {
    const text = readFileSync(join(CODEX_HOME, 'config.toml'), 'utf8');
    const m = text.match(/^\s*model\s*=\s*"([^"]+)"/m);
    if (m?.[1]) return m[1].trim();
  } catch {}
  return 'gpt-6.3-astra';
}

function discoverModelCatalog(selectedSlug = '') {
  const catalog = [];
  const seen = new Set();
  try {
    const raw = JSON.parse(readFileSync(join(CODEX_HOME, 'models_cache.json'), 'utf8'));
    const list = Array.isArray(raw?.models) ? raw.models : Array.isArray(raw) ? raw : [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const slug = String(item.slug || item.id || '').trim();
      if (!slug || seen.has(slug)) continue;
      // 隐藏系统内部模型，除非用户当前正好选中它
      if (item.visibility === 'hide' && slug !== selectedSlug) continue;
      seen.add(slug);
      const hint = MODEL_ZH_HINTS[slug] || {};
      const supported = [];
      const effortDescriptions = {};
      if (Array.isArray(item.supported_reasoning_levels)) {
        for (const x of item.supported_reasoning_levels) {
          const eff = String(typeof x === 'string' ? x : (x?.effort || '')).trim().toLowerCase();
          if (eff && EFFORT_SLUG_RE.test(eff) && !supported.includes(eff)) {
            supported.push(eff);
            if (typeof x === 'object' && x?.description) {
              effortDescriptions[eff] = String(x.description).trim();
            }
          }
        }
      }
      catalog.push({
        slug,
        displayName: String(item.display_name || slug),
        tag: hint.tag || '',
        desc: hint.desc || String(item.description || ''),
        efforts: supported.length ? supported : EFFORT_LEVELS,
        effortDescriptions,
      });
    }
  } catch {}

  const def = readCodexDefaultModel();
  if (def && !seen.has(def)) {
    const hint = MODEL_ZH_HINTS[def] || {};
    catalog.unshift({
      slug: def,
      displayName: def.toUpperCase().replace(/^GPT-/, 'GPT-'),
      tag: hint.tag || '默认',
      desc: hint.desc || '本机 Codex 默认模型',
      efforts: EFFORT_LEVELS,
      effortDescriptions: {},
    });
  }
  return catalog.length ? catalog : DEFAULT_MODEL_META;
}

function readCodexDefaultServiceTier() {
  try {
    const text = readFileSync(join(CODEX_HOME, 'config.toml'), 'utf8');
    const m = text.match(/^\s*service_tier\s*=\s*"([^"]+)"/m);
    if (m?.[1]) {
      const val = m[1].trim().toLowerCase();
      if (VALID_SERVICE_TIERS.has(val)) return val;
    }
  } catch {}
  return 'default';
}

function defaultCfgEntry() {
  return {
    enabled: false,
    mode: 'auto',
    model: readCodexDefaultModel(),
    effort: 'medium',
    sandbox: 'workspace-write',
    service_tier: readCodexDefaultServiceTier(),
    worktree: false,
  };
}

function normalizeCfgEntry(raw, fallback) {
  const base = { ...fallback };
  if (raw && typeof raw === 'object') {
    if (['auto','quick','standard','rigorous','research','parallel','expert','economy'].includes(raw.mode)) base.mode = raw.mode;
    if (typeof raw.enabled === 'boolean') base.enabled = raw.enabled;
    if (typeof raw.model === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9./_:-]{0,127}$/.test(raw.model.trim())) base.model = raw.model.trim();
    const rawEff = typeof raw.effort === 'string' ? raw.effort.trim().toLowerCase() : '';
    if (rawEff && EFFORT_SLUG_RE.test(rawEff)) base.effort = rawEff;
    if (VALID_SANDBOXES.has(raw.sandbox)) base.sandbox = raw.sandbox;
    const rawTier = String(raw.service_tier || raw.serviceTier || '').trim().toLowerCase();
    if (VALID_SERVICE_TIERS.has(rawTier)) base.service_tier = rawTier;
    if (typeof raw.worktree === 'boolean') base.worktree = raw.worktree;
  }
  return base;
}

function loadSettingsDoc() {
  const baseDef = defaultCfgEntry();
  const doc = { version: 2, defaults: baseDef, draft: null, conversations: {} };
  try {
    const saved = JSON.parse(readFileSync(SETTINGS_PATH, 'utf8'));
    if (saved && typeof saved === 'object') {
      if (saved.version === 2 || saved.conversations) {
        doc.defaults = normalizeCfgEntry(saved.defaults, baseDef);
        doc.defaults.enabled = false;
        doc.draft = saved.draft && typeof saved.draft === 'object' ? saved.draft : null;
        doc.conversations = saved.conversations && typeof saved.conversations === 'object' ? saved.conversations : {};
      } else {
        const migrated = normalizeCfgEntry(saved, baseDef);
        migrated.enabled = false;
        doc.defaults = migrated;
      }
    }
  } catch {}
  if (doc.defaults.sandbox === 'danger-full-access') doc.defaults.sandbox = 'workspace-write';
  return doc;
}

function loadSettingsFor(convId, doc = loadSettingsDoc()) {
  if (convId && doc.conversations[convId]) {
    return normalizeCfgEntry(doc.conversations[convId], doc.defaults);
  }
  if (!convId && doc.draft && typeof doc.draft.updated_epoch === 'number') {
    if (Date.now() / 1000 - doc.draft.updated_epoch <= 600) {
      return normalizeCfgEntry(doc.draft, doc.defaults);
    }
  }
  return { ...doc.defaults };
}

function saveSettingsFor(convId, patch) {
  const doc = loadSettingsDoc();
  const cur = loadSettingsFor(convId, doc);
  const next = {
    ...normalizeCfgEntry(patch, cur),
    updated_at: new Date().toISOString().slice(0, 19),
    updated_epoch: Date.now() / 1000,
  };
  doc.defaults = {
    enabled: false,
    model: next.model,
    effort: next.effort,
    sandbox: next.sandbox === 'danger-full-access' ? 'workspace-write' : next.sandbox,
    service_tier: next.service_tier || 'default',
    worktree: next.worktree,
    mode: next.mode,
  };
  if (convId) {
    doc.conversations[convId] = next;
    const entries = Object.entries(doc.conversations);
    if (entries.length > 50) {
      entries.sort((a, b) => Number(b[1]?.updated_epoch || 0) - Number(a[1]?.updated_epoch || 0));
      doc.conversations = Object.fromEntries(entries.slice(0, 50));
    }
  } else {
    doc.draft = next;
  }
  mkdirSync(dirname(SETTINGS_PATH), { recursive: true });
  const tmp = SETTINGS_PATH + '.' + process.pid + '.tmp';
  writeFileSync(tmp, JSON.stringify(doc, null, 2), 'utf8');
  renameSync(tmp, SETTINGS_PATH);
  return next;
}

let cachedCodexStatus = { ok: true, version: '', login_status: '已就绪', checkedAt: 0 };
function checkCodexStatus(force = false) {
  const now = Date.now();
  if (!force && cachedCodexStatus.checkedAt && now - cachedCodexStatus.checkedAt < 60_000) {
    return Promise.resolve(cachedCodexStatus);
  }
  const script = join(PLUGIN_ROOT, 'skills', 'codex-worker', 'scripts', 'codex_worker.py');
  if (!existsSync(script)) {
    cachedCodexStatus = { ok: false, version: '', login_status: '找不到 Codex worker', checkedAt: now };
    return Promise.resolve(cachedCodexStatus);
  }
  return new Promise(resolveStatus => {
    execFile(
      WORKER_PYTHON,
      ['-I', '-X', 'utf8', script, 'status'],
      { encoding: 'utf8', timeout: 8000, windowsHide: true },
      (err, stdout) => {
        if (!err && stdout) {
          try {
            const parsed = JSON.parse(stdout);
            cachedCodexStatus = {
              ok: Boolean(parsed.ok),
              version: String(parsed.version || ''),
              login_status: parsed.ok ? '已登录 Codex' : '请检查 Codex 登录状态',
              checkedAt: Date.now(),
            };
            return resolveStatus(cachedCodexStatus);
          } catch {}
        }
        cachedCodexStatus = {
          ok: false,
          version: '',
          login_status: '未检测到 Codex',
          checkedAt: Date.now(),
        };
        resolveStatus(cachedCodexStatus);
      }
    );
  });
}

let cachedTelemetry = { ts: 0, data: null };

function formatResetCountdown(resetsAt, nowSec) {
  if (typeof resetsAt !== 'number' || resetsAt <= 0) return '';
  const diff = Math.floor(resetsAt - nowSec);
  if (diff <= 0) return '已重置';
  const days = Math.floor(diff / 86400);
  const hours = Math.floor((diff % 86400) / 3600);
  const mins = Math.floor((diff % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${Math.max(1, mins)}m`;
}

function buildQuotaWindow(win, nowSec, defaultMinutes, slot = 'primary') {
  if (!win || typeof win !== 'object' || typeof win.used_percent !== 'number') return null;
  const resetsAt = typeof win.resets_at === 'number' ? win.resets_at : null;
  const expired = resetsAt !== null && resetsAt > 0 && resetsAt <= nowSec;
  const used = expired ? 0 : Math.max(0, Math.min(100, win.used_percent));
  const remaining = Math.round(Math.max(0, Math.min(100, 100 - used)) * 10) / 10;
  const windowMinutes = Number(win.window_minutes || defaultMinutes);
  const meta = formatWindowMeta(windowMinutes);
  return {
    slot,
    label: meta.label,
    shortLabel: meta.shortLabel,
    icon: meta.icon,
    usedPercent: Math.round(used * 10) / 10,
    remainingPercent: remaining,
    windowMinutes,
    resetsAt,
    resetIn: formatResetCountdown(resetsAt, nowSec),
    expiredReset: expired,
  };
}

function collectRecentSessionJsonls(dir, out = []) {
  try {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        collectRecentSessionJsonls(full, out);
      } else if (ent.isFile() && ent.name.endsWith('.jsonl')) {
        try {
          const st = statSync(full);
          out.push({ path: full, mtimeMs: st.mtimeMs, size: st.size });
        } catch {}
      }
    }
  } catch {}
  return out;
}

function readTailText(filePath, size, maxBytes = 524288) {
  const start = Math.max(0, size - maxBytes);
  const len = size - start;
  if (len <= 0) return '';
  const fd = openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(len);
    const bytesRead = readSync(fd, buf, 0, len, start);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

function parseIsoSec(ts) {
  if (typeof ts !== 'string' || !ts) return null;
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms / 1000 : null;
}

function parseSessionFileForTelemetry(filePath, size, mtimeMs, nowSec, maxBytes = 524288) {
  const chunk = readTailText(filePath, size, maxBytes);
  const lines = chunk.split(/\r?\n/);
  let reqStart = null;
  let lastSpeed = null;
  let lastDur = null;
  let reqCount = 0;
  let lastInfo = null;
  let lastRl = null;

  for (const line of lines) {
    if (!line || line[0] !== '{') continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    const ts = parseIsoSec(obj.timestamp);
    const otype = obj.type;
    const payload = obj.payload;
    const ptype = payload && typeof payload === 'object' ? payload.type : null;

    if (otype === 'event_msg' && ptype === 'task_started') {
      reqStart = ts;
    } else if (otype === 'response_item' && ptype === 'custom_tool_call_output') {
      reqStart = ts;
    } else if (otype === 'response_item' && ptype === 'message' && payload?.role === 'user') {
      reqStart = ts;
    } else if (otype === 'token_usage_record' && payload && typeof payload === 'object') {
      reqCount += 1;
      const outTok = Number(payload?.usage?.output_tokens || 0);
      if (ts !== null && reqStart !== null && outTok > 0) {
        const dt = ts - reqStart;
        if (dt >= 0.15 && dt <= 300) {
          lastDur = Math.round(dt * 10) / 10;
          lastSpeed = Math.round((outTok / dt) * 10) / 10;
        }
      }
      if (ts !== null) reqStart = ts;
    } else if (otype === 'event_msg' && ptype === 'token_count' && payload && typeof payload === 'object') {
      if (payload.info && typeof payload.info === 'object') lastInfo = payload.info;
      if (payload.rate_limits && typeof payload.rate_limits === 'object') lastRl = payload.rate_limits;
    }
  }

  let quota = null;
  if (lastRl) {
    const primary = buildQuotaWindow(lastRl.primary, nowSec, 300, 'primary');
    const secondary = buildQuotaWindow(lastRl.secondary, nowSec, 10080, 'secondary');
    const windows = [primary, secondary].filter(Boolean);
    const rawCredits = lastRl.credits && typeof lastRl.credits === 'object' ? lastRl.credits : null;
    const credits = rawCredits
      ? {
          hasCredits: Boolean(rawCredits.has_credits),
          unlimited: Boolean(rawCredits.unlimited),
          balance: String(rawCredits.balance ?? '0'),
        }
      : null;
    const planType = String(lastRl.plan_type || '').trim().toLowerCase();
    if (windows.length || planType || (credits && (credits.hasCredits || credits.unlimited))) {
      const fiveHour = windows.find(w => w.windowMinutes < 1440) || null;
      const weekly = windows.find(w => w.windowMinutes >= 1440) || null;
      quota = {
        available: true,
        planType: planType || 'unknown',
        planLabel: formatPlanLabel(planType),
        limitId: String(lastRl.limit_id || 'codex'),
        limitName: lastRl.limit_name || null,
        windows,
        fiveHour,
        weekly,
        credits,
        observedAt: Math.floor(mtimeMs / 1000),
      };
    }
  }

  let metrics = null;
  if (lastInfo) {
    const lu = lastInfo.last_token_usage || {};
    const tu = lastInfo.total_token_usage || {};
    const ctxWin = Number(lastInfo.model_context_window || 0);
    const lIn = Number(lu.input_tokens || 0);
    const lCached = Number(lu.cached_input_tokens || 0);
    const lOut = Number(lu.output_tokens || 0);
    const lReason = Number(lu.reasoning_output_tokens || 0);
    const tIn = Number(tu.input_tokens || 0);
    const tCached = Number(tu.cached_input_tokens || 0);
    const tOut = Number(tu.output_tokens || 0);
    const tReason = Number(tu.reasoning_output_tokens || 0);
    metrics = {
      available: true,
      tokPerSec: lastSpeed,
      lastDurationSec: lastDur,
      cacheHitRate: lIn > 0 ? Math.round((lCached / lIn) * 1000) / 10 : null,
      totalCacheHitRate: tIn > 0 ? Math.round((tCached / tIn) * 1000) / 10 : null,
      contextUsed: lIn,
      contextWindow: ctxWin,
      contextPercent: ctxWin > 0 && lIn > 0 ? Math.round((lIn / ctxWin) * 1000) / 10 : null,
      reasoningRatio: lOut > 0 ? Math.round((lReason / lOut) * 1000) / 10 : null,
      lastInputTokens: lIn,
      lastCachedTokens: lCached,
      lastOutputTokens: lOut,
      lastReasoningTokens: lReason,
      totalInputTokens: tIn,
      totalCachedTokens: tCached,
      totalOutputTokens: tOut,
      totalReasoningTokens: tReason,
      requestsCount: reqCount,
    };
  }
  return { quota, metrics };
}

function tickQuotaWindow(w, nowSec) {
  if (!w || !w.resetsAt) return;
  w.resetIn = formatResetCountdown(w.resetsAt, nowSec);
  if (w.resetsAt <= nowSec) {
    w.usedPercent = 0;
    w.remainingPercent = 100;
    w.expiredReset = true;
  }
}

function readGlobalQuota(force = false) {
  const nowMs = Date.now();
  const nowSec = nowMs / 1000;
  if (!force && cachedTelemetry.data && nowMs - cachedTelemetry.ts < 5000) {
    const copy = structuredClone(cachedTelemetry.data);
    if (Array.isArray(copy.windows)) {
      for (const w of copy.windows) tickQuotaWindow(w, nowSec);
    }
    tickQuotaWindow(copy.fiveHour, nowSec);
    tickQuotaWindow(copy.weekly, nowSec);
    return copy;
  }

  let quota = {
    available: false,
    planType: '',
    planLabel: 'ChatGPT',
    windows: [],
    fiveHour: null,
    weekly: null,
    credits: null,
    observedAt: null,
  };
  const sessionsDir = join(CODEX_HOME, 'sessions');
  if (existsSync(sessionsDir)) {
    const files = collectRecentSessionJsonls(sessionsDir).sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 10);
    for (const f of files) {
      try {
        let parsed = parseSessionFileForTelemetry(f.path, f.size, f.mtimeMs, nowSec, 524288);
        if (!parsed.quota?.available && f.size > 524288) {
          parsed = parseSessionFileForTelemetry(f.path, f.size, f.mtimeMs, nowSec, 2097152);
        }
        if (parsed.quota?.available) {
          quota = parsed.quota;
          break;
        }
      } catch {}
    }
  }
  cachedTelemetry = { ts: nowMs, data: quota };
  return quota;
}

let cachedScopedMetrics = { key: '', ts: 0, data: { available: false } };

function readScopedMetrics(sessionIds, hasActive = false) {
  if (!Array.isArray(sessionIds) || !sessionIds.length) return { available: false };
  const nowMs = Date.now();
  const key = sessionIds.slice(0, 8).join('|');
  const ttl = hasActive ? 2000 : 6000;
  if (cachedScopedMetrics.key === key && nowMs - cachedScopedMetrics.ts < ttl) {
    return cachedScopedMetrics.data;
  }
  const sessionsDir = join(CODEX_HOME, 'sessions');
  if (!existsSync(sessionsDir)) {
    cachedScopedMetrics = { key, ts: nowMs, data: { available: false } };
    return cachedScopedMetrics.data;
  }
  const nowSec = nowMs / 1000;
  const files = collectRecentSessionJsonls(sessionsDir).sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 30);
  let found = { available: false };
  for (const sid of sessionIds) {
    if (!sid || sid.length < 8) continue;
    for (const f of files) {
      if (f.path.includes(sid)) {
        try {
          const parsed = parseSessionFileForTelemetry(f.path, f.size, f.mtimeMs, nowSec);
          if (parsed.metrics?.available) {
            found = parsed.metrics;
            break;
          }
        } catch {}
      }
    }
    if (found.available) break;
  }
  cachedScopedMetrics = { key, ts: nowMs, data: found };
  return found;
}

function readCodexQuota(force = false) {
  if (force) cachedScopedMetrics = { key: '', ts: 0, data: { available: false } };
  return readGlobalQuota(force);
}

function buildPayloadFor(convId) {
  const st = loadSettingsFor(convId);
  const runsSummary = readRunsSummaryFor(convId);
  return {
    ...st,
    conversationId: convId || '',
    modelCatalog: discoverModelCatalog(st.model),
    codexStatus: {
      ok: cachedCodexStatus.ok,
      version: cachedCodexStatus.version,
      loginStatus: cachedCodexStatus.login_status,
    },
    quota: readGlobalQuota(false),
    metrics: readScopedMetrics(runsSummary.sessionIds, Boolean(runsSummary.active)),
    runsSummary: {
      active: runsSummary.active,
      activeCount: runsSummary.activeCount,
      otherActiveCount: runsSummary.otherActiveCount,
      last: runsSummary.last,
    },
  };
}

function createComposerOriginResolver() {
  let session = null;
  return async function composerOrigin() {
    const address = process.env.ANTIGRAVITY_LS_ADDRESS;
    const token = process.env.ANTIGRAVITY_CSRF_TOKEN;
    const match = /^(127\.0\.0\.1|localhost):([1-9]\d{0,4})$/.exec(address || '');
    if (!match || +match[2] > 65535 || !token) return null;
    for (const root of PRODUCT_ROOTS) {
      let hub;
      try {
        hub = JSON.parse(readFileSync(join(root, 'daemon', `hub_${match[2]}.json`), 'utf8'));
      } catch {
        continue;
      }
      if (hub?.httpPort !== +match[2]) continue;
      const origins = new Set([
        new URL(`http://127.0.0.1:${hub.httpPort}`).origin,
        ...(Number.isInteger(hub.httpsPort) && hub.httpsPort >= 1 && hub.httpsPort <= 65535
          ? [new URL(`https://127.0.0.1:${hub.httpsPort}`).origin]
          : []),
      ]);
      const originKey = [...origins].join('|');
      if (session && session.originKey === originKey && session.verified) return session.origins;
      try {
        const res = await fetch(`http://127.0.0.1:${match[2]}/healthz`, {
          redirect: 'error',
          signal: AbortSignal.timeout(2500),
        });
        await res.body?.cancel();
        if (res.ok) {
          session = { originKey, origins, verified: true };
          return origins;
        }
      } catch {}
    }
    return null;
  };
}

// 注入到页面的 Shadow DOM 小胶囊 + 高定动效悬浮小卡片（集成星尘能量物理推理进度条）
function buildInjectedRuntime(owner) {
  const upstreamCssJson = JSON.stringify(UPSTREAM_EFFORT_CSS);
  const upstreamFactorySrc = createUpstreamEffort.toString();
  const code = `(() => {
    const OWNER = ${owner};
    const prev = globalThis.__localCodexCapsule;
    if (prev && prev.owner > OWNER) return 'superseded';
    if (prev && prev.owner !== OWNER) {
      try { prev.dispose(); } catch {}
    }

    const UPSTREAM_EFFORT_CSS = ${upstreamCssJson};
    const createUpstreamEffort = ${upstreamFactorySrc};
    const effortEngine = createUpstreamEffort();

    const HOST_ID = 'local-codex-capsule-host';
    const NON_MAIN = '[data-side-panel-composer], [data-testid="side-question-tab-content"], [data-testid="subagent-tab-composer"], [data-testid="voice-dock-composer"]';

    const EFFORTS = [
      { id: 'none', label: '关闭', short: '关', tip: '关闭思考 · 极速直出' },
      { id: 'minimal', label: '极轻', short: '极轻', tip: '最小推理开销 · 超快响应' },
      { id: 'low', label: '轻度', short: '轻', tip: '极速响应 · 轻量思考' },
      { id: 'medium', label: '中', short: '中', tip: '速度与质量均衡（日常推荐）' },
      { id: 'high', label: '高', short: '高', tip: '深度思考 · 复杂工程任务' },
      { id: 'xhigh', label: '极高', short: '极高', tip: '超深推理 · 疑难架构攻关' },
      { id: 'max', label: 'Max', short: 'Max', tip: '最大推理深度 · 攻克最难问题' },
      { id: 'ultra', label: 'Ultra', short: 'Ultra', tip: '满血推理 · 自动子任务分解' },
      { id: 'persistent', label: '持久', short: '持久', tip: '持续深耕 · 适合超长周期复杂任务' },
    ];
    const DEFAULT_EFFORT_IDS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
    const EFFORT_RANK = Object.fromEntries(EFFORTS.map((e, i) => [e.id, i]));
    const HIGH_TIER_EFFORTS = new Set(['max', 'ultra', 'persistent']);

    const SANDBOXES = [
      { id: 'workspace-write', label: '读写工作区', short: '读写', tip: '仅允许修改当前项目目录（推荐）' },
      { id: 'read-only', label: '仅只读', short: '只读', tip: '禁止改文件，仅分析/审计' },
      { id: 'danger-full-access', label: '完全权限', short: '全权', tip: '不限制命令与路径（谨慎开启）' },
    ];

    const SERVICE_TIERS = [
      { id: 'default', short: '标准', tip: '默认服务速度与额度消耗' },
      { id: 'fast', short: '⚡ 极速', tip: '优先低延迟响应（Fast Service Tier）' },
      { id: 'flex', short: '省额', tip: '弹性队列 · 更省订阅额度（Flex）' },
    ];

    function iconSvg(kind) {
      if (kind === 'clock') {
        return '<svg viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.5"/><path d="M8 4.8V8L10.2 9.4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
      }
      if (kind === 'infinity') {
        return '<svg viewBox="0 0 16 16" fill="none"><path d="M5.2 10.5C3.7 10.5 2.5 9.4 2.5 8C2.5 6.6 3.7 5.5 5.2 5.5C6.8 5.5 9.2 10.5 10.8 10.5C12.3 10.5 13.5 9.4 13.5 8C13.5 6.6 12.3 5.5 10.8 5.5C9.2 5.5 6.8 10.5 5.2 10.5Z" stroke="currentColor" stroke-width="1.5"/></svg>';
      }
      return '<svg viewBox="0 0 16 16" fill="none"><rect x="2.5" y="3.5" width="11" height="10" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M5.5 2V4.5M10.5 2V4.5M2.5 6.8H13.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
    }

    function escapeHtml(str) {
      return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function findFooterLeft() {
      let main = null, fresh = null;
      for (const el of document.querySelectorAll('.agy-composer-footer > div:first-child')) {
        if (el.closest(NON_MAIN)) continue;
        const view = el.closest('[data-testid="conversation-view"]');
        if (!view && !el.closest('[data-testid="agent-input-box"]')?.closest('[data-media-drop-scope]')) continue;
        if (!el.checkVisibility?.({ opacityProperty: true, visibilityProperty: true })) continue;
        const r = el.getBoundingClientRect();
        if (Math.min(r.bottom, innerHeight) <= Math.max(r.top, 0) || Math.min(r.right, innerWidth) <= Math.max(r.left, 0)) continue;
        if (view) {
          const pane = view.closest('[data-pane-id]');
          if (pane && !pane.hasAttribute('data-pane-unfocused')) return el;
          main ??= el;
        } else {
          fresh ??= el;
        }
      }
      return main ?? fresh;
    }

    function getActiveConversationId(footer) {
      const view = footer?.closest?.('[data-testid="conversation-view"]');
      if (!view && footer?.closest?.('[data-testid="agent-input-box"]')) return '';
      const attr = view?.getAttribute?.('data-cascade-id') || '';
      if (/^[0-9a-f-]{36}$/i.test(attr)) return attr;
      const m = String(location.pathname || '').match(new RegExp('/c/([0-9a-f-]{36})', 'i'));
      return m ? m[1] : '';
    }

    function detectDark() {
      const cls = (document.documentElement.className + ' ' + document.body.className).toLowerCase();
      if (cls.includes('dark')) return true;
      if (cls.includes('light')) return false;
      const bg = getComputedStyle(document.body).backgroundColor || '';
      const m = bg.match(/\\d+/g);
      if (m && m.length >= 3) {
        return (0.299 * +m[0] + 0.587 * +m[1] + 0.114 * +m[2]) < 128;
      }
      return true;
    }

    function shortModel(name) {
      if (!name) return 'GPT';
      return name.replace(/^gpt-/i, '');
    }

    function effortMeta(id, modelObj) {
      const key = String(id || '').trim().toLowerCase();
      const preset = EFFORTS.find(e => e.id === key);
      if (preset) return preset;
      const nice = key ? key.charAt(0).toUpperCase() + key.slice(1) : '中';
      const rawDesc = modelObj?.effortDescriptions?.[key] || '官方扩展思考档位';
      return { id: key || 'medium', label: nice, short: nice, tip: rawDesc };
    }

    function pickFallbackEffort(curEffort, supported) {
      if (!Array.isArray(supported) || !supported.length) return 'medium';
      if (supported.includes(curEffort)) return curEffort;
      const curRank = EFFORT_RANK[curEffort];
      if (typeof curRank === 'number') {
        let bestBelow = null;
        let bestBelowRank = -1;
        for (const e of supported) {
          const r = EFFORT_RANK[e];
          if (typeof r === 'number' && r < curRank && r > bestBelowRank) {
            bestBelowRank = r;
            bestBelow = e;
          }
        }
        if (bestBelow) return bestBelow;
      }
      return supported.includes('medium') ? 'medium' : supported[supported.length - 1];
    }

    const CSS = \`
      :host {
        display: inline-flex;
        align-items: center;
        flex-shrink: 0;
        position: relative;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
        margin-left: 3px;
        user-select: none;
        z-index: 20;
      }
      * { box-sizing: border-box; }

      .wrap {
        position: relative;
        display: inline-flex;
        align-items: center;
      }

      /* 底部小胶囊 */
      .trigger {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 24px;
        padding: 0 8px;
        border-radius: 7px;
        border: 1px solid transparent;
        background: transparent;
        color: var(--c-fg-muted);
        font-family: inherit;
        font-size: 12px;
        font-weight: 500;
        line-height: 1;
        cursor: pointer;
        white-space: nowrap;
        transition: background-color 0.18s ease, color 0.18s ease, border-color 0.18s ease, transform 0.12s cubic-bezier(0.2, 0, 0, 1), box-shadow 0.2s ease;
      }
      .trigger:hover, .trigger[aria-expanded="true"] {
        background: var(--c-hover);
        color: var(--c-fg);
      }
      .trigger:active {
        transform: scale(0.96);
      }
      .trigger.on {
        background: var(--c-accent-soft);
        border-color: var(--c-accent-border);
        color: var(--c-accent);
      }
      .trigger.on:hover {
        background: var(--c-accent-soft-hover);
      }
      .trigger.on.ultra {
        background: var(--c-ultra-soft);
        border-color: var(--c-ultra-border);
        color: var(--c-ultra);
      }
      .trigger.on.ultra:hover {
        background: var(--c-ultra-soft-hover);
      }
      .trigger.on[data-tier='persistent'] {
        background: linear-gradient(120deg, rgba(79, 70, 229, 0.2), rgba(139, 92, 246, 0.22), rgba(96, 165, 250, 0.2));
        background-size: 200% 100%;
        border-color: rgba(191, 219, 254, 0.48);
        color: #e2e8f0;
        box-shadow: 0 0 12px -4px rgba(139, 92, 246, 0.55);
        animation: ces-persist-flow 3.8s linear infinite;
      }
      .trigger.on[data-tier='persistent']:hover {
        border-color: rgba(224, 231, 255, 0.72);
      }
      .trigger.on[data-tier='persistent'] .dot {
        background: #e0f2fe;
        box-shadow: 0 0 0 2.5px rgba(196, 181, 253, 0.34), 0 0 7px rgba(191, 219, 254, 0.85);
      }
      .theme-light .trigger.on[data-tier='persistent'] {
        background: linear-gradient(120deg, rgba(99, 102, 241, 0.12), rgba(139, 92, 246, 0.14), rgba(59, 130, 246, 0.12));
        border-color: rgba(109, 40, 217, 0.36);
        color: #4f46e5;
      }
      .theme-light .trigger.on[data-tier='persistent'] .dot {
        background: #6366f1;
        box-shadow: 0 0 0 2.5px rgba(99, 102, 241, 0.22);
      }
      .trigger.busy {
        background: var(--c-accent-soft);
        border-color: var(--c-accent-border);
        color: var(--c-accent);
        box-shadow: 0 0 12px -3px var(--c-accent-soft-hover);
      }
      .trigger.busy .dot {
        width: 9px;
        height: 9px;
        background: transparent !important;
        box-shadow: none !important;
        border: 1.8px solid var(--c-accent-border);
        border-top-color: var(--c-accent);
        animation: spin 0.75s linear infinite !important;
      }

      /* 悬浮卡片内嵌实时进度模块 */
      .live-box {
        border-radius: 11px;
        border: 1px solid var(--c-accent-border);
        background: var(--c-accent-soft);
        padding: 9px 10px;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .live-box.hidden { display: none; }
      .live-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .live-top-right {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
      }
      .live-stop {
        border: 1px solid rgba(248, 113, 113, 0.45);
        background: rgba(248, 113, 113, 0.14);
        color: #f87171;
        font-family: inherit;
        font-size: 10px;
        font-weight: 650;
        padding: 1.5px 7px;
        border-radius: 999px;
        cursor: pointer;
        transition: all 0.14s ease;
      }
      .live-stop:hover {
        background: #ef4444;
        color: #ffffff;
      }
      .quota-warn-line {
        grid-column: 1 / -1;
        margin-top: 2px;
        padding: 4px 7px;
        border-radius: 7px;
        background: rgba(248, 113, 113, 0.14);
        color: #f87171;
        font-size: 10px;
        font-weight: 600;
      }
      .quota-warn-line.hidden { display: none; }
      .wrap.compact-1 .q-speed { display: none; }
      .wrap.compact-2 .q-mini { display: none; }
      .live-title {
        font-size: 11.5px;
        font-weight: 600;
        color: var(--c-fg);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .live-time {
        font-size: 11px;
        font-weight: 650;
        font-variant-numeric: tabular-nums;
        color: var(--c-accent);
        flex-shrink: 0;
      }
      .live-track {
        position: relative;
        height: 4px;
        border-radius: 999px;
        background: rgba(128, 128, 145, 0.22);
        overflow: hidden;
      }
      .live-beam {
        position: absolute;
        top: 0;
        bottom: 0;
        width: 45%;
        border-radius: 999px;
        background: linear-gradient(90deg, transparent, var(--c-accent), #60a5fa, #a78bfa, transparent);
        animation: live-slide 1.4s ease-in-out infinite;
      }
      @keyframes live-slide {
        0% { transform: translateX(-110%); }
        100% { transform: translateX(260%); }
      }
      .live-phase {
        font-size: 11px;
        color: var(--c-fg-sub);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .live-events {
        display: flex;
        flex-direction: column;
        gap: 3px;
        padding-top: 4px;
        border-top: 1px dashed var(--c-divider);
      }
      .live-ev {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        font-size: 10.5px;
        color: var(--c-fg-muted);
      }
      .live-ev-txt {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .last-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 7px 9px;
        border-radius: 10px;
        background: var(--c-input-bg);
        border: 1px solid var(--c-input-border);
        font-size: 11px;
        color: var(--c-fg-sub);
      }
      .last-bar.hidden { display: none; }
      .last-bar-txt {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .last-ok { color: var(--c-accent); font-weight: 600; }
      .last-err { color: #f59e0b; font-weight: 600; }

      /* 胶囊内纤细双额度微标 */
      .q-mini {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        margin-left: 3px;
        padding-left: 6px;
        border-left: 1px solid var(--c-divider);
        font-size: 11px;
        font-variant-numeric: tabular-nums;
        color: var(--c-fg-sub);
      }
      .q-mini.hidden { display: none; }
      .q-pair {
        display: inline-flex;
        align-items: center;
        gap: 2.5px;
      }
      .q-pair svg { width: 11px; height: 11px; opacity: 0.72; }
      .q-pair.warn { color: #f59e0b; }
      .q-pair.low { color: #f87171; }

      /* 悬浮卡片动态单/双列额度条 */
      .quota-grid {
        display: grid;
        grid-template-columns: 1fr 1px 1fr;
        gap: 10px;
        padding: 8px 10px;
        border-radius: 11px;
        background: var(--c-input-bg);
        border: 1px solid var(--c-input-border);
      }
      .quota-grid.single {
        grid-template-columns: 1fr;
        gap: 6px;
      }
      .quota-grid.hidden { display: none; }
      .quota-sep { background: var(--c-divider); }
      .quota-col {
        display: flex;
        flex-direction: column;
        gap: 4.5px;
        min-width: 0;
      }
      .quota-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 11px;
      }
      .quota-lbl {
        display: inline-flex;
        align-items: center;
        gap: 4.5px;
        color: var(--c-fg-sub);
        font-weight: 550;
      }
      .quota-lbl svg { width: 11.5px; height: 11.5px; opacity: 0.78; }
      .quota-plan-chip {
        font-size: 9.5px;
        font-weight: 650;
        padding: 1px 5.5px;
        border-radius: 999px;
        background: var(--c-ultra-soft);
        color: var(--c-ultra);
      }
      .quota-foot-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .quota-num {
        font-weight: 700;
        font-variant-numeric: tabular-nums;
        color: var(--c-accent);
      }
      .quota-num.warn { color: #f59e0b; }
      .quota-num.low { color: #f87171; }
      .quota-track {
        height: 4px;
        border-radius: 999px;
        background: rgba(128, 128, 145, 0.22);
        overflow: hidden;
      }
      .quota-fill {
        height: 100%;
        width: 0%;
        border-radius: 999px;
        background: var(--c-accent);
        transition: width 0.35s ease, background-color 0.2s ease;
      }
      .quota-fill.warn { background: #f59e0b; }
      .quota-fill.low { background: #f87171; }
      .quota-sub {
        font-size: 10px;
        color: var(--c-fg-muted);
        font-variant-numeric: tabular-nums;
      }

      /* 悬浮卡片 4 格微遥测栏 */
      .tele-strip {
        display: grid;
        grid-template-columns: repeat(4, 1fr);
        gap: 5px;
      }
      .tele-strip.hidden { display: none; }
      .tele-box {
        display: flex;
        flex-direction: column;
        gap: 1px;
        padding: 6px 6px;
        border-radius: 9px;
        background: var(--c-input-bg);
        border: 1px solid var(--c-input-border);
        min-width: 0;
        text-align: center;
      }
      .tele-k {
        font-size: 9.5px;
        color: var(--c-fg-muted);
      }
      .tele-v {
        font-size: 11.5px;
        font-weight: 700;
        font-variant-numeric: tabular-nums;
        color: var(--c-fg);
        white-space: nowrap;
      }
      .tele-v.good { color: var(--c-accent); }
      .tele-v.warn { color: #f59e0b; }
      .tele-v.low { color: #f87171; }
      .tele-v.ultra { color: var(--c-ultra); }
      .q-speed {
        font-size: 10.5px;
        font-weight: 600;
        color: var(--c-fg-sub);
        font-variant-numeric: tabular-nums;
      }
      .q-speed.good { color: var(--c-accent); }
      .q-speed.warn { color: #f59e0b; }
      .q-speed.low { color: #f87171; }

      .dot {
        width: 6.5px;
        height: 6.5px;
        border-radius: 999px;
        background: var(--c-dot-off);
        flex-shrink: 0;
        position: relative;
        transition: background-color 0.2s ease, box-shadow 0.2s ease;
      }
      .trigger.on .dot {
        background: var(--c-accent);
        box-shadow: 0 0 0 2.5px var(--c-accent-soft);
        animation: pulse-dot 2.6s ease-in-out infinite;
      }
      .trigger.on.ultra .dot {
        background: var(--c-ultra);
        box-shadow: 0 0 0 2.5px var(--c-ultra-soft);
      }
      @keyframes pulse-dot {
        0%, 100% { box-shadow: 0 0 0 2px var(--c-accent-soft); }
        50% { box-shadow: 0 0 0 4px var(--c-accent-soft-hover); }
      }
      .trig-sep {
        opacity: 0.45;
        margin: 0 -1px;
      }
      .chev {
        width: 11px;
        height: 11px;
        opacity: 0.65;
        transition: transform 0.22s cubic-bezier(0.22, 1, 0.36, 1);
      }
      .trigger[aria-expanded="true"] .chev {
        transform: rotate(180deg);
      }

      /* 悬浮小卡片（高定磨砂玻璃质感） */
      .card {
        position: fixed;
        width: 344px;
        max-height: calc(100vh - 24px);
        overflow-y: auto;
        isolation: isolate;
        background: var(--c-card-bg);
        color: var(--c-fg);
        border: 1px solid var(--c-card-border);
        border-radius: 16px;
        box-shadow: var(--c-shadow);
        backdrop-filter: blur(22px) saturate(165%);
        -webkit-backdrop-filter: blur(22px) saturate(165%);
        padding: 14px 15px 12px;
        display: none;
        flex-direction: column;
        gap: 11px;
        z-index: 2147483640;
        opacity: 0;
        transform-origin: bottom center;
        transform: translateY(10px) scale(0.955);
        scrollbar-width: thin;
        scrollbar-color: var(--c-scroll) transparent;
        transition:
          opacity 0.2s cubic-bezier(0.16, 1, 0.3, 1),
          transform 0.24s cubic-bezier(0.16, 1, 0.3, 1);
        will-change: transform, opacity;
      }
      .card.open {
        display: flex;
      }
      .card.visible {
        opacity: 1;
        transform: translateY(0) scale(1);
      }

      /* 卡片头部 */
      .head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }
      .head-left {
        display: flex;
        align-items: center;
        gap: 9px;
        min-width: 0;
      }
      .brand-orb {
        width: 28px;
        height: 28px;
        border-radius: 9px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        background: var(--c-orb-bg);
        border: 1px solid var(--c-input-border);
        color: var(--c-fg-sub);
        flex-shrink: 0;
        transition: all 0.22s ease;
      }
      .card.is-on .brand-orb {
        background: var(--c-accent-soft);
        border-color: var(--c-accent-border);
        color: var(--c-accent);
      }
      .card.is-on.is-ultra .brand-orb {
        background: var(--c-ultra-soft);
        border-color: var(--c-ultra-border);
        color: var(--c-ultra);
      }
      .card.is-on[data-tier='persistent'] .brand-orb {
        background: linear-gradient(135deg, rgba(99, 102, 241, 0.2), rgba(147, 197, 253, 0.18));
        border-color: rgba(191, 219, 254, 0.46);
        color: #e0e7ff;
        box-shadow: 0 0 12px -3px rgba(139, 92, 246, 0.48);
      }
      .theme-light .card.is-on[data-tier='persistent'] .brand-orb {
        color: #4f46e5;
        border-color: rgba(99, 102, 241, 0.42);
      }
      .brand-orb svg { width: 15px; height: 15px; }
      .head-meta {
        display: flex;
        flex-direction: column;
        gap: 1px;
        min-width: 0;
      }
      .head-title-row {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .head-title {
        font-size: 13px;
        font-weight: 600;
        letter-spacing: -0.01em;
      }
      .head-sub {
        font-size: 11px;
        color: var(--c-fg-muted);
      }
      .badge {
        font-size: 10px;
        font-weight: 600;
        padding: 1.5px 6px;
        border-radius: 999px;
        background: var(--c-accent-soft);
        color: var(--c-accent);
      }
      .badge.pro {
        background: var(--c-ultra-soft);
        border: 1px solid var(--c-ultra-border);
        color: var(--c-ultra);
      }
      .badge.warn {
        background: rgba(217, 119, 6, 0.16);
        color: #f59e0b;
      }

      /* 精致开关 */
      .sw {
        display: inline-flex;
        align-items: center;
        cursor: pointer;
        flex-shrink: 0;
      }
      .sw input { display: none; }
      .sw-track {
        width: 40px;
        height: 22px;
        border-radius: 999px;
        background: var(--c-track-off);
        border: 1px solid var(--c-input-border);
        position: relative;
        transition: background-color 0.22s cubic-bezier(0.22, 1, 0.36, 1), border-color 0.22s ease, box-shadow 0.22s ease;
      }
      .sw-thumb {
        position: absolute;
        top: 2px;
        left: 2px;
        width: 16px;
        height: 16px;
        border-radius: 999px;
        background: #ffffff;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
        transition: transform 0.24s cubic-bezier(0.34, 1.4, 0.64, 1), width 0.16s ease;
      }
      .sw:active .sw-thumb { width: 19px; }
      .sw input:checked + .sw-track {
        background: var(--c-accent);
        border-color: transparent;
        box-shadow: 0 0 0 3px var(--c-accent-soft);
      }
      .sw input:checked + .sw-track .sw-thumb {
        transform: translateX(18px);
      }
      .sw:active input:checked + .sw-track .sw-thumb {
        transform: translateX(15px);
      }

      /* 控制区 */
      .body {
        display: flex;
        flex-direction: column;
        gap: 11px;
        transition: opacity 0.22s ease, filter 0.22s ease;
      }
      .body.dim {
        opacity: 0.72;
      }

      .field {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .label-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .label {
        font-size: 11.5px;
        font-weight: 600;
        color: var(--c-fg-sub);
      }
      .hint {
        font-size: 10.5px;
        color: var(--c-fg-muted);
      }

      /* 自定义高定模型选择器 */
      .model-head-row {
        display: flex;
        align-items: stretch;
        gap: 6px;
      }
      .model-btn {
        flex: 1;
        min-width: 0;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 8px 10px;
        border-radius: 11px;
        border: 1px solid var(--c-input-border);
        background: var(--c-input-bg);
        color: var(--c-fg);
        font-family: inherit;
        text-align: left;
        cursor: pointer;
        transition: background-color 0.16s ease, border-color 0.18s ease, box-shadow 0.18s ease;
      }
      .model-btn:hover {
        background: var(--c-input-hover);
        border-color: var(--c-border-strong);
      }
      .model-btn[aria-expanded="true"] {
        border-color: var(--c-accent-border);
        background: var(--c-input-hover);
        box-shadow: 0 0 0 3px var(--c-accent-soft);
      }
      .model-btn-main {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
      }
      .model-btn-top {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .model-name {
        font-size: 12.5px;
        font-weight: 600;
        color: var(--c-fg);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .m-tag {
        font-size: 9.5px;
        font-weight: 600;
        padding: 1px 5px;
        border-radius: 5px;
        background: var(--c-tag-bg);
        color: var(--c-tag-fg);
        flex-shrink: 0;
      }
      .m-tag.primary {
        background: var(--c-accent-soft);
        color: var(--c-accent);
      }
      .m-tag.latest {
        background: rgba(56, 189, 248, 0.16);
        color: #38bdf8;
      }
      .m-tag.flagship {
        background: var(--c-ultra-soft);
        color: var(--c-ultra);
      }
      .m-tier-pill {
        font-size: 9.5px;
        font-weight: 550;
        padding: 1px 5px;
        border-radius: 5px;
        background: var(--c-tag-bg);
        color: var(--c-fg-muted);
        flex-shrink: 0;
        font-variant-numeric: tabular-nums;
      }
      .model-desc {
        font-size: 10.5px;
        color: var(--c-fg-muted);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .model-arrow {
        width: 14px;
        height: 14px;
        color: var(--c-fg-muted);
        flex-shrink: 0;
        transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1), color 0.16s ease;
      }
      .model-btn[aria-expanded="true"] .model-arrow {
        transform: rotate(180deg);
        color: var(--c-accent);
      }

      .icon-btn {
        width: 34px;
        border-radius: 11px;
        border: 1px solid var(--c-input-border);
        background: var(--c-input-bg);
        color: var(--c-fg-sub);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        flex-shrink: 0;
        transition: background-color 0.16s ease, color 0.16s ease, border-color 0.16s ease;
      }
      .icon-btn:hover {
        background: var(--c-input-hover);
        border-color: var(--c-border-strong);
        color: var(--c-fg);
      }
      .icon-btn svg { width: 14px; height: 14px; }
      .icon-btn.spin svg { animation: spin 0.7s linear infinite; }
      @keyframes spin { to { transform: rotate(360deg); } }

      /* 手风琴平滑展开的模型列表 */
      .model-drawer {
        display: grid;
        grid-template-rows: 0fr;
        opacity: 0;
        margin-top: -4px;
        transition:
          grid-template-rows 0.24s cubic-bezier(0.16, 1, 0.3, 1),
          opacity 0.18s ease,
          margin-top 0.24s cubic-bezier(0.16, 1, 0.3, 1);
      }
      .model-drawer.open {
        grid-template-rows: 1fr;
        opacity: 1;
        margin-top: 2px;
      }
      .model-drawer-inner {
        overflow: hidden;
      }
      .model-list {
        max-height: 196px;
        overflow-y: auto;
        padding: 4px;
        border-radius: 11px;
        background: var(--c-list-bg);
        border: 1px solid var(--c-input-border);
        display: flex;
        flex-direction: column;
        gap: 2px;
        scrollbar-width: thin;
        scrollbar-color: var(--c-scroll) transparent;
      }
      .model-list::-webkit-scrollbar { width: 5px; }
      .model-list::-webkit-scrollbar-thumb {
        background: var(--c-scroll);
        border-radius: 999px;
      }
      .model-item {
        width: 100%;
        border: 1px solid transparent;
        background: transparent;
        color: var(--c-fg);
        border-radius: 8px;
        padding: 7px 9px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        text-align: left;
        font-family: inherit;
        cursor: pointer;
        position: relative;
        transition: background-color 0.14s ease, border-color 0.14s ease, transform 0.12s ease;
      }
      .model-item:hover {
        background: var(--c-hover);
      }
      .model-item:active {
        transform: scale(0.99);
      }
      .model-item.selected {
        background: var(--c-accent-soft);
        border-color: var(--c-accent-border);
      }
      .model-item-left {
        display: flex;
        flex-direction: column;
        gap: 1.5px;
        min-width: 0;
      }
      .model-item-title {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        font-weight: 600;
      }
      .model-item.selected .model-item-title {
        color: var(--c-accent);
      }
      .model-item-desc {
        font-size: 10.5px;
        color: var(--c-fg-muted);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .check-ico {
        width: 14px;
        height: 14px;
        color: var(--c-accent);
        flex-shrink: 0;
        opacity: 0;
        transform: scale(0.7);
        transition: opacity 0.16s ease, transform 0.2s cubic-bezier(0.34, 1.56, 0.64, 1);
      }
      .model-item.selected .check-ico {
        opacity: 1;
        transform: scale(1);
      }

      /* 星尘能量推理进度条区域（同款 effort_upstream 物理滑块） */
      .effort-row {
        padding: 8px 10px 9px !important;
        border-radius: 12px !important;
        background: var(--c-input-bg);
        border: 1px solid var(--c-input-border);
        transition: box-shadow 0.22s ease, background-color 0.22s ease, border-color 0.22s ease;
      }
      .effort-row:hover {
        background: var(--c-input-hover) !important;
      }
      .effort-row[data-ces-max='true'] {
        border-color: rgba(167, 139, 250, 0.55) !important;
      }
      .effort-row .ces-ag-effort-title {
        font-size: 11.5px;
        font-weight: 600;
        color: var(--c-fg-sub);
        opacity: 1;
      }
      .effort-row .ces-ag-effort-value {
        font-size: 12px;
        font-weight: 700;
      }
      .effort-row .ces-inline {
        padding-top: 8px;
      }
      .effort-scale {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 2px;
        margin-top: 6px;
        padding: 0 1px;
      }
      .scale-btn {
        border: none;
        background: transparent;
        color: var(--c-fg-muted);
        font-family: inherit;
        font-size: 10.5px;
        font-weight: 500;
        padding: 2px 3px;
        border-radius: 5px;
        cursor: pointer;
        white-space: nowrap;
        flex-shrink: 0;
        transition: color 0.16s ease, background-color 0.16s ease, transform 0.14s ease;
      }
      .effort-scale.dense .scale-btn {
        font-size: 9.8px;
        padding: 2px 2px;
        letter-spacing: -0.02em;
      }
      .scale-btn:hover {
        color: var(--c-fg);
        background: var(--c-hover);
      }
      .scale-btn.active {
        color: var(--c-fg);
        font-weight: 700;
      }
      .scale-btn.active[data-tier='low'] { color: #60a5fa; }
      .scale-btn.active[data-tier='medium'] { color: #6384f8; }
      .scale-btn.active[data-tier='high'] { color: #818cf8; }
      .scale-btn.active[data-tier='xhigh'] { color: #9d7bf7; }
      .scale-btn.active[data-tier='max'] { color: #b488fa; }
      .scale-btn.active[data-tier='ultra'] { color: #c4b5fd; }
      .scale-btn.active[data-tier='persistent'] {
        color: #e0f2fe;
        text-shadow: 0 0 8px rgba(191, 219, 254, 0.5);
      }
      .theme-light .scale-btn.active[data-tier='ultra'] { color: #7c3aed; }
      .theme-light .scale-btn.active[data-tier='persistent'] {
        color: #4f46e5;
        text-shadow: none;
      }
      .theme-light .ces-ag-effort-value[data-ces-tier='persistent'] {
        background: linear-gradient(90deg, #3b82f6 0%, #6366f1 48%, #7c3aed 85%, #3b82f6 100%);
        background-size: 200% 100%;
        -webkit-background-clip: text;
        background-clip: text;
        color: transparent !important;
        filter: none;
      }
      .effort-tip {
        margin-top: 5px;
        font-size: 10px;
        color: var(--c-fg-muted);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        padding: 0 2px;
      }
      .ces-set {
        inset: auto;
        margin: 0;
        width: 276px;
        max-width: calc(100vw - 16px);
      }

      /* 权限与 Worktree 行 */
      .perm-row {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .sandbox-pills {
        flex: 1;
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 3px;
        background: var(--c-input-bg);
        border: 1px solid var(--c-input-border);
        border-radius: 10px;
        padding: 3px;
      }
      .sb-btn {
        border: 1px solid transparent;
        background: transparent;
        color: var(--c-fg-sub);
        font-family: inherit;
        font-size: 11.5px;
        font-weight: 500;
        padding: 5px 4px;
        border-radius: 7px;
        cursor: pointer;
        transition: all 0.16s ease;
      }
      .sb-btn:hover { color: var(--c-fg); }
      .sb-btn.active {
        background: var(--c-seg-active);
        border-color: var(--c-seg-border);
        color: var(--c-fg);
        font-weight: 600;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.14);
      }
      .sb-btn.active.danger {
        color: #f59e0b;
        border-color: rgba(245, 158, 11, 0.34);
        background: rgba(245, 158, 11, 0.11);
      }
      .tier-pills {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 3px;
        background: var(--c-input-bg);
        border: 1px solid var(--c-input-border);
        border-radius: 10px;
        padding: 3px;
      }
      .tier-btn {
        border: 1px solid transparent;
        background: transparent;
        color: var(--c-fg-sub);
        font-family: inherit;
        font-size: 11px;
        font-weight: 500;
        padding: 4.5px 4px;
        border-radius: 7px;
        cursor: pointer;
        transition: all 0.16s ease;
      }
      .tier-btn:hover { color: var(--c-fg); }
      .tier-btn.active {
        background: var(--c-seg-active);
        border-color: var(--c-seg-border);
        color: var(--c-fg);
        font-weight: 600;
      }
      .tier-btn.active.fast {
        background: var(--c-ultra-soft);
        border-color: var(--c-ultra-border);
        color: var(--c-ultra);
      }

      .wt-btn {
        height: 31px;
        padding: 0 10px;
        border-radius: 10px;
        border: 1px solid var(--c-input-border);
        background: var(--c-input-bg);
        color: var(--c-fg-sub);
        font-family: inherit;
        font-size: 11.5px;
        font-weight: 500;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        cursor: pointer;
        flex-shrink: 0;
        transition: all 0.18s ease;
      }
      .wt-btn:hover {
        background: var(--c-input-hover);
        color: var(--c-fg);
      }
      .wt-btn.on {
        background: var(--c-accent-soft);
        border-color: var(--c-accent-border);
        color: var(--c-accent);
        font-weight: 600;
      }
      .wt-dot {
        width: 6px;
        height: 6px;
        border-radius: 999px;
        background: currentColor;
        opacity: 0.7;
      }

      /* 底部状态栏 */
      .foot {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding-top: 9px;
        border-top: 1px solid var(--c-divider);
        font-size: 11px;
        color: var(--c-fg-muted);
      }
      .foot-left {
        display: inline-flex;
        align-items: center;
        gap: 5px;
      }
      .foot-left.ok {
        color: var(--c-accent);
        font-weight: 500;
      }

      /* 深浅双主题变量（柔和磨砂毛玻璃 + 高可读对比文字） */
      .theme-dark {
        --c-fg: #f3f6fb;
        --c-fg-sub: #c6cfde;
        --c-fg-muted: #939eb2;
        --c-hover: rgba(255, 255, 255, 0.08);
        --c-dot-off: #7b8599;
        --c-accent: #19c37d;
        --c-accent-soft: rgba(25, 195, 125, 0.14);
        --c-accent-soft-hover: rgba(25, 195, 125, 0.23);
        --c-accent-border: rgba(25, 195, 125, 0.36);
        --c-ultra: #c4b5fd;
        --c-ultra-soft: rgba(139, 92, 246, 0.19);
        --c-ultra-soft-hover: rgba(139, 92, 246, 0.29);
        --c-ultra-border: rgba(167, 139, 250, 0.44);
        --c-ultra-grad: linear-gradient(135deg, rgba(139, 92, 246, 0.32), rgba(56, 189, 248, 0.22));
        --c-card-bg: rgba(20, 22, 29, 0.88);
        --c-card-border: rgba(255, 255, 255, 0.12);
        --c-shadow: 0 20px 48px rgba(0, 0, 0, 0.58), inset 0 1px 0 rgba(255, 255, 255, 0.09);
        --c-orb-bg: rgba(255, 255, 255, 0.06);
        --c-input-bg: rgba(255, 255, 255, 0.055);
        --c-input-hover: rgba(255, 255, 255, 0.085);
        --c-input-border: rgba(255, 255, 255, 0.1);
        --c-border-strong: rgba(255, 255, 255, 0.18);
        --c-list-bg: rgba(13, 15, 21, 0.82);
        --c-track-off: rgba(255, 255, 255, 0.14);
        --c-seg-active: rgba(255, 255, 255, 0.12);
        --c-seg-border: rgba(255, 255, 255, 0.14);
        --c-tag-bg: rgba(255, 255, 255, 0.09);
        --c-tag-fg: #c6cfde;
        --c-divider: rgba(255, 255, 255, 0.085);
        --c-scroll: rgba(255, 255, 255, 0.18);
      }
      .theme-light {
        --c-fg: #111827;
        --c-fg-sub: #374151;
        --c-fg-muted: #5b6474;
        --c-hover: rgba(15, 23, 42, 0.06);
        --c-dot-off: #9ca3af;
        --c-accent: #0d946f;
        --c-accent-soft: rgba(13, 148, 111, 0.11);
        --c-accent-soft-hover: rgba(13, 148, 111, 0.19);
        --c-accent-border: rgba(13, 148, 111, 0.34);
        --c-ultra: #7c3aed;
        --c-ultra-soft: rgba(124, 58, 237, 0.11);
        --c-ultra-soft-hover: rgba(124, 58, 237, 0.19);
        --c-ultra-border: rgba(124, 58, 237, 0.36);
        --c-ultra-grad: linear-gradient(135deg, rgba(124, 58, 237, 0.16), rgba(14, 165, 233, 0.14));
        --c-card-bg: rgba(255, 255, 255, 0.91);
        --c-card-border: rgba(15, 23, 42, 0.11);
        --c-shadow: 0 18px 40px rgba(15, 23, 42, 0.16), inset 0 1px 0 rgba(255, 255, 255, 0.92);
        --c-orb-bg: rgba(15, 23, 42, 0.045);
        --c-input-bg: rgba(15, 23, 42, 0.04);
        --c-input-hover: rgba(15, 23, 42, 0.07);
        --c-input-border: rgba(15, 23, 42, 0.095);
        --c-border-strong: rgba(15, 23, 42, 0.18);
        --c-list-bg: rgba(248, 250, 252, 0.92);
        --c-track-off: #cbd5e1;
        --c-seg-active: rgba(255, 255, 255, 0.95);
        --c-seg-border: rgba(15, 23, 42, 0.1);
        --c-tag-bg: rgba(15, 23, 42, 0.07);
        --c-tag-fg: #374151;
        --c-divider: rgba(15, 23, 42, 0.085);
        --c-scroll: rgba(15, 23, 42, 0.18);
      }
    \`;

    let state = {
      enabled: false,
      model: 'gpt-6.3-astra',
      effort: 'medium',
      sandbox: 'workspace-write',
      service_tier: 'default',
      worktree: false,
      modelCatalog: [{ slug: 'gpt-6.3-astra', displayName: 'GPT-6.3-Astra', tag: '最新', desc: '最新旗舰 · 深度直觉推理，支持 7 档含持久模式', efforts: DEFAULT_EFFORT_IDS }],
      codexStatus: { ok: true, version: '', loginStatus: '已就绪' },
    };

    let isOpen = false;
    let isModelOpen = false;
    let hostEl = null;
    let shadow = null;
    let els = {};
    let toastTimer = null;
    let cardResizeObs = null;
    let effortSlider = null;
    let effortSliderKey = '';
    let effortMenu = null;
    let effortMenuAbort = null;

    const effortSeat = {
      baseName: 'GPT-6.3-Astra',
      currentEffort: 'medium',
      effortLevels: DEFAULT_EFFORT_IDS.map(id => {
        const meta = effortMeta(id);
        return { effort: id, label: meta.label };
      }),
      selectEffort(item) {
        if (item && item.effort && item.effort !== state.effort) {
          commitPatch({ effort: item.effort });
        }
      },
    };

    function closeEffortMenu() {
      if (!effortMenu) return;
      effortMenuAbort?.abort();
      effortMenuAbort = null;
      try { effortMenu.hidePopover?.(); } catch {}
      effortMenu.remove();
      effortMenu = null;
    }

    function openEffortMenu(x, y) {
      closeEffortMenu();
      const menu = document.createElement('div');
      effortMenu = menu;
      menu.className = 'ces-set';
      menu.setAttribute('role', 'dialog');
      menu.style.position = 'fixed';
      const groups = [
        ['motion', '动画效果', [['fast', '快速'], ['quick', '简洁'], ['full', '完整']]],
        ['ticks', '刻度点', [['highlight', '亮白'], ['dim', '柔和'], ['hidden', '隐藏']]],
        ['theme', '滑块风格', [['auto', '自动'], ['codex', '星尘'], ['claude', '点阵']]],
      ];
      const btns = [];
      const syncBtns = () => {
        const prefs = effortEngine.readSettings(window);
        for (const [b, k, v] of btns) {
          b.classList.toggle('is-on', prefs[k] === v);
        }
      };
      for (const [k, title, opts] of groups) {
        const g = document.createElement('div');
        g.className = 'ces-set-group';
        const lbl = document.createElement('div');
        lbl.className = 'ces-set-label';
        lbl.textContent = title;
        const row = document.createElement('div');
        row.className = 'ces-set-opts';
        for (const [v, text] of opts) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'ces-set-opt';
          b.textContent = text;
          b.addEventListener('click', e => {
            e.stopPropagation();
            effortEngine.writeSettings({ [k]: v }, window);
            syncBtns();
            effortSlider?.refresh();
          });
          btns.push([b, k, v]);
          row.appendChild(b);
        }
        g.appendChild(lbl);
        g.appendChild(row);
        menu.appendChild(g);
      }
      syncBtns();
      els.wrap.appendChild(menu);
      const mw = 276;
      const mh = menu.offsetHeight || 190;
      menu.style.left = Math.max(8, Math.min(window.innerWidth - mw - 8, x)) + 'px';
      menu.style.top = Math.max(8, Math.min(window.innerHeight - mh - 8, y)) + 'px';
      effortMenuAbort = new AbortController();
      document.addEventListener('pointerdown', ev => {
        const path = ev.composedPath ? ev.composedPath() : [];
        if (!path.includes(menu)) closeEffortMenu();
      }, { capture: true, signal: effortMenuAbort.signal });
    }

    function syncEffortSlider() {
      if (!els.effortSlot || !els.effortRow) return;
      const curM = getCurrentModelObj();
      const supported = Array.isArray(curM.efforts) && curM.efforts.length ? curM.efforts : DEFAULT_EFFORT_IDS;
      const levels = supported.map(id => {
        const meta = effortMeta(id, curM);
        return { effort: id, label: meta.label, tip: meta.tip };
      });
      const nextKey = curM.slug + '::' + levels.map(l => l.effort).join(',');

      effortSeat.baseName = curM.displayName || curM.slug || 'Codex';
      effortSeat.effortLevels = levels;
      effortSeat.currentEffort = state.effort;

      if (els.effortTip) {
        els.effortTip.textContent = effortMeta(state.effort, curM).tip;
      }

      // 底部文字刻度标尺（6+ 档位自动启用紧凑不折行布局）
      const scaleSig = levels.map(l => l.effort).join('|') + '::' + state.effort;
      if (els.effortScale && els.effortScale.dataset.sig !== scaleSig) {
        els.effortScale.dataset.sig = scaleSig;
        els.effortScale.classList.toggle('dense', levels.length >= 6);
        els.effortScale.innerHTML = '';
        for (const l of levels) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.dataset.tier = l.effort;
          btn.className = 'scale-btn' + (l.effort === state.effort ? ' active' : '');
          btn.textContent = l.label;
          btn.title = l.label + '：' + l.tip;
          btn.addEventListener('click', e => {
            e.stopPropagation();
            if (l.effort !== state.effort) commitPatch({ effort: l.effort });
          });
          els.effortScale.appendChild(btn);
        }
      }

      if (!isOpen) {
        if (effortSlider) {
          effortSlider.unmount();
          effortSlider = null;
          effortSliderKey = '';
        }
        return;
      }

      if (effortSlider && effortSliderKey !== nextKey) {
        effortSlider.unmount();
        effortSlider = null;
      }
      if (!effortSlider && levels.length) {
        effortSliderKey = nextKey;
        effortSlider = effortEngine.mountCodexEffortSlider({
          container: els.effortSlot,
          row: els.effortRow,
          valueElement: els.effortVal,
          seat: effortSeat,
          caption: '思考档位',
          onVisualChange: info => {
            if (info?.effort) {
              if (els.effortTip) {
                els.effortTip.textContent = effortMeta(info.effort, getCurrentModelObj()).tip;
              }
              if (els.effortScale) {
                for (const b of els.effortScale.querySelectorAll('.scale-btn')) {
                  b.classList.toggle('active', b.dataset.tier === info.effort);
                }
              }
            }
          },
        });
      }
      if (effortSlider) {
        const inst = effortSlider;
        queueMicrotask(() => { if (inst === effortSlider) inst.refresh(); });
      }
    }

    function getCurrentModelObj() {
      const list = Array.isArray(state.modelCatalog) && state.modelCatalog.length
        ? state.modelCatalog
        : [{ slug: state.model, displayName: state.model, tag: '', desc: '', efforts: DEFAULT_EFFORT_IDS }];
      return list.find(m => m.slug === state.model) || {
        slug: state.model,
        displayName: state.model,
        tag: '',
        desc: '本机 Codex 可用模型',
        efforts: DEFAULT_EFFORT_IDS,
      };
    }

    function positionCard() {
      if (!isOpen || !els.trigger || !els.card) return;
      const r = els.trigger.getBoundingClientRect();
      const cardW = els.card.offsetWidth || 344;
      const cardH = els.card.offsetHeight || 290;
      let left = r.left + r.width / 2 - cardW / 2;
      left = Math.max(12, Math.min(left, window.innerWidth - cardW - 12));
      let top = r.top - cardH - 10;
      let originY = 'bottom';
      if (top < 12) {
        top = r.bottom + 8;
        originY = 'top';
      }
      const originX = Math.max(20, Math.min(cardW - 20, Math.round(r.left + r.width / 2 - left)));
      els.card.style.transformOrigin = originX + 'px ' + originY;
      els.card.style.left = Math.round(left) + 'px';
      els.card.style.top = Math.round(top) + 'px';
    }

    function setModelDrawer(open) {
      isModelOpen = Boolean(open);
      els.modelBtn?.setAttribute('aria-expanded', isModelOpen ? 'true' : 'false');
      els.modelDrawer?.classList.toggle('open', isModelOpen);
      // 展开/收起过渡期间连续追踪锚点位置，保持底边丝滑紧贴胶囊上方
      let frames = 0;
      const follow = () => {
        positionCard();
        if (++frames < 18 && isOpen) requestAnimationFrame(follow);
      };
      requestAnimationFrame(follow);
    }

    function openCard() {
      if (isOpen) return;
      isOpen = true;
      els.trigger.setAttribute('aria-expanded', 'true');
      els.card.classList.add('open');
      syncEffortSlider();
      positionCard();
      requestAnimationFrame(() => {
        positionCard();
        els.card.classList.add('visible');
      });
    }

    function closeCard() {
      if (!isOpen) return;
      isOpen = false;
      closeEffortMenu();
      setModelDrawer(false);
      els.trigger?.setAttribute('aria-expanded', 'false');
      els.card?.classList.remove('visible');
      setTimeout(() => {
        if (!isOpen) {
          els.card?.classList.remove('open');
          syncEffortSlider();
        }
      }, 220);
    }

    function showToast(msg, ok = true) {
      if (!els.toast) return;
      els.toast.textContent = msg;
      els.toast.className = 'foot-left' + (ok ? ' ok' : '');
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        toastTimer = null;
        if (els.toast) {
          els.toast.textContent = state.enabled ? '已启用 · 下轮自动派单' : 'Gemini 4 独立执行';
          els.toast.className = 'foot-left';
        }
      }, 2000);
    }

    function commitPatch(patch, toastText) {
      state = { ...state, ...patch };
      const curM = getCurrentModelObj();
      if (Array.isArray(curM.efforts) && curM.efforts.length && !curM.efforts.includes(state.effort)) {
        state.effort = pickFallbackEffort(state.effort, curM.efforts);
      }
      renderUI();
      showToast(toastText || (state.enabled ? ('已保存 · ' + shortModel(state.model) + ' (' + effortMeta(state.effort, curM).label + ')') : '已切回 Gemini 独立模式'), true);
      try {
        const cid = state.conversationId || getActiveConversationId(hostEl?.parentElement);
        if (typeof window.${BINDING_SAVE} === 'function') {
          window.${BINDING_SAVE}(JSON.stringify({
            conversationId: cid || '',
            enabled: Boolean(state.enabled),
            model: state.model,
            effort: state.effort,
            sandbox: state.sandbox,
            service_tier: state.service_tier || 'default',
            worktree: Boolean(state.worktree),
          }));
        }
      } catch {}
    }

    function tagClass(tag) {
      if (tag === '最新') return 'm-tag latest';
      if (tag === '主力') return 'm-tag primary';
      if (tag === '旗舰') return 'm-tag flagship';
      return 'm-tag';
    }

    function renderModelList() {
      const list = Array.isArray(state.modelCatalog) && state.modelCatalog.length
        ? state.modelCatalog
        : [getCurrentModelObj()];
      const sig = list.map(m => m.slug + ':' + (m.efforts?.length || 0)).join('|') + '::' + state.model;
      if (els.modelList.dataset.sig === sig) return;
      els.modelList.dataset.sig = sig;
      els.modelList.innerHTML = '';

      for (const m of list) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'model-item' + (m.slug === state.model ? ' selected' : '');
        const tierCount = Array.isArray(m.efforts) && m.efforts.length ? m.efforts.length : 0;
        btn.innerHTML = \`
          <div class="model-item-left">
            <div class="model-item-title">
              <span>\${escapeHtml(m.displayName || m.slug)}</span>
              \${m.tag ? '<span class="' + tagClass(m.tag) + '">' + escapeHtml(m.tag) + '</span>' : ''}
              \${tierCount ? '<span class="m-tier-pill">' + tierCount + '档</span>' : ''}
            </div>
            \${m.desc ? '<div class="model-item-desc">' + escapeHtml(m.desc) + '</div>' : ''}
          </div>
          <svg class="check-ico" viewBox="0 0 16 16" fill="none">
            <path d="M3.5 8.2L6.6 11.3L12.8 5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        \`;
        btn.addEventListener('click', () => {
          commitPatch({ model: m.slug });
          setModelDrawer(false);
        });
        els.modelList.appendChild(btn);
      }
    }

    function renderUI() {
      if (!els.wrap) return;
      const dark = detectDark();
      const footerEl = hostEl?.closest?.('.agy-composer-footer');
      const fw = footerEl ? footerEl.getBoundingClientRect().width : 999;
      const compactCls = fw < 560 ? ' compact-2' : fw < 740 ? ' compact-1' : '';
      els.wrap.className = 'wrap ' + (dark ? 'theme-dark' : 'theme-light') + compactCls;

      const on = Boolean(state.enabled);
      const curM = getCurrentModelObj();
      const eff = effortMeta(state.effort, curM);
      const isUltra = HIGH_TIER_EFFORTS.has(eff.id);

      // 底部小胶囊（运行中优先显示实时进度与计时）
      const activeRun = state.runsSummary?.active || null;
      const lastRun = state.runsSummary?.last || null;
      els.trigger.classList.toggle('on', on);
      els.trigger.classList.toggle('ultra', on && isUltra && !activeRun);
      els.trigger.classList.toggle('busy', Boolean(activeRun));
      els.trigger.dataset.tier = on && !activeRun ? eff.id : '';

      if (activeRun) {
        const sec = Math.round(Number(activeRun.elapsedSec || 0));
        els.trigText.innerHTML = escapeHtml(activeRun.phase || '执行中') + ' <span class="trig-sep">·</span> ' + sec + 's';
        els.trigger.title = 'ChatGPT 正在执行：' + (activeRun.title || '') + ' — ' + (activeRun.currentDetail || activeRun.phase || '');
      } else if (on) {
        const fastBolt = state.service_tier === 'fast' ? ' ⚡' : '';
        els.trigText.innerHTML = escapeHtml(shortModel(curM.displayName || state.model)) + ' <span class="trig-sep">·</span> ' + escapeHtml(eff.short) + fastBolt;
        els.trigger.title = 'ChatGPT 力工已开启：' + (curM.displayName || state.model) + '（' + eff.label + (state.service_tier === 'fast' ? ' · 极速' : state.service_tier === 'flex' ? ' · 省额' : '') + '）— 点击展开设置';
      } else {
        els.trigText.textContent = 'ChatGPT';
        els.trigger.title = 'ChatGPT 力工已关闭 — 点击展开设置';
      }

      // 动态自适应订阅额度微标 + 卡片单/双列额度条 + 4 格遥测
      const q = state.quota;
      const m = state.metrics;
      const qWindows = Array.isArray(q?.windows) && q.windows.length
        ? q.windows
        : [q?.fiveHour, q?.weekly].filter(Boolean);
      const planLabel = q?.planLabel || 'ChatGPT';
      const isProPlan = /^(pro|team|business|enterprise)/i.test(String(q?.planType || ''));
      const toneOf = rem => (rem <= 12 ? 'low' : rem <= 30 ? 'warn' : '');
      const fmtTok = n => {
        const v = Number(n) || 0;
        if (v >= 1000000) return (v / 1000000).toFixed(1) + 'M';
        if (v >= 1000) return (v / 1000).toFixed(1) + 'k';
        return String(v);
      };

      if (els.qMini) {
        const hasQuotaMini = q?.available && (qWindows.length > 0 || q?.credits?.unlimited);
        if (!activeRun && (hasQuotaMini || (m?.available && typeof m.tokPerSec === 'number'))) {
          els.qMini.classList.remove('hidden');
          const parts = [];
          if (m?.available && typeof m.tokPerSec === 'number') {
            const sp = m.tokPerSec;
            const sCls = sp >= 35 ? 'good' : sp >= 15 ? 'warn' : 'low';
            const cacheTip = typeof m.cacheHitRate === 'number' ? (' · 缓存 ' + m.cacheHitRate.toFixed(1) + '%') : '';
            parts.push('<span class="q-speed ' + sCls + '" title="最近生成速度 ' + sp.toFixed(1) + ' tok/s' + cacheTip + '">' + sp.toFixed(1) + ' tok/s</span>');
          }
          if (q?.credits?.unlimited) {
            parts.push('<span class="q-pair" title="' + escapeHtml(planLabel) + ' 无限额度">' + iconSvg('infinity') + '∞</span>');
          } else {
            for (const w of qWindows) {
              const rem = Math.round(w.remainingPercent);
              const tCls = toneOf(rem);
              const wTitle = planLabel + ' ' + (w.label || '额度') + ' ' + rem + '%' + (w.resetIn ? (' (' + w.resetIn + ' 后重置)') : '');
              parts.push('<span class="q-pair ' + tCls + '" title="' + escapeHtml(wTitle) + '">' + iconSvg(w.icon) + rem + '%</span>');
            }
          }
          const qHtml = parts.join('');
          if (els.qMini.dataset.sig !== qHtml) {
            els.qMini.dataset.sig = qHtml;
            els.qMini.innerHTML = qHtml;
          }
        } else {
          els.qMini.classList.add('hidden');
        }
      }

      if (els.teleStrip) {
        if (m?.available) {
          els.teleStrip.classList.remove('hidden');
          if (typeof m.tokPerSec === 'number') {
            const sp = m.tokPerSec;
            els.ctSpeed.textContent = sp.toFixed(1);
            els.ctSpeed.className = 'tele-v ' + (sp >= 35 ? 'good' : sp >= 15 ? 'warn' : 'low');
            els.ctSpeedBox.title = '最近请求 ' + sp.toFixed(1) + ' tok/s（耗时 ' + (m.lastDurationSec || '-') + 's）';
          } else {
            els.ctSpeed.textContent = '--';
            els.ctSpeed.className = 'tele-v';
          }
          if (typeof m.cacheHitRate === 'number') {
            const ch = m.cacheHitRate;
            els.ctCache.textContent = ch.toFixed(0) + '%';
            els.ctCache.className = 'tele-v ' + (ch >= 70 ? 'good' : ch >= 30 ? 'warn' : '');
            els.ctCacheBox.title = '本次缓存命中 ' + ch.toFixed(1) + '%（累计 ' + (m.totalCacheHitRate ?? '-') + '%）';
          } else {
            els.ctCache.textContent = '--';
            els.ctCache.className = 'tele-v';
          }
          if (typeof m.contextPercent === 'number') {
            const cp = m.contextPercent;
            els.ctCtx.textContent = cp.toFixed(0) + '%';
            els.ctCtx.className = 'tele-v ' + (cp >= 85 ? 'low' : cp >= 65 ? 'warn' : '');
            els.ctCtxBox.title = '上下文 ' + fmtTok(m.contextUsed) + ' / ' + fmtTok(m.contextWindow) + ' (' + cp.toFixed(1) + '%)';
          } else {
            els.ctCtx.textContent = '--';
            els.ctCtx.className = 'tele-v';
          }
          if (typeof m.reasoningRatio === 'number') {
            els.ctReason.textContent = Math.round(m.reasoningRatio) + '%';
            els.ctReason.className = 'tele-v ultra';
            els.ctReasonBox.title = '思考 Token ' + fmtTok(m.lastReasoningTokens) + ' / 输出 ' + fmtTok(m.lastOutputTokens);
          } else {
            els.ctReason.textContent = '--';
            els.ctReason.className = 'tele-v';
          }
        } else {
          els.teleStrip.classList.add('hidden');
        }
      }

      if (els.quotaGrid) {
        if (q?.available && (qWindows.length > 0 || q?.credits?.unlimited)) {
          els.quotaGrid.classList.remove('hidden');
          const singleMode = qWindows.length <= 1;
          els.quotaGrid.classList.toggle('single', singleMode);

          const renderCol = (w, showPlanChip) => {
            const rem = Math.round(w.remainingPercent);
            const t = toneOf(rem);
            const resetTxt = w.expiredReset ? '窗口已重置' : (w.resetIn ? (w.resetIn + ' 后重置') : '实时同步');
            const creditInfo = q?.credits?.hasCredits && Number(q.credits.balance) > 0
              ? ('余额 $' + escapeHtml(q.credits.balance))
              : '';
            const footHtml = creditInfo
              ? '<div class="quota-foot-row"><span class="quota-sub">' + escapeHtml(resetTxt) + '</span><span class="quota-sub">' + creditInfo + '</span></div>'
              : '<span class="quota-sub">' + escapeHtml(resetTxt) + '</span>';
            return (
              '<div class="quota-col">' +
                '<div class="quota-head">' +
                  '<span class="quota-lbl">' + iconSvg(w.icon) + escapeHtml(w.label || '额度剩余') +
                    (showPlanChip ? '<span class="quota-plan-chip">' + escapeHtml(planLabel) + '</span>' : '') +
                  '</span>' +
                  '<span class="quota-num' + (t ? ' ' + t : '') + '">' + rem + '%</span>' +
                '</div>' +
                '<div class="quota-track"><div class="quota-fill' + (t ? ' ' + t : '') + '" style="width:' + Math.max(2, Math.min(100, rem)) + '%"></div></div>' +
                footHtml +
              '</div>'
            );
          };

          let gridHtml = '';
          if (q?.credits?.unlimited && !qWindows.length) {
            gridHtml =
              '<div class="quota-col">' +
                '<div class="quota-head">' +
                  '<span class="quota-lbl">' + iconSvg('infinity') + escapeHtml(planLabel) + ' 订阅额度</span>' +
                  '<span class="quota-num">无限制</span>' +
                '</div>' +
                '<div class="quota-track"><div class="quota-fill" style="width:100%"></div></div>' +
                '<span class="quota-sub">当前套餐无周期限额</span>' +
              '</div>';
          } else if (singleMode) {
            gridHtml = renderCol(qWindows[0], true);
          } else {
            gridHtml = renderCol(qWindows[0], false) + '<div class="quota-sep"></div>' + renderCol(qWindows[1], false);
          }

          let warnTxt = '';
          if (!q?.credits?.unlimited) {
            for (const w of qWindows) {
              if (!w.expiredReset && w.remainingPercent <= 0.5) {
                warnTxt = '⚠ ' + planLabel + ' ' + (w.shortLabel || '') + '额度已用尽' + (w.resetIn ? (' · ' + w.resetIn + ' 后重置') : '');
                break;
              }
            }
          }
          if (warnTxt) {
            gridHtml += '<div class="quota-warn-line">' + escapeHtml(warnTxt) + '</div>';
          }
          if (els.quotaGrid.dataset.sig !== gridHtml) {
            els.quotaGrid.dataset.sig = gridHtml;
            els.quotaGrid.innerHTML = gridHtml;
          }
        } else {
          els.quotaGrid.classList.add('hidden');
        }
      }

      // 悬浮卡片内嵌实时进度 / 最近任务摘要
      if (els.liveBox && els.lastBar) {
        if (activeRun) {
          els.liveBox.classList.remove('hidden');
          els.lastBar.classList.add('hidden');
          els.liveTitle.textContent = activeRun.title || 'ChatGPT 正在执行';
          els.liveTime.textContent = Number(activeRun.elapsedSec || 0).toFixed(1) + 's';
          if (els.liveStopBtn) els.liveStopBtn.dataset.runId = activeRun.runId || '';
          els.livePhase.textContent = (activeRun.phase || '执行中') + (activeRun.currentDetail ? ' · ' + activeRun.currentDetail : '');
          const evs = Array.isArray(activeRun.recentEvents) ? activeRun.recentEvents.slice().reverse() : [];
          els.liveEvents.innerHTML = evs.map(ev =>
            '<div class="live-ev"><span class="live-ev-txt">' + String(ev.title || '').replace(/</g, '&lt;') + '</span><span>' + escapeHtml(ev.ts || '') + '</span></div>'
          ).join('');
        } else {
          els.liveBox.classList.add('hidden');
          if (lastRun) {
            els.lastBar.classList.remove('hidden');
            const okRun = lastRun.status === 'completed';
            const filesInfo = lastRun.filesCount ? (' · 改' + lastRun.filesCount + '文件') : '';
            els.lastBarTxt.innerHTML = '<span class="' + (okRun ? 'last-ok' : 'last-err') + '">' + (okRun ? '✓' : '!') + '</span> ' + String(lastRun.title || '最近任务').replace(/</g, '&lt;');
            els.lastBarMeta.textContent = Number(lastRun.elapsedSec || 0).toFixed(1) + 's' + filesInfo;
          } else {
            els.lastBar.classList.add('hidden');
          }
        }
      }

      // 卡片头部与状态
      els.card.classList.toggle('is-on', on);
      els.card.classList.toggle('is-ultra', isUltra);
      els.card.dataset.tier = on ? eff.id : '';
      els.toggle.checked = on;
      els.body.classList.toggle('dim', !on);
      if (els.headSub) {
        const cid = state.conversationId || '';
        const otherN = Number(state.runsSummary?.otherActiveCount || 0);
        const scopeTag = cid ? ('本对话 · ' + cid.slice(0, 8)) : '新对话（独立配置）';
        els.headSub.textContent = otherN > 0 ? (scopeTag + ' · 另有 ' + otherN + ' 个对话运行中') : (scopeTag + ' · 独立生效');
      }

      const ok = state.codexStatus?.ok !== false;
      els.badge.textContent = ok ? (planLabel + ' 就绪') : '未就绪';
      els.badge.className = 'badge' + (ok ? (isProPlan ? ' pro' : '') : ' warn');

      // 服务速度档位
      const curTier = state.service_tier || 'default';
      for (const tb of els.tierBtns || []) {
        const active = tb.dataset.stier === curTier;
        tb.classList.toggle('active', active);
        tb.classList.toggle('fast', active && curTier === 'fast');
      }

      // 当前模型展示行
      els.curModelName.textContent = curM.displayName || state.model;
      els.curModelDesc.textContent = curM.desc || state.model;
      if (curM.tag) {
        els.curModelTag.textContent = curM.tag;
        els.curModelTag.className = tagClass(curM.tag);
        els.curModelTag.style.display = '';
      } else {
        els.curModelTag.style.display = 'none';
      }
      renderModelList();

      // 星尘物理推理进度条同步
      syncEffortSlider();

      // 沙箱权限胶囊
      for (const sb of els.sbBtns) {
        const active = sb.dataset.sb === (state.sandbox || 'workspace-write');
        sb.classList.toggle('active', active);
        sb.classList.toggle('danger', active && sb.dataset.sb === 'danger-full-access');
      }

      // Worktree
      const wt = Boolean(state.worktree);
      els.wtBtn.classList.toggle('on', wt);
      els.wtText.textContent = wt ? 'Worktree' : '当前目录';

      if (!toastTimer) {
        els.toast.textContent = on ? '已启用 · 下轮自动派单' : 'Gemini 4 独立执行';
        els.toast.className = 'foot-left';
      }
    }

    function buildDom() {
      hostEl = document.createElement('div');
      hostEl.id = HOST_ID;
      hostEl.setAttribute('data-codex-capsule', '1');
      shadow = hostEl.attachShadow({ mode: 'open' });

      shadow.innerHTML = \`
        <style>\${UPSTREAM_EFFORT_CSS}\n\${CSS}</style>
        <div class="wrap theme-dark" id="wrap">
          <button type="button" class="trigger" id="trigger" aria-expanded="false">
            <span class="dot"></span>
            <span id="trigText">ChatGPT</span>
            <span class="q-mini hidden" id="qMini"></span>
            <svg class="chev" viewBox="0 0 16 16" fill="none">
              <path d="M4.5 6.5L8 10L11.5 6.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </button>

          <div class="card" id="card" role="dialog" aria-label="ChatGPT 力工设置">
            <div class="head">
              <div class="head-left">
                <div class="brand-orb">
                  <svg viewBox="0 0 20 20" fill="none">
                    <path d="M5 7L8.5 10L5 13M10.5 13H15" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
                  </svg>
                </div>
                <div class="head-meta">
                  <div class="head-title-row">
                    <span class="head-title">ChatGPT 力工</span>
                    <span class="badge" id="badge">检测中</span>
                  </div>
                  <span class="head-sub" id="headSub">本对话独立配置 · 互不干扰</span>
                </div>
              </div>
              <label class="sw" title="开启或关闭 ChatGPT 执行">
                <input type="checkbox" id="toggle" />
                <span class="sw-track"><span class="sw-thumb"></span></span>
              </label>
            </div>

            <div class="quota-grid hidden" id="quotaGrid"></div>

            <div class="tele-strip hidden" id="teleStrip">
              <div class="tele-box" id="ctSpeedBox">
                <span class="tele-k">tok/s</span>
                <span class="tele-v" id="ctSpeed">--</span>
              </div>
              <div class="tele-box" id="ctCacheBox">
                <span class="tele-k">缓存命中</span>
                <span class="tele-v" id="ctCache">--</span>
              </div>
              <div class="tele-box" id="ctCtxBox">
                <span class="tele-k">上下文</span>
                <span class="tele-v" id="ctCtx">--</span>
              </div>
              <div class="tele-box" id="ctReasonBox">
                <span class="tele-k">思考占比</span>
                <span class="tele-v" id="ctReason">--</span>
              </div>
            </div>

            <div class="live-box hidden" id="liveBox">
              <div class="live-top">
                <span class="live-title" id="liveTitle">执行中</span>
                <div class="live-top-right">
                  <span class="live-time" id="liveTime">0.0s</span>
                  <button type="button" class="live-stop" id="liveStopBtn" title="安全停止当前 Codex 任务并保留已改动文件">停止</button>
                </div>
              </div>
              <div class="live-track"><div class="live-beam"></div></div>
              <div class="live-phase" id="livePhase">准备就绪...</div>
              <div class="live-events" id="liveEvents"></div>
            </div>

            <div class="last-bar hidden" id="lastBar">
              <span class="last-bar-txt" id="lastBarTxt"></span>
              <span id="lastBarMeta"></span>
            </div>

            <div class="body" id="body">
              <div class="field">
                <div class="label-row">
                  <span class="label">执行模型</span>
                  <span class="hint">点击展开列表切换</span>
                </div>
                <div class="model-head-row">
                  <button type="button" class="model-btn" id="modelBtn" aria-expanded="false">
                    <div class="model-btn-main">
                      <div class="model-btn-top">
                        <span class="model-name" id="curModelName">GPT-6.3-Astra</span>
                        <span class="m-tag latest" id="curModelTag">最新</span>
                      </div>
                      <span class="model-desc" id="curModelDesc">最新旗舰 · 深度直觉推理，支持 7 档含持久模式</span>
                    </div>
                    <svg class="model-arrow" viewBox="0 0 16 16" fill="none">
                      <path d="M4.5 6.5L8 10L11.5 6.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
                    </svg>
                  </button>
                  <button type="button" class="icon-btn" id="refreshBtn" title="刷新订阅、模型与额度状态">
                    <svg viewBox="0 0 16 16" fill="none">
                      <path d="M13.5 8A5.5 5.5 0 1 1 11.89 4.11M13.5 2.5V5.5H10.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
                    </svg>
                  </button>
                </div>
                <div class="model-drawer" id="modelDrawer">
                  <div class="model-drawer-inner">
                    <div class="model-list" id="modelList"></div>
                  </div>
                </div>
              </div>

              <div class="field">
                <div class="ces-ag-effort-row effort-row" id="effortRow" title="拖动或点击调节思考档位 · 右键可自定义动画与风格">
                  <div class="ces-ag-effort-head">
                    <span class="ces-ag-effort-title">思考档位</span>
                    <span class="ces-ag-effort-value" id="effortVal">中</span>
                  </div>
                  <div class="ces-inline" id="effortSlot"></div>
                  <div class="effort-scale" id="effortScale"></div>
                  <div class="effort-tip" id="effortTip">速度与质量均衡（日常推荐）</div>
                </div>
              </div>

              <div class="field">
                <div class="label-row">
                  <span class="label">服务速度档位</span>
                  <span class="hint">Codex v0.180 原生支持</span>
                </div>
                <div class="tier-pills" id="tierGroup">
                  \${SERVICE_TIERS.map(t => '<button type="button" class="tier-btn" data-stier="' + t.id + '" title="' + t.tip + '">' + t.short + '</button>').join('')}
                </div>
              </div>

              <div class="field">
                <div class="label-row">
                  <span class="label">权限与目录隔离</span>
                </div>
                <div class="perm-row">
                  <div class="sandbox-pills" id="sbGroup">
                    \${SANDBOXES.map(s => '<button type="button" class="sb-btn" data-sb="' + s.id + '" title="' + s.tip + '">' + s.short + '</button>').join('')}
                  </div>
                  <button type="button" class="wt-btn" id="wtBtn" title="开启后每次任务在独立 Git Worktree 执行">
                    <span class="wt-dot"></span>
                    <span id="wtText">当前目录</span>
                  </button>
                </div>
              </div>
            </div>

            <div class="foot">
              <span class="foot-left" id="toast">就绪</span>
              <span>点击空白或 Esc 收起</span>
            </div>
          </div>
        </div>
      \`;

      els = {
        wrap: shadow.getElementById('wrap'),
        trigger: shadow.getElementById('trigger'),
        trigText: shadow.getElementById('trigText'),
        qMini: shadow.getElementById('qMini'),
        card: shadow.getElementById('card'),
        headSub: shadow.getElementById('headSub'),
        quotaGrid: shadow.getElementById('quotaGrid'),
        teleStrip: shadow.getElementById('teleStrip'),
        ctSpeedBox: shadow.getElementById('ctSpeedBox'),
        ctSpeed: shadow.getElementById('ctSpeed'),
        ctCacheBox: shadow.getElementById('ctCacheBox'),
        ctCache: shadow.getElementById('ctCache'),
        ctCtxBox: shadow.getElementById('ctCtxBox'),
        ctCtx: shadow.getElementById('ctCtx'),
        ctReasonBox: shadow.getElementById('ctReasonBox'),
        ctReason: shadow.getElementById('ctReason'),
        badge: shadow.getElementById('badge'),
        toggle: shadow.getElementById('toggle'),
        liveBox: shadow.getElementById('liveBox'),
        liveTitle: shadow.getElementById('liveTitle'),
        liveTime: shadow.getElementById('liveTime'),
        liveStopBtn: shadow.getElementById('liveStopBtn'),
        livePhase: shadow.getElementById('livePhase'),
        liveEvents: shadow.getElementById('liveEvents'),
        lastBar: shadow.getElementById('lastBar'),
        lastBarTxt: shadow.getElementById('lastBarTxt'),
        lastBarMeta: shadow.getElementById('lastBarMeta'),
        body: shadow.getElementById('body'),
        modelBtn: shadow.getElementById('modelBtn'),
        curModelName: shadow.getElementById('curModelName'),
        curModelTag: shadow.getElementById('curModelTag'),
        curModelDesc: shadow.getElementById('curModelDesc'),
        modelDrawer: shadow.getElementById('modelDrawer'),
        modelList: shadow.getElementById('modelList'),
        refreshBtn: shadow.getElementById('refreshBtn'),
        effortRow: shadow.getElementById('effortRow'),
        effortVal: shadow.getElementById('effortVal'),
        effortSlot: shadow.getElementById('effortSlot'),
        effortScale: shadow.getElementById('effortScale'),
        effortTip: shadow.getElementById('effortTip'),
        tierBtns: Array.from(shadow.querySelectorAll('#tierGroup .tier-btn')),
        sbBtns: Array.from(shadow.querySelectorAll('#sbGroup .sb-btn')),
        wtBtn: shadow.getElementById('wtBtn'),
        wtText: shadow.getElementById('wtText'),
        toast: shadow.getElementById('toast'),
      };

      els.trigger.addEventListener('click', e => {
        e.stopPropagation();
        if (isOpen) closeCard(); else openCard();
      });
      els.card.addEventListener('click', e => e.stopPropagation());
      els.toggle.addEventListener('change', () => commitPatch({ enabled: els.toggle.checked }));
      els.modelBtn.addEventListener('click', () => setModelDrawer(!isModelOpen));
      els.effortRow.addEventListener('contextmenu', e => {
        e.preventDefault();
        e.stopPropagation();
        openEffortMenu(e.clientX, e.clientY);
      });

      for (const tb of els.tierBtns) {
        tb.addEventListener('click', () => commitPatch({ service_tier: tb.dataset.stier }));
      }
      for (const sb of els.sbBtns) {
        sb.addEventListener('click', () => commitPatch({ sandbox: sb.dataset.sb }));
      }
      els.wtBtn.addEventListener('click', () => commitPatch({ worktree: !state.worktree }));
      els.refreshBtn.addEventListener('click', () => {
        els.refreshBtn.classList.add('spin');
        showToast('正在刷新状态...', false);
        setTimeout(() => els.refreshBtn.classList.remove('spin'), 800);
        try {
          if (typeof window.${BINDING_REFRESH} === 'function') window.${BINDING_REFRESH}('refresh');
        } catch {}
      });
      els.liveStopBtn?.addEventListener('click', e => {
        e.stopPropagation();
        const rid = els.liveStopBtn.dataset.runId || '';
        if (!rid) return;
        showToast('正在停止任务...', false);
        try {
          if (typeof window.${BINDING_STOP} === 'function') window.${BINDING_STOP}(rid);
        } catch {}
      });

      if (typeof ResizeObserver !== 'undefined') {
        cardResizeObs = new ResizeObserver(() => {
          if (isOpen) positionCard();
        });
        cardResizeObs.observe(els.card);
      }
    }

    const onDocClick = e => {
      if (!isOpen) return;
      const path = e.composedPath ? e.composedPath() : [];
      if (hostEl && !path.includes(hostEl)) closeCard();
    };
    const onKeyDown = e => {
      if (!isOpen) return;
      if (e.key === 'Escape') {
        if (isModelOpen) setModelDrawer(false);
        else closeCard();
      }
    };
    const onResize = () => { if (isOpen) positionCard(); };

    document.addEventListener('click', onDocClick, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResize);

    function ensureMounted() {
      const footer = findFooterLeft();
      if (!footer) return false;
      const existing = document.getElementById(HOST_ID);
      if (existing && existing !== hostEl) existing.remove();
      if (!hostEl) buildDom();
      if (hostEl.parentElement !== footer) {
        footer.appendChild(hostEl);
      }
      renderUI();
      return true;
    }

    function apply(nextState, ownerCheck) {
      if (ownerCheck !== OWNER) return 'superseded';
      if (nextState && typeof nextState === 'object') {
        state = { ...state, ...nextState };
      }
      return ensureMounted();
    }

    function dispose() {
      closeEffortMenu();
      effortSlider?.unmount();
      effortSlider = null;
      cardResizeObs?.disconnect();
      document.removeEventListener('click', onDocClick, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onResize);
      hostEl?.remove();
      hostEl = null;
      if (globalThis.__localCodexCapsule?.owner === OWNER) {
        delete globalThis.__localCodexCapsule;
      }
    }

    globalThis.__localCodexCapsule = {
      owner: OWNER,
      readState: (o) => {
        if (o < OWNER) return 'superseded';
        const footer = findFooterLeft();
        return {
          owner: OWNER,
          hasFooter: Boolean(footer),
          mounted: Boolean(hostEl && footer && hostEl.parentElement === footer),
          conversationId: getActiveConversationId(footer),
          focused: Boolean(document.hasFocus?.()),
        };
      },
      apply,
      dispose,
    };
    return 'installed';
  })();`;
  const hash = createHash('sha256').update(code).digest('hex').slice(0, 12);
  return { code, hash };
}

function startCapsuleInjector() {
  const bundle = buildInjectedRuntime(INSTANCE_TS);
  const composerOrigin = createComposerOriginResolver();
  const sockets = new Map();
  let stopped = false;
  let busy = false;
  let cachedPages = [];
  let lastListAt = 0;
  let lastLog = '';

  const logOnce = msg => {
    if (lastLog !== msg) {
      lastLog = msg;
      console.error('[codex-capsule]', msg);
    }
  };

  const retire = (entry, id) => {
    if (entry.closed) return;
    entry.closed = true;
    for (const cb of entry.pending.values()) cb(undefined);
    entry.pending.clear();
    try { entry.ws.close(); } catch {}
    if (sockets.get(id) === entry) sockets.delete(id);
  };

  const command = (entry, method, params = {}) => new Promise(resolveCmd => {
    if (entry.ws.readyState !== 1) return resolveCmd(undefined);
    const id = entry.nextId++;
    const timer = setTimeout(() => { entry.pending.delete(id); resolveCmd(undefined); }, 3000);
    entry.pending.set(id, msg => { clearTimeout(timer); resolveCmd(msg?.result); });
    try { entry.ws.send(JSON.stringify({ id, method, params })); }
    catch { clearTimeout(timer); entry.pending.delete(id); resolveCmd(undefined); }
  });

  const evaluate = async (entry, ctx, expression) => {
    if (!ctx || ctx !== entry.context) return undefined;
    return (await command(entry, 'Runtime.evaluate', {
      uniqueContextId: ctx,
      expression,
      returnByValue: true,
    }))?.result?.value;
  };

  const broadcastPayload = async () => {
    for (const entry of sockets.values()) {
      if (entry.closed || !entry.context) continue;
      const cid = entry.lastConvId || '';
      const payload = JSON.stringify(buildPayloadFor(cid));
      entry.lastPayload = '';
      await evaluate(
        entry,
        entry.context,
        `globalThis.__localCodexCapsule?.apply(${payload}, ${INSTANCE_TS}) ?? false`
      );
      entry.lastPayload = payload;
    }
  };

  const connect = async target => {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    const entry = {
      ws,
      pending: new Map(),
      nextId: 1,
      context: null,
      contextId: null,
      frameId: null,
      origin: new URL(target.url).origin,
      lastPayload: '',
      closed: false,
    };

    await new Promise((res, rej) => {
      const fail = msg => { clearTimeout(t); retire(entry, target.id); rej(new Error(msg)); };
      const t = setTimeout(() => fail('ws timeout'), 3000);
      ws.onopen = () => { clearTimeout(t); res(); };
      ws.onerror = () => fail('ws error');
    });

    ws.onmessage = event => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.method === 'Runtime.executionContextCreated') {
          const ctx = msg.params.context;
          if (ctx.auxData?.isDefault && ctx.auxData.frameId === entry.frameId) {
            entry.context = ctx.origin === entry.origin ? ctx.uniqueId : null;
            entry.contextId = entry.context ? ctx.id : null;
            entry.lastConvId = null;
            entry.lastPayload = '';
          }
        } else if (
          msg.method === 'Runtime.executionContextsCleared' ||
          (msg.method === 'Runtime.executionContextDestroyed' &&
            msg.params.executionContextUniqueId === entry.context)
        ) {
          entry.context = null;
          entry.contextId = null;
          entry.lastConvId = null;
        } else if (msg.method === 'Runtime.bindingCalled') {
          if (!entry.context || msg.params?.executionContextId !== entry.contextId || entry.lastConvId == null) return;
          if (msg.params?.name === BINDING_SAVE) {
            try {
              const patch = JSON.parse(msg.params.payload || '{}');
              const cid = entry.lastConvId;
              if (patch.conversationId !== cid) return;
              writeFocusConversation(cid);
              saveSettingsFor(cid, patch);
              void broadcastPayload();
            } catch {}
          } else if (msg.params?.name === BINDING_REFRESH) {
            readCodexQuota(true);
            void checkCodexStatus(true).then(() => broadcastPayload());
          } else if (msg.params?.name === BINDING_STOP) {
            stopRunById(msg.params.payload || '', entry.lastConvId);
            setTimeout(() => void broadcastPayload(), 500);
          }
        }
        const cb = entry.pending.get(msg.id);
        if (cb) {
          entry.pending.delete(msg.id);
          cb(msg);
        }
      } catch {}
    };
    ws.onerror = ws.onclose = () => retire(entry, target.id);
    sockets.set(target.id, entry);

    const tree = await command(entry, 'Page.getFrameTree', {});
    entry.frameId = tree?.frameTree?.frame?.id;
    if (!entry.frameId || !await command(entry, 'Runtime.enable', {})) {
      retire(entry, target.id);
      throw new Error('failed to enable runtime');
    }
    await command(entry, 'Runtime.addBinding', { name: BINDING_SAVE });
    await command(entry, 'Runtime.addBinding', { name: BINDING_REFRESH });
    await command(entry, 'Runtime.addBinding', { name: BINDING_STOP });
    return entry;
  };

  const listPages = async () => {
    const now = Date.now();
    if (lastListAt && now - lastListAt < 4000) return cachedPages;
    let port;
    try {
      port = readFileSync(PORT_FILE, 'utf8').split(/\r?\n/)[0].trim();
    } catch {
      logOnce('DevToolsActivePort not found; waiting for CDP');
      return [];
    }
    if (!/^\d{1,5}$/.test(port)) return [];
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(2500),
        redirect: 'error',
      });
      if (!resp.ok) return [];
      const targets = await resp.json();
      const allowed = await composerOrigin();
      const wsOrigin = new URL(`ws://127.0.0.1:${Number(port)}`).origin;
      cachedPages = targets.filter(t => {
        if (!allowed || t?.type !== 'page' || !t.id || !URL.canParse(t.url) || !URL.canParse(t.webSocketDebuggerUrl)) return false;
        const pageUrl = new URL(t.url);
        if (!allowed.has(pageUrl.origin) || pageUrl.pathname.startsWith('/view/')) return false;
        const wsUrl = new URL(t.webSocketDebuggerUrl);
        return wsUrl.origin === wsOrigin && wsUrl.pathname === '/devtools/page/' + t.id;
      });
      lastListAt = now;
      const validIds = new Set(cachedPages.map(t => t.id));
      for (const [id, entry] of sockets) {
        const target = targets.find(t => t.id === id);
        if (!validIds.has(id) || !allowed?.has(entry.origin) || (target && new URL(target.url).origin !== entry.origin)) retire(entry, id);
      }
      return cachedPages;
    } catch (err) {
      lastListAt = 0;
      const msg = String(err?.message || '');
      if (!/aborted|timeout|fetch failed/i.test(msg)) logOnce('CDP list failed: ' + msg);
      return [];
    }
  };

  let lastSettingsMtime = 0;
  let lastRunsMtime = 0;
  const tick = async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      let curMtime = 0;
      let curRunsMtime = 0;
      try { curMtime = statSync(SETTINGS_PATH).mtimeMs; } catch {}
      try { curRunsMtime = statSync(RUNS_INDEX_PATH).mtimeMs; } catch {}
      const changed = curMtime !== lastSettingsMtime || curRunsMtime !== lastRunsMtime;
      lastSettingsMtime = curMtime;
      lastRunsMtime = curRunsMtime;

      const pages = await listPages();
      if (!pages.length) return;

      let focusedConv = null;
      let fallbackConv = null;

      for (const target of pages) {
        if (stopped) break;
        try {
          const entry = sockets.get(target.id) || await connect(target);
          const ctx = entry.context;
          if (!ctx) continue;
          let st = await evaluate(entry, ctx, `globalThis.__localCodexCapsule?.readState(${INSTANCE_TS}) ?? null`);
          if (st === 'superseded') { await stop(); process.exit(0); }
          if (!st || st.owner !== INSTANCE_TS) {
            const inst = await evaluate(entry, ctx, bundle.code);
            if (inst === 'superseded') { await stop(); process.exit(0); }
            entry.lastPayload = '';
            st = await evaluate(entry, ctx, `globalThis.__localCodexCapsule?.readState(${INSTANCE_TS}) ?? null`);
          }
          if (st && st.hasFooter) {
            const convId = typeof st.conversationId === 'string' ? st.conversationId : '';
            if (convId && !/^[0-9a-f-]{36}$/i.test(convId)) continue;
            if (st.focused) focusedConv = convId;
            else if (fallbackConv == null) fallbackConv = convId;
            const convChanged = entry.lastConvId !== convId;
            entry.lastConvId = convId;
            const payloadObj = buildPayloadFor(convId);
            const hasActiveRun = Boolean(payloadObj.runsSummary?.active);
            const payload = JSON.stringify(payloadObj);

            if (!st.mounted || changed || convChanged || hasActiveRun || entry.lastPayload !== payload) {
              const ok = await evaluate(entry, ctx, `globalThis.__localCodexCapsule?.apply(${payload}, ${INSTANCE_TS}) ?? false`);
              if (ok === 'superseded') { await stop(); process.exit(0); }
              if (ok) entry.lastPayload = payload;
            }
          }
        } catch (err) {
          const entry = sockets.get(target.id);
          if (entry) retire(entry, target.id);
          logOnce('page error: ' + err.message);
        }
      }

      if (focusedConv != null || fallbackConv != null) {
        writeFocusConversation(focusedConv ?? fallbackConv);
      }
    } finally {
      busy = false;
    }
  };

  // 自热重载：检测 server.mjs 文件修改后优雅退出，由 Antigravity (restart_policy: always) 自动拉起新版
  let selfMtime = 0;
  try { selfMtime = statSync(__filename).mtimeMs; } catch {}
  const reloadTimer = setInterval(() => {
    if (stopped) return;
    try {
      const m = statSync(__filename).mtimeMs;
      if (selfMtime && m !== selfMtime) {
        void stop().finally(() => process.exit(0));
      }
    } catch {}
  }, 1500);

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    clearInterval(lsTimer);
    clearInterval(reloadTimer);
    await Promise.all([...sockets].map(async ([id, entry]) => {
      try {
        await evaluate(entry, entry.context, `globalThis.__localCodexCapsule?.owner === ${INSTANCE_TS} && globalThis.__localCodexCapsule.dispose()`);
      } finally {
        retire(entry, id);
      }
    }));
  };

  let lsFail = 0;
  const lsTimer = setInterval(async () => {
    const addr = process.env.ANTIGRAVITY_LS_ADDRESS;
    const match = /^(127\.0\.0\.1|localhost):([1-9]\d{0,4})$/.exec(addr || '');
    if (!match || +match[2] > 65535) return;
    try {
      const r = await fetch(`http://127.0.0.1:${match[2]}/healthz`, { redirect: 'error', signal: AbortSignal.timeout(2500) });
      await r.body?.cancel();
      if (r.ok) { lsFail = 0; return; }
    } catch {}
    if (++lsFail >= 4) {
      await stop();
      process.exit(0);
    }
  }, 5000);

  void checkCodexStatus(true);
  const timer = setInterval(tick, 1000);
  void tick();
  return { stop };
}

installEpipeGuard();
const injector = startCapsuleInjector();
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.once(sig, () => {
    void injector.stop().finally(() => process.exit(0));
  });
}
