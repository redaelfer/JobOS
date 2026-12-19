// Isolated Chromium integration check. No real job board requests, accounts or CVs.
// A temporary browser profile maps the selected site ONLY inside this test to a local HTTPS
// fixture, with a pinned test certificate and synthetic sign-in/verification UI.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile, cp, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import https from 'node:https';
import { X509Certificate, createHash } from 'node:crypto';
import { createApp } from '../server.js';
const linkedin = process.argv.includes('--linkedin');
const recovery = process.argv.includes('--recovery');
const site = linkedin ? 'linkedin' : 'indeed', kind = site + 'BrowserRuns';
const host = linkedin ? 'www.linkedin.com' : 'ma.indeed.com';
const controllerPage = tab => tab.type === 'page' && new URL(tab.url).pathname === '/' + site + '.html';
const dir = await mkdtemp(join(tmpdir(), 'jobos-indeed-check-'));
const key = join(dir, 'fixture.key'), cert = join(dir, 'fixture.crt');
execFileSync('C:/Program Files/Git/usr/bin/openssl.exe', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=' + host], { stdio: 'ignore', windowsHide: true });
const pem = await readFile(cert), spki = createHash('sha256').update(new X509Certificate(pem).publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
const visits = [], posting = n => linkedin ? 'https://www.linkedin.com/jobs/view/' + n + '/' : 'https://ma.indeed.com/viewjob?jk=' + String(n).padStart(16, '0');
const fixture = https.createServer({ cert: pem, key: await readFile(key) }, (req, res) => {
  const url = new URL(req.url, 'https://' + host); visits.push(url.pathname);
  let html;
  if (!req.headers.cookie?.includes('fixture=verified')) {
    html = '<title>Additional verification required · synthetic test</title><button id="human">Complete synthetic verification</button><script>document.getElementById("human").onclick=()=>{document.cookie="fixture=verified;path=/;Secure";location.reload()}</script>';
  } else if (linkedin && url.pathname === '/jobs/search/') {
    const second = url.searchParams.get('start') === '25';
    const remote = url.searchParams.get('f_WT') === '2';
    html = `<title>Jobs</title><main>${remote ? '<label><input type="checkbox" checked>Remote</label>' : ''}<div role="button" aria-label="Location Morocco">Morocco</div><div><ul>` +
      (second ? [103] : [101,102]).map(n => `<li><div role="button" componentkey="job-card-component-ref-${n}"><span componentkey="job-card-component-ref-${n}">Junior Data Scientist</span></div></li>`).join('') +
      '</ul>' + (second ? '' : '<button>Next</button>') + '</div><aside><a href="/jobs/view/666/">Suggested</a></aside></main>' +
      '<script>const page=new URL(location.href);page.pathname="/jobs/search-results/";page.searchParams.delete("location");if(page.searchParams.has("f_WT")){page.searchParams.delete("f_WT");page.searchParams.set("f_SAL","opaque")};history.replaceState(null,"",page.href+"&currentJobId=101&trackingId=private")</script>';
    if (remote && recovery && !second) {
      // A partially rewritten search must never contribute its transient card.
      html += `<script>
        const card=document.querySelector('li');
        card.innerHTML='<div componentkey="job-card-component-ref-999">Wrong page</div>';
        history.replaceState(null,'',page.href+'&f_WT=2');
        setTimeout(()=>{
          history.replaceState(null,'',page.href);
          card.innerHTML='<div componentkey="job-card-component-ref-101">Junior Data Scientist</div>';
        },6000);
      </script>`;
    }
  } else if (linkedin && url.pathname.startsWith('/jobs/view/')) {
    const id = Number(url.pathname.split('/')[3]);
    html = `<title>(1) Junior Data Scientist | F/H | Fixture Company ${id} | LinkedIn</title><main><article><div>
      <a href="/company/example"><p>Fixture Company ${id}</p></a><div><p>Junior Data Scientist | F/H</p></div>
      <p>Rabat, Morocco · <span>2 days ago</span> · 10 applicants</p>
      ${id === 102 ? '<span role="alert">No longer accepting applications</span>' : '<button>Apply</button>'}</div>
      <h2>Use AI to assess how you fit</h2><section><div><h2>About the job</h2></div><p>Build machine learning models with Python and SQL for a data science team. This is a synthetic posting.</p></section></article>
      <aside>No longer accepting applications</aside></main>`;
  } else if (url.pathname === '/jobs') {
    const second = url.searchParams.has('start'), ids = second ? [103] : [101,102];
    const next = new URL(url); next.searchParams.set('start', '25');
    html = '<title>Indeed fixture</title><main>' + ids.map(n => `<div class="job_seen_beacon"><a data-jk="${String(n).padStart(16, '0')}" href="${posting(n)}">Junior Data Scientist</a></div>`).join('') + (second ? '' : `<a data-testid="pagination-page-next" href="${next.href.replaceAll('&','&amp;')}">Next</a>`) + '</main>';
  } else if (url.pathname === '/viewjob') {
    const id = Number(url.searchParams.get('jk'));
    html = `<title>Junior Data Scientist</title><div class="jobsearch-JobInfoHeader"><h1 class="jobsearch-JobInfoHeader-title">Junior Data Scientist</h1><div data-testid="inlineHeader-companyName">Fixture Company ${id}</div><div data-testid="inlineHeader-companyLocation">Morocco</div>${id === 102 ? '<div role="alert">No longer accepting applications</div>' : ''}</div><div id="jobDescriptionText">Build machine learning models with Python and SQL for a data science team. This is a synthetic posting.</div><script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', title: 'Junior Data Scientist', datePosted: new Date(Date.now() - 86400000).toISOString(), url: posting(id) })}</script>`;
  } else html = '<title>Not found</title>';
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
});
fixture.listen(0, '127.0.0.1'); await once(fixture, 'listening');
const ext = join(dir, 'extension'); await cp(resolve('extension'), ext, { recursive: true });
const manifest = JSON.parse(await readFile(join(ext, 'manifest.json'), 'utf8'));
// Simulate previously granted permissions, in the disposable copy only.
manifest.host_permissions.push(...(linkedin ? ['https://www.linkedin.com/*'] : ['https://ma.indeed.com/*','https://www.indeed.com/*']));
await writeFile(join(ext, 'manifest.json'), JSON.stringify(manifest));
const calls = [];
const app = createApp({ dbPath: ':memory:', statusChecker: async () => ({ ready: true }), searcher: async prefs => { calls.push(prefs.jobSite); return { jobs: [], summary: 'Synthetic LinkedIn pass completed', warnings: [] }; }, researcher: async () => [] });
app.store.put('settings', { ...app.store.get('settings', 'main'), searchDomains: 'Data science', searchLocation: linkedin ? 'Morocco and remote roles' : 'Morocco', searchIncludeReview: false });
app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
const origin = 'http://127.0.0.1:' + app.server.address().port;
await writeFile(join(ext, 'review-worker.js'), (await readFile(join(ext, 'review-worker.js'), 'utf8')).replace('http://127.0.0.1:4317', origin));
const browser = spawn(process.env.JOBOS_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless', '--no-first-run', '--disable-gpu', '--disable-background-networking', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', '--user-data-dir=' + join(dir, 'profile'), '--no-proxy-server', '--host-resolver-rules=MAP www.linkedin.com 127.0.0.1:' + fixture.address().port + ',MAP ma.indeed.com 127.0.0.1:' + fixture.address().port + ',MAP www.indeed.com 127.0.0.1:' + fixture.address().port, '--ignore-certificate-errors-spki-list=' + spki, 'about:blank'], { windowsHide: true, stdio: ['ignore','ignore','ignore','pipe','pipe'] });
try {
  // Only this fresh, disposable profile is controlled over private pipes.
  const [, , , input, output] = browser.stdio;
  let seq = 0; const pending = new Map();
  const call = (method, params = {}, sessionId) => new Promise((ok, no) => { const id = ++seq; const timeout = setTimeout(() => { pending.delete(id); no(Error('CDP timeout: ' + method)); }, 15000); pending.set(id, { ok, no, timeout }); input.write(JSON.stringify({ id, method, params, sessionId }) + '\0'); });
  const receive = data => { const m = JSON.parse(data); if (!m.id) return; const p = pending.get(m.id); if (!p) return; clearTimeout(p.timeout); pending.delete(m.id); m.error ? p.no(Error(m.error.message)) : p.ok(m.result); };
  let buffer = '';
  output.setEncoding('utf8');
  output.on('data', data => {
    const messages = (buffer + data).split('\0');
    buffer = messages.pop();
    messages.forEach(receive);
  });
  await call('Extensions.loadUnpacked', { path: ext });
  const targets = async () => (await call('Target.getTargets')).targetInfos;
  const attach = async target => (await call('Target.attachToTarget', { targetId: target.targetId, flatten: true })).sessionId;
  const session = await attach((await targets()).find(t => t.type === 'page'));
  const js = async (expression, sessionId = session) => { const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId); if (r.exceptionDetails) throw Error(r.exceptionDetails.text); return r.result.value; };
  const wait = async (predicate, label) => { for (let i = 0; i < 220; i++) { if (await predicate()) return; await delay(200); } throw Error(label); };
  if (linkedin) {
    await call('Page.navigate', { url: origin + '/#help' }, session);
    await wait(() => js("document.body?.innerText.includes('LinkedIn in Chrome')"), 'LinkedIn setup instructions');
    await js("location.hash='search'");
    await wait(() => js("document.querySelector('#linkedin-settings select')?.value==='browser'"), 'LinkedIn defaults to the extension');
    await js("document.querySelector('[data-action=linkedin-setup-test]').click()");
    await wait(() => js("document.querySelector('#toast').textContent.includes('LinkedIn browser search detected')"), 'LinkedIn browser setup detected');
    await js("location.hash='pipeline'");
    await wait(() => js("!!document.querySelector('#jobs-area')"), 'offers page');
  } else await call('Page.navigate', { url: origin + '/#pipeline' }, session);
  await wait(() => js("document.documentElement.dataset.jobosLinkedinSearch==='1' && !!document.querySelector('[data-action=scan-now]')"), 'extension setup');
  await js(`document.querySelector('[data-search-site=${site}]').click()`);
  await wait(() => app.store.list(kind).length > 0, 'browser handoff');
  const run = app.store.list(kind)[0];
  // Exercise a local query plus the signed-in remote redirect on LinkedIn.
  // Unlimited domain/query coverage is exercised separately by unit tests.
  const queue = run.current ? [] : run.queue.slice(0, 1);
  if (linkedin) queue.push(run.queue.find(t=>t.remote));
  app.store.put(kind, { ...run, queue });
  await wait(() => app.store.get('scans', run.id).status === 'paused', 'verification pauses');
  assert.deepEqual(calls, []); assert.equal(app.store.list('jobs').length, 0);
  const postingTarget = (await targets()).find(t => t.url.startsWith('https://' + host + '/jobs'));
  assert.ok(postingTarget); const postingSession = await attach(postingTarget);
  // This clicks our fake verification button, never a real site's challenge.
  await js("document.querySelector('#human').click()", postingSession);
  const controller = (await targets()).find(controllerPage); assert.ok(controller);
  const controlSession = await attach(controller);
  await wait(() => js("!document.querySelector('#resume').disabled", controlSession), 'resume enabled');
  if (recovery) {
    await delay(10500);
    assert.equal(app.store.get('scans',run.id).status,'paused','verification remains paused');
    assert.equal(app.store.get('scans',run.id).browserRetryAt,0);
  }
  // Exercise JobOS-side resume too: a fresh ticket must reload/reuse this controller,
  // rather than opening another active search or leaving its module on the old ticket.
  await js("document.querySelector('[data-action=refresh-status]').click()");
  await wait(() => js("!!document.querySelector('[data-action=" + site + "-resume]')"), 'workspace resume shown');
  await js("document.querySelector('[data-action=" + site + "-resume]').click()");
  if (recovery) {
    // Remove only synthetic tabs from this disposable profile. No Resume
    // clicks from this point: both recovery paths must run unattended.
    const cursor = () => app.store.get(kind,run.id);
    const owned = async () => (await targets()).filter(t => t.url.startsWith('https://' + host + '/jobs'));
    await wait(async () => cursor().status === 'running' && !cursor().connecting && (await owned()).some(t=>t.targetId !== postingTarget.targetId), 'new posting tab');
    const task = cursor().current.id;
    const target = (await owned()).find(t=>t.targetId !== postingTarget.targetId);
    const lost = Date.now();
    await call('Target.closeTarget',{targetId:target.targetId});
    await wait(() => cursor().reason.includes('retry in 10 seconds'), 'missing posting tab countdown');
    assert.equal(cursor().current.id,task);
    await wait(async () => (await owned()).length > 0,'automatic replacement for the missing job tab');
    assert.ok(Date.now()-lost >= 9900,'posting retry waited ten seconds');
    assert.equal(cursor().current.id,task);
    assert.equal((await owned()).length,1);
    const closed = Date.now();
    await call('Target.closeTarget',{targetId:controller.targetId});
    await wait(() => cursor().status === 'paused' && cursor().retryAt > 0,'closed controller schedules recovery');
    await wait(() => js("!!document.querySelector('[data-action=cancel-browser-retry]')"),'recovery controls shown');
    await wait(async () => (await targets()).some(controllerPage),'controller relaunched without a user click');
    assert.ok(Date.now()-closed >= 9900,'controller retry waited ten seconds');
    assert.equal(cursor().current.id,task);
    assert.equal(app.store.list(kind).length,1);
    if (linkedin) {
      await wait(() => cursor().current?.remote && cursor().reason.includes('retry in 10 seconds'), 'temporary LinkedIn filter mismatch');
      const listingId = cursor().current.id;
      assert.ok(!cursor().seen.includes(posting(999)));
      await wait(() => cursor().current?.id !== listingId,'same listing recovered without manual resume');
      assert.ok(!cursor().seen.includes(posting(999)));
      assert.equal(cursor().unknown,0);
      console.log('PASS: temporary filter mismatch recovered, transient results rejected.');
    }
  }
  try { await wait(() => app.store.get('scans', run.id).status === 'completed', 'browser search completed'); }
  catch (error) {
    console.error(JSON.stringify({ phase: app.store.get('scans', run.id).phase, status: app.store.get('scans', run.id).status, controller: await js("document.querySelector('#status')?.textContent", controlSession).catch(()=>''), visits, pages: (await targets()).filter(t => t.type === 'page').map(t => new URL(t.url).pathname) }));
    throw error;
  }
  assert.equal((await targets()).filter(controllerPage).length, 1);
  if (!recovery) assert.equal((await targets()).find(controllerPage).targetId, controller.targetId);
  else {
    // The server persists completion before the extension receives that
    // response and closes the last tab. Verify cleanup after that round trip.
    await wait(async () => !(await targets()).some(t=>t.url.startsWith('https://'+host+'/')), 'the controller closed its final posting tab');
    console.log('PASS: both missing tabs recovered after 10 seconds, no duplicate run or leftover posting tabs.');
  }
  const jobs = app.store.list('jobs'); assert.equal(jobs.length, 2);
  if (linkedin) {
    assert.ok(app.store.get('scans',run.id).warnings.some(w=>w.includes('Worldwide coverage is uncertain')));
    assert.ok(jobs.every(j => j.source === 'LinkedIn browser' && j.title === 'Junior Data Scientist | F/H' && /^Fixture Company/.test(j.company) && j.location === 'Rabat, Morocco' && j.postedAt === '2 days ago' && j.discoveryBucket === 'recent'));
    assert.deepEqual(jobs.map(j=>j.url).sort(), [posting(101),posting(103)]);
    assert.deepEqual(visits.filter(path => path.startsWith('/jobs/view/')), ['/jobs/view/101/','/jobs/view/102/','/jobs/view/103/']);
  } else {
    assert.ok(jobs.every(j => j.source === 'Indeed browser' && j.postingUrl.startsWith('https://ma.indeed.com/')));
    assert.ok(jobs.some(j => j.url.endsWith('0000000000000103')));
    assert.ok(!jobs.some(j => j.url.endsWith('0000000000000102')));
  }
  assert.deepEqual(calls, []);
  assert.equal(app.store.get('scans', run.id).sourceResults.at(-1).jobCount, 2);
  await js("document.querySelector('[data-action=refresh-status]').click()");
  // The links can appear before the final page is checked. Wait for the
  // finished report as well as the saved rows after the async refresh.
  await wait(() => js("document.querySelectorAll('#jobs-area .offer-link').length===2 && !document.querySelector('#main').innerText.includes('Search in progress')"), 'saved offers and finished report in UI');
  assert.equal(await js("document.querySelector('#job-count').textContent"), '2');
  assert.equal(await js("document.querySelector('.offer-link').hostname"), host);
  await mkdir('test-results', { recursive: true });
  await call('Page.bringToFront', {}, session);
  await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, session);
  await delay(500);
  const png = await call('Page.captureScreenshot', { format: 'png' }, session);
  await writeFile('test-results/' + site + '-browser.png', Buffer.from(png.data, 'base64'));
  console.log('PASS Chromium ' + site + ' → isolated extension → synthetic verification pause/resume → pagination, two saved roles, closed role skipped, links retained. No live account or candidate data used.');
} finally {
  fixture.closeAllConnections(); fixture.close(); browser.kill();
  app.server.closeAllConnections(); await new Promise(r => app.server.close(r)); app.store.db.close();
}
