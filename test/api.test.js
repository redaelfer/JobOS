import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server.js';
import { openStore } from '../lib/store.js';
import { createHash } from 'node:crypto';
async function waitState(request, predicate) {
  for (let i = 0; i < 150; i++) { const state = (await request('/api/state')).body; if (predicate(state)) return state; await new Promise(r => setTimeout(r, 10)); } assert.fail('Background work did not finish');
}
async function setup(t, options = {}) {
  const app = createApp({ dbPath: ':memory:', hydrator: async () => [], ...options }); app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  // These tests exercise the configured-provider path. Browser discovery has its own integration suite.
  app.store.put('settings', { ...app.store.get('settings', 'main'), indeedSearchMode: 'provider', linkedinSearchMode: 'provider' });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => { await new Promise(resolve => app.server.close(resolve)); app.store.db.close(); });
  const request = async (path, method = 'GET', body, headers = {}) => { const res = await fetch(`${base}${path}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined }); return { status: res.status, body: await res.json() }; };
  return { ...app, base, request };
}
test('Indeed scope settings validate, persist and cannot change during a pending browser search', async t => {
  const { request, store, ingest } = await setup(t);
  const token = { 'X-JobOS-Token': store.get('settings', 'main').token };
  ingest({ title: 'Senior Data Engineer', company: 'Preserved', stage: 'Saved', notes: 'Keep', url: 'https://ma.indeed.com/viewjob?jk=0123456789abcdef' });
  const jobs = store.list('jobs');
  assert.equal((await request('/api/settings', 'PUT', { indeedOpportunityScope: 'unsupported' }, token)).status, 400);
  assert.equal((await request('/api/settings', 'PUT', { indeedOpportunityScope: 'morocco-junior-remote' }, token)).status, 200);
  assert.equal((await request('/api/state')).body.settings.indeedOpportunityScope, 'morocco-junior-remote');
  assert.deepEqual(store.list('jobs'), jobs);
  assert.equal(store.list('scans').length, 0);
  store.put('indeedBrowserRuns', { id: 'pending', status: 'paused' });
  assert.equal((await request('/api/settings', 'PUT', { indeedOpportunityScope: 'preferences' }, token)).status, 409);
  assert.equal(store.get('settings', 'main').indeedOpportunityScope, 'morocco-junior-remote');
});

test('availability review checks each current posting once, persists progress and closes only on user action', async t => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const calls = [];
  const { request, ingest, store } = await setup(t, { availabilityFetcher: async url => {
    calls.push(url);
    await pending;
    if (url.endsWith('/3/')) throw Error('Access denied');
    const notice = url.endsWith('/2/') ? '<button>Apply</button>' : '<span>No longer accepting applications</span>';
    return { url, text: `<html><body><main><h1>Data Engineer</h1><p>Acme</p>${notice}</main></body></html>` };
  } });
  const add = (n, stage = 'Saved') => ingest({ title: 'Data Engineer', company: 'Acme', notes: 'Keep my notes', url: n ? `https://www.linkedin.com/jobs/view/${n}/` : '', stage }).job;
  const closed = add(1, 'Applied'), other = add(2);
  add(3); add(4, 'Closed'); add(null);
  const changed = add(5);
  const token = { 'X-JobOS-Token': store.get('settings', 'main').token };
  assert.equal((await request('/api/availability-check', 'POST', {})).status, 401);
  const run = await request('/api/availability-check', 'POST', {}, token);
  assert.equal(run.status, 202); assert.equal(run.body.status, 'running');
  await request('/api/availability-check', 'POST', {}, token);
  assert.deepEqual(calls, [changed.url]);
  await request('/api/jobs/' + changed.id, 'PATCH', { url: 'https://www.linkedin.com/jobs/view/6/' });
  release();
  const report = (await request('/api/state')).body.availabilityCheck;
  assert.equal(report.status, 'completed');
  assert.deepEqual([report.total, report.checked, report.skipped, report.withoutLink, report.unknown, report.noNotice], [4, 4, 1, 1, 1, 1]);
  assert.equal(calls.length, 4); assert.deepEqual(report.matches.map(m => m.jobId), [closed.id]);
  assert.deepEqual(report.unverified.map(item => item.url), ['https://www.linkedin.com/jobs/view/3/']);
  assert.equal(store.get('jobs', closed.id).stage, 'Applied');
  assert.equal((await request('/api/jobs/' + changed.id, 'PATCH', { stage: 'Closed', expectedUrl: changed.url })).status, 409);
  await request('/api/jobs/' + closed.id, 'PATCH', { stage: 'Closed', expectedUrl: closed.url });
  assert.equal(store.get('jobs', closed.id).notes, 'Keep my notes');
  assert.equal(store.get('jobs', other.id).stage, 'Saved');
  assert.equal(ingest(closed).job.stage, 'Closed');
  assert.equal((await request('/api/availability-check', 'POST', {}, token)).status, 202);
  assert.deepEqual((await request('/api/state')).body.availabilityCheck.matches.map(m => m.jobId), [changed.id]);
});
test('browser review reads only the queued postings, resumes, and requires a manual close', async t => {
  const { request, ingest, store } = await setup(t, { availabilityFetcher: () => assert.fail('Browser review used public HTML') });
  const add = (id, stage) => ingest({ title: 'QA Fonctionnel / Intégration SAP', company: 'NGBS', stage, notes: 'Keep', url: 'https://www.linkedin.com/jobs/view/' + id + '/' }).job;
  const first = add(40, 'Interview'), second = add(41, 'Saved');
  add(42, 'Closed');
  const token = { 'X-JobOS-Token': store.get('settings', 'main').token };
  const start = async () => (await request('/api/availability-check', 'POST', { mode: 'browser' }, token)).body;
  const run = await start();
  assert.equal(run.report.total, 2);
  assert.equal((await start()).ticket, undefined);
  const step = (ticket, body) => request('/api/availability-check/browser', 'POST', body, { Origin: 'chrome-extension://' + 'a'.repeat(32), 'X-JobOS-Review': ticket });
  assert.equal((await step('wrong', { action: 'next' })).status, 403);
  assert.deepEqual((await step(run.ticket, { action: 'plan' })).body.origins, ['https://www.linkedin.com/*']);
  const pending = (await step(run.ticket, { action: 'next' })).body;
  assert.equal(pending.job.jobId, second.id);
  const result = { action: 'result', index: 0, jobId: second.id, status: 'closed', evidence: 'No longer accepting applications' };
  assert.equal((await step(run.ticket, result)).body.job.jobId, first.id);
  assert.equal((await step(run.ticket, result)).body.index, 1);
  await step(run.ticket, { action: 'pause' });
  const resumed = await start();
  assert.equal(resumed.report.checked, 1);
  assert.equal((await step(run.ticket, { action: 'next' })).status, 403);
  await request('/api/jobs/' + first.id, 'PATCH', { stage: 'Closed' });
  assert.equal((await step(resumed.ticket, { action: 'next' })).body.status, 'completed');
  const state = (await request('/api/state')).body;
  assert.equal(state.availabilityCheck.skipped, 1);
  assert.equal(state.availabilityCheck.matches[0].url, second.url);
  assert.equal(JSON.stringify(state).includes(resumed.ticket), false);
  assert.equal(store.get('jobs', second.id).stage, 'Saved');
  await request('/api/jobs/' + second.id, 'PATCH', { stage: 'Closed', expectedUrl: second.url });
  assert.equal(store.get('jobs', second.id).notes, 'Keep');
});
test('bulk close uses only visible matches from the completed review and rechecks posting identity', async t => {
  const { request, ingest, store } = await setup(t);
  const add = (n, stage = 'Saved') => ingest({ title: 'Data Engineer', company: 'Acme', notes: 'Interview notes', stage, url: `https://www.linkedin.com/jobs/view/${n}/` }).job;
  const saved = add(400), applied = add(401, 'Applied'), edited = add(402), unreadable = add(403), reopened = add(404);
  const match = job => ({ jobId: job.id, url: job.url, evidence: 'No longer accepting applications' });
  const report = store.put('availabilityChecks', { id: 'latest', status: 'running', reviewId: 'test-review', matches: [saved, applied, edited, reopened].map(match), unverified: [match(unreadable)] });
  const token = { 'X-JobOS-Token': store.get('settings', 'main').token };
  const body = { reviewId: report.reviewId, jobIds: [saved.id, applied.id, edited.id, unreadable.id] };
  const close = (data = body, headers = token) => request('/api/availability-check/close', 'POST', data, headers);
  assert.equal((await close(body, {})).status, 401);
  assert.equal((await close()).status, 409);
  store.put('availabilityChecks', { ...report, status: 'completed' });
  assert.equal((await close({ ...body, reviewId: 'previous-review' })).status, 409);
  await request('/api/jobs/' + edited.id, 'PATCH', { url: 'https://www.linkedin.com/jobs/view/405/' });
  assert.deepEqual((await close()).body, { closed: 2 });
  assert.deepEqual((await close()).body, { closed: 0 });
  assert.deepEqual([saved, applied, edited, unreadable, reopened].map(job => store.get('jobs', job.id).stage), ['Closed', 'Closed', 'Saved', 'Saved', 'Saved']);
  assert.equal(store.get('jobs', applied.id).notes, 'Interview notes');
  assert.equal(ingest(saved).job.stage, 'Closed');
});
test('selected offers close together, retain their records and contacts, and stay closed on rediscovery', async t => {
  const { request, ingest, store } = await setup(t);
  const add = (id, stage = 'Saved') => ingest({ title: 'Junior Data Engineer', company: 'Fixture', notes: 'Keep my notes', stage, url: `https://www.linkedin.com/jobs/view/${id}/` }).job;
  const first = add(811), second = add(812, 'Applied'), other = add(813);
  store.put('contacts', { id: 'recruiter', company: 'Fixture', name: 'Synthetic recruiter', email: 'jobs@example.org' });
  store.put('companies', { id: 'fixture', name: 'Fixture', notes: 'Keep company evidence' });
  store.put('tailorings', { id: 'draft', jobId: first.id, status: 'completed' });
  const kept = ['contacts', 'companies', 'tailorings', 'dismissedJobs'].map(kind => store.list(kind));
  const token = { 'X-JobOS-Token': store.get('settings', 'main').token };
  const body = { jobs: [first, second].map(j => ({ id: j.id, expectedUrl: j.url, expectedStage: j.stage })) };
  assert.equal((await request('/api/jobs/close-selected', 'POST', body)).status, 401);
  assert.deepEqual(store.get('jobs', first.id), first);
  const result = await request('/api/jobs/close-selected', 'POST', body, token);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { closed: 2, jobIds: [first.id, second.id] });
  for (const before of [first, second]) {
    const { stage, updatedAt, ...after } = store.get('jobs', before.id);
    const { stage: oldStage, updatedAt: oldTime, ...original } = before;
    assert.equal(stage, 'Closed'); assert.deepEqual(after, original);
    assert.equal(ingest({ ...before, url: before.url + '?trackingId=new', descriptionVerified: true }).job.stage, 'Closed');
  }
  assert.deepEqual(store.get('jobs', other.id), other);
  assert.deepEqual(['contacts', 'companies', 'tailorings', 'dismissedJobs'].map(kind => store.list(kind)), kept);
  assert.equal(add(814).stage, 'Saved'); // Same title/company, distinct posting.
});

test('selected closing rejects stale or invalid selections atomically', async t => {
  const { request, ingest, store } = await setup(t);
  const first = ingest({ title: 'Engineer', company: 'Fixture', url: 'https://example.org/first' }).job;
  const second = ingest({ title: 'Engineer', company: 'Fixture', url: 'https://example.org/second' }).job;
  const token = { 'X-JobOS-Token': store.get('settings', 'main').token };
  const items = [first, second].map(j => ({ id: j.id, expectedUrl: j.url, expectedStage: j.stage }));
  const close = body => request('/api/jobs/close-selected', 'POST', body, token);
  for (const change of [{ url: 'https://example.org/changed' }, { stage: 'Applied' }, { stage: 'Closed' }, { expiredAt: new Date().toISOString() }, null]) {
    if (change) store.put('jobs', { ...second, ...change }); else store.remove('jobs', second.id);
    const result = await close({ jobs: items });
    assert.equal(result.status, 409); assert.match(result.body.error, /No offers were closed/);
    assert.deepEqual(store.get('jobs', first.id), first);
  }
  store.put('jobs', second);
  for (const body of [{}, { jobs: [] }, { jobs: [items[0], items[0]] }, { jobs: [{ id: first.id }] }, { jobs: [null] }]) {
    assert.equal((await close(body)).status, 400);
    assert.deepEqual(store.get('jobs', first.id), first);
  }
  assert.equal((await close({ jobs: items })).status, 200); // Failed transactions leave the connection usable.
});

test('job lifecycle: create, duplicate, stage updates, notes, delete', async t => {
  const { request } = await setup(t);
  const input = { title: 'Developer', company: 'Acme', url: 'https://www.linkedin.com/jobs/view/55/?trackingId=a' };
  const first = await request('/api/jobs', 'POST', input); assert.equal(first.status, 201);
  const duplicate = await request('/api/jobs', 'POST', { ...input, url: 'https://www.linkedin.com/jobs/search/?currentJobId=55' }); assert.equal(duplicate.body.created, false);
  const id = first.body.job.id;
  for (const stage of ['Applied', 'Screening', 'Interview', 'Offer', 'Closed']) assert.equal((await request(`/api/jobs/${id}`, 'PATCH', { stage, notes: 'Called recruiter' })).body.stage, stage);
  assert.equal((await request('/api/state')).body.jobs.length, 1);
  await request(`/api/jobs/${id}`, 'DELETE'); assert.equal((await request('/api/state')).body.jobs.length, 0);
});

test('deleted postings stay blocked across URL variants, capture, email, historical results and URL edits', async t => {
  const { request, store } = await setup(t);
  const input = { title: 'Junior Engineer', company: 'Acme', url: 'https://www.linkedin.com/jobs/view/70001/?trackingId=one', description: 'Develop software services using Python and SQL.' };
  const saved = (await request('/api/jobs', 'POST', input)).body.job;
  const headers = { 'X-JobOS-Token': (await request('/api/state')).body.settings.token };
  const history = store.put('searches', { status: 'completed', jobs: [input], createdAt: new Date().toISOString(), summary: 'Synthetic historical result' });
  await request(`/api/jobs/${saved.id}`, 'DELETE');
  for (const url of ['https://www.linkedin.com/jobs/search/?currentJobId=70001', 'https://ma.linkedin.com/jobs/view/junior-engineer-70001/', saved.url]) {
    const result = await request('/api/jobs', 'POST', { ...input, url });
    assert.equal(result.status, 200); assert.equal(result.body.created, false); assert.equal(result.body.skipped, true); assert.equal(result.body.job, null);
  }
  const capture = await request('/api/capture', 'POST', { ...input, source: 'LinkedIn extension' }, headers);
  assert.equal(capture.body.skipped, true); assert.match(capture.body.reason, /previously deleted/);
  const historicalSave = await request(`/api/codex/search/${history.id}/save`, 'POST', { index: 0 }, headers);
  assert.equal(historicalSave.body.skipped, true);
  assert.equal((await request('/api/import-email', 'POST', { raw: saved.url })).body.imported, 0);
  let state = (await request('/api/state')).body;
  assert.equal(state.jobs.length, 0); assert.equal(state.alerts.length, 0); assert.deepEqual(state.dismissedJobUrls, [saved.url]);
  const other = (await request('/api/jobs', 'POST', { ...input, url: 'https://www.linkedin.com/jobs/view/70002/' })).body.job;
  assert.ok(other.id, 'a distinct posting with the same employer/title is retained');
  assert.equal((await request(`/api/jobs/${other.id}`, 'PATCH', { url: saved.url })).status, 409);
  state = (await request('/api/state')).body; assert.equal(state.jobs[0].url, other.url);
  const exported = (await request('/api/export')).body;
  assert.equal(exported.dismissedJobs[0].url, saved.url);
  assert.deepEqual(Object.keys(exported.dismissedJobs[0]).sort(), ['deletedAt', 'id', 'url']);
});

test('deleted-posting memory survives an application restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'jobos-deleted-test-')), dbPath = join(dir, 'test.sqlite');
  const input = { title: 'Engineer', company: 'Acme', url: 'https://careers.example.com/jobs/42?utm_source=linkedin' };
  try {
    await t.test('delete the posting', async child => {
      const { request } = await setup(child, { dbPath });
      const saved = (await request('/api/jobs', 'POST', input)).body.job;
      await request(`/api/jobs/${saved.id}`, 'DELETE');
    });
    await t.test('reopened app rejects the same posting', async child => {
      const { request } = await setup(child, { dbPath });
      const duplicate = await request('/api/jobs', 'POST', { ...input, url: 'https://careers.example.com/jobs/42?utm_campaign=alert' });
      assert.equal(duplicate.body.skipped, true); assert.equal((await request('/api/state')).body.jobs.length, 0);
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('rediscovered closed offers keep their record, notes and stage and are never counted as new', async t => {
  const requested = [];
  const role = { title: 'Junior Software Engineer', company: 'Acme', url: 'https://www.linkedin.com/jobs/view/70003/', description: 'Build software services using Python and SQL.', source: 'Codex LinkedIn search', postedAt: '1 day ago' };
  const { request } = await setup(t, { statusChecker: async () => ({ ready: true }), searcher: async preferences => { requested.push(preferences); return { summary: 'Same posting', jobs: [{ ...role, url: 'https://ma.linkedin.com/jobs/view/engineer-70003/?trackingId=two' }] }; }, researcher: async () => { throw new Error('Closed offers must not trigger employer research'); }, ranker: async () => { throw new Error('Closed offers must not be ranked'); } });
  await request('/api/settings', 'PUT', { searchDomains: 'Software engineering', resume: 'Synthetic software engineer with Python and SQL development skills.' });
  const saved = (await request('/api/jobs', 'POST', role)).body.job;
  await request(`/api/jobs/${saved.id}`, 'PATCH', { stage: 'Closed', notes: 'Not interested; keep closed.' });
  const headers = { 'X-JobOS-Token': (await request('/api/state')).body.settings.token };
  const duplicate = await request('/api/capture', 'POST', { ...role, source: 'LinkedIn extension', stage: 'Saved', description: role.description + ' Docker.' }, headers);
  assert.equal(duplicate.body.created, false); assert.equal(duplicate.body.job.id, saved.id); assert.equal(duplicate.body.job.stage, 'Closed');
  await request('/api/codex/scan', 'POST', {}, headers);
  const state = (await request('/api/state')).body;
  assert.equal(state.scans[0].status, 'completed'); assert.equal(state.scans[0].newJobIds.length, 0); assert.deepEqual(state.scans[0].warnings, []);
  assert.ok(requested.length === 2 && requested.every(p => p.excludedUrls.includes(role.url) && !p.knownUrls.includes(role.url)));
  assert.deepEqual(state.scans[0].sourceResults.map(r => r.jobCount), [0, 0]);
  assert.deepEqual(state.scans[0].savedJobIds, []); assert.deepEqual(state.scans[0].technologies, []);
  assert.equal(state.alerts.length, 0); assert.equal(state.opportunities.counts.today, 0);
  assert.equal((await request('/api/opportunities')).body.items.length, 0);
  assert.equal(duplicate.body.skipped, true); assert.equal(duplicate.body.job.description, saved.description);
  assert.equal(state.jobs.length, 1); assert.equal(state.jobs[0].id, saved.id); assert.equal(state.jobs[0].stage, 'Closed'); assert.equal(state.jobs[0].notes, 'Not interested; keep closed.');
});

test('one-click stage patch preserves notes and a pending search cannot reopen or duplicate the closed offer', async t => {
  let finish;
  const role = { title: 'Junior Software Engineer', company: 'Acme', url: 'https://www.linkedin.com/jobs/view/80004/', description: 'Develop production software using Python and SQL.', postedAt: '1 day ago', notes: 'Outside my field; keep my history.' };
  const { request } = await setup(t, { statusChecker: async () => ({ ready: true }),
    searcher: preferences => preferences.jobSite === 'indeed' ? Promise.resolve({ summary: 'Same posting', jobs: [role] }) : new Promise(resolve => { finish = resolve; }),
    researcher: async () => { assert.fail('Do not research closed offers'); }, ranker: async () => { assert.fail('Do not rank closed offers'); }
  });
  await request('/api/settings', 'PUT', { searchDomains: 'Software engineering', resume: 'Synthetic software engineer with Python and SQL development skills.' });
  const saved = (await request('/api/jobs', 'POST', role)).body.job;
  const headers = { 'X-JobOS-Token': (await request('/api/state')).body.settings.token };
  await request('/api/codex/scan', 'POST', {}, headers);
  const closed = await request(`/api/jobs/${saved.id}`, 'PATCH', { stage: 'Closed' });
  assert.equal(closed.status, 200); assert.equal(closed.body.notes, role.notes);
  finish({ summary: 'Late result', jobs: [{ ...role, stage: 'Saved', notes: '' }] });
  const state = (await request('/api/state')).body;
  assert.equal(state.scans[0].status, 'completed'); assert.deepEqual(state.scans[0].newJobIds, []); assert.deepEqual(state.scans[0].warnings, []);
  assert.equal(state.jobs.length, 1); assert.equal(state.jobs[0].id, saved.id);
  assert.equal(state.jobs[0].stage, 'Closed'); assert.equal(state.jobs[0].notes, role.notes);
  assert.deepEqual(state.scans[0].savedJobIds, []); assert.deepEqual(state.scans[0].technologies, []);
  assert.deepEqual(state.scans[0].sourceResults.map(r => r.jobCount), [0, 0]);
  const reopened = await request(`/api/jobs/${saved.id}`, 'PATCH', { stage: 'Saved' });
  assert.equal(reopened.body.stage, 'Saved'); assert.equal(reopened.body.notes, role.notes);
  assert.equal((await request('/api/opportunities')).body.items[0].jobId, saved.id);
});

test('after restart a closed Indeed posting stays excluded from search, but a separate same-title posting can be saved', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'jobos-closed-search-')), dbPath = join(dir, 'test.sqlite');
  const closed = { title: 'Junior Engineer', company: 'Acme', url: 'https://ma.indeed.com/viewjob?jk=1234567890abcdef' };
  const other = { ...closed, url: 'https://ma.indeed.com/viewjob?jk=1234567890abcdee' };
  try {
    await t.test('close offer', async child => {
      const { request } = await setup(child, { dbPath });
      const saved = (await request('/api/jobs', 'POST', closed)).body.job;
      await request('/api/jobs/' + saved.id, 'PATCH', { stage: 'Closed', notes: 'Not interested' });
    });
    await t.test('start a fresh server and search', async child => {
      const { request } = await setup(child, { dbPath, statusChecker: async () => ({ ready: true }),
        searcher: async p => {
          assert.ok(p.excludedUrls.includes('https://www.indeed.com/viewjob?jk=1234567890abcdef'));
          return { summary: 'Two records', jobs: [{ ...closed, url: 'https://ma.indeed.com/jobs?vjk=1234567890abcdef' }, other] };
        } });
      const headers = { 'X-JobOS-Token': (await request('/api/state')).body.settings.token };
      const run = (await request('/api/codex/search', 'POST', { domains: 'Engineering', jobSite: 'indeed' }, headers)).body;
      const search = (await request('/api/codex/search/' + run.id, 'GET', undefined, headers)).body;
      assert.deepEqual(search.jobs, [other]);
      assert.equal((await request('/api/codex/search/' + run.id + '/save', 'POST', { index: 0 }, headers)).status, 201);
      const { jobs } = (await request('/api/state')).body;
      assert.equal(jobs.length, 2); assert.equal(jobs.find(j => j.stage === 'Closed').notes, 'Not interested');
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('deleting an offer during a pending scan prevents late results from recreating or ranking it', async t => {
  let finish;
  const role = { title: 'Junior Software Engineer', company: 'Acme', url: 'https://www.linkedin.com/jobs/view/70004/', description: 'Develop software products using Python and SQL.', postedAt: '1 day ago' };
  const { request } = await setup(t, { statusChecker: async () => ({ ready: true }), searcher: preferences => preferences.jobSite === 'indeed' ? Promise.resolve({ summary: 'Late second-source result', jobs: [role] }) : new Promise(resolve => { finish = resolve; }), researcher: async () => { throw new Error('Deleted employer must not be researched'); }, ranker: async () => { throw new Error('Deleted job must not be ranked'); } });
  await request('/api/settings', 'PUT', { searchDomains: 'Software engineering', resume: 'Synthetic software engineer with Python and SQL development skills.' });
  const saved = (await request('/api/jobs', 'POST', role)).body.job;
  const headers = { 'X-JobOS-Token': (await request('/api/state')).body.settings.token };
  assert.equal((await request('/api/codex/scan', 'POST', {}, headers)).status, 202);
  await request(`/api/jobs/${saved.id}`, 'DELETE');
  finish({ summary: 'Late public result', jobs: [role] });
  const state = (await request('/api/state')).body;
  assert.equal(state.scans[0].status, 'completed'); assert.equal(state.scans[0].newJobIds.length, 0); assert.equal(state.rankings.length, 0); assert.deepEqual(state.scans[0].warnings, []);
  assert.equal(state.jobs.length, 0); assert.equal(state.rankings.length, 0); assert.equal(state.opportunities.items.length, 0);
});

test('direct discovery excludes deleted postings even when the provider returns alternate URLs', async t => {
  const role = { title: 'Junior Engineer', company: 'Acme', url: 'https://www.linkedin.com/jobs/view/70005/', description: 'Develop software using Python and SQL.' };
  const { request } = await setup(t, { statusChecker: async () => ({ ready: true }), searcher: async preferences => { assert.deepEqual(preferences.excludedUrls, [role.url]); return { summary: 'Synthetic public results', jobs: [{ ...role, url: 'https://ma.linkedin.com/jobs/view/engineer-70005/' }, { ...role, url: 'https://www.linkedin.com/jobs/view/70006/' }] }; } });
  const saved = (await request('/api/jobs', 'POST', role)).body.job;
  await request(`/api/jobs/${saved.id}`, 'DELETE');
  const headers = { 'X-JobOS-Token': (await request('/api/state')).body.settings.token };
  const start = await request('/api/codex/search', 'POST', { domains: 'Software engineering' }, headers);
  const result = (await request(`/api/codex/search/${start.body.id}`, 'GET', undefined, headers)).body;
  assert.equal(result.status, 'completed'); assert.equal(result.jobs.length, 1); assert.equal(result.jobs[0].url, 'https://www.linkedin.com/jobs/view/70006/');
});

test('AI configuration is token protected, keeps keys out of state/exports and routes ranking to the chosen provider', async t => {
  const calls = [];
  const resume = 'PRIVATE synthetic engineer with Python and SQL skills. '.repeat(800) + 'END_OF_COMPLETE_CV';
  const { request } = await setup(t, { credentialEnv: {}, aiOptions: { fetcher: async (url, options) => {
    calls.push({ url, options });
    const prompt = JSON.parse(options.body).messages[0].content;
    const data = JSON.parse(prompt.split('INPUT DATA:\n')[1]);
    assert.equal(data.resume, resume, 'Uploaded CV input must not be silently truncated during ranking');
    return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ summary: 'Synthetic custom-model comparison', rankings: data.jobs.map(job => ({ jobId: job.id, score: 80, fit: 'Supported skills.', strengths: [], gaps: [], nextStep: 'Review.', contacts: [] })) }) } }] }));
  } } });
  const initial = (await request('/api/state')).body, headers = { 'X-JobOS-Token': initial.settings.token };
  assert.equal(initial.ai.provider, 'ollama');
  const body = { provider: 'compatible', model: 'synthetic-model', baseUrl: 'http://127.0.0.1:1234/v1', keys: { compatible: 'PRIVATE_TEST_KEY' } };
  assert.equal((await request('/api/ai/config', 'PUT', body)).status, 401);
  const result = await request('/api/ai/config', 'PUT', body, headers); assert.equal(result.status, 200); assert.equal(result.body.keys.compatible.configured, true);
  assert.equal(JSON.stringify(result.body).includes('PRIVATE_TEST_KEY'), false);
  assert.equal(JSON.stringify((await request('/api/state')).body).includes('PRIVATE_TEST_KEY'), false);
  assert.equal(JSON.stringify((await request('/api/export')).body).includes('PRIVATE_TEST_KEY'), false);
  assert.equal((await request('/api/ai/config', 'PUT', { provider: 'constructor', model: 'test', baseUrl: 'https://example.com' }, headers)).status, 400);
  assert.equal((await request('/api/resume', 'POST', { filename: 'oversized.txt', contentBase64: Buffer.from(resume.repeat(2)).toString('base64') })).status, 400);
  assert.equal((await request('/api/resume', 'POST', { filename: 'synthetic.txt', contentBase64: Buffer.from(resume).toString('base64') })).status, 200);
  const job = (await request('/api/jobs', 'POST', { title: 'Engineer', company: 'Acme', description: 'Build production software using Python and SQL.' })).body.job;
  const start = await request('/api/codex/rank', 'POST', { jobIds: [job.id] }, headers);
  assert.equal(start.status, 202);
  let run;
  for (let attempt = 0; attempt < 40; attempt++) { run = (await request('/api/codex/rank/' + start.body.id, 'GET', undefined, headers)).body; if (run.status !== 'running') break; await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.equal(run.status, 'completed'); assert.equal(run.provider, 'compatible'); assert.equal(run.model, 'synthetic-model'); assert.equal(run.rankings.length, 1);
  assert.equal(calls.length, 1); assert.equal(calls[0].url, 'http://127.0.0.1:1234/v1/chat/completions'); assert.equal(calls[0].options.headers.Authorization, 'Bearer PRIVATE_TEST_KEY');
  const cleared = await request('/api/ai/config', 'PUT', { clearKeys: ['compatible'] }, headers); assert.equal(cleared.body.keys.compatible.configured, false);
});

test('provider changes, connection probes and downloads share the active workflow guard', async t => {
  let finish;
  const { request } = await setup(t, { credentialEnv: {}, statusChecker: async () => ({ ready: true }), ranker: () => new Promise(resolve => { finish = resolve; }), localSetup: async () => {} });
  const headers = { 'X-JobOS-Token': (await request('/api/state')).body.settings.token };
  await request('/api/settings', 'PUT', { resume: 'Synthetic Python engineer with software development experience.' });
  const job = (await request('/api/jobs', 'POST', { title: 'Engineer', company: 'Acme', description: 'Build production software using Python and SQL.' })).body.job;
  await request('/api/codex/rank', 'POST', { jobIds: [job.id] }, headers);
  assert.equal((await request('/api/ai/config', 'PUT', { provider: 'ollama' }, headers)).status, 409);
  assert.equal((await request('/api/ai/test', 'POST', {}, headers)).status, 409);
  assert.equal((await request('/api/ai/search-test', 'POST', {}, headers)).status, 409);
  assert.equal((await request('/api/ai/local/setup', 'POST', {}, headers)).status, 409);
  finish({ summary: 'Done', rankings: [] }); await new Promise(resolve => setImmediate(resolve));
  assert.equal((await request('/api/ai/config', 'PUT', { provider: 'ollama' }, headers)).status, 200);
});

test('an outdated settings page cannot overwrite newer model settings or credentials', async t => {
  const { request, base } = await setup(t, { credentialEnv: {}, statusChecker: async () => ({ ready: true }) });
  const state = (await request('/api/state')).body, headers = { 'X-JobOS-Token': state.settings.token, Origin: base };
  const originalRevision = state.ai.revision;
  const updated = await request('/api/ai/config', 'PUT', { expectedRevision: originalRevision, provider: 'gemini', model: 'gemini-3.6-flash', searchProvider: 'gemini', keys: { gemini: 'CURRENT_PRIVATE_KEY' } }, headers);
  assert.equal(updated.status, 200); assert.notEqual(updated.body.revision, originalRevision);
  const stale = await request('/api/ai/config', 'PUT', { expectedRevision: originalRevision, provider: 'gemini', model: 'gemini-2.5-flash', keys: { gemini: 'STALE_PRIVATE_KEY' } }, headers);
  assert.equal(stale.status, 409); assert.match(stale.body.error, /Reload saved settings/);
  assert.equal((await request('/api/ai/config', 'PUT', { provider: 'gemini', model: 'gemini-2.5-flash' }, headers)).status, 409);
  assert.equal((await request('/api/ai/test', 'POST', { expectedRevision: originalRevision }, headers)).status, 409);
  assert.equal((await request('/api/ai/search-test', 'POST', { expectedRevision: originalRevision }, headers)).status, 409);
  const current = (await request('/api/ai/config', 'GET', undefined, headers)).body;
  assert.equal(current.profiles.gemini.model, 'gemini-3.6-flash'); assert.equal(current.revision, updated.body.revision);
  assert.equal(JSON.stringify(current).includes('PRIVATE_KEY'), false);
});

test('live search testing is authenticated, separate from generation and exposes quota failure without CV data', async t => {
  let calls = 0, exhausted = false;
  const { request } = await setup(t, { credentialEnv: {}, aiOptions: { fetcher: async (url, options) => {
    calls++;
    assert.match(url, /models\/gemini-3\.6-flash:generateContent$/);
    const body = JSON.parse(options.body), prompt = body.contents[0].parts[0].text;
    assert.match(prompt, /nodejs\.org/); assert.equal(prompt.includes('PRIVATE_CV'), false);
    assert.deepEqual(body.tools, [{ google_search: {} }]);
    if (exhausted) return new Response(JSON.stringify({ error: 'PRIVATE_PROVIDER_RESPONSE' }), { status: 429 });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ results: [{ title: 'Node.js', url: 'https://nodejs.org/en/docs/', content: 'Official documentation.' }] }) }] }, groundingMetadata: { groundingChunks: [{ web: { uri: 'https://nodejs.org/en/docs/' } }] } }] }));
  } } });
  const initial = (await request('/api/state')).body, headers = { 'X-JobOS-Token': initial.settings.token };
  await request('/api/settings', 'PUT', { resume: 'PRIVATE_CV software engineer with Python and SQL experience.' });
  const saved = (await request('/api/ai/config', 'PUT', { provider: 'compatible', model: 'synthetic-local-model', searchProvider: 'gemini', keys: { gemini: 'SYNTHETIC_KEY' } }, headers)).body;
  assert.equal((await request('/api/ai/search-test', 'POST', {})).status, 401);
  const result = await request('/api/ai/search-test', 'POST', { expectedRevision: saved.revision }, headers);
  assert.equal(result.status, 200); assert.equal(result.body.ready, true); assert.equal(result.body.searchModel, 'gemini-3.6-flash'); assert.equal(calls, 1);
  exhausted = true;
  const failure = await request('/api/ai/search-test', 'POST', { expectedRevision: saved.revision }, headers);
  assert.equal(failure.status, 200); assert.equal(failure.body.ready, false); assert.match(failure.body.message, /HTTP 429/);
  assert.equal(failure.body.message.includes('PRIVATE_PROVIDER_RESPONSE'), false); assert.equal(calls, 2);
  const state = (await request('/api/state')).body;
  assert.equal(state.ai.provider, 'compatible'); assert.equal(state.jobs.length, 0); assert.equal(state.scans.length, 0); assert.equal(state.searches.length, 0); assert.equal(state.rankings.length, 0);
});

test('local setup records progress/completion and never initiates a job search or changes the provider', async t => {
  let finish, searches = 0;
  const { request } = await setup(t, { credentialEnv: {}, searcher: async () => { searches++; }, localSetup: (model, progress) => { assert.equal(model, 'qwen3:4b'); progress('Downloading local model · 50%'); return new Promise(resolve => { finish = resolve; }); } });
  const headers = { 'X-JobOS-Token': (await request('/api/state')).body.settings.token };
  assert.equal((await request('/api/ai/local/setup', 'POST', {})).status, 401);
  const started = await request('/api/ai/local/setup', 'POST', {}, headers); assert.equal(started.status, 202);
  let state = (await request('/api/state')).body; assert.equal(state.modelDownloads[0].status, 'running'); assert.match(state.modelDownloads[0].phase, /50%/);
  assert.equal((await request('/api/codex/search', 'POST', { domains: 'Software engineering' }, headers)).status, 409);
  finish(); await new Promise(resolve => setImmediate(resolve));
  state = (await request('/api/state')).body; assert.equal(state.modelDownloads[0].status, 'completed'); assert.equal(state.ai.provider, 'ollama'); assert.equal(searches, 0);
});
test('explicit model download and installed selection preserve active settings until the user chooses Use', async t => {
  let finish, downloaded = false;
  const { request, base } = await setup(t, { credentialEnv: {}, localModels: async () => [{ name: 'qwen3:4b', size: 2500000000 }, ...(downloaded ? [{ name: 'qwen3:8b', size: 5200000000 }] : [])], localSetup: async (model, progress) => { assert.equal(model, 'qwen3:8b'); progress('Downloading local model · 50%'); await new Promise(resolve => { finish = resolve; }); downloaded = true; } });
  const headers = { 'X-JobOS-Token': (await request('/api/state')).body.settings.token };
  const config = (await request('/api/ai/config', 'PUT', { provider: 'gemini', searchProvider: 'searxng', keys: { gemini: 'PRIVATE_EXISTING_KEY' } }, headers)).body;
  assert.equal((await request('/api/ai/local/models')).status, 401);
  assert.equal((await request('/api/ai/local/models', 'GET', undefined, headers)).body.models.length, 1);
  assert.equal((await request('/api/ai/local/setup', 'POST', { model: 'some:cloud' }, headers)).status, 400);
  assert.equal((await request('/api/ai/local/setup', 'POST', { model: 'qwen3:8b', expectedRevision: 'stale' }, headers)).status, 409);
  const started = await request('/api/ai/local/setup', 'POST', { model: 'qwen3:8b', expectedRevision: config.revision }, headers); assert.equal(started.status, 202);
  assert.equal((await request('/api/ai/local/select', 'POST', { model: 'qwen3:4b' }, headers)).status, 409);
  assert.equal((await request(`/api/ai/local/download/${started.body.id}`)).status, 401);
  let run = (await request(`/api/ai/local/download/${started.body.id}`, 'GET', undefined, headers)).body;
  assert.equal(run.model, 'qwen3:8b'); assert.match(run.phase, /50%/);
  finish();
  for (let i = 0; i < 30; i++) { run = (await request(`/api/ai/local/download/${started.body.id}`, 'GET', undefined, headers)).body; if (run.status !== 'running') break; }
  assert.equal(run.status, 'completed');
  const unchanged = (await request('/api/ai/config', 'GET', undefined, headers)).body;
  assert.equal(unchanged.provider, 'gemini'); assert.equal(unchanged.searchProvider, 'searxng'); assert.equal(unchanged.profiles.ollama.model, 'qwen3:4b');
  assert.equal((await request('/api/ai/local/select', 'POST', { model: 'not-downloaded' }, headers)).status, 400);
  const selected = await request('/api/ai/local/select', 'POST', { model: 'qwen3:8b', expectedRevision: unchanged.revision }, headers);
  assert.equal(selected.status, 200); assert.equal(selected.body.provider, 'ollama'); assert.equal(selected.body.profiles.ollama.model, 'qwen3:8b'); assert.equal(selected.body.searchProvider, 'searxng'); assert.equal(selected.body.keys.gemini.configured, true);
  for (const path of ['/help-view.js', '/user-guide.md', '/freellmapi-guide.md']) { const response = await fetch(base + path); assert.equal(response.status, 200); assert.doesNotMatch(await response.text(), /PRIVATE_EXISTING_KEY/); }
});
test('LinkedIn saves a batch during pagination and a manual retry respects the server wait without losing it', async t => {
  let listings = 0, completePage;
  const nextPage = new Promise(resolve => { completePage = resolve; });
  const { request, store } = await setup(t, { credentialEnv: {}, statusChecker: async () => ({ready:true}), researcher: async () => [],
    aiOptions: {
      searchPause: async () => {},
      fetcher: async () => ++listings === 1
        ? new Response('<div class="base-search-card"><h3 class="base-search-card__title">Junior Data Engineer</h3><h4 class="base-search-card__subtitle">Fixture</h4><a href="https://www.linkedin.com/jobs/view/1234567890/"></a></div>', {headers:{'Content-Type':'text/html'}})
        : nextPage,
      fetchText: async url => ({url,text:'<html><body><h1>Junior Data Engineer</h1><a class="topcard__org-name-link">Fixture</a><span class="posted-time-ago__text">1 day ago</span><div class="description__text">Build data pipelines with Python and SQL in Morocco.</div></body></html>'})
    }
  });
  const headers = { 'X-JobOS-Token': store.get('settings','main').token };
  const payload = {jobSite:'linkedin',includeEmployerSites:false};
  const start = await request('/api/codex/scan','POST',payload,headers);
  assert.equal(start.status,202);
  try {
    const running = await waitState(request,s=>s.jobs.length === 1 && listings === 2);
    assert.equal(running.scans[0].status,'running');
    assert.deepEqual(running.scans[0].newJobIds,[running.jobs[0].id]);
  } finally { completePage(new Response('PRIVATE',{status:429,headers:{'Retry-After':'90'}})); }
  const partial = await waitState(request,s=>s.scans[0].status==='completed');
  assert.equal(partial.scans[0].sourceResults[0].status,'partial');
  assert.match(partial.scans[0].warnings[0],/HTTP 429.*Retry after/);
  const retried = await request('/api/codex/scan','POST',{...payload,retryOf:start.body.id},headers);
  assert.equal(retried.status,202);
  const blocked = await waitState(request,s=>s.scans[0].status==='failed');
  assert.deepEqual(blocked.scans[0].newJobIds,[partial.jobs[0].id]);
  assert.equal(blocked.jobs.length,1);
  assert.equal(listings,2);
});
test('both-source failures retain source provenance once and remain historical after search settings change', async t => {
  const message = 'Ollama web search: usage/rate limit reached (HTTP 429).';
  const { request } = await setup(t, { credentialEnv: {}, statusChecker: async () => ({ ready: true }), searcher: async () => { throw new Error(message); } });
  const headers = { 'X-JobOS-Token': (await request('/api/state')).body.settings.token };
  await request('/api/settings', 'PUT', { resume: 'Synthetic software engineer with Python and SQL development skills.' });
  await request('/api/ai/config', 'PUT', { searchProvider: 'ollama' }, headers);
  await request('/api/codex/scan', 'POST', {}, headers);
  const failed = (await request('/api/state')).body.scans[0];
  assert.equal(failed.status, 'failed'); assert.equal(failed.searchProvider, 'ollama'); assert.ok(failed.completedAt); assert.equal(failed.error.match(/HTTP 429/g).length, 1); assert.equal(failed.sourceResults.length, 2);
  await request('/api/ai/config', 'PUT', { searchProvider: 'searxng' }, headers);
  const now = (await request('/api/state')).body; assert.equal(now.ai.searchProvider, 'searxng'); assert.deepEqual(now.scans[0], failed);
});
test('local search installation is token protected, guarded and does not change providers or run searches', async t => {
  let finish, searches = 0;
  const { request } = await setup(t, { searcher: async () => { searches++; }, searchSetup: async progress => { progress('Synthetic container startup'); await new Promise(resolve => { finish = resolve; }); } });
  assert.equal((await request('/api/ai/search/local/setup', 'POST', {})).status, 401);
  const initial = (await request('/api/state')).body, headers = { 'X-JobOS-Token': initial.settings.token };
  const started = await request('/api/ai/search/local/setup', 'POST', {}, headers); assert.equal(started.status, 202);
  assert.equal((await request('/api/ai/config', 'PUT', { provider: 'openrouter' }, headers)).status, 409);
  assert.equal((await request('/api/ai/local/setup', 'POST', {}, headers)).status, 409);
  let state = (await request('/api/state')).body; assert.equal(state.modelDownloads[0].tool, 'searxng'); assert.equal(state.modelDownloads[0].phase, 'Synthetic container startup');
  finish();
  for (let i = 0; i < 30; i++) { state = (await request('/api/state')).body; if (state.modelDownloads[0].status !== 'running') break; }
  assert.equal(state.modelDownloads[0].status, 'completed'); assert.equal(state.ai.provider, initial.ai.provider); assert.equal(state.ai.searchProvider, initial.ai.searchProvider); assert.equal(searches, 0);
});

test('free-provider keys entered in app persist privately and remain separate across switches and exports', async t => {
  const { request } = await setup(t, { credentialEnv: {} });
  const initial = (await request('/api/state')).body, headers = { 'X-JobOS-Token': initial.settings.token };
  const openrouter = await request('/api/ai/config', 'PUT', { provider: 'openrouter', searchProvider: 'tavily', keys: { openrouter: 'PRIVATE_ROUTER_KEY', groq: 'PRIVATE_GROQ_KEY', tavily: 'PRIVATE_SEARCH_KEY' } }, headers);
  assert.equal(openrouter.status, 200); assert.equal(openrouter.body.keys.openrouter.configured, true); assert.equal(openrouter.body.keys.tavily.source, 'saved');
  assert.equal((await request('/api/ai/config', 'PUT', { provider: 'openrouter', model: 'vendor/paid' }, headers)).status, 400);
  const local = await request('/api/ai/config', 'PUT', { provider: 'ollama', searchProvider: 'searxng', searchBaseUrl: 'http://127.0.0.1:8888' }, headers);
  assert.equal(local.status, 200); assert.equal(local.body.profiles.openrouter.model, 'openrouter/free'); assert.equal(local.body.keys.groq.configured, true);
  for (const path of ['/api/state', '/api/export', '/api/ai/config']) assert.doesNotMatch(JSON.stringify((await request(path, 'GET', undefined, headers)).body), /PRIVATE_(?:ROUTER|GROQ|SEARCH)_KEY/);
  assert.equal((await request('/api/ai/config', 'PUT', { searchBaseUrl: 'https://remote.example' }, headers)).status, 400);
  const cleared = await request('/api/ai/config', 'PUT', { clearKeys: ['groq'] }, headers); assert.equal(cleared.body.keys.groq.configured, false); assert.equal(cleared.body.keys.openrouter.configured, true);
});

test('daily opportunities API preserves source metadata and validates saved match preferences', async t => {
  const { request } = await setup(t);
  const saved = await request('/api/jobs', 'POST', { title: 'Engineer', company: 'Acme', description: 'Develop software platforms using Python, SQL and Docker.', url: 'https://www.linkedin.com/jobs/view/111/', source: 'Codex LinkedIn search', verification: 'Title and company found on public posting', postedAt: '1 day ago' });
  await request('/api/settings', 'PUT', { searchDomains: 'Data engineering', searchLocation: 'Morocco', minimumFit: 85 });
  const result = await request('/api/opportunities'); assert.equal(result.status, 200); assert.equal(result.body.minimumFit, 85); assert.equal(result.body.items[0].postedAt, '1 day ago'); assert.equal(result.body.items[0].rankingStatus, 'pending');
  assert.equal((await request('/api/settings', 'PUT', { minimumFit: 101 })).status, 400); assert.equal((await request('/api/settings', 'PUT', { searchDomains: '' })).status, 400);
  await request('/api/jobs', 'POST', { ...saved.body.job, verification: 'Posting may be closed' });
  const state = (await request('/api/state')).body; assert.equal(state.opportunities.items[0].closed, true); assert.notEqual(state.jobs[0].updatedAt, saved.body.job.updatedAt); assert.ok(state.jobs[0].lastSeenAt);
});
test('an unbound duplicate app does not invalidate an active server workflow', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'jobos-duplicate-')), dbPath = join(dir, 'test.sqlite');
  const { store } = await setup(t, { dbPath }); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = store.put('scans', { status: 'running' });
  const duplicate = createApp({ dbPath });
  assert.equal(store.get('scans', run.id).status, 'running'); duplicate.store.db.close();
});
test('bad input, missing records, conflicting URLs, and unsafe links are rejected', async t => {
  const { request } = await setup(t);
  for (const body of [{ title: 'A' }, { title: 'A', company: 'B', stage: 'bad' }, { title: 'A', company: 'B', url: 'javascript:alert(1)' }]) assert.equal((await request('/api/jobs', 'POST', body)).status, 400);
  assert.equal((await request('/api/jobs/unknown', 'PATCH', { stage: 'Offer' })).status, 404);
  await request('/api/jobs', 'POST', { title: 'A', company: 'B', url: 'https://example.com/a' });
  const b = await request('/api/jobs', 'POST', { title: 'B', company: 'B', url: 'https://example.com/b' });
  assert.equal((await request(`/api/jobs/${b.body.job.id}`, 'PATCH', { url: 'https://example.com/a' })).status, 409);
});
test('matching preferences create alerts only for new matching jobs', async t => {
  const { request } = await setup(t);
  await request('/api/settings', 'PUT', { keywords: 'React', locations: 'Remote', exclude: 'Senior' });
  for (const title of ['React Developer', 'Senior React Developer', 'Java Developer']) await request('/api/jobs', 'POST', { title, company: 'Acme', location: 'Remote' });
  let state = (await request('/api/state')).body; assert.equal(state.alerts.length, 1);
  await request(`/api/alerts/${state.alerts[0].id}`, 'PATCH', { read: true }); state = (await request('/api/state')).body; assert.equal(state.alerts[0].read, true);
});
test('contacts and reminders validate, persist, complete, reopen and cascade', async t => {
  const { request } = await setup(t);
  const contact = await request('/api/contacts', 'POST', { name: 'Test Recruiter', email: 'test@example.com' }); assert.equal(contact.status, 201);
  assert.equal((await request('/api/contacts', 'POST', { name: 'Bad', email: 'invalid' })).status, 400);
  assert.equal((await request(`/api/contacts/${contact.body.id}`, 'PATCH', { name: 'Updated', company: 'Acme' })).body.name, 'Updated');
  const j = (await request('/api/jobs', 'POST', { title: 'Engineer', company: 'Acme' })).body.job;
  assert.equal((await request('/api/reminders', 'POST', { title: 'Follow', dueAt: 'not a date' })).status, 400);
  assert.equal((await request('/api/reminders', 'POST', { title: 'Follow', dueAt: '2026-10-09', jobId: 'missing' })).status, 400);
  const r = (await request('/api/reminders', 'POST', { title: 'Follow', dueAt: '2026-10-09T10:00:00Z', jobId: j.id })).body;
  assert.equal((await request(`/api/reminders/${r.id}`, 'PATCH', { done: true })).body.done, true);
  assert.equal((await request(`/api/reminders/${r.id}`, 'PATCH', { done: false })).body.done, false);
  await request(`/api/jobs/${j.id}`, 'DELETE'); const state = (await request('/api/state')).body; assert.equal(state.reminders.length, 0); assert.equal(state.alerts.length, 0);
  await request(`/api/contacts/${contact.body.id}`, 'DELETE'); assert.equal((await request('/api/state')).body.contacts.length, 0);
});
test('capture requires pairing; arbitrary origins cannot access private state', async t => {
  const { request, base } = await setup(t); const job = { title: 'Developer', company: 'Acme' };
  assert.equal((await request('/api/capture', 'POST', job)).status, 401);
  const state = (await request('/api/state')).body;
  const headers = { Origin: `chrome-extension://${'a'.repeat(32)}`, 'X-JobOS-Token': state.settings.token };
  assert.equal((await request('/api/capture', 'POST', job, headers)).status, 201);
  assert.equal((await request('/api/state', 'GET', undefined, headers)).status, 403);
  assert.equal((await request('/api/state', 'GET', undefined, { Origin: 'https://evil.example' })).status, 403);
  const invalidHost = await new Promise((resolve, reject) => { http.get(base + '/api/state', { headers: { Host: 'evil.example' } }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject); });
  assert.equal(invalidHost, 403);
  assert.equal((await request('/api/export')).body.settings.token, undefined);
  const exported = await fetch(base + '/api/export'); assert.equal(exported.headers.get('content-disposition'), 'attachment; filename=jobos-workspace.json');
});
test('email import is idempotent and produces matching alerts', async t => {
  const { request } = await setup(t);
  const body = { raw: 'Content-Type: text/html\r\n\r\n<a href="https://www.linkedin.com/jobs/view/99/">Developer</a>' };
  assert.equal((await request('/api/import-email', 'POST', body)).body.imported, 1);
  assert.equal((await request('/api/import-email', 'POST', body)).body.imported, 0);
  assert.equal((await request('/api/state')).body.alerts.length, 1);
});
test('static application and malformed requests return appropriate responses', async t => {
  const { base, request } = await setup(t);
  for (const path of ['/', '/app.js', '/style.css', '/domain.js']) { const res = await fetch(base + path); assert.equal(res.status, 200); assert.ok(res.headers.get('Content-Security-Policy')); }
  assert.equal((await fetch(base + '/.env')).status, 404);
  assert.equal((await request('/api/jobs', 'POST', { title: 'A' }, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await fetch(base + '/api/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' })).status, 400);
});
test('SQLite records and pairing identity survive reopening the store', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jobos-test-')), path = join(dir, 'test.sqlite');
  try { const first = openStore(path); const j = first.put('jobs', { title: 'Persistent job' }); const token = first.get('settings', 'main').token; first.db.close(); const second = openStore(path); assert.equal(second.get('jobs', j.id).title, 'Persistent job'); assert.equal(second.get('settings', 'main').token, token); second.db.close(); }
  finally { rmSync(dir, { recursive: true, force: true }); }
});
test('editing incomplete email details can create a match without duplicate alerts', async t => {
  const { request } = await setup(t);
  await request('/api/settings', 'PUT', { keywords: 'React', locations: 'Remote' });
  const j = (await request('/api/jobs', 'POST', { title: 'React Engineer', company: 'Not provided in alert', source: 'LinkedIn email' })).body.job;
  assert.equal((await request('/api/state')).body.alerts.length, 0);
  await request(`/api/jobs/${j.id}`, 'PATCH', { location: 'Remote', company: 'Acme' });
  await request(`/api/jobs/${j.id}`, 'PATCH', { notes: 'Follow up' });
  const alerts = (await request('/api/state')).body.alerts; assert.equal(alerts.length, 1); assert.equal(alerts[0].company, 'Acme');
});
test('Chrome capture enriches imported email jobs without resetting stage or notes', async t => {
  const { request } = await setup(t);
  const j = (await request('/api/jobs', 'POST', { title: 'Imported', company: 'Not provided in alert', url: 'https://www.linkedin.com/jobs/view/73/', source: 'LinkedIn email', stage: 'Interview', notes: 'Keep me' })).body.job;
  const token = (await request('/api/state')).body.settings.token;
  const res = await request('/api/capture', 'POST', { title: 'React Developer', company: 'Acme', url: j.url, source: 'LinkedIn extension', description: 'React', location: 'Remote' }, { 'X-JobOS-Token': token });
  assert.equal(res.body.updated, true); assert.equal(res.body.job.id, j.id); assert.equal(res.body.job.stage, 'Interview'); assert.equal(res.body.job.notes, 'Keep me'); assert.equal(res.body.job.description, 'React'); assert.equal((await request('/api/state')).body.jobs.length, 1);
});
test('CV upload saves extracted text and refuses invalid files', async t => {
  const { request } = await setup(t);
  const cv = 'Synthetic React engineer with three years of software development experience.';
  const res = await request('/api/resume', 'POST', { filename: 'cv.txt', contentBase64: Buffer.from(cv).toString('base64') });
  assert.equal(res.status, 200); assert.equal((await request('/api/state')).body.settings.resume, cv);
  assert.equal((await request('/api/resume', 'POST', { filename: 'cv.exe', contentBase64: 'QQ==' })).status, 400);
});
test('Codex endpoint authenticates and persists a background ranking', async t => {
  let finish;
  const { request } = await setup(t, { statusChecker: async () => ({ ready: true }), ranker: () => new Promise(resolve => { finish = resolve; }) });
  const token = (await request('/api/state')).body.settings.token, headers = { 'X-JobOS-Token': token };
  assert.equal((await request('/api/codex/status')).status, 401);
  assert.equal((await request('/api/codex/rank', 'POST', { jobIds: ['missing'] }, headers)).status, 400);
  await request('/api/settings', 'PUT', { resume: 'Synthetic engineer with many years of React development experience.' });
  const j = (await request('/api/jobs', 'POST', { title: 'Engineer', company: 'Acme', description: 'We require a React engineer with three years of development experience.' })).body.job;
  const first = await request('/api/codex/rank', 'POST', { jobIds: [j.id] }, headers); assert.equal(first.status, 202);
  assert.equal((await request('/api/codex/rank', 'POST', { jobIds: [j.id] }, headers)).status, 409);
  finish({ summary: 'Done', rankings: [] });
  await new Promise(resolve => setImmediate(resolve));
  const result = await request('/api/codex/rank/' + first.body.id, 'GET', undefined, headers); assert.equal(result.body.status, 'completed');
});
test('Codex rejects unavailable sign-in and records provider failures', async t => {
  const { request } = await setup(t, { statusChecker: async () => ({ ready: true }), ranker: async () => { throw new Error('Provider unavailable'); } });
  const token = (await request('/api/state')).body.settings.token, headers = { 'X-JobOS-Token': token };
  await request('/api/settings', 'PUT', { resume: 'Synthetic engineer with three years of React development experience.' });
  const j = (await request('/api/jobs', 'POST', { title: 'Engineer', company: 'Acme', description: 'React development and three years of experience with frontend applications.' })).body.job;
  assert.equal((await request('/api/codex/rank', 'POST', { jobIds: [j.id, j.id] }, headers)).status, 400);
  const start = await request('/api/codex/rank', 'POST', { jobIds: [j.id] }, headers);
  const result = await request('/api/codex/rank/' + start.body.id, 'GET', undefined, headers); assert.equal(result.body.status, 'failed'); assert.equal(result.body.error, 'Provider unavailable');
});
test('Codex searches saved domains and lets the user save distinct results', async t => {
  const { request } = await setup(t, { statusChecker: async () => ({ ready: true }), searcher: async p => ({ summary: 'Found a role', jobs: [{ title: 'Data Engineer', company: 'Acme', location: p.location, description: '', url: 'https://www.linkedin.com/jobs/view/811/', evidence: 'Acme is hiring a Data Engineer.', verification: 'Public search result — review the posting', postedAt: '2 days ago', source: 'Codex LinkedIn search' }] }) });
  const token = (await request('/api/state')).body.settings.token, headers = { 'X-JobOS-Token': token };
  assert.equal((await request('/api/codex/search', 'POST', { domains: 'Data engineering' })).status, 401);
  assert.equal((await request('/api/codex/search', 'POST', { domains: '' }, headers)).status, 400);
  const run = await request('/api/codex/search', 'POST', { domains: 'Data engineering', location: 'Rabat' }, headers); assert.equal(run.status, 202);
  const results = await request(`/api/codex/search/${run.body.id}`, 'GET', undefined, headers); assert.equal(results.body.status, 'completed'); assert.equal(results.body.jobs.length, 1);
  const state = (await request('/api/state')).body; assert.equal(state.settings.searchDomains, 'Data engineering'); assert.equal(state.jobs.length, 0);
  assert.equal((await request(`/api/codex/search/${run.body.id}/save`, 'POST', { index: -1 }, headers)).status, 400);
  const saved = await request(`/api/codex/search/${run.body.id}/save`, 'POST', { index: 0 }, headers); assert.equal(saved.status, 201);
  assert.equal((await request(`/api/codex/search/${run.body.id}/save`, 'POST', { index: 0 }, headers)).body.created, false);
  const captured = await request('/api/capture', 'POST', { title: 'Data Engineer', company: 'Acme', url: saved.body.job.url, description: 'Full description with Python and SQL skills required for this data engineering role.', source: 'LinkedIn extension' }, headers); assert.equal(captured.body.updated, true); assert.ok(captured.body.job.description);
});
test('search and ranking share the single-run guard', async t => {
  let finish;
  const { request } = await setup(t, { statusChecker: async () => ({ ready: true }), searcher: () => new Promise(resolve => { finish = resolve; }) });
  const token = (await request('/api/state')).body.settings.token, headers = { 'X-JobOS-Token': token };
  const run = await request('/api/codex/search', 'POST', { domains: 'AI engineering' }, headers); assert.equal(run.status, 202);
  assert.equal((await request('/api/codex/search', 'POST', { domains: 'AI engineering' }, headers)).status, 409);
  assert.equal((await request('/api/codex/rank', 'POST', { jobIds: ['x'] }, headers)).status, 409);
  finish({ summary: 'No public results', jobs: [] }); await new Promise(resolve => setImmediate(resolve));
});
test('discovery needs no CV, researches the new employer separately and never ranks', async t => {
  const { request } = await setup(t, { statusChecker: async () => ({ ready: true }), searcher: async () => ({ summary: 'Found', jobs: [{ title: 'Engineer', company: 'Acme', location: 'Morocco', description: 'Build production software with Python, SQL and Docker in an engineering team.', url: 'https://www.linkedin.com/jobs/view/901/', postedAt: '2 days ago', source: 'Codex LinkedIn search' }] }), researcher: async () => [{ name: 'Acme', industry: 'Software', website: 'https://example.com', sourceUrl: 'https://example.com/about', recruitmentTeam: [{ name: 'Recruiter', role: 'Recruiter', profileUrl: 'https://example.com/team', sourceUrl: 'https://example.com/team', status: 'Found on source' }], contacts: [{ email: 'careers@example.com', sourceUrl: 'https://example.com/careers', status: 'Found on source' }] }], ranker: async ({ jobs }) => ({ summary: 'Good fit', rankings: jobs.map(j => ({ jobId: j.id, score: 80, title: j.title, company: j.company, strengths: [], gaps: [], fit: 'Good', nextStep: 'Apply', contacts: [] })) }) });
  await request('/api/settings', 'PUT', { searchDomains: 'Software engineering' });
  const token = (await request('/api/state')).body.settings.token, headers = { 'X-JobOS-Token': token };
  assert.equal((await request('/api/codex/scan', 'POST', {})).status, 401);
  const start = await request('/api/codex/scan', 'POST', {}, headers); assert.equal(start.status, 202);
  let state = await waitState(request, s => s.contacts.length === 2);
  assert.equal(state.scans[0].status, 'completed'); assert.equal(state.jobs.length, 1); assert.equal(state.companies.length, 1); assert.equal(state.contacts.length, 2); assert.equal(state.rankings.length, 0);
  assert.equal((await request('/api/codex/scan/' + start.body.id, 'GET', undefined, headers)).body.newJobIds.length, 1);
  await request('/api/codex/scan', 'POST', {}, headers); state = (await request('/api/state')).body;
  assert.equal(state.jobs.length, 1); assert.equal(state.contacts.length, 2); assert.equal(state.rankings.length, 0);
  assert.equal(state.opportunities.items[0].rankingStatus, 'pending');
  await request('/api/settings', 'PUT', { searchDomains: 'AI engineering' });
  assert.equal((await request('/api/opportunities')).body.items[0].rankingStatus, 'pending');
  await request('/api/codex/scan', 'POST', {}, headers); state = (await request('/api/state')).body;
  assert.equal(state.rankings.length, 0); assert.equal(state.opportunities.items[0].rankingStatus, 'pending');
});

test('manual local scan waits for service startup, reports progress and rejects concurrent actions', async t => {
  let release, starts = 0; const calls = [];
  const { request } = await setup(t, {
    statusChecker: async () => ({ ready: true }),
    searchReady: async (base, progress) => { starts++; assert.equal(base, 'http://127.0.0.1:8888'); progress('Waiting for Docker Desktop to be ready'); await new Promise(resolve => { release = resolve; }); },
    searcher: async p => { calls.push(p.jobSite); return { jobs: [], summary: 'No new fixtures' }; }
  });
  const headers = { 'X-JobOS-Token': (await request('/api/state')).body.settings.token };
  await request('/api/settings', 'PUT', { resume: 'Synthetic software engineer with Python and SQL development skills.' });
  await request('/api/ai/config', 'PUT', { searchProvider: 'searxng' }, headers);
  await request('/api/state'); assert.equal(starts, 0);
  assert.equal((await request('/api/codex/scan', 'POST', {})).status, 401); assert.equal(starts, 0);
  assert.equal((await request('/api/codex/scan', 'POST', {}, headers)).status, 202);
  let state = (await request('/api/state')).body;
  assert.equal(state.scans[0].phase, 'Waiting for Docker Desktop to be ready'); assert.deepEqual(calls, []);
  assert.equal((await request('/api/codex/scan', 'POST', {}, headers)).status, 409);
  assert.equal((await request('/api/ai/config', 'PUT', { searchProvider: 'public' }, headers)).status, 409);
  assert.equal((await request('/api/ai/search/local/setup', 'POST', {}, headers)).status, 409);
  release();
  for (let i = 0; i < 30; i++) { state = (await request('/api/state')).body; if (state.scans[0].status !== 'running') break; await new Promise(resolve => setImmediate(resolve)); }
  assert.equal(state.scans[0].status, 'completed'); assert.equal(starts, 1); assert.deepEqual(calls, ['linkedin', 'indeed']);
});

test('failed local startup saves an actionable report, keeps records and releases the workflow lock', async t => {
  const { request } = await setup(t, { statusChecker: async () => ({ ready: true }), searchReady: async () => { throw new Error('Docker Desktop could not start automatically. Open Docker Desktop, then retry Search now.'); }, searcher: async () => assert.fail('Search must wait for startup') });
  const headers = { 'X-JobOS-Token': (await request('/api/state')).body.settings.token };
  await request('/api/settings', 'PUT', { resume: 'Synthetic software engineer with Python and SQL development skills.' });
  const saved = (await request('/api/jobs', 'POST', { title: 'Engineer', company: 'Acme', stage: 'Closed', notes: 'Keep my decision', url: 'https://example.com/job/1' })).body.job;
  await request('/api/ai/config', 'PUT', { searchProvider: 'searxng' }, headers);
  await request('/api/codex/scan', 'POST', {}, headers);
  const state = (await request('/api/state')).body;
  assert.equal(state.scans[0].status, 'failed'); assert.match(state.scans[0].error, /Docker Desktop could not start/); assert.deepEqual(state.jobs, [saved]);
  assert.equal((await request('/api/ai/config', 'PUT', { searchProvider: 'public' }, headers)).status, 200);
});

test('public and Codex scans do not start local search services', async t => {
  const { request } = await setup(t, { statusChecker: async () => ({ ready: true }), searchReady: async () => assert.fail('Unexpected Docker startup'), searcher: async () => ({ jobs: [], summary: 'Empty fixture' }) });
  const headers = { 'X-JobOS-Token': (await request('/api/state')).body.settings.token };
  await request('/api/settings', 'PUT', { resume: 'Synthetic software engineer with Python and SQL development skills.' });
  for (const config of [{ provider: 'ollama', searchProvider: 'public' }, { provider: 'codex', searchProvider: 'searxng' }]) {
    await request('/api/ai/config', 'PUT', config, headers);
    await request('/api/codex/scan', 'POST', {}, headers);
    assert.equal((await request('/api/state')).body.scans[0].status, 'completed');
  }
});

test('default scan searches LinkedIn and Indeed in one guarded workflow and saves both without duplicates or CV analysis', async t => {
  const calls = []; let active = 0, release, hold = true;
  const { request } = await setup(t, {
    statusChecker: async () => ({ ready: true }),
    searcher: async preferences => {
      assert.equal(active++, 0); calls.push(preferences.jobSite);
      if (hold && preferences.jobSite === 'linkedin') await new Promise(resolve => { release = resolve; });
      active--;
      return { summary: 'Synthetic source', jobs: [{ title: 'Junior Software Engineer', company: 'Example Employer', location: 'Morocco', description: 'Build software services using Python, SQL and Docker in an engineering team.', postedAt: '1 day ago', url: preferences.jobSite === 'indeed' ? 'https://ma.indeed.com/viewjob?jk=0123456789abcdef' : 'https://www.linkedin.com/jobs/view/44001/' }] };
    },
    researcher: async () => [],
    ranker: async ({ jobs }) => ({ summary: 'Synthetic fit', rankings: jobs.map(j => ({ jobId: j.id, score: 80, title: j.title, company: j.company, strengths: [], gaps: [], fit: 'Synthetic', nextStep: 'Review', contacts: [] })) })
  });
  await request('/api/settings', 'PUT', { resume: 'Synthetic engineer with Python, SQL and software development experience.', searchDomains: 'Software engineering' });
  const initial = (await request('/api/state')).body.settings, headers = { 'X-JobOS-Token': initial.token };
  const start = await request('/api/codex/scan', 'POST', {}, headers); assert.equal(start.status, 202);
  assert.deepEqual(calls, ['linkedin']);
  assert.equal((await request('/api/codex/scan', 'POST', {}, headers)).status, 409);
  hold = false; release();
  let state;
  for (let tries = 0; tries < 30; tries++) { state = (await request('/api/state')).body; if (state.scans[0].status !== 'running') break; await new Promise(resolve => setImmediate(resolve)); }
  assert.deepEqual(calls, ['linkedin', 'indeed']); assert.equal(state.scans[0].jobSite, 'all'); assert.equal(state.scans[0].status, 'completed');
  assert.equal(state.jobs.length, 2); assert.equal(state.scans[0].newJobIds.length, 2); assert.equal(state.rankings.length, 0);
  assert.deepEqual(state.settings, initial);
  await request('/api/codex/scan', 'POST', {}, headers);
  state = (await request('/api/state')).body;
  assert.equal(state.jobs.length, 2); assert.equal(state.scans[0].newJobIds.length, 0); assert.equal(state.rankings.length, 0);
});

test('Indeed scan reuses saved preferences, saves offers and researches contacts and preserves closures and dismissal during late results', async t => {
  const key = i => (4000 + i).toString(16).padStart(16, '0');
  const roles = [1, 2].map(i => ({ title: 'Junior Software Engineer', company: 'Example Employer', location: 'Morocco', description: 'Develop software with Python, SQL and Docker in a junior engineering team.', url: `https://ma.indeed.com/viewjob?jk=${key(i)}&from=search`, source: 'AI Indeed search', postedAt: '1 day ago' }));
  let hold = false, release;
  const { request, store } = await setup(t, {
    statusChecker: async () => ({ ready: true }),
    searcher: async preferences => { assert.equal(preferences.jobSite, 'indeed'); assert.equal(preferences.location, 'Morocco and remote roles'); assert.equal(preferences.maxAgeDays, 14); return hold ? await new Promise(resolve => { release = resolve; }) : { summary: 'Synthetic Indeed sources', jobs: roles }; },
    researcher: async () => [{ name: 'Example Employer', contacts: [{ email: 'careers@example.com', sourceUrl: 'https://example.com/careers', status: 'Synthetic verified source' }], recruitmentTeam: [] }],
    ranker: async ({ resume, jobs }) => { assert.match(resume, /Synthetic/); return { summary: 'Synthetic fit', rankings: jobs.map(j => ({ jobId: j.id, score: 80, title: j.title, company: j.company, strengths: [], gaps: [], fit: 'Synthetic fit', nextStep: 'Review', contacts: [] })) }; }
  });
  await request('/api/settings', 'PUT', { resume: 'Synthetic engineer with Python, SQL and software development experience.', searchDomains: 'Software engineering', searchLocation: 'Morocco and remote roles', searchMaxAgeDays: 14 });
  const initial = (await request('/api/state')).body.settings, headers = { 'X-JobOS-Token': initial.token };
  assert.equal((await request('/api/codex/scan', 'POST', { jobSite: 'unsupported' }, headers)).status, 400);
  const scan = await request('/api/codex/scan', 'POST', { jobSite: 'indeed' }, headers); assert.equal(scan.status, 202);
  let state = (await request('/api/state')).body;
  assert.equal(state.scans[0].jobSite, 'indeed'); assert.equal(state.scans[0].status, 'completed');
  assert.equal(state.jobs.length, 2); assert.deepEqual(state.rankings, []); state = await waitState(request, s => s.contacts.length === 1);
  assert.deepEqual(state.settings, initial);
  const first = state.jobs[0], second = state.jobs[1];
  await request('/api/jobs/' + first.id, 'PATCH', { stage: 'Closed', notes: 'Keep my notes.' });
  hold = true;
  await request('/api/codex/scan', 'POST', { jobSite: 'indeed' }, headers);
  assert.equal((await request('/api/codex/scan', 'POST', {}, headers)).status, 409);
  await request('/api/jobs/' + second.id, 'DELETE');
  release({ summary: 'Late Indeed results', jobs: roles });
  for (let tries = 0; tries < 30; tries++) { state = (await request('/api/state')).body; if (state.scans[0].status !== 'running') break; await new Promise(resolve => setImmediate(resolve)); }
  assert.equal(state.scans[0].status, 'completed'); assert.equal(state.jobs.length, 1);
  assert.equal(state.jobs[0].id, first.id); assert.equal(state.jobs[0].stage, 'Closed'); assert.equal(state.jobs[0].notes, 'Keep my notes.');
  assert.equal((await request('/api/jobs', 'POST', { ...roles.find(r => r.url.includes(key(2))), url: second.url })).body.skipped, true);
  // Legacy dismissal records predate Indeed-specific canonicalization.
  const legacy = `https://ma.indeed.com/rc/clk?jk=${key(3)}&from=legacy`;
  store.put('dismissedJobs', { id: createHash('sha256').update(legacy).digest('hex'), url: legacy, deletedAt: new Date().toISOString() });
  assert.equal((await request('/api/jobs', 'POST', { ...roles[0], url: `https://www.indeed.com/viewjob?jk=${key(3)}` })).body.skipped, true);
});


test('manual scan processes 25 recent roles and saves the posting window without a quota', async t => {
  let researchCount = 0, batchSizes = [];
  const roles = Array.from({ length: 25 }, (_, i) => ({ title: 'Junior Software Engineer', company: 'Acme-' + (i % 8), location: 'Morocco', description: 'Build software services using Python, SQL and Docker in an engineering team.', url: 'https://www.linkedin.com/jobs/view/' + (7000 + i) + '/', source: 'Codex LinkedIn search', postedAt: '1 day ago' }));
  const { request } = await setup(t, { statusChecker: async () => ({ ready: true }), searcher: async preferences => { assert.equal(preferences.maxAgeDays, 7); assert.equal('limit' in preferences, false); return { summary: 'Recent source-backed synthetic roles', jobs: roles }; }, researcher: async names => { researchCount += names.length; return names.map(name => ({ name, contacts: [], recruitmentTeam: [] })); }, ranker: async ({ jobs }) => { batchSizes.push(jobs.length); return { summary: 'Synthetic comparison', rankings: jobs.map(j => ({ jobId: j.id, score: 80, title: j.title, company: j.company, strengths: [], gaps: [], fit: 'Synthetic fit', nextStep: 'Review', contacts: [] })) }; } });
  assert.equal((await request('/api/settings', 'PUT', { searchDomains: 'Software engineering', searchMaxAgeDays: 31 })).status, 400);
  assert.equal((await request('/api/settings', 'PUT', { searchDomains: 'Software engineering', searchMaxAgeDays: 7, resume: 'Synthetic software engineer with Python, SQL and Docker development skills.' })).status, 200);
  const snapshot = (await request('/api/state')).body;
  const headers = { 'X-JobOS-Token': snapshot.settings.token };
  assert.equal(snapshot.settings.searchMaxAgeDays, 7);
  const start = await request('/api/codex/scan', 'POST', {}, headers);
  assert.equal(start.status, 202);
  let state;
  for (let attempt = 0; attempt < 20; attempt++) { state = (await request('/api/state')).body; if (state.scans[0].status !== 'running') break; await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.equal(state.scans[0].status, 'completed');
  assert.equal(state.jobs.length, 25); assert.equal(state.opportunities.items.length, 25);
  assert.ok(state.opportunities.items.every(j => j.score === null));
  assert.equal(state.opportunities.maxAgeDays, 7); assert.equal(state.opportunities.counts.pending, 25);
  assert.equal(state.scans[0].newJobIds.length, 25); await waitState(request, s => s.companies.length === 8); assert.equal(researchCount, 8);
  assert.deepEqual(batchSizes, []);
});


test('supplemental source metadata persists and changed availability invalidates old scores without erasing notes', async t => {
  const { request, store } = await setup(t);
  await request('/api/settings', 'PUT', { searchDomains: 'Software engineering', searchIncludeReview: true, resume: 'Synthetic software engineer with Python and SQL development experience.' });
  const saved = (await request('/api/jobs', 'POST', { title: 'Junior Software Engineer', company: 'Acme', description: 'Develop software with Python and SQL in a product team.', url: 'https://www.linkedin.com/jobs/view/9191/', source: 'Codex LinkedIn search', postedAt: '', discoveryBucket: 'undated-review', availabilityStatus: 'unconfirmed', availabilityEvidence: 'Readable posting; confirm hiring.', notes: 'Preserve this user note.' })).body.job;
  const { resumeFingerprint, preferenceFingerprint } = await import('../lib/profile.js');
  const settings = store.get('settings', 'main');
  store.put('rankings', { status: 'completed', completedAt: new Date().toISOString(), resumeHash: resumeFingerprint(settings), preferencesHash: preferenceFingerprint(settings), jobUpdatedAt: { [saved.id]: saved.updatedAt }, rankings: [{ jobId: saved.id, score: 82, strengths: [], gaps: [], contacts: [] }] });
  let state = (await request('/api/state')).body;
  assert.equal(state.settings.searchIncludeReview, true); assert.equal(state.opportunities.items[0].discoveryBucket, 'undated-review');
  assert.equal(state.opportunities.items[0].needsAvailabilityReview, true); assert.equal(state.opportunities.counts.undatedReview, 1);
  assert.equal(state.opportunities.items[0].rankingStatus, 'current');
  await request('/api/jobs', 'POST', { ...saved, availabilityStatus: 'closed', verification: 'Posting may be closed', availabilityEvidence: 'Source now states closed.' });
  state = (await request('/api/state')).body;
  assert.equal(state.jobs.length, 1); assert.equal(state.jobs[0].notes, 'Preserve this user note.');
  assert.equal(state.opportunities.items[0].closed, true); assert.equal(state.opportunities.items[0].rankingStatus, 'outdated');
  assert.equal(state.opportunities.counts.undatedReview, 0);
  assert.equal((await request('/api/settings', 'PUT', { searchIncludeReview: false })).status, 200);
  assert.equal((await request('/api/state')).body.settings.searchIncludeReview, false);
  assert.equal((await request('/api/settings', 'PUT', { searchIncludeReview: 'invalid' })).status, 400);
});

test('reviewed expiry survives restart, keeps advanced stages and posting-scoped contacts without suppressing the next role', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'jobos-expiry-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const dbPath = join(dir, 'workspace.sqlite');
  let original;
  await t.test('review only confirmed postings with current identities', async t => {
    const {request,store,ingest} = await setup(t,{dbPath});
    const add = (n,stage='Saved') => ingest({ title:'Data Engineer', company:'Employer', stage, notes:'keep notes', description:'Apply for this posting at jobs@example.org.', url:'https://www.linkedin.com/jobs/view/'+n+'/' }).job;
    const jobs = [add(1001),add(1002,'Applied'),add(1003,'Interview'),add(1004),add(1005),add(1006,'Closed')];
    original = jobs[0];
    const report = store.put('availabilityChecks',{id:'latest',reviewId:'review1',status:'completed',matches:jobs.slice(0,5).map((j,i)=>({jobId:j.id,url:j.url,evidence:i===4?'Login required':'No longer accepting applications'}))});
    await request('/api/jobs/'+jobs[3].id,'PATCH',{url:'https://www.linkedin.com/jobs/view/1011/'});
    const body={reviewId:report.reviewId,jobIds:jobs.map(j=>j.id)}, headers={'X-JobOS-Token':store.get('settings','main').token};
    assert.equal((await request('/api/availability-check/expire','POST',body)).status,401);
    assert.equal((await request('/api/availability-check/expire','POST',{...body,reviewId:'old'},headers)).status,409);
    assert.ok(jobs.every(j=>!store.get('jobs',j.id).expiredAt));
    assert.deepEqual((await request('/api/availability-check/expire','POST',body,headers)).body,{expired:3});
    assert.deepEqual((await request('/api/availability-check/expire','POST',body,headers)).body,{expired:0});
    for(const [i,j] of jobs.entries()){const row=store.get('jobs',j.id);assert.equal(!!row.expiredAt,i<3);assert.equal(row.stage,j.stage);assert.equal(row.notes,'keep notes');}
    assert.equal(store.list('contacts').length,3);
    assert.equal((await request('/api/availability-check','POST',{mode:'browser'},headers)).body.report.total,2);
  });
  await t.test('reopened workspace keeps contacts and only excludes the same posting', async t => {
    const {request,store,ingest}=await setup(t,{dbPath});
    assert.ok(ingest({...original,url:'https://ma.linkedin.com/jobs/view/data-engineer-1001/?trk=x'}).skipped);
    const next=ingest({...original,description:'A new opening without a recruitment address.',url:'https://www.linkedin.com/jobs/view/1012/'}); assert.ok(next.created);
    const state=(await request('/api/state')).body;
    assert.deepEqual(state.opportunities.items.find(i=>i.jobId===next.job.id).emails,[]);
    assert.equal(state.contacts.find(c=>c.postingId===original.id).sourceUrl, original.url);
    await request('/api/jobs/'+original.id,'DELETE');
    assert.ok(store.list('contacts').some(c=>c.postingId===original.id)); assert.ok(ingest(original).skipped);
  });
});

for (const site of ['linkedin', 'indeed']) test(`${site}-only scans and retries retain preferences, contacts and exclusions without saving other websites`, async t => {
  const calls = [];
  const url = (source, n) => source === 'linkedin' ? `https://www.linkedin.com/jobs/view/5500${n}/` : `https://ma.indeed.com/viewjob?jk=${String(n).padStart(16, '0')}`;
  const posting = n => ({ title: 'Junior Data Engineer', company: 'Fixture Employer', location: 'Morocco', postedAt: '1 day ago', description: 'Build data pipelines with Python and SQL. Contact jobs@example.org for recruitment.', url: url(site, n) });
  const { request, store, ingest } = await setup(t, { statusChecker: async () => ({ ready: true }), researcher: async () => [], searcher: async (p, batch) => {
    calls.push(p.jobSite); assert.equal(p.jobSite, site); assert.equal(p.includeEmployerSites, false);
    assert.equal(p.maxAgeDays, 14); assert.equal(p.includeReview, false); assert.equal(p.exclude, 'senior, stage, PFE'); assert.ok(!('resume' in p));
    const rows = [posting(calls.length), posting(8), posting(9), { ...posting(3), url: url(site === 'linkedin' ? 'indeed' : 'linkedin', 3) }, { ...posting(4), url: 'https://example.org/jobs/4' }, { ...posting(5), url: `https://${site}.com.evil.example/jobs/5` }];
    batch(rows); return { jobs: rows, summary: 'Fixture source', warnings: calls.length === 1 ? ['Fixture source incomplete'] : [] };
  } });
  store.put('settings', { ...store.get('settings', 'main'), searchDomains: 'Data engineering', searchMaxAgeDays: 14, searchIncludeReview: false, searchExclude: 'senior, stage, PFE' });
  const closed = ingest({ ...posting(8), stage: 'Closed', notes: 'Keep my notes' }).job;
  const deleted = ingest(posting(9)).job;
  await request('/api/jobs/' + deleted.id, 'DELETE');
  const headers = { 'X-JobOS-Token': store.get('settings', 'main').token };
  assert.equal((await request('/api/codex/scan', 'POST', { jobSite: site, includeEmployerSites: 'false' }, headers)).status, 400);
  const run = (await request('/api/codex/scan', 'POST', { jobSite: site, includeEmployerSites: false }, headers)).body;
  let state = await waitState(request, s => s.scans[0]?.status === 'completed');
  assert.equal(state.scans[0].jobSite, site); assert.equal(state.scans[0].includeEmployerSites, false);
  assert.deepEqual(state.scans[0].sourceResults.map(s => s.jobSite), [site]);
  assert.equal(state.jobs.length, 2); assert.equal(state.scans[0].newJobIds.length, 1);
  assert.ok(state.contacts.some(c => c.email === 'jobs@example.org'));
  assert.equal(store.get('jobs', closed.id).stage, 'Closed'); assert.equal(store.get('jobs', closed.id).notes, 'Keep my notes');
  assert.equal(store.list('indeedBrowserRuns').length, 0);
  // Retry stays on the original site's posting policy even if the caller tries to broaden it.
  assert.equal((await request('/api/codex/scan', 'POST', { jobSite: site, retryOf: run.id, includeEmployerSites: true }, headers)).status, 202);
  state = await waitState(request, s => s.scans[0]?.status === 'completed' && s.scans[0]?.retryOf === run.id);
  assert.deepEqual(calls, [site, site]); assert.equal(state.scans[0].newJobIds.length, 2); assert.equal(state.jobs.length, 3);
  assert.equal(state.rankings.length, 0); assert.equal(state.tailorings.length, 0);
});

test('a failed-source retry preserves the original inbox without another LinkedIn request or CV', async t => {
  let fail=true, release; const calls=[];
  const posting=(n)=>({title:'Junior Data Engineer',company:'Sample',postedAt:'1 day ago',description:'Build data pipelines with Python and SQL for our data engineering team.',url:'https://example.org/jobs/'+n});
  const {request}=await setup(t,{statusChecker:async()=>({ready:true}),researcher:async()=>[],ranker:assert.fail,
    searcher:async(p,batch)=>{calls.push(p.jobSite);assert.ok(!('resume' in p));if(p.jobSite==='linkedin'){batch([posting(1)]);return {jobs:[posting(1)],summary:'found'};}
      if(fail){await new Promise(r=>{release=r});throw Error('Source unavailable');}return {jobs:[posting(2)],summary:'found'};}});
  const headers={'X-JobOS-Token':(await request('/api/state')).body.settings.token};
  const scan=(await request('/api/codex/scan','POST',{},headers)).body;
  let state=await waitState(request,s=>s.jobs.length===1 && !!release);
  assert.equal(state.scans[0].status,'running'); assert.deepEqual(state.scans[0].newJobIds,[state.jobs[0].id]);
  release();state=await waitState(request,s=>s.scans[0].status==='completed');assert.equal(state.scans[0].sourceResults[1].status,'failed');
  fail=false;
  assert.equal((await request('/api/codex/scan','POST',{retryOf:scan.id,jobSite:'linkedin'},headers)).status,400);
  assert.equal((await request('/api/codex/scan','POST',{retryOf:scan.id,jobSite:'indeed'},headers)).status,202);
  state=await waitState(request,s=>s.scans[0].newJobIds.length===2 && s.scans[0].status==='completed');
  assert.deepEqual(calls,['linkedin','indeed','indeed']);assert.equal(state.rankings.length,0);assert.equal(state.tailorings.length,0);
  assert.ok(state.scans[0].sourceResults.every(s=>s.status==='completed'));
});
