// Test only disposable workspaces, with no system Node/npm, accounts or web searches.
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, cp, rm } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
const archive = resolve(process.argv[2] || 'output/student/JobOS-Student-Windows-x64.zip');
const payload = await readFile(archive);
const checksum = createHash('sha256').update(payload).digest('hex');
assert.equal(checksum,(await readFile(archive+'.sha256','utf8')).trim().split(/\s/)[0]);
const zip = await JSZip.loadAsync(payload,{checkCRC32:true});
for (const path of Object.keys(zip.files)) {
  assert.ok(path.startsWith('JobOS-Student/') && !path.includes('..') && !path.includes('\\'),path);
  assert.doesNotMatch(path,/\/(?:\.env(?:\..*)?|main\.tex|ai-credentials\.json|private\.json|.*\.sqlite(?:-.*)?)$/i);
  if (!path.includes('/node_modules/')) assert.doesNotMatch(path,/^JobOS-Student\/(?:\.git|\.claude|data|output|test-results|test)(?:\/|$)/);
}
assert.ok(zip.file('JobOS-Student/runtime/node.exe'));
assert.ok(zip.file('JobOS-Student/extension/manifest.json'));
assert.ok(!zip.file('JobOS-Student/node_modules/jsdom/package.json'));
const work = await mkdtemp(join(tmpdir(),'jobos-zip-'));
const avail=createServer(); avail.listen(0,'127.0.0.1');await once(avail,'listening');
const port=avail.address().port;await new Promise(done=>avail.close(done));
const root = join(work,'install été','JobOS-Student'), appdata=join(work,'local data');
const base = 'http://127.0.0.1:'+port+'/api/';
const system = process.env.SystemRoot;
const env={SystemRoot:system,ComSpec:join(system,'System32','cmd.exe'),Path:join(system,'System32'),LOCALAPPDATA:appdata,USERPROFILE:work,TEMP:work,TMP:work,JOBOS_STUDENT_PORT:String(port)};
const children = new Set();
function start(cwd) {
  const child=spawn(env.ComSpec,['/d','/c','DEMARRER-JOBOS.cmd','--no-browser'],{cwd,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  children.add(child);
  let errors=''; child.stderr.on('data',d=>{errors+=d;}); child.stdout.on('data',d=>{errors+=d;});
  child.once('exit',()=>children.delete(child));
  child.diagnostics=()=>errors.slice(-500);
  return child;
}
async function ready(child){
  let reason;
  for(let i=0;i<250;i++){
    if(child.exitCode!==null) throw Error('Launch failed: '+child.diagnostics());
    try{const r=await fetch(base+'state',{signal:AbortSignal.timeout(900)});if(r.ok) return await r.json();reason=r.status;}catch(error){reason=error.cause?.code || error.name;}
    await delay(120);
  }
  throw Error('Package did not start ('+reason+'): '+child.diagnostics());
}
async function stop(child) {
  if (!children.has(child)) return;
  const exited=once(child,'exit');
  execFileSync(join(system,'System32','taskkill.exe'),['/pid',String(child.pid),'/t','/f'],{windowsHide:true,stdio:'ignore'});
  await exited;
}
try{
  await mkdir(dirname(root),{recursive:true});
  execFileSync(join(system,'System32','tar.exe'),['-xf',archive,'-C',dirname(root)],{windowsHide:true});
  const initial=start(root);
  const s=await ready(initial);
  assert.equal(s.student,true);assert.equal(s.jobs.length,0);assert.equal(s.contacts.length,0);
  assert.equal(s.settings.searchLevel,'Internship');assert.equal(s.settings.resume,'');assert.equal(s.scans.length,0);
  assert.equal(s.ai.provider,'ollama');assert.equal(s.ai.searchProvider,'linkedin');
  for (const path of ['','app.js','domain.js','user-guide.md','style.css']) assert.equal((await fetch(base.replace('api/','')+path)).status,200);
  const dup=start(root);
  const [code]=await once(dup,'exit',{signal:AbortSignal.timeout(11000)});assert.equal(code,0,dup.diagnostics());
  const headers={'Content-Type':'application/json','X-JobOS-Token':s.settings.token};
  const res=await fetch(base+'settings',{method:'PUT',headers,body:JSON.stringify({name:'Synthetic Student'})});assert.ok(res.ok);
  const job=await fetch(base+'jobs',{method:'POST',headers,body:JSON.stringify({title:'Stage PFE Cloud',company:'Exemple',location:'Rabat',description:'Administrer les composants AWS et Terraform de notre infrastructure.'})});
  assert.ok(job.ok);
  await stop(initial);
  const storage=join(appdata,'JobOS-Student');
  await writeFile(join(storage,'main.tex'),'Synthetic preservation marker');
  const update=join(work,'next release');
  await cp(root,update,{recursive:true});
  const again=start(update);
  const after=await ready(again);
  assert.equal(after.settings.name,'Synthetic Student');assert.ok(after.settings.token===s.settings.token);
  assert.equal(after.jobs.length,1);assert.equal(after.jobs[0].internshipKind,'pfe');assert.equal(after.scans.length,0);
  assert.equal(await readFile(join(storage,'main.tex'),'utf8'),'Synthetic preservation marker');
  await stop(again);
  console.log('PASS: ZIP checksum, CRC, private-file exclusions, bundled runtime, blank profile, duplicate start and preserved data after relocation. '+checksum);
} finally {
  for (const child of children) await stop(child);
  if (dirname(resolve(work))===resolve(tmpdir())) await rm(work,{recursive:true,force:true,maxRetries:6,retryDelay:300});
}
