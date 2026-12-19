import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { JSDOM } from 'jsdom';
import { readFile } from 'node:fs/promises';
import { createApp } from '../server.js';
import { openStore } from '../lib/store.js';
import { automationPreferences } from '../lib/profile.js';
import { linkedInBrowser } from '../lib/indeed-browser.js';
import { linkedInQueries, linkedInListingIdentity, linkedInNavigation } from '../lib/linkedin-browser.js';
import { readLinkedInPage } from '../extension/linkedin-reader.js';

const config = {
  searchDomains:'Data science, Machine learning, AI engineering, Full-stack development, Data engineering',
  searchLocation:'Morocco and remote roles', searchLevel:'Graduate / Entry level', searchMaxAgeDays:30,
  searchExclude:'unpaid, senior, PFE, stage, internship, intern, stagiaire', searchIncludeReview:true,
  resume:'PRIVATE-CV', token:'PRIVATE-TOKEN'
};
const posting = id => 'https://www.linkedin.com/jobs/view/' + id + '/';
const row = (id, changes = {}) => ({ url:posting(id), title:'Junior Data Scientist', company:'Sample', location:'Rabat, Morocco',
  description:'Develop data science solutions in Python and SQL for our machine learning team.', postedAt:'2 days ago', ...changes });
function setup(t, settings = {}) {
  const store = openStore(':memory:');
  t.after(() => store.db.close());
  const excluded = new Set();
  const controller = linkedInBrowser(store, { isExcluded:job => excluded.has(job.url), saveJob:job => ({job:store.put('jobs',job),created:true}) });
  store.put('scans',{id:'run',jobSite:'linkedin'});
  controller.start('run',{...config,...settings});
  const {ticket} = controller.launch('run');
  const step = (action, input = {}) => controller.step(ticket, {action,...input});
  const result = (task,input) => step('result',{taskId:task.id,url:task.url,...input});
  return {store,controller,excluded,step,result,first:step('next').task};
}

test('LinkedIn generates newest first searches for each saved domain, then the broader pass, without private values', () => {
  const tasks = linkedInQueries(automationPreferences(config));
  assert.ok(tasks.length > 0);
  assert.doesNotMatch(JSON.stringify(tasks),/PRIVATE|indeed|site%3A|site:/i);
  const cutoff = tasks.findIndex(t=>t.review);
  assert.ok(cutoff > 0 && tasks.slice(cutoff).every(t=>t.review));
  for (const task of tasks) {
    const url = new URL(task.url), params = url.searchParams;
    assert.equal(url.origin, 'https://www.linkedin.com');
    assert.equal(params.get('location'),task.remote ? 'Worldwide' : 'Morocco');
    assert.equal(params.get('geoId'),task.remote ? '92000000' : '102787409');
    assert.equal(params.get('f_WT'), task.remote ? '2' : null);
    assert.equal(params.get('sortBy'),'DD');
    assert.equal(params.get('f_TPR'),task.review ? null : 'r2592000');
    assert.ok(linkedInListingIdentity(task.url));
  }
  for (const role of ['Data Scientist','Machine Learning Engineer','AI Engineer','Full Stack Developer','Data Engineer']) {
    for (const remote of [false,true]) assert.ok(tasks.some(t=>!t.review && t.remote === remote && new URL(t.url).searchParams.get('keywords').includes(role)),role);
  }
  const local = linkedInQueries(automationPreferences({...config,searchLocation:'Morocco',searchMaxAgeDays:7,searchIncludeReview:false}));
  assert.ok(local.every(t => !t.review && !t.remote && new URL(t.url).searchParams.get('f_TPR') === 'r604800'));
});

test('LinkedIn identity accepts a selected preview and slug but rejects changed searches and untrusted destinations', t => {
  const {first, result, excluded, store} = setup(t);
  const preview = first.url + '&currentJobId=11&trackingId=example';
  assert.equal(linkedInListingIdentity(preview),linkedInListingIdentity(first.url));
  const redirected = new URL(preview);
  redirected.pathname = '/jobs/search-results/';
  redirected.searchParams.delete('location');
  assert.equal(linkedInListingIdentity(redirected.href),linkedInListingIdentity(first.url));
  redirected.searchParams.set('geoId','103693101');
  assert.equal(linkedInListingIdentity(redirected.href),'');
  assert.equal(linkedInNavigation('https://www.linkedin.com/jobs/view/a-job-11?trk=x'),posting(11));
  for (const input of ['https://linkedin.com.evil.test/jobs/view/11/','https://user@www.linkedin.com/jobs/view/11/',posting(11)+'?currentJobId=22',first.url,posting(11)+'apply/']) assert.equal(linkedInNavigation(input),'');
  for (const url of [first.url + '&start=25', first.url.replace('Morocco','France'),first.url + '&keywords=bad',first.url + '&f_E=4']) {
    assert.throws(()=>result(first,{url,links:[]}),/filters or page changed/);
  }
  excluded.add(posting(22));
  const next = result(first,{url:preview,links:[posting(22),posting(11),posting(11)+'?trk=duplicate','https://example.org/jobs/view/55/'],nextUrl: first.url + '&start=25'});
  assert.equal(next.task.url,posting(11));
  excluded.add(posting(11)); // Closed/deleted after the tab was opened.
  const following = result(next.task,{job:row(11)});
  assert.equal(following.task.type,'listing');
  assert.equal(store.list('jobs').length,0);
  const queue = store.get('linkedinBrowserRuns','run').queue;
  assert.equal(queue.filter(t=>t.url.includes('start=25')).length,1);
  assert.ok(queue.findIndex(t=>t.url.includes('start=25')) < queue.findIndex(t=>t.review));
});

test('browser search filters senior, internship, unrelated and country-restricted roles, keeps independent IDs and flags old/undated jobs', t => {
  const {first,result,store} = setup(t);
  const jobs = [row(1),row(2,{title:'Senior Data Engineer'}),row(3,{title:'Stage de fin d’études PFE Data Scientist'}),
    row(4,{title:'Chargé de communication',description:'Rédiger des supports publicitaires et organiser des événements.'}),
    row(5,{location:'United States only · Remote'}),row(6,{location:'Worldwide · Remote'}),
    row(7,{location:'Casablanca',postedAt:'4 months ago'}),row(8,{postedAt:''}),row(9,{closed:true}),
    row(10,{title:'Data Scientist',location:'EMEA · Remote'}),row(11,{title:'Data Scientist',location:'Casablanca'}),
    row(12,{title:'Data Science Internship'})];
  let task = result(first,{links:jobs.map(j=>j.url)}).task;
  for (const job of jobs) {
    assert.equal(task.url,job.url);
    task = result(task,{job}).task;
  }
  const saved = store.list('jobs').sort((a,b)=>Number(a.url.split('/')[5])-Number(b.url.split('/')[5]));
  assert.deepEqual(saved.map(j=>j.url),[1,6,7,8,11].map(posting));
  assert.deepEqual(saved.map(j=>j.discoveryBucket),['recent','recent','older-review','undated-review','recent']);
  assert.match(saved[1].evidence,/Confirm|unconfirmed/i);
  assert.ok(saved.every(j=>j.availabilityStatus==='unconfirmed'));
  const scan = store.get('scans','run');
  assert.equal(scan.newThisRun,5);
  assert.deepEqual(scan.closedJobs,[posting(9)]);
  assert.ok(scan.technologies.some(t=>t.technologies.includes('python')));
});

test('unreadable jobs advance, challenges pause, tickets expire on restart, strict dates and stop are respected', t => {
  const {first,step,controller,result,store} = setup(t,{searchIncludeReview:false});
  let task=result(first,{links:[posting(1),posting(2),posting(3)]}).task;
  task=result(task,{attention:'unsupported_layout',missing:['description']}).task;
  assert.equal(task.url,posting(2));
  for (const attention of ['rate_limit','verification','sign_in','wrong_page']) {
    assert.equal(result(task,{attention}).status,'paused');
    assert.equal(step('next').status,'paused');
    assert.equal(step('resume').task.id,task.id);
  }
  task=result(task,{job:row(2,{postedAt:'2 months ago'})}).task;
  assert.equal(store.list('jobs').length,0);
  assert.equal(store.get('scans','run').sourceResults[0].unreadablePages[0].url,posting(1));
  controller.restart();
  assert.throws(()=>step('next'),/ticket expired/);
  const {ticket}=controller.launch('run');
  assert.equal(controller.step(ticket,{action:'next'}).task.id,task.id);
  controller.stop('run');
  assert.throws(()=>controller.step(ticket,{action:'next'}),/ticket expired/);
});

test('persistent controller errors keep the same task, disclose only a safe reason and require manual resume', t => {
  const {step,store,controller,first}=setup(t);
  for (const [reason,pattern] of [['filters',/second check/],['permission',/permission/],['request',/request/],['controller',/finish reading/],['PRIVATE-TOKEN',/Check the controller/]]) {
    step('pause',{reason});
    const scan=store.get('scans','run');
    assert.match(scan.phase,pattern);
    assert.doesNotMatch(scan.phase,/PRIVATE-TOKEN/);
    assert.equal(scan.browserRetryAt,0);
    assert.throws(()=>controller.launch('run',{automatic:true}),/not due/);
    assert.equal(step('resume').task.id,first.id);
  }
});

test('LinkedIn accepts more than 100 matches and is independent of the Indeed cap', t => {
  const {first,result,store}=setup(t,{searchDomains:'Data science',searchIncludeReview:false});
  const links=Array.from({length:101},(_,i)=>posting(i+1));
  let next=result(first,{links});
  for (let id=1;id<=101;id++) next=result(next.task,{job:row(id)});
  assert.equal(next.saved,101);
  assert.equal(next.matchLimit,undefined);
  assert.equal(store.list('jobs').length,101);
});

test('LinkedIn page reader recognizes sign-in, verification and request limits before reading any card', () => {
  const task=linkedInQueries(automationPreferences(config))[0];
  for (const [path, title,attention] of [['/login','Login','sign_in'],['/checkpoint/challenge','Challenge','verification'],['/jobs/search/','Too Many Requests','rate_limit'],['/jobs/search/','Security check','verification'],['/feed','Home','wrong_page']]) {
    const dom=new JSDOM('<title>'+title+'</title><main><a href="/jobs/view/12/">Example</a></main>',{url:new URL(path,task.url).href,runScripts:'outside-only'});
    try { const result=dom.window.eval('('+readLinkedInPage.toString()+')')(task); assert.equal(result.attention,attention); assert.equal(result.links,undefined); }
    finally {dom.window.close();}
  }
});

test('updated bridge reports the installed version and does not launch LinkedIn with a stale worker manifest', async () => {
  const script = await readFile(new URL('../extension/review-bridge.js', import.meta.url),'utf8');
  for (const version of ['0.4.1','0.5.0']) {
    const dom = new JSDOM('<html></html>', {runScripts:'outside-only'});
    try {
      const {window} = dom, messages = [];
      window.chrome = {runtime:{ getManifest:()=>({version}), sendMessage:async m=>{messages.push(m.type);return 'pairing';} }};
      window.eval(script);
      assert.equal(window.document.documentElement.dataset.jobosVersion,version);
      assert.equal(window.document.documentElement.dataset.jobosIndeedSearch,'1');
      assert.equal(window.document.documentElement.dataset.jobosLinkedinSearch,version === '0.5.0' ? '1' : undefined);
      let reason;
      window.addEventListener('jobos-linkedin-launch-failed',e=>{reason=e.detail;});
      window.dispatchEvent(new window.CustomEvent('jobos-start-linkedin',{detail:'a'.repeat(36)}));
      await new Promise(resolve=>setImmediate(resolve));
      assert.deepEqual(messages,version==='0.5.0'?['start-linkedin']:[]);
      assert.equal(reason,version==='0.5.0'?'pairing':undefined);
    } finally {dom.window.close();}
  }
});

test('a failed launch releases the lock immediately and stale launch events cannot pause a working controller', t => {
  const {controller,store,step,first}=setup(t);
  assert.equal(step('launch-failed').status,'running');
  step('pause');
  const firstLaunch = controller.launch('run');
  assert.equal(controller.step(firstLaunch.ticket,{action:'launch-failed'}).status,'paused');
  assert.match(store.get('scans','run').phase,/chrome:\/\/extensions/);
  assert.equal(controller.active(),false);
  const retry=controller.launch('run');
  assert.throws(()=>controller.step(firstLaunch.ticket,{action:'launch-failed'}),/ticket expired/);
  assert.equal(controller.step(retry.ticket,{action:'next'}).task.id,first.id);
  assert.equal(controller.step(retry.ticket,{action:'launch-failed'}).status,'running');
  assert.ok(Date.parse(store.get('scans','run').browserStartedAt));
});

test('LinkedIn browser endpoint uses only its own ticket, shares no settings and starts no provider or Indeed', async t => {
  let calls=0;
  const app=createApp({ dbPath:':memory:', searcher:async()=>{calls++;return {jobs:[]};}, researcher:async()=>[] });
  t.after(async()=>{app.server.closeAllConnections();await new Promise(resolve=>app.server.close(resolve));app.store.db.close();});
  app.server.listen(0,'127.0.0.1'); await once(app.server,'listening');
  const base='http://127.0.0.1:'+app.server.address().port, original=app.store.get('settings','main');
  app.store.put('settings',{...original,...config,token:original.token});
  const post=(path,body={},auth={'X-JobOS-Token':original.token})=>fetch(base+'/api/'+path,{method:'POST',headers:{'Content-Type':'application/json',...auth},body:JSON.stringify(body)});
  const run=await (await post('codex/scan',{jobSite:'linkedin'})).json();
  assert.equal(run.status,'waiting_browser');
  assert.equal((await post('codex/scan',{jobSite:'indeed'})).status,409);
  const path='codex/scan/'+run.id+'/browser';
  const {ticket}=await (await post(path)).json();
  const extension={Origin:'chrome-extension://abcdefghijklmnopabcdefghijklmnop','X-JobOS-Search':ticket};
  assert.equal((await fetch(base+'/api/state',{headers:extension})).status,403);
  assert.equal((await post('indeed/browser',{action:'next'},extension)).status,401);
  assert.equal((await post('linkedin/browser',{action:'next'},{})).status,401);
  const task=await (await post('linkedin/browser',{action:'next'},extension)).json();
  assert.equal(task.task.type,'listing');
  assert.doesNotMatch(JSON.stringify(task),/PRIVATE|token|resume/i);
  assert.equal(app.store.list('indeedBrowserRuns').length,0);
  assert.equal(calls,0);
  assert.equal(app.store.get('settings','main').searchDomains,config.searchDomains);
  assert.equal((await post(path,{action:'stop'})).status,200);
});
