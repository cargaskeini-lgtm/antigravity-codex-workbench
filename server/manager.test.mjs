import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'manager-test-'));
const data=process.env.PLUGIN_DATA=path.join(root,'db');
delete process.env.ANTIGRAVITY_CONVERSATION_ID;
delete process.env.CONVERSATION_ID;
const {createManager}=await import('./manager.mjs');
function setup(){
 const cwd=fs.mkdtempSync(path.join(root,'project-'));
 const file=name=>path.join(cwd,name);
 const calls=[];
 let modify=()=>{};
 const mock=(t,r)=>{
   calls.push(t);
   const changes=t.sandbox==='read-only'?[]:t.deliverables;
   for(const name of changes) fs.writeFileSync(file(name),'sample');
   for(const name of t.sandbox==='read-only'?[]:t.removals)fs.unlinkSync(file(name));
   const w={status:'completed',summary:'Generated sample',changed_files:changes,blockers:[],
     verification:t.criteria.map(command=>({command,note:'sample verified',passed:true})),
     assessment:{position:'accept',reason:'consistent',evidence:'verified',alternative:''}};
   const x={status:'completed',session_id:t.thread_id||randomUUID(),ok:true,exit_code:0,structured_output:true,
    cwd:t.cwd,sandbox:t.sandbox,run_id:r.job_id,stats:{input_tokens:11,output_tokens:2},worker_result:w};
   const finish=()=>fs.writeFileSync(path.join(data,'manager',r.job_id+'.json'),JSON.stringify(x));
   if(modify(w,x,t,finish)!==false)finish();
   return process.pid;
 };
 const mgr=createManager(mock);
 const assign=(name,extra={})=>mgr('codex_assign',{task:'test',cwd,scope:[name],mode:'standard',criteria:['first'],explicit_request:true,...extra});
 const ref=({task_id,job_id})=>({task_id,job_id});
 const inspect=({task_id},extra={})=>mgr('codex_inspect',{task_id,...extra});
 const decide=(t,verdict='APPROVE',extra={})=>mgr('codex_decide',{...ref(t),...(t.review_id?{review_id:t.review_id}:{}),verdict,evidence:['PASS | pytest | 12 passed, 0 failed'],feedback:'fix',...extra});
 const audit=(t,extra={})=>mgr('codex_blind_review',{...ref(t),...extra});
 const resolve=(t,resolution)=>mgr('codex_resolve',{...ref(t),resolution,evidence:['examined file sample independently'],feedback:'apply phase two'});
 return {mgr,cwd,file,calls,assign,inspect,decide,audit,resolve,ref,mock,set:fn=>{modify=fn;}};
}
test('reject disabled, invalid scope, unknown rights and relative cwd',async()=>{
 const {assign}=setup();
 for(const overrides of [{explicit_request:false},{scope:['../a']},{scope:['C:\\Windows']},{sandbox:'danger-full-access'},{cwd:'.'},{criteria:[]}])
  await assert.rejects(assign('a',overrides));
});
test('overlap, stale decision, retry diagnosis, duplicate feedback and cap',async()=>{
 const {calls,assign,decide}=setup();
 const a=await assign('memo');
 await assert.rejects(assign('memo'),/Overlapping/);
 const b=await decide(a,'REVISE');await assert.rejects(decide(a,'REVISE'),/Stale/);
 await assert.rejects(decide(b,'REVISE',{feedback:'fix2'}),/cause/);
 const diagnosis='test a new method';
 await assert.rejects(decide(b,'REVISE',{diagnosis}),/Repeated/);
 const c=await decide(b,'REVISE',{feedback:'fix2',diagnosis});
 const d=await decide(c,'REVISE',{feedback:'fix3',diagnosis});
 const e=await decide(d,'REVISE');
 assert.equal(e.status,'escalated');assert.equal(e.thread_id,b.thread_id);assert.equal(calls.length,4);
 assert.equal(e.history.length,4);
});
test('panel isolation, persistence and disabling',async()=>{
 const {assign,inspect,decide,cwd,mock,mgr}=setup();
 const set=enabled=>fs.writeFileSync(path.join(data,'settings.json'),JSON.stringify({version:2,conversations:{a:{enabled,sandbox:'read-only'}}}));
 set(true);const opts={conversation_id:'a'};
 const a=await assign('panel',{...opts,explicit_request:false});
 assert.equal((await inspect(a,opts)).sandbox,'read-only');
 await assert.rejects(inspect(a));await assert.rejects(decide(a,'REVISE',{conversation_id:'b'}));
 assert.equal((await createManager(mock)('codex_tasks',{cwd,...opts})).tasks.length,1);
 assert.equal((await mgr('codex_tasks',{cwd,conversation_id:'b'})).tasks.length,0);
 set(false);await assert.rejects(decide(a,'REVISE',opts));
 assert.equal((await decide(a,'REJECT',opts)).status,'rejected');
});
test('missing output, empty receipt and negative reviews fail closed',async()=>{
 const {assign,inspect,decide,set,file}=setup();
 set(w=>{fs.unlinkSync(file('missing')); w.changed_files=[];w.verification=[];});
 const a=await inspect(await assign('missing'));
 assert.ok(a.gates.length>=2);await assert.rejects(decide(a),/blocked/);
 set(()=>{});const b=await inspect(await assign('present'));
 for(const line of ['Not checked. File missing','PASS | test | 未通过','PASS | test | not verified'])
   await assert.rejects(decide(b,'APPROVE',{evidence:[line]}),/actual method/);
 await assert.rejects(decide(b,'APPROVE',{evidence:['one','two']}),/criterion/);
 assert.equal((await decide(b)).status,'approved');
});
test('fresh inspection required for changed files, independent tasks proceed',async()=>{
 const {assign,inspect,decide,file}=setup();
 const a=await inspect(await assign('first')),b=await inspect(await assign('second'));
 fs.writeFileSync(file('first'),'edit');
 await assert.rejects(decide(a),/review_id/);
 assert.equal((await decide(b)).status,'approved');
 const updated=await inspect(a);assert.notEqual(updated.review_id,a.review_id);
 assert.equal((await decide(updated)).status,'approved');
});
test('interruption, quota restoration, budget cap and resume preserve original session',async()=>{
 for(const state of ['quota_limited','paused','budget_limited']){
  const {assign,inspect,decide,set,mgr,ref}=setup();
  if(state!=='budget_limited')set((w,x)=>Object.assign(x,{ok:false,resumable:true,status:state==='paused'?'timeout':'rate_limited'}));
  let a=await inspect(await assign('stop',{budget_tokens:12}));
  if(state==='budget_limited')a=await decide(a,'REVISE');
  assert.equal(a.status,state);set(()=>{});
  const next=extra=>mgr('codex_continue',{...ref(a),feedback:'continue',...extra});
  if(state!=='paused')await assert.rejects(next({}));
  const b=await inspect(await next({quota_restored:true,budget_tokens:40}));
  assert.equal(b.thread_id,a.thread_id);assert.equal(b.spent_tokens,26);assert.equal((await decide(b)).status,'approved');
 }
});
test('cooperative pause creates a cancel flag only for this job',async()=>{
 const {assign,set,mgr,ref}=setup();let finish;
 set((w,x,t,end)=>{finish=end;return false;});
 const t=await assign('pause');await mgr('codex_pause',ref(t));
 assert.ok(fs.existsSync(path.join(data,'runs',t.job_id+'.cancel')));finish();
});
test('invalid session and blocked deliveries cannot pass',async()=>{
 const {assign,inspect,decide,set}=setup();
 set((w,x)=>x.session_id='bad');assert.equal((await inspect(await assign('bad'))).status,'failed');
 set(w=>w.blockers=['test failure']);const a=await inspect(await assign('blocked'));await assert.rejects(decide(a),/blocked/);
});
test('implementation or audit objection triggers CHANGE on original session',async()=>{
 for(const blind of [false,true]){
  const {assign,inspect,decide,set,resolve,audit}=setup();
  set((w,x,t)=>{if(!!t.blind===blind)w.assessment.position='challenge';});
  let a=await inspect(await assign('debate'));
  if(blind)a=await inspect(await audit(a));
  assert.equal(a.status,'disputed');await assert.rejects(decide(a));
  set(()=>{});const b=await inspect(await resolve(a,'CHANGE'));
  assert.equal(b.status,'awaiting_review');assert.equal(b.thread_id,a.thread_id);assert.equal(b.revisions,1);
  assert.equal((await decide(b)).status,'approved');
 }
});
test('KEEP requires reinspection, ESCALATE stops',async()=>{
 const {assign,inspect,decide,set,resolve}=setup();
 set(w=>w.assessment.position='challenge');
 const a=await inspect(await assign('keep'));const b=await resolve(a,'KEEP');
 await assert.rejects(decide(a));assert.equal((await decide(await inspect(b))).status,'approved');
 assert.equal((await resolve(await inspect(await assign('stop')),'ESCALATE')).status,'escalated');
});
test('blind audit without prior opinions, budget extension, change invalidates audit',async()=>{
 const {assign,inspect,decide,audit,calls,file}=setup();
 const a=await inspect(await assign('strict',{mode:'rigorous',plan:'private',project_notes:'my notes',budget_tokens:10}));
 await assert.rejects(decide(a),/blind review/);await assert.rejects(audit(a),/Budget/);
 const b=await inspect(await audit(a,{budget_tokens:100}));
 const reviewer=calls.at(-1);
 assert.equal(reviewer.thread_id,null);assert.equal(reviewer.sandbox,'read-only');assert.equal(reviewer.plan,null);
 assert.equal(reviewer.project_notes,null);assert.equal(reviewer.rounds.length,0);
 assert.deepEqual(b.gates,[]);fs.writeFileSync(file('strict'),'modified');
 await assert.rejects(decide(b),/blind review/);
 assert.equal((await decide(await inspect(await audit(b)))).status,'approved');
});
test('incomplete blind receipt cannot be overruled by KEEP',async()=>{
 for(const bad of [(w,x)=>{x.status=w.status='partial';},w=>w.verification[0].passed=false,(w,x)=>x.cwd=root,(w,x)=>x.event_errors=['bad'],w=>w.verification.pop()]){
  const {assign,inspect,decide,set,audit,resolve}=setup();
  const a=await inspect(await assign('review',{mode:'expert',criteria:['one','two']}));
  set((w,x)=>{w.assessment.position='challenge';bad(w,x);});
  const b=await inspect(await audit(a));assert.equal(b.blind_review.valid,false);
  await assert.rejects(resolve(b,'KEEP'));await assert.rejects(decide(b,'APPROVE',{evidence:['PASS | read | abc','PASS | read | def']}),/blind review/);
 }
});
test('detect undeclared deletion within directory, preserve declared deletion baseline',async()=>{
 const {assign,inspect,set,file,mgr,decide}=setup();
 fs.mkdirSync(file('d'));fs.writeFileSync(file('d/lost'),'before');
 set(()=>{fs.unlinkSync(file('d/lost'));});
 const a=await inspect(await assign('d',{deliverables:['d/safe']}));
 assert.match(a.gates.join(' '),/undeclared/);await assert.rejects(decide(a));
 set(()=>{});fs.writeFileSync(file('old'),'original');
 const b=await inspect(await assign('old',{removals:['old']}));
 assert.equal((await decide(b)).status,'approved');
 const res=await mgr('codex_restore',{task_id:b.task_id,version:'baseline'});
 assert.equal(fs.readFileSync(path.join(res.directory,'old'),'utf8'),'original');assert.ok(!fs.existsSync(file('old')));
 await assert.rejects(assign('absent',{removals:['absent']}),/recoverable baseline/);
});
test('a pending writer cannot mask unauthorized changes by a peer',async()=>{
 const {assign,inspect,set,file}=setup();await inspect(await assign('pending'));
 set(()=>{fs.writeFileSync(file('pending'),'tampered');});
 assert.match((await inspect(await assign('new'))).gates.join(),/pending/);
});
test('disjoint concurrent writers do not block each other',async()=>{
 const {assign,inspect,set}=setup();const delayed=[];
 set((w,x,t,done)=>{delayed.push(done);return false;});
 const a=await assign('a'), b=await assign('b');delayed.forEach(fn=>fn());
 assert.deepEqual((await inspect(a)).gates,[]);assert.deepEqual((await inspect(b)).gates,[]);
});
test('concurrent scope exemption expires after observed completion',async()=>{
 const {assign,inspect,set,file}=setup();const delayed=[];
 set((w,x,t,done)=>{delayed.push(done);return false;});
 const a=await assign('a'),b=await assign('b');
 delayed[0]();assert.deepEqual((await inspect(a)).gates,[]);
 fs.writeFileSync(file('a'),'tampered by B');delayed[1]();
 assert.match((await inspect(b)).gates.join(' '),/outside/);
});
test('read-only large files are rechecked even on same-size changes',async()=>{
 const {assign,inspect,decide,file}=setup();
 const buffer=Buffer.alloc(9*1024*1024);
 fs.writeFileSync(file('large'),buffer);
 const t=await inspect(await assign('large',{sandbox:'read-only'}));
 await decide(t);buffer[0]=1;fs.writeFileSync(file('large'),buffer);
 assert.equal((await inspect(t)).needs_recheck,true);
});
test('dependencies wait, then dispatch; changed read-only directory blocks further use',async()=>{
 const {assign,inspect,decide,mgr,file}=setup();fs.mkdirSync(file('inputs'));fs.writeFileSync(file('inputs/ref'),'value');
 const a=await inspect(await assign('inputs',{sandbox:'read-only'}));
 const depends_on=[a.task_id];const b=await assign('output',{depends_on});
 assert.equal(b.status,'waiting');const launch=t=>mgr('codex_dispatch',{task_id:t.task_id});
 await assert.rejects(launch(b));await decide(a);assert.equal((await inspect(b)).ready,true);
 const c=await inspect(await launch(b));await decide(c);fs.writeFileSync(file('inputs/ref'),'updated');
 assert.equal((await inspect(a)).needs_recheck,true);assert.equal((await inspect(c)).needs_recheck,true);
 const d=await assign('next',{depends_on});await assert.rejects(launch(d));
});
test('required command checks exact last exit, not just worker claims',async()=>{
 const {set,assign,inspect,decide}=setup();
 const required_commands=['test --abc'];
 for(const [i,commands] of [[],[0,1],[1,0]].entries()){
   set((w,x)=>x.command_checks=commands.map(exit_code=>({command:'test --abc',exit_code})));
   const a=await inspect(await assign('task'+i,{required_commands}));
   if(i<2)await assert.rejects(decide(a),/command/);else await decide(a);
 }
});
test('memory, same-criteria ranking, metric labels and missing denominators',async()=>{
 const {assign,inspect,decide,mgr,cwd}=setup();
 const mem=extra=>mgr('codex_memory',{cwd,action:'save',kind:'verified',note:'result',...extra});
 await assert.rejects(mem({}));const m=await mem({source:'report'});
 assert.equal((await mem({action:'list',conversation_id:'other'})).entries.length,0);
 assert.equal((await mem({action:'list'})).entries.length,1);await mem({action:'retract',entry_id:m.entry_id});
 const a=await decide(await inspect(await assign('one')));const b=await decide(await inspect(await assign('two')));
 const metrics=extra=>mgr('codex_metrics',{cwd,...extra});
 assert.equal((await metrics({})).defect_recall.rate,null);
 const v=await metrics({task_id:a.task_id,source:'manual',defects_found:3,missed:1,false_alarms:2,regressions:0});
 assert.equal(v.defect_recall.rate,.75);assert.equal(v.first_pass.count,2);
 const ranking=await mgr('codex_compare',{dimensions:['quality','time'],weights:[3,1],entries:[a,b].map(({task_id},i)=>({task_id,scores:[5+i,7],evidence:'observations'}))});
 assert.equal(ranking.ranking[0].task_id,b.task_id);
});
