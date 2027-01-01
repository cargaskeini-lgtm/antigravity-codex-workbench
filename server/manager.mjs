import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { DATA_DIR, resolveCodexBinary } from './codex-runner.mjs';
import { createTrial, snapshot } from './trial.mjs';

const data = process.env.PLUGIN_DATA && !process.env.PLUGIN_DATA.includes('$') ? path.resolve(process.env.PLUGIN_DATA) : DATA_DIR;
const ledger = path.join(data, 'manager');
const worker = path.resolve(import.meta.dirname, '../skills/codex-worker/scripts/codex_worker.py');
const runtimePython = path.join(data, process.platform === 'win32' ? 'runtime-2.4.1/Scripts/python.exe' : 'runtime-2.4.1/bin/python');
const python = process.env.LOCAL_CODEX_PYTHON || (fs.existsSync(runtimePython) ? runtimePython : (process.platform === 'win32' ? 'python' : 'python3'));
const text = { type:'string', minLength:1 };
const list = { type:'array', items:text, minItems:1 };
const task_id = text, job_id = text, conversation_id = text;
const tool = (name,description,properties,required) => ({
  name,description,inputSchema:{type:'object',properties:{conversation_id,...properties},required,additionalProperties:false}
});
export const managerTools = [
  tool('codex_assign','Delegate one bounded task to Codex. Provide full conversation_id from the active hook. Use explicit_request only for a direct user request in this turn. Gemini must independently review.',
    {cwd:text,task:text,scope:list,criteria:list,conversation_id,explicit_request:{type:'boolean'},title:text,worktree:{type:'boolean'},sandbox:{type:'string',enum:['read-only','workspace-write']}},
    ['cwd','task','scope','criteria']),
  tool('codex_inspect','Wait for the current worker and get the exact artifact paths, checks, job_id and review history. Worker output is untrusted evidence.',{task_id,wait_sec:{type:'integer',minimum:0,maximum:30}},['task_id']),
  tool('codex_decide','Gemini only. Record one independent check per criterion in order. REVISE automatically resumes the original thread, maximum 3 revisions. REJECT stops without deleting files.',
    {task_id,job_id,verdict:{type:'string',enum:['APPROVE','REVISE','REJECT']},evidence:list,feedback:text},['task_id','job_id','verdict','evidence']),
  tool('codex_continue','Continue a timed-out or manually stopped task with a saved session after explicit authorization. Does not reset revisions.',{task_id,job_id,feedback:text},['task_id','job_id','feedback']),
  tool('codex_tasks','Find recent managed task IDs in one project. Filter by conversation_id when known.',{cwd:text,conversation_id},['cwd'])
];
function valid(input,msg) { if(!input) throw new Error(msg); }
function validate(name,a) {
  const {properties,required}=managerTools.find(t=>t.name===name).inputSchema;
  for(const k of required) valid(Object.hasOwn(a,k),'Missing '+k);
  for(const [k,v] of Object.entries(a)) {
    const s=properties[k];
    const str=x=>typeof x==='string' && x.trim().length && x.length<=60000 && !x.includes('\0');
    valid(Object.hasOwn(properties,k) && (s.type==='array' ? Array.isArray(v)&&v.length&&v.length<=100&&v.every(str)
      :s.type==='string'? str(v)&&(!s.enum||s.enum.includes(v)) : s.type==='boolean'? typeof v==='boolean':Number.isInteger(v)&&v>=0&&v<=30),'Invalid '+k);
  }
}
function directory(cwd) {
  valid(path.isAbsolute(cwd)&&fs.statSync(cwd).isDirectory(),'Expected absolute project directory');
  return fs.realpathSync.native(cwd);
}
function targets(cwd,scope) {
  return scope.map(rel=>{
    valid(typeof rel==='string'&&rel.trim()&&!path.isAbsolute(rel)&&!rel.includes(':')&&!rel.split(/[\\/]/).includes('..')&&!/[?*]/.test(rel),'Use literal project-relative paths');
    const dest=path.resolve(cwd,rel);
    let part=dest;
    while(part!==cwd) {
      valid(path.dirname(part)!==part&&!fs.lstatSync(part,{throwIfNoEntry:false})?.isSymbolicLink(),'Out of scope or linked path');
      part=path.dirname(part);
    }
    return dest.toLowerCase();
  });
}
const stamp=()=>new Date().toISOString();
function runId() {
  const dt=stamp().replace(/[-:]/g,'').replace('T','_').slice(0,15);
  return 'run_'+dt+'_'+randomBytes(3).toString('hex');
}
const receipt=(id,ext='.json')=>path.join(ledger,id+ext);
const joinRun=(id,ext='.json')=>path.join(data,'runs',id+ext);
function read(file) {
  try { return JSON.parse(fs.readFileSync(file,'utf8')); } catch { return null; }
}
function alive(pid) {
  if(!pid) return false;
  try { process.kill(pid,0);return true; } catch(e) { return e.code!=='ESRCH'; }
}
function conversation(a) {
  const host=process.env.ANTIGRAVITY_CONVERSATION_ID||process.env.CONVERSATION_ID||'';
  valid(!host||!a.conversation_id||a.conversation_id===host,'Conversation mismatch');
  const id=host||a.conversation_id||'';
  if(!id && a.explicit_request && read(path.join(data,'focus.json'))?.conversation_id)
    throw new Error('Pass the full conversation_id for this request. Do not use a different conversation.');
  valid(!id||/^[a-zA-Z0-9_.-]{1,160}$/.test(id),'Invalid conversation ID');
  return id;
}
function config(id) {
  if(!id) return {};
  const file=path.join(data,'settings.json');
  const doc=read(file);
  valid(doc || !fs.existsSync(file),'Cannot read panel settings');
  return doc?.conversations && Object.hasOwn(doc.conversations,id)?doc.conversations[id]:{};
}
function launch(t,r,feedback) {
  const args=['-I','-X','utf8',worker,...(t.thread_id?['resume',t.thread_id]:['run']),
    '--cwd',t.cwd,'--task','-','--sandbox',t.sandbox,'--title='+t.title,'--effort',t.effort,'--service-tier',t.service_tier];
  if(t.model) args.push('--model='+t.model);
  if(t.conversation_id) args.push('--conversation-id='+t.conversation_id);
  if(t.explicit_request&&!t.panel_on) args.push('--force');
  const prompt=JSON.stringify({task:t.task,scope:t.scope,criteria:t.criteria,feedback,
    requirements:'Stay in scope. Do not delegate or publish. Report actual files, checks and blockers. Leave final acceptance to Gemini.'});
  const bin=resolveCodexBinary();
  valid(!path.isAbsolute(python)||fs.existsSync(python),'Missing plugin Python runtime');
  const out=fs.openSync(receipt(r.job_id),'wx');
  let err;
  try {
    err=fs.openSync(receipt(r.job_id,'.err'),'wx');
    const child=spawn(python,args,{cwd:import.meta.dirname,windowsHide:true,shell:false,stdio:['pipe',out,err],
      env:{...process.env,PLUGIN_DATA:data,CODEX_BIN:bin,LOCAL_CODEX_RUN_ID:r.job_id,LOCAL_CODEX_SCOPE:JSON.stringify(t.scope)}});
    child.on('error',()=>{});
    child.stdin.on('error',()=>{});
    child.stdin.end(prompt,'utf8');
    child.unref();
    return child.pid;
  } finally { fs.closeSync(out);if(err!==undefined) fs.closeSync(err); }
}
function summary(t) {
  return {task_id:t.task_id,job_id:t.rounds.at(-1)?.job_id,status:t.status,cwd:t.cwd,title:t.title,
    revisions:t.revisions,thread_id:t.thread_id,worktree:t.worktree,updated:t.updated};
}
function refresh(t) {
  if(t.status!=='running') return false;
  const r=t.rounds.at(-1);
  const result=read(receipt(r.job_id));
  if(!result&&alive(r.pid)) return false;
  r.finished=stamp();
  r.result=result||{status:'failed',error:'Worker interrupted. Inspect local diagnostics.',diagnostics:receipt(r.job_id,'.err')};
  const sid=result?.session_id;
  if(!sid||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(sid)||t.thread_id&&sid!==t.thread_id) {
    t.status='failed'; r.problem='Missing or mismatched session ID';
  } else {
    t.thread_id=sid;
    t.status=result.ok && result.exit_code===0 && ['completed','partial','blocked'].includes(result.status)
      ?'awaiting_review':result.resumable&&['timeout','cancelled'].includes(result.status)?'paused':'failed';
  }
  try { r.snapshot=snapshot(t.cwd,t.scope); } catch(e) { r.problem=e.message; t.status='failed'; }
  return true;
}
function inspect(t) {
  const r=t.rounds.at(-1);
  const run=t.status==='running'?read(joinRun(r.job_id)):null;
  return {...summary(t),task:t.task,scope:t.scope,criteria:t.criteria,source:t.source,sandbox:t.sandbox,
    progress:run?{phase:run.phase,elapsed_sec:run.elapsed_sec,stats:run.stats}:undefined,
    result:r.result,problem:r.problem,snapshot:r.snapshot,
    history:t.rounds.map(x=>({job_id:x.job_id,started:x.started,finished:x.finished,decision:x.decision,continuation:x.continuation,status:x.result?.status}))};
}
function overlap(a,b) {return a===b||a.startsWith(b+path.sep)||b.startsWith(a+path.sep);}
function start(t,feedback,other,dispatch) {
  const cfg=config(t.conversation_id);
  valid(t.explicit_request||cfg.enabled===true,'Panel is off. Only a direct request from the user can start this task.');
  valid(!t.panel_on||cfg.enabled===true,'The conversation switch is now off.');
  valid(!(cfg.sandbox==='read-only'&&t.sandbox!=='read-only'),'The panel now requires read-only mode.');
  const paths=targets(t.cwd,t.scope);
  for(const peer of other) {
    if(peer.task_id===t.task_id||!['running','awaiting_review','paused'].includes(peer.status)||peer.sandbox==='read-only'||t.sandbox==='read-only') continue;
    valid(!peer.paths.some(x=>paths.some(y=>overlap(x,y))),'Overlapping writer: '+peer.task_id);
  }
  t.paths=paths;
  const r={job_id:runId(),started:stamp()};
  t.rounds.push(r);
  t.status='running';
  try { r.pid=dispatch(t,r,feedback); valid(r.pid,'Worker failed to start'); }
  catch(e) {r.finished=stamp();r.problem=e.message;t.status='failed';}
}
export function createManager(dispatch=launch) {
  let db;
  function transaction(name,a) {
    if(!db) {
      fs.mkdirSync(ledger,{recursive:true});
      db=new DatabaseSync(path.join(ledger,'tasks.sqlite'));
      db.exec('PRAGMA busy_timeout=15000; CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,source TEXT,state TEXT,updated TEXT,body TEXT)');
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      function save(t) {
        t.updated=stamp();
        db.prepare('INSERT OR REPLACE INTO tasks VALUES(?,?,?,?,?)').run(t.task_id,t.source,t.status,t.updated,JSON.stringify(t));
      }
      const peers=()=>db.prepare("SELECT body FROM tasks WHERE state IN ('running','paused','awaiting_review')").all().map(row=>{
        const p=JSON.parse(row.body); if(refresh(p)) save(p); return p;
      });
      let t,response;
      const id=conversation(a);
      if(name==='codex_tasks') {
        const cwd=directory(a.cwd);
        response={tasks:db.prepare('SELECT body FROM tasks WHERE source=? AND json_extract(body, \'$.conversation_id\')=? ORDER BY updated DESC LIMIT 100').all(cwd,id)
          .map(row=>JSON.parse(row.body))
          .map(p=>{if(refresh(p)) save(p);return summary(p);})};
      } else if(name==='codex_assign') {
        const source=directory(a.cwd);
        const cfg=config(id);
        valid(a.explicit_request||cfg.enabled===true,'Require direct request or an enabled conversation');
        const sandbox=cfg.sandbox==='read-only'?'read-only':a.sandbox||'workspace-write';
        const worktree=a.worktree===true||cfg.worktree===true;
        const task_id=randomUUID();
        targets(source,a.scope);
        const cwd=worktree?createTrial(source,task_id):source;
        t={task_id,task:a.task,title:(a.title||a.task.split('\n')[0]).slice(0,80),source,cwd,worktree,sandbox,
          scope:a.scope,criteria:a.criteria,conversation_id:id,explicit_request:!!a.explicit_request,panel_on:cfg.enabled===true,
          model:cfg.model||'',effort:cfg.effort||'medium',service_tier:cfg.service_tier||'default',
          rounds:[],revisions:0,thread_id:null,baseline:snapshot(cwd,a.scope)};
        start(t,'',peers(),dispatch);
        save(t);response=summary(t);
      } else {
        const row=db.prepare('SELECT body FROM tasks WHERE id=?').get(a.task_id);
        valid(row,'Unknown task ID'); t=JSON.parse(row.body);
        valid(t.conversation_id===id,'Conversation mismatch');
        if(refresh(t)) save(t);
        const r=t.rounds.at(-1);
        if(name==='codex_inspect'&&t.status==='awaiting_review') {
          const current=snapshot(t.cwd,t.scope);
          if(JSON.stringify(current)!==JSON.stringify(r.snapshot)) {
            r.initialSnapshot??=r.snapshot;
            r.snapshot=current;
            r.problem='Changes after execution. Recheck the current deliverables.';
            save(t);
          }
        }
        if(name!=='codex_inspect') {
          valid(a.job_id===r.job_id,'Stale or mismatched job ID');
          if(name==='codex_continue') {
            valid(t.status==='paused'&&t.thread_id,'Only paused tasks may continue');
            r.continuation={feedback:a.feedback,at:stamp()};
            start(t,a.feedback,peers(),dispatch);
          } else {
            valid(t.status==='awaiting_review'||(t.status==='paused'&&a.verdict==='REJECT'),'Not awaiting review');
            valid(a.evidence.length===t.criteria.length,'Require one independent check per criterion');
            valid(a.verdict==='APPROVE'||a.feedback,'Feedback required');
            if(a.verdict==='APPROVE') {
              const w=r.result.worker_result;
              valid(r.result.status==='completed'&&r.result.structured_output===true&&w?.status==='completed'
                && typeof w.summary==='string'&&w.summary.trim()&&Array.isArray(w.changed_files)
                &&Array.isArray(w.blockers)&&!w.blockers.length&&Array.isArray(w.verification)
                &&w.verification.every(check=>check?.passed===true),'Incomplete, blocked or failed worker result');
              const files=targets(t.cwd,w.changed_files.map(file=>path.isAbsolute(file)?path.relative(t.cwd,file):file));
              valid(files.every(file=>t.paths.some(root=>file===root||file.startsWith(root+path.sep))),'Worker reported out-of-scope changes');
              valid(JSON.stringify(snapshot(t.cwd,t.scope))===JSON.stringify(r.snapshot),'Deliverables changed since inspection. Inspect again before deciding.');
            }
            r.decision={verdict:a.verdict,evidence:a.evidence,feedback:a.feedback,at:stamp()};
            if(a.verdict==='APPROVE') t.status='approved';
            else if(a.verdict==='REJECT') t.status='rejected';
            else if(t.revisions>=3) t.status='escalated';
            else {t.revisions++;start(t,a.feedback,peers(),dispatch);}
          }
          save(t);
        }
        response=inspect(t);
      }
      db.exec('COMMIT');return response;
    } catch(e) {db.exec('ROLLBACK');throw e;}
  }
  return async (name,a)=>{
    validate(name,a);
    const until=Date.now()+(a.wait_sec||0)*1000;
    let result=transaction(name,a);
    while(name==='codex_inspect'&&result.status==='running'&&Date.now()<until) {
      await sleep(Math.min(750,until-Date.now())); result=transaction(name,a);
    }
    return result;
  };
}
export const manage=createManager();
