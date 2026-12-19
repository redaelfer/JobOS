import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../server.js';
import { automationPreferences } from '../lib/profile.js';
import { searchQueries } from '../lib/web-search.js';
import { linkedInQueries } from '../lib/linkedin-browser.js';
import { indeedQueries, indeedBrowser, linkedInBrowser } from '../lib/indeed-browser.js';
import { selectSearchMatches } from '../lib/search-policy.js';
import { internshipKind, studentDefaults } from '../lib/student.js';
import { extractTechnologies } from '../lib/domain.js';
import { openStore } from '../lib/store.js';

const preferences = automationPreferences(studentDefaults);
const vacancy = (title, description, location = 'Casablanca') => ({
  title, description, company:'Campus Exemple', location, postedAt:'1 day ago',
  url:'https://www.linkedin.com/jobs/view/410001/', verification:'found on public posting', sourceCheckedAt:new Date().toISOString()
});
const pfe = vacancy('Stage PFE – Réseaux', 'Administrer les équipements Cisco et configurer les VLAN, OSPF et BGP.');
const summer = vacancy('Summer internship – SOC', 'Monitor security incidents with SIEM and EDR in the SOC.');
const marketing = vacancy('Stage en marketing digital', 'Développer notre communauté et administrer les réseaux sociaux.');

test('Morocco student queries rotate fields with PFE first and explicitly target internships in both languages', () => {
  const queries = searchQueries({...preferences,jobSite:'linkedin'});
  const tasks = indeedQueries(preferences);
  const linkedin = linkedInQueries(preferences);
  assert.equal(linkedin.length,queries.length * 2);
  for (const task of linkedin) {
    const url = new URL(task.url);
    assert.equal(url.host,'www.linkedin.com');
    assert.equal(url.searchParams.get('location'),'Morocco');
    assert.equal(url.searchParams.get('geoId'),'102787409');
    assert.equal(url.searchParams.get('f_TPR'),task.review ? null : 'r2592000');
    assert.doesNotMatch(url.searchParams.get('keywords'),/Morocco|Maroc|junior|site:/);
  }
  assert.ok(linkedin.slice(0,6).every(task=>new URL(task.url).searchParams.get('keywords').startsWith('PFE ')));
  assert.equal(preferences.domains.length, 6);
  assert.equal(tasks.length, queries.length * 2);
  assert.ok(queries.slice(0,6).every(q=>q.startsWith('PFE ')));
  assert.match(queries.join(' '), /stage PFE SOC/);
  assert.match(queries.join(' '), /network engineering internship/);
  assert.ok(queries.every(q => /stage|intern|PFE/i.test(q) && !/junior|graduate|remote/i.test(q) && q.includes('site:linkedin.com/jobs/view')));
  for (const task of tasks) {
    const url = new URL(task.url);
    assert.equal(url.host, 'ma.indeed.com');
    assert.equal(url.searchParams.get('l'),'Morocco');
    assert.equal(url.searchParams.get('fromage'), task.review ? null : '30');
    assert.doesNotMatch(url.searchParams.get('q'), /Morocco|Maroc|junior|site:/);
  }
});

test('classifies current final-year roles, keeps other internships separate, rejects employment and misleading matches', () => {
  const examples = [
    [pfe, 'pfe'], [summer, 'other'],
    [vacancy('Stage de fin d’études en sécurité informatique','Analyse des incidents SIEM avec une équipe SOC.'),'pfe'],
    [vacancy('Network Engineering Intern','This final-year internship is in Rabat. Configure Cisco switches.'),'pfe'],
    [vacancy('Ingénieur infrastructure', 'Nous proposons un stage PFE pour déployer VMware et Active Directory.'),'pfe'],
    [vacancy('Administrateur systèmes', 'Type de contrat : Stage P.F.E.\nVos missions :\nConfigurer Windows Server.'),'pfe'],
    [vacancy('Ingénieur sécurité', 'Nous proposons un stage de fin d’études.\nVos missions :\nSuperviser le SOC.'),'pfe'],
    [vacancy('Administrateur réseaux', 'Nous proposons un stage cet été.\nMissions principales :\nConfigurer des routeurs.'),'other'],
    [vacancy('Stage systèmes', 'Équipe informatique à Casablanca.'),'other'],
    [vacancy('Analyste SOC', 'Un stage de fin d’études effectué en banque est un plus.\nVos missions :\nSuperviser le SOC.'), null],
    [vacancy('Network engineer','PFE experience preferred.\nResponsibilities:\nConfigure VLANs.'), null],
    [vacancy('Stage pré-embauche DevOps','Automatisation avec Ansible et Terraform pour la production.'),'other'],
    [vacancy('Stage Cloud','Déployer des applications sur AWS et Azure avec Kubernetes.'),'other'],
    [vacancy('P.F.E. Télécoms','Optimiser le réseau 5G dans le cadre du projet de fin d’études.'),'pfe'],
    [marketing, null], [vacancy('Stage PFE','Gérer les réseaux sociaux et rédiger des contenus pour notre marque.'),null],
    [vacancy('PFE Génie civil','Déployer des réseaux de distribution pour le transport d’eau.'),null],
    [vacancy('Network engineer','Previous internship or PFE accepted. Manage firewalls.'),null],
    [vacancy('CDI Administrateur réseaux','Nous recherchons un administrateur. Un stage de fin d’études est apprécié.'),null],
    [vacancy('Senior Network Intern','Manage infrastructure for our technical department.'),null],
    [vacancy('Cloud internship','Manage AWS infrastructure for the company in France.','Paris, France'),null],
    [vacancy('Stage RH','Gestion des entretiens et préparation des dossiers.'),null]
  ];
  for (const jobSite of ['linkedin','indeed']) for (const [job,expected] of examples) {
    const found = selectSearchMatches({jobs:[{...job}]},{...preferences,jobSite}).jobs;
    assert.equal(found.length ? internshipKind(found[0]) : null,expected,jobSite+' '+job.title);
  }
  assert.deepEqual(extractTechnologies(pfe.description).sort(),['bgp','cisco','ospf','vlan']);
  assert.deepEqual(extractTechnologies(summer.description).sort(),['edr','siem']);
});

for (const [site,manager] of [['LinkedIn',linkedInBrowser],['Indeed',indeedBrowser]]) test('browser ' + site + ' applies the student profile before saving or counting matches', t => {
  const store = openStore(':memory:'); t.after(()=>store.db.close());
  const mgr = manager(store,{isExcluded:()=>false,saveJob:j=>({job:store.put('jobs',j),created:true})});
  store.put('scans',{id:'fixture',sourceResults:[]});
  mgr.start('fixture',studentDefaults);
  const {ticket} = mgr.launch('fixture');
  const listing = mgr.step(ticket,{action:'next'}).task;
  const rows = [marketing,summer,pfe].map((j,i)=>({...j,url:site === 'LinkedIn' ? 'https://www.linkedin.com/jobs/view/' + (410001+i) + '/' : 'https://ma.indeed.com/viewjob?jk='+String(i+1).padStart(16,'0')}));
  let next = mgr.step(ticket,{action:'result',taskId:listing.id,url:listing.url,links:rows.map(j=>j.url)});
  for (const job of rows) next = mgr.step(ticket,{action:'result',taskId:next.task.id,url:job.url,job});
  assert.deepEqual(store.list('jobs').map(internshipKind),['pfe','other']);
  assert.equal(store.get('scans','fixture').sourceResults[0].matched,2);
});

const waitFor = async predicate => {
  for (let i=0; i<150; i++) { if (predicate()) return; await delay(10); }
  assert.fail('Student workflow did not finish');
};
test('search can precede AI, interrupted setup retries, and deferred HR research runs once after the model passes',async t=>{
  let installs=0, probes=0, lookups=0;
  const {server,store}=createApp({student:true,dbPath:':memory:',credentialEnv:{},localModels:async()=>[],
    localSetup:async(_model,progress)=>{progress('Installing');if(++installs===1) throw Error('Interrupted');},
    statusChecker:async (task,probe)=>{if(probe) probes++;return {ready:true};},
    searcher:async prefs=>{assert.equal(prefs.level,'Internship');return {jobs:[marketing,pfe],summary:'Fixture'};},
    researcher:async()=>{lookups++;return [];}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise(done=>server.close(done));store.db.close();});
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  const get=async()=> (await fetch(base+'state')).json();
  const state=await get();
  assert.equal(state.student,true);assert.equal(state.settings.searchLevel,'Internship');
  const post=async(path,body)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json','X-JobOS-Token':state.settings.token},body:JSON.stringify(body)});
  // This test exercises the optional server provider with the injected searcher.
  assert.notEqual(state.settings.linkedinSearchMode,'provider');
  store.put('settings',{...store.get('settings','main'),linkedinSearchMode:'provider'});
  assert.equal((await post('codex/scan',{jobSite:'linkedin',includeEmployerSites:false})).status,202);
  await waitFor(()=>store.list('scans')[0].status==='completed');
  const initial=await get();assert.equal(initial.jobs.length,1);assert.equal(initial.jobs[0].internshipKind,'pfe');
  assert.equal(initial.waitingEmployers,1);
  const body={studentSetup:true,expectedRevision:state.ai.revision,model:'qwen3:4b'};
  for (const status of ['failed','completed']) {
    assert.equal(lookups,0);
    const response=await post('ai/local/setup',body);
    assert.equal(response.status,202);
    const {id}=await response.json();
    await waitFor(()=>store.get('modelDownloads',id).status===status);
  }
  await waitFor(()=>store.list('employerQueue')[0].status==='checked');
  assert.equal(probes,1);assert.equal(lookups,1);assert.equal((await get()).waitingEmployers,0);
  assert.equal(store.get('settings','main').studentModelReady,true);
});
