import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { quality, validateContract } from './quality.mjs';

const python = path.join(os.homedir(),'.gemini/antigravity/plugin_data/local-codex/runtime-2.4.1/Scripts/python.exe');
function fixture(t) {
  const cwd = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'quality-')));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  const file = rel=>path.join(cwd,rel);
  const write = (rel,content)=>fs.writeFileSync(file(rel),content);
  const task = {cwd,scope:['report.txt'],criteria:['Contents match'],sandbox:'workspace-write'};
  const worker = {status:'completed',summary:'Read report',blockers:[],changed_files:[],
    verification:[{command:'inspect',note:'content checked',passed:true}]};
  const result = {ok:true,status:'completed',exit_code:0,structured_output:true,worker_result:worker};
  const run = (extra={})=>quality({...task,...extra},{result});
  return {task,worker,result,file,write,run};
}

test('missing file plus empty verification cannot pass even with a completed receipt',t=>{
  const {worker,write,run}=fixture(t);
  const valid=worker.verification;
  worker.verification=[];
  assert.equal(run().errors.length,2);
  worker.verification=valid;
  for(const text of ['', '   \r\n']) {write('report.txt',text); assert.ok(run().errors.length);}
  write('report.txt','file');
  assert.deepEqual(run().errors,[]);
  for(const row of [{passed:true},{passed:false,command:'inspect',note:'error'},null]) {
    worker.verification=[row]; assert.ok(run().errors.length);
  }
});

test('reject failed, mismatched and fabricated receipts',t=>{
  const {task,write,result,worker,run,file}=fixture(t);
  write('report.txt','hello');
  write('other.txt','hello');
  worker.changed_files=[file('report.txt')];
  assert.deepEqual(run().errors,[]);
  for(const patch of [{ok:false},{exit_code:1},{status:'partial'},{structured_output:false},
    {event_errors:['error']},{sandbox:'read-only'},{run_id:'other'},{worker_result:null},
    {worker_result:{...worker,blockers:['stuck']}},{worker_result:{...worker,summary:' '}}])
    assert.ok(quality(task,{result:{...result,...patch}}).errors.length);
  for(const name of ['report.txt/a','../report.txt','other.txt',file('other.txt'),'report.txt:stream']) {
    worker.changed_files=[name]; assert.ok(run().errors.length);
  }
});

test('normalize a mixed write and delete task and bind evidence to its current contents',t=>{
  const {task,write,run,worker}=fixture(t);
  const spec=validateContract({...task,scope:['report.txt','old.txt'],removals:['old.txt']});
  assert.deepEqual(spec,{deliverables:['report.txt'],removals:['old.txt'],checks:[]});
  const current=()=>run({...spec,scope:['report.txt','old.txt']});
  worker.changed_files=['report.txt','old.txt'];
  write('report.txt','aaa');
  const first=current();
  assert.deepEqual(first.errors,[]);
  write('report.txt','bbb');
  assert.notDeepEqual(current().checks,first.checks);
  assert.throws(()=>validateContract({...task,deliverables:['report.txt'],removals:['report.txt']}));
});

test('read-only analysis, directory contracts and explicit removal',t=>{
  const {task,write,run,worker,file}=fixture(t);
  fs.mkdirSync(file('docs'));
  assert.deepEqual(run({scope:['docs'],sandbox:'read-only'}).errors,[]);
  assert.throws(()=>validateContract({...task,scope:['docs']}),/Directory scope/);
  assert.throws(()=>validateContract({...task,scope:['docs'],deliverables:['docs']}),/Expected a file/);
  write('docs/a','content');
  assert.deepEqual(run({scope:['docs'],deliverables:['docs/a']}).errors,[]);
  worker.changed_files=['docs/a'];
  const removal={scope:['docs'],removals:['docs/a']};
  assert.ok(run(removal).errors.length);
  assert.ok(run({scope:['docs'],sandbox:'read-only'}).errors.length);
  fs.unlinkSync(file('docs/a'));
  assert.deepEqual(run(removal).errors,[]);
});

test('sensitive files, parent links, hardlinks, unknown checks and scope escapes',t=>{
  const {task,write,run,file}=fixture(t);
  write('report.txt','hello');
  fs.linkSync(file('report.txt'),file('alias'));
  assert.ok(run().errors.length);
  fs.mkdirSync(file('inner'));
  fs.symlinkSync(file('inner'),file('link'),process.platform==='win32'?'junction':'dir');
  for(const name of ['.env.local','x/password.txt','link/x','../x','a\\..\\x','a/.git/index','nul.txt'])
    assert.throws(()=>validateContract({...task,scope:[name]}));
  fs.unlinkSync(file('alias'));
  for(const c of [{kind:'json',path:'elsewhere'},{kind:'exec',path:'report.txt'},
    {kind:'contains',path:'report.txt',value:''},{kind:'size',path:'report.txt',value:'5',command:'other'}])
    assert.throws(()=>validateContract({...task,checks:[c]}));
});

test('byte size, SHA-256, exact text, substring and JSON parse content without echoing it',t=>{
  const {write,run}=fixture(t);
  const text='{"a":"测试"}', sha256=createHash('sha256').update(text).digest('hex');
  const checks=Object.entries({size:String(Buffer.byteLength(text)),sha256,equals:text,contains:'测试',json:''})
    .map(([kind,value])=>({kind,path:'report.txt',value}));
  write('report.txt',text);
  const q=run({checks});
  assert.deepEqual(q.errors,[]);
  assert.equal(q.checks.find(c=>c.kind==='file').sha256,sha256);
  write('report.txt','private-content');
  const bad=run({checks});
  assert.equal(bad.errors.length,5);
  assert.ok(!JSON.stringify(bad).includes('private-content'));
  write('report.txt',Buffer.alloc(9*1024*1024,1));
  assert.deepEqual(run().errors,[]);
  assert.ok(run({checks}).errors.length);
});

test('PDF header, EOF and xref offset',t=>{
  const {write,run}=fixture(t);
  const checks=[{path:'report.txt',kind:'pdf'}];
  const pdf='%PDF-1.4\nxref\n0 1\n0000000000 65535 f\ntrailer\n<< /Size 1 >>\nstartxref\n9\n%%EOF\n';
  write('report.txt',pdf);
  assert.deepEqual(run({checks}).errors,[]);
  write('report.txt',pdf.replace('\n9\n','\n7\n'));
  assert.ok(run({checks}).errors.length);
});

test('CSV consistency and OOXML package roots', {skip:!fs.existsSync(python)},t=>{
  const {write,run}=fixture(t);
  const verify=(kind,path)=>run({scope:[path],checks:[{kind,path}]}).errors;
  write('a.csv','a,b\n1,"x,y"\n');
  assert.deepEqual(verify('csv','a.csv'),[]);
  write('a.csv','a,b\n1,2,3');
  assert.ok(verify('csv','a.csv').length);
  const gen=spawnSync(python,['-I','-S','-B','-c',`
import io,sys,zipfile
b=io.BytesIO()
with zipfile.ZipFile(b,'w') as z:
    z.writestr('[Content_Types].xml','<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
    z.writestr('_rels/.rels','<Relationships><Relationship Target="word/document.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument"/></Relationships>')
    z.writestr('word/document.xml','<document><body/></document>')
sys.stdout.buffer.write(b.getvalue())`],{windowsHide:true});
  assert.equal(gen.status,0);
  write('a.docx',gen.stdout);
  assert.deepEqual(verify('office','a.docx'),[]);
  write('a.xlsx',gen.stdout);
  assert.ok(verify('office','a.xlsx').length);
  write('a.docx','PK');
  assert.ok(verify('office','a.docx').length);
});
