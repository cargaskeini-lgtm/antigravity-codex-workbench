import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const MiB = 1024 ** 2;
const sensitive = /^(?:\.git|\.ssh|\.aws|\.azure|\.gnupg|\.kube|\.codex|\.docker|\.env.*|\.npmrc|\.pypirc|\.netrc|_netrc|id_(?:rsa|dsa|ecdsa|ed25519).*|.*\.(?:key|pem|p12|pfx|kdbx|jks))$|(?:secret|credential|password|passwd|private[-_]?key|api[-_]?key|token|auth\.json)/i;
const key = s => process.platform === 'win32' ? s.toLowerCase() : s;
const nonempty = s => typeof s === 'string' && s.trim().length > 0;
const kinds = ['contains','equals','json','sha256','size','office','pdf','csv'];
function requireThat(ok, message) { if (!ok) throw new Error(message); }
function list(value, label, required = false) {
  requireThat(Array.isArray(value) && value.length <= 100 && (!required || value.length), 'Invalid ' + label);
  return value;
}

// Inspect every component, including Windows junctions and existing hard links.
function inspect(root, name, scope = false) {
  requireThat(nonempty(name) && name.length <= 2048 && !/[\x00-\x1f<>:"|?*]/.test(name),
    'Expected a literal relative path');
  let rel = name.replaceAll('\\', '/');
  requireThat(scope || !rel.endsWith('/'), 'Specify a file in deliverables or removals, not a directory.');
  if (scope && rel.endsWith('/')) rel = rel.slice(0,-1);
  if (scope && rel === '.') return { rel, directory:true };
  const parts = rel.split('/');
  requireThat(parts.length <= 100 && parts.every(p => p && !sensitive.test(p) &&
    !/[. ]$|~\d|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)),
    'Sensitive or ambiguous path. Use literal relative file names without traversal.');
  let file = root, stat;
  for (const part of parts) {
    requireThat(!stat || stat.isDirectory(), 'Parent path is not a directory');
    file = path.join(file, part);
    stat = fs.lstatSync(file, {throwIfNoEntry:false});
    if (stat) requireThat(!stat.isSymbolicLink() && !path.relative(file,fs.realpathSync.native(file)) &&
      (stat.isDirectory() || (stat.isFile() && stat.nlink === 1)), 'Linked or special file rejected');
  }
  const directory = stat?.isDirectory() || (scope && /[\\/]$/.test(name));
  requireThat(!directory || (scope && (!stat || stat.isDirectory())),
    'Expected a file. For directory scope, list individual files in deliverables or removals.');
  return {rel, file, stat, directory};
}

function contract(t) {
  requireThat(path.isAbsolute(t.cwd) && fs.lstatSync(t.cwd).isDirectory() &&
    !path.relative(t.cwd,fs.realpathSync.native(t.cwd)), 'Expected an absolute unlinked project directory');
  requireThat(['workspace-write','read-only'].includes(t.sandbox), 'Invalid sandbox');
  requireThat(list(t.criteria,'criteria',true).every(nonempty),'Invalid criterion');
  const scopes = list(t.scope,'scope',true).map(p => inspect(t.cwd,p,true));
  const within = p => scopes.some(s => s.rel === '.' || key(p) === key(s.rel) || key(p).startsWith(key(s.rel)+'/'));
  const seen = new Set();
  function file(p) {
    const {rel} = inspect(t.cwd,p);
    requireThat(within(rel),'File outside scope');
    requireThat(!seen.has(key(rel)),'Duplicate or conflicting file in contract');
    seen.add(key(rel));
    return rel;
  }
  const removals = list(t.removals === undefined ? [] : t.removals,'removals').map(file);
  let files = list(t.deliverables === undefined ? [] : t.deliverables,'deliverables');
  if (t.sandbox === 'read-only') {
    requireThat(!removals.length,'Read-only tasks cannot remove files');
  } else if (!files.length) {
    requireThat(removals.length || !scopes.some(s => s.directory),
      'Directory scope requires explicit deliverables or removals. List each expected file.');
    files = scopes.filter(s => !s.directory && !seen.has(key(s.rel))).map(s => s.rel);
    requireThat(files.length || removals.length,'Write tasks require deliverables or removals');
  }
  const deliverables = files.map(file);
  let parsers = 0;
  const checks = list(t.checks === undefined ? [] : t.checks,'checks').map(c => {
    requireThat(c && kinds.includes(c.kind) && Object.keys(c).every(k=>['kind','path','value'].includes(k)),
      'Unsupported check or property');
    const {kind,value = ''} = c;
    const rel = nonempty(c.path) && deliverables.find(f=>key(f)===key(c.path.replaceAll('\\','/')));
    requireThat(rel,'Checks require an exact deliverable path');
    if (kind==='office') requireThat(/\.(docx|xlsx|pptx)$/i.test(rel),'Office check requires DOCX, XLSX or PPTX');
    if (['office','csv'].includes(kind)) requireThat(++parsers<=8,'At most 8 Office/CSV checks');
    requireThat(typeof value === 'string' && value.length <= 60000 && (
      kind === 'sha256' ? /^[a-f0-9]{64}$/i.test(value) :
      kind === 'size' ? /^[1-9]\d{0,9}$/.test(value) && Number(value)<=2048*MiB :
      ['contains','equals'].includes(kind) ? nonempty(value) : value === ''), 'Invalid value for '+kind);
    return {kind,path:rel,value};
  });
  return {deliverables, removals, checks, within};
}

export function validateContract(t) {
  const {deliverables, removals, checks} = contract(t);
  return {deliverables, removals, checks};
}

// Fixed, isolated stdlib parser. Only bytes and a validated format are passed,
// never project code, a project filename, or a shell command from the task.
const python = path.join(os.homedir(),'.gemini/antigravity/plugin_data/local-codex/runtime-2.4.1/Scripts/python.exe');
const parser = String.raw`
import sys, csv, io, zipfile, struct, xml.etree.ElementTree as ET
data = sys.stdin.buffer.read()
def check(ok):
    if not ok: raise ValueError()
if sys.argv[1] == 'csv':
    rows = csv.reader(io.StringIO(data.decode('utf-8-sig'), newline=''), strict=True)
    width = count = 0
    for row in rows:
        if not row: continue
        width = width or len(row)
        check(len(row)==width and width<=4096 and all('\0' not in s for s in row))
        count += 1
    check(width >= 2 and count >= 2)
elif sys.argv[1] == 'office':
    end = data.rfind(b'PK\x05\x06')
    check(end>=0 and end+22<=len(data))
    entries,cdbytes = struct.unpack_from('<HI',data,end+10)
    check(0<entries<=4096 and cdbytes<=1048576)
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        names = z.namelist()
        check(len(names)==entries==len(set(names)))
        check(all(i.compress_type in (0,8) and not i.flag_bits & 1 for i in z.infolist()))
        check(sum(i.file_size for i in z.infolist()) <= 32*1024*1024)
        check(z.testzip() is None)
        def root(name,tag):
            x = z.read(name)
            check(0<len(x)<=4194304 and b'<!DOCTYPE' not in x.upper().replace(b'\0',b''))
            tree = ET.fromstring(x)
            check(tree.tag.split('}')[-1]==tag)
            return tree
        main = {'docx':('word/document.xml','document'),'pptx':('ppt/presentation.xml','presentation'),'xlsx':('xl/workbook.xml','workbook')}
        name,tag=main[sys.argv[2]]
        types = root('[Content_Types].xml','Types')
        rels = root('_rels/.rels','Relationships')
        check(any(e.get('PartName')=='/'+name and e.get('ContentType','').endswith('.main+xml') for e in types))
        check(any(e.get('Target','').lstrip('/')==name and e.get('Type','').endswith('/officeDocument')
                  and e.get('TargetMode')!='External' for e in rels))
        body = root(name,tag)
        expected = {'docx':'body','pptx':'sldIdLst','xlsx':'sheets'}[sys.argv[2]]
        check(any(e.tag.split('}')[-1]==expected for e in body))
else:
    raise ValueError()
`;

function checkContent(c, bytes, size, digest) {
  if (c.kind==='sha256') return digest === c.value.toLowerCase();
  if (c.kind==='size') return size === Number(c.value);
  if (c.kind==='office' || c.kind==='csv') {
    const ext = path.extname(c.path).toLowerCase().slice(1);
    if (c.kind==='office' && !['docx','xlsx','pptx'].includes(ext)) return false;
    const run = spawnSync(python,['-I','-S','-B','-c',parser,c.kind,c.kind==='office'?ext:'csv'],{
      cwd:import.meta.dirname, input:bytes, timeout:3000, maxBuffer:4096, windowsHide:true, shell:false
    });
    requireThat(!run.error,'Isolated structure parser unavailable or timed out');
    return run.status === 0;
  }
  if (c.kind==='pdf') {
    const end = /startxref\s+(\d{1,10})\s+%%EOF\s*$/.exec(bytes.subarray(-2048).toString('latin1'));
    if (!end || !/^%PDF-(?:1\.\d|2\.0)[\r\n]/.test(bytes.subarray(0,10).toString('latin1'))) return false;
    const offset = Number(end[1]);
    const xref = bytes.subarray(offset,offset+2048).toString('latin1');
    return offset>0 && (/^xref\s+\d+\s+\d+\s+\d{10}\s+\d{5}\s+[fn]/.test(xref) ||
      (/^\d+\s+\d+\s+obj\b/.test(xref) && /\/Type\s*\/XRef\b/.test(xref)));
  }
  const text = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  if (c.kind==='json') { JSON.parse(text.replace(/^\uFEFF/,'')); return true; }
  return c.kind==='equals' ? text===c.value : text.includes(c.value);
}

function readArtifact(root, rel, content, budget) {
  const {file,stat} = inspect(root,rel);
  requireThat(stat && stat.size>0,'Missing or empty deliverable');
  const size = stat.size;
  requireThat(size<=2048*MiB && (budget.total-=size)>=0,'File exceeds 2 GiB or total exceeds 4 GiB');
  if (content) requireThat(size<=8*MiB && (budget.content-=size)>=0,'Content checks limited to 8 MiB per file and 32 MiB total');
  const fd = fs.openSync(file,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  const same = s => s.isFile() && s.dev===stat.dev && s.ino===stat.ino && s.nlink===1 &&
    s.size===size && s.mtimeMs===stat.mtimeMs && s.ctimeMs===stat.ctimeMs;
  try {
    requireThat(same(fs.fstatSync(fd)),'File changed');
    const hash = createHash('sha256');
    const bytes = Buffer.alloc(content ? size : Math.min(size,MiB));
    let blank = true;
    for(let pos=0;pos<size;) {
      const offset = content ? pos : 0;
      const n = fs.readSync(fd,bytes,offset,Math.min(size-pos,MiB));
      requireThat(n>0,'Short read');
      const chunk = bytes.subarray(offset,offset+n);
      hash.update(chunk);
      if (blank && chunk.some(b=>b!==32 && (b<9 || b>13))) blank=false;
      pos+=n;
    }
    requireThat(!blank,'Blank deliverable');
    requireThat(same(fs.fstatSync(fd)) && same(inspect(root,rel).stat),'File changed');
    return {size,sha256:hash.digest('hex'),bytes};
  } finally { fs.closeSync(fd); }
}

function receipt(t,r,within,removals) {
  const x = r?.result, w = x?.worker_result;
  requireThat(x?.ok===true && x.exit_code===0 && x.structured_output===true && x.status==='completed' &&
    !x.error && !x.rate_limited && (x.event_errors===undefined || (Array.isArray(x.event_errors) && !x.event_errors.length)),
    'Missing or failed worker receipt');
  requireThat((x.run_id===undefined || x.run_id===r.job_id) && (!t.thread_id || x.session_id===t.thread_id) &&
    (x.cwd===undefined || (path.isAbsolute(x.cwd) && !path.relative(t.cwd,x.cwd))) &&
    (x.sandbox===undefined || x.sandbox===t.sandbox),'Receipt does not match task or round');
  requireThat(w?.status==='completed' && nonempty(w.summary) && Array.isArray(w.blockers) && !w.blockers.length,
    'Incomplete or blocked worker result');
  requireThat(list(w.verification,'verification',true).every(v=>v?.passed===true && nonempty(v.command) && nonempty(v.note)),
    'Missing evidence or failed worker verification');
  const changes = list(w.changed_files,'changed_files');
  requireThat(t.sandbox!=='read-only' || !changes.length,'Read-only worker reported changes');
  for(const name of changes) {
    const {rel,stat}=inspect(t.cwd,path.isAbsolute(name)?path.relative(t.cwd,name):name);
    requireThat(within(rel),'Worker reported out-of-scope changes');
    requireThat(stat || removals.some(p=>key(p)===key(rel)),'Worker reported missing file or undeclared removal');
  }
}

export function quality(t,r) {
  const errors=[],checks=[];
  const budget = {total:4096*MiB,content:32*MiB};
  function verify(kind,rel,fn) {
    const check = {kind,path:rel,passed:false};
    checks.push(check);
    try { Object.assign(check,fn()); check.passed=true; }
    catch(e) { errors.push([kind,rel,e.code || e.message].filter(Boolean).join(' | ')); }
  }
  let spec;
  verify('contract',undefined,()=>{spec=contract(t);});
  if (!spec) return {errors,checks};
  verify('receipt',undefined,()=>receipt(t,r,spec.within,spec.removals));
  for(const rel of spec.removals) verify('removed',rel,()=>{
    requireThat(!inspect(t.cwd,rel).stat,'Declared removal still exists');
  });
  for(const rel of spec.deliverables) verify('file',rel,()=>{
    const tests=spec.checks.filter(c=>key(c.path)===key(rel));
    const {size,sha256,bytes}=readArtifact(t.cwd,rel,tests.some(c=>!['size','sha256'].includes(c.kind)),budget);
    for(const c of tests) verify(c.kind,rel,()=>{
      let passed=false;
      try { passed=checkContent(c,bytes,size,sha256); }
      catch(e) { if (['office','csv'].includes(c.kind)) throw e; }
      requireThat(passed,'Content check failed');
    });
    return {size,sha256};
  });
  return {errors,checks};
}
