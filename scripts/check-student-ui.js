import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createApp } from '../server.js';

export async function checkStudentUI({call,js,wait,click,dir}) {
  const calls=[];
  const {store,server,ingest}=createApp({student:true,dbPath:':memory:',cvPath:join(dir,'blank.tex'),credentialEnv:{},
    statusChecker:async()=>({ready:true}), localModels:async()=>[], localSetup:async(model,progress)=>{calls.push(model);progress('Test');},
    researcher:async()=>[],searcher:async()=>assert.fail('No search during setup')});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const size=(width,height)=>call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<500});
  const screenshot=async name=>writeFile(resolve(name+'.png'),Buffer.from((await call('Page.captureScreenshot',{format:'png'})).data,'base64'));
  const preview=async (name,selector,through)=>{
    const clip=await js(`(()=>{const first=document.querySelector('${selector}').getBoundingClientRect(),last=document.querySelector('${through}').getBoundingClientRect();return {x:first.x+scrollX-12,y:first.y+scrollY-12,width:first.width+24,height:last.bottom-first.top+24,scale:1}})()`);
    const shot=await call('Page.captureScreenshot',{format:'png',clip,captureBeyondViewport:true});
    await writeFile(resolve('test-results/'+name+'.png'),Buffer.from(shot.data,'base64'));
  };
  const fits=async()=>assert.ok(await js('document.documentElement.scrollWidth <= innerWidth'),'Student layout overflows');
  try {
    await size(1440,1010);
    await call('Page.navigate',{url:base+'/#pipeline'});
    await wait("!!document.querySelector('.student-guide[open]')");
    assert.equal(await js("document.querySelector('[data-kind=pfe]').getAttribute('aria-pressed')"),'true');
    assert.equal(calls.length,0);
    await screenshot('test-results/student-setup');
    await preview('student-ai-preview','.student-steps section:nth-child(2)', '.student-steps section:nth-child(2)');
    await size(390,844);await fits();
    await screenshot('test-results/student-mobile');
    await click('[data-action=student-ai]');
    await wait("document.querySelector('.student-guide')?.innerText.includes('Modèle testé')");
    assert.deepEqual(calls,['qwen3:4b']);assert.equal(store.list('scans').length,0);
    for (const run of store.list('modelDownloads')) store.remove('modelDownloads',run.id);
    await size(1512,1100);
    const demo=[
      ['Stage PFE · Ingénierie réseaux','Atlas Démo','Rabat','Configurer Cisco, VLAN et OSPF pour un réseau multisite.'],
      ['PFE · Analyste SOC','Exemple Cyber','Casablanca','Analyser les alertes SIEM et EDR. Contact : stages@example.org'],
      ['Stage de fin d’études · Cloud','Nuage Démo','Tanger','Déployer une infrastructure AWS avec Terraform.'],
      ['Network Engineering Intern','Campus Démo','Fès','Configure a test network and switches in the laboratory.']
    ];
    for (const [i,[title,company,location,description]] of demo.entries()) ingest({title,company,location,description,stage:'Saved',url:'https://example.org/stages/'+i,postedAt:(i+1)+' days ago'});
    await call('Page.navigate',{url:base+'/?demo=1#pipeline'});
    await wait("document.querySelectorAll('#jobs-area tbody tr').length===3");
    await fits();
    await screenshot('test-results/student-offers');
    await preview('student-list-preview','#student-filters','#jobs-area');
    await click('[data-kind=other]');await wait("document.querySelectorAll('#jobs-area tbody tr').length===1");
    assert.ok(await js("document.querySelector('#jobs-area').innerText.includes('Network Engineering Intern')"));
    await click('[data-kind=all]');await wait("document.querySelectorAll('#jobs-area tbody tr').length===4");
    await size(390,844);await fits();
    await click('[data-kind=pfe]');await wait("document.querySelectorAll('#jobs-area tbody tr').length===3");
    assert.equal(store.list('jobs').length,4);
    console.log('PASS: French onboarding, one-click AI, zero automatic searches and PFE / other / all filters on desktop and mobile.');
    if (process.argv.includes('--page')) {
      const live = process.argv.includes('--published');
      await size(1440,1000);
      await call('Page.navigate',{url:live ? 'https://redaelfer.github.io/JobOS/' : pathToFileURL(resolve('docs/index.html')).href});
      await wait("!!document.querySelector('#download') && [...document.images].every(i=>i.complete && i.naturalWidth)");
      await fits();
      assert.match(await js("document.getElementById('download').href"),/github\.com\/redaelfer\/JobOS\/releases\/download\/student-v[\d.]+\/JobOS-Student-Windows-x64\.zip$/);
      await screenshot('test-results/student-site'+(live?'-live':''));
      await size(390,844);await fits();await screenshot('test-results/student-site-mobile');
      await click('details summary');assert.ok(await js("document.querySelector('details').open"));
      console.log('PASS: landing page images, release link, FAQ and responsive layout ('+(live?'published':'local')+').');
    }
  } finally {server.closeAllConnections();await new Promise(done=>server.close(done));store.db.close();}
}
