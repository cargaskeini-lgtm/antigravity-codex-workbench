import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
const data=fs.mkdtempSync(path.resolve('manager-test-'));
process.env.PLUGIN_DATA=data;
delete process.env.ANTIGRAVITY_CONVERSATION_ID;
delete process.env.CONVERSATION_ID;
const {createManager}=await import('./manager.mjs');
let mode='completed', calls=0;
function mock(t,r) {
  calls++;
  const result={status:mode,session_id:t.thread_id||randomUUID(),ok:true,exit_code:0,structured_output:true,
    worker_result:{summary:'Generated sample',changed_files:t.scope,verification:[{passed:true}],blockers:[],status:mode}};
  if(mode==='timeout') Object.assign(result,{resumable:true,ok:false,exit_code:124});
  if(mode==='mismatch') result.session_id='bad';
  if(mode==='blocked') result.worker_result.blockers=['test failure'];
  fs.writeFileSync(path.join(data,'manager',r.job_id+'.json'),JSON.stringify(result));return process.pid;
}
const mgr=createManager(mock);
const assign=(name,extra={})=>mgr('codex_assign',{task:'test',cwd:data,scope:[name],criteria:['first','second'],explicit_request:true,...extra});
const inspect=(t,extra={})=>mgr('codex_inspect',{task_id:t.task_id,...extra});
const decide=(t,verdict,extra={})=>mgr('codex_decide',{task_id:t.task_id,job_id:t.job_id,verdict,evidence:['one','two'],feedback:'fix',...extra});
test('reject disabled, invalid scope, unknown rights and relative cwd',async()=>{
 for(const overrides of [{explicit_request:false},{scope:['../a']},{scope:['C:\\Windows']},{sandbox:'danger-full-access'},{cwd:'.'},{criteria:[]}])
  await assert.rejects(assign('a',overrides));
});
test('criteria, overlapping writes, stale decision and three repairs',async()=>{
 const n=calls; const a=await assign('memo');
 await assert.rejects(assign('memo/page'));
 await assert.rejects(decide(a,'APPROVE',{evidence:['only']}));
 const b=await decide(a,'REVISE');await assert.rejects(decide(a,'REVISE'));
 const c=await decide(b,'REVISE');
 const d=await decide(c,'REVISE');
 const e=await decide(d,'REVISE');
 assert.equal(e.status,'escalated'); assert.equal(e.thread_id,b.thread_id); assert.equal(calls-n,4);
 assert.equal(e.history.length,4);
});
test('panel scope, per-conversation recovery and stop switch',async()=>{
 const set=enabled=>fs.writeFileSync(path.join(data,'settings.json'),JSON.stringify({version:2,conversations:{a:{enabled,sandbox:'read-only'}}}));
 set(true);
 const a=await assign('panel',{conversation_id:'a',explicit_request:false});
 const opts={conversation_id:'a'};
 assert.equal((await inspect(a,opts)).sandbox,'read-only');
 await assert.rejects(inspect(a));await assert.rejects(decide(a,'REVISE',{conversation_id:'b'}));
 assert.equal((await createManager(mock)('codex_tasks',{cwd:data,...opts})).tasks.length,1);
 assert.equal((await mgr('codex_tasks',{cwd:data,conversation_id:'b'})).tasks.length,0);
 set(false);await assert.rejects(decide(a,'REVISE',opts));
 assert.equal((await decide(a,'REJECT',opts)).status,'rejected');
});
test('changed artifact must be reinspected, independent tasks proceed',async()=>{
 const a=await assign('first'),b=await assign('second');
 await inspect(a);await inspect(b);
 fs.writeFileSync(path.join(data,'first'),'edit');
 await assert.rejects(decide(a,'APPROVE'));
 assert.equal((await decide(b,'APPROVE')).status,'approved');
 await inspect(a);assert.equal((await decide(a,'APPROVE')).status,'approved');
});
test('interruption and continuation preserve session',async()=>{
 mode='timeout'; const a=await inspect(await assign('interrupted'));
 assert.equal(a.status,'paused');mode='completed';
 const b=await mgr('codex_continue',{task_id:a.task_id,job_id:a.job_id,feedback:'continue'});
 assert.equal(b.thread_id,a.thread_id);assert.equal((await decide(b,'APPROVE')).status,'approved');
});
test('invalid session and blocked deliveries cannot pass',async()=>{
 mode='mismatch';assert.equal((await inspect(await assign('bad'))).status,'failed');
 mode='blocked';const a=await assign('blocked');await assert.rejects(decide(a,'APPROVE'));mode='completed';
});
