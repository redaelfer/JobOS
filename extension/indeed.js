// Shared browser controller. Each entry point has its own host permission and API ticket.
import { readLinkedInPage } from './linkedin-reader.js';
import { extractLinkedInJob } from './extract.js';
import { readRenderedPosting } from './rendered-posting.js';
import { readIndeedPage } from './indeed-reader.js';
import { isClosureNotice } from './closure-notice.js';
const params = new URLSearchParams(location.hash.slice(1)), app = new URL(params.get('app'));
if (app.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(app.hostname)) throw Error('Invalid JobOS address.');
const linkedin = location.pathname === '/linkedin.html';
const site = linkedin ? 'linkedin' : 'indeed', label = linkedin ? 'LinkedIn' : 'Indeed';
const ticket = params.get('ticket'), origins = linkedin ? ['https://www.linkedin.com/*'] : ['https://ma.indeed.com/*', 'https://www.indeed.com/*'];
const el = id => document.getElementById(id), delay = ms => new Promise(r => setTimeout(r, ms));
el('return').href = app.origin + '/#pipeline';
let tabId, currentTaskId, currentTask, working = false, paused = false, done = false;
let retryTimer, countdown, retryAt = 0, recheckedListing;
function cancelTimer() {
  clearTimeout(retryTimer); clearInterval(countdown); retryAt = 0;
}
function retryLater(message) {
  if (done || paused || retryAt) return;
  paused = true;
  retryAt = Date.now() + 10000;
  const tick = () => {
    el('status').textContent = message + ' Retrying in ' + Math.max(0, Math.ceil((retryAt - Date.now()) / 1000)) + 's. Your place is saved.';
  };
  tick(); controls();
  countdown = setInterval(tick,1000);
  retryTimer = setTimeout(() => {
    if (!retryAt || done) return;
    cancelTimer();
    // Ask for the same outstanding task. Never resume a server-side pause
    // automatically, even if a delayed timer fires after verification.
    run();
  },10000);
  step('reconnecting').catch(() => {});
}
async function step(action, data = {}, keepalive = false) {
  const r = await fetch(app.origin + '/api/' + site + '/browser', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-JobOS-Search': ticket }, body: JSON.stringify({ action, ...data }), keepalive, signal: keepalive ? undefined : AbortSignal.timeout(15000) });
  const result = await r.json(); if (!r.ok) {
    if (r.status === 401) { done = true; cancelTimer(); await closeOwnedTab(); controls(); }
    throw Object.assign(Error(result.error || 'JobOS could not continue ' + label + '.'), {status:r.status});
  } return result;
}
async function closeOwnedTab() { if (tabId !== undefined) { const id = tabId; tabId = undefined; await chrome.tabs.remove(id).catch(() => {}); } }
function controls() {
  el('resume').hidden = !paused || done;
  el('resume').disabled = working;
  el('resume').textContent = retryAt ? 'Retry now' : 'Resume';
  el('skip').hidden = !paused || done || !currentTask || linkedin || !!retryAt;
  el('skip').disabled = working;
  el('pause').hidden = (paused && !retryAt) || done;
  el('pause').textContent = retryAt ? 'Pause retries' : 'Pause';
  el('open').hidden = tabId === undefined;
}
async function stop(message, reason = message ? 'attention' : 'manual') {
  cancelTimer();
  paused = true; if (!done) await step('pause', {reason}).catch(() => {});
  el('status').textContent = message || 'Paused. Resume here when ready.'; controls();
}
async function readPage(func, ...args) {
  const [frame] = await chrome.scripting.executeScript({ target: { tabId }, func, args });
  return frame?.result;
}
async function readLinkedIn(task) {
  const page = await readPage(readLinkedInPage, task);
  if (!page?.detail) return page;
  const job = await readPage(extractLinkedInJob);
  if (!job || job.url !== task.url) return { attention:'wrong_page' };
  if (page.remote && !/\bremote\b|télétravail|à distance/i.test(job.location)) job.location = [job.location,'Remote'].filter(Boolean).join(' · ');
  const notice = await readPage(readRenderedPosting, { url:job.url, title:job.title });
  if (notice?.lines.some(isClosureNotice)) return { ready:true, url:task.url, job:{ url:task.url, closed:true } };
  const missing = ['title','company','description'].filter(key => !job[key]?.trim() || (key === 'description' && job.description.trim().length < 40));
  if (missing.length || !notice?.identified) return { missing };
  return { ready:true, url:task.url, job:{ ...job, postedAt:page.postedAt } };
}
async function inspect(task) {
  if (!origins.some(pattern => task.url.startsWith(pattern.slice(0,-1)))) return { attention:'wrong_page' };
  if (tabId !== undefined) { try { await chrome.tabs.get(tabId); } catch { tabId = undefined; } }
  if (tabId === undefined) { tabId = (await chrome.tabs.create({ url: task.url, active: false })).id; currentTaskId = task.id; }
  else if (currentTaskId !== task.id) { await chrome.tabs.update(tabId, { url: task.url }); currentTaskId = task.id; }
  controls();
  const deadline = Date.now() + 30000; let last;
  while (!done && !paused && Date.now() < deadline) {
    await delay(1500);
    if (paused || done) return {};
    const tab = await chrome.tabs.get(tabId);
    if (tab.status !== 'complete') continue;
    // Do not inject on a redirect to a different site, even if separately permitted.
    if (!origins.some(pattern => tab.url?.startsWith(pattern.slice(0,-1)))) return { attention: 'wrong_page' };
    last = linkedin ? await readLinkedIn(task) : await readPage(readIndeedPage, task);
    if (last?.blocked || last?.ready || last?.attention) {
      if (!linkedin && last.job) last.job.closed = last.notices?.some(isClosureNotice) || false;
      return last;
    }
  }
  // Unexpected layouts are queued for manual review.
  return { attention: last ? 'unsupported_layout' : 'load_timeout', missing: last?.missing || [] };
}
async function run(resume = false, skip = false) {
  if (working || done) return;
  cancelTimer();
  working = true; paused = false; controls();
  try {
    let next = await step(resume ? 'resume' : 'next');
    if (skip && next.task) next = await step('result', { taskId: next.task.id, url: next.task.url, unreadable: true, links: [] });
    while (!paused && next.task && next.status === 'running') {
      currentTask = next.task;
      el('status').textContent = `${label}: ${next.checked} posting pages checked · ${next.saved} matching offers saved. Reading ${next.task.type === 'listing' ? 'search results' : 'a posting'}…`;
      const result = await inspect(next.task);
      if (paused || done) break;
      if (result.attention === 'rate_limit' || (linkedin && result.attention === 'wrong_page')) currentTaskId = undefined;
      next = await step('result', { taskId: next.task.id, ...result });
    }
    if (next.done) { done = true; await closeOwnedTab(); el('status').textContent = next.reason || label + ' search finished. Your results are saved in JobOS.'; }
    else if (!paused) { paused = true; el('status').textContent = next.reason || 'Paused. Open ' + label + ', then Resume when ready.'; }
  } catch (e) {
    if (paused && !done) return;
    const missing = /no tab with id|tab (?:was )?closed|invalid tab id|no window with id/i.test(e.message);
    const frameLost = /frame.*(?:removed|detached|not found|showing (?:an )?error page)|cannot access a chrome-error/i.test(e.message);
    const transient = frameLost || /tabs cannot be edited right now|failed to fetch|networkerror/i.test(e.message);
    const filters = linkedin && currentTask?.type === 'listing' && e.status === 409 && /search filters or page changed/i.test(e.message);
    if (!done && filters && recheckedListing !== currentTask.id) {
      // LinkedIn changes the address as the filters render. Read the same
      // tab once more, without navigating, accepting the old results or
      // relaxing the server's query, geography, date and pagination checks.
      recheckedListing = currentTask.id;
      retryLater('Waiting for LinkedIn search filters to settle.');
    } else if (!done && (missing || transient || e.name === 'TimeoutError' || e.status >= 500)) {
      if (missing) tabId = undefined;
      if (missing || /chrome-error|showing (?:an )?error page/i.test(e.message)) currentTaskId = undefined;
      retryLater(missing ? label + ' tab closed.' : 'The connection was interrupted.');
    } else {
      const reason = filters ? 'filters' : /cannot access|permission/i.test(e.message) ? 'permission' : e.status ? 'request' : 'controller';
      await stop(done ? 'This controller is no longer active. Check JobOS for the current search.' : e.message + ' Your saved offers and cursor are kept.',reason);
    }
  }
  finally { working = false; controls(); }
}
el('open').onclick = () => chrome.tabs.update(tabId, { active: true }).catch(() => stop(label + ' tab was closed. Resume to reopen it.'));
el('pause').onclick = () => stop();
el('resume').onclick = () => run(!retryAt);
el('skip').onclick = () => run(true, true);
el('allow').onclick = async () => {
  try { if (await chrome.permissions.request({ origins })) { el('allow').hidden = true; await run(true); } else await stop(label + ' permission was declined. Allow access to continue.'); }
  catch (e) { await stop(e.message); }
};
setInterval(() => {
  if (done || paused) return;
  step('heartbeat').then(r => {
    if (r.done) { done = true; cancelTimer(); closeOwnedTab(); el('status').textContent = 'This search was stopped in JobOS.'; controls(); }
  }).catch(() => {
    // The foreground loop handles a failed result or next request. A missed
    // heartbeat alone must never interrupt submission of a site challenge.
    if (done) el('status').textContent = 'This controller is no longer active. Check JobOS for the current search.';
  });
}, 15000);
window.addEventListener('pagehide', () => {
  if (!done && (!paused || retryAt)) step('disconnected', {}, true).catch(() => {});
  cancelTimer(); closeOwnedTab();
});
if (await chrome.permissions.contains({ origins })) run();
else { await stop('Allow this extension to read ' + label + ' in your browser. This is a one-time browser permission.', 'permission'); el('allow').hidden = false; el('resume').hidden = true; }
