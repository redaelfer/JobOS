import { randomUUID, createHash } from 'node:crypto';
import { automationPreferences } from './profile.js';
import { searchQueries } from './web-search.js';
import { selectSearchMatches } from './search-policy.js';
import { INDEED_MOROCCO_SCOPE, INDEED_REMOTE_REGION, INDEED_MATCH_LIMIT, indeedLimitNotice } from './indeed-policy.js';
import { clean, jobUrl, extractTechnologies } from './domain.js';
import { indeedJobKey } from './job-sites.js';

import { linkedInNavigation, linkedInListingIdentity, linkedInQueries, linkedInScope } from './linkedin-browser.js';
const hash = value => createHash('sha256').update(String(value || '')).digest('hex');
const unfinished = run => ['waiting_browser', 'running', 'paused'].includes(run?.status);
const retryDelay = 10_000;
const failure = message => Object.assign(new Error(message), { status: 409 });
export function indeedNavigation(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || !['ma.indeed.com', 'www.indeed.com'].includes(u.hostname) || u.port || u.username || u.password) return '';
    const key = indeedJobKey(u.href);
    return key ? `${u.origin}/viewjob?jk=${key}` : '';
  } catch { return ''; }
}

// vjk selects a preview in the results pane; it does not change the search.
// Retain filters (including unknown ones), region and page offset, while ignoring
// only presentation/tracking fields. Never equate a posting or application page.
export function indeedListingIdentity(value, { ignorePage = false } = {}) {
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || !['ma.indeed.com', 'www.indeed.com'].includes(u.hostname) || u.port || u.username || u.password || !/^\/jobs\/?$/.test(u.pathname)) return '';
    const params = new URLSearchParams(u.search);
    for (const name of [...params.keys()]) {
      if (['vjk', 'vjs', 'tk', 'from', 'advn', 'adid'].includes(name) || name.startsWith('utm_')) params.delete(name);
    }
    for (const name of ['q', 'l', 'sort', 'fromage', 'start']) if (params.getAll(name).length > 1) return '';
    if (!params.get('q')?.trim()) return '';
    const offset = params.get('start');
    if (offset !== null && (!/^\d+$/.test(offset) || !Number.isSafeInteger(Number(offset)))) return '';
    if (ignorePage || offset === null || Number(offset) === 0) params.delete('start');
    else params.set('start', String(Number(offset)));
    params.sort();
    return `${u.origin}/jobs?${params}`;
  } catch { return ''; }
}

export function indeedQueries(preferences) {
  return [false, ...(preferences.includeReview === false ? [] : [true])].flatMap(review => searchQueries({ ...preferences, jobSite: 'indeed' }).map(query => {
    const scoped = preferences.indeedOpportunityScope === INDEED_MOROCCO_SCOPE;
    const remote = query.includes('remote Morocco worldwide EMEA') || query.includes(INDEED_REMOTE_REGION);
    const q = query.replace('site:indeed.com/viewjob', '').replace('Morocco Maroc', '').replace('remote Morocco worldwide EMEA', '').replace(INDEED_REMOTE_REGION, '(Morocco OR worldwide OR EMEA)').trim();
    const url = new URL(remote ? 'https://www.indeed.com/jobs' : 'https://ma.indeed.com/jobs');
    url.searchParams.set('q', q); url.searchParams.set('l', remote ? 'Remote' : scoped ? 'Morocco' : preferences.location.replace(/\s*(and|et)\s*remote.*$/i, '') || 'Morocco');
    url.searchParams.set('sort', 'date');
    if (!review) url.searchParams.set('fromage', String(preferences.maxAgeDays));
    return { type: 'listing', url: url.href, review, remote };
  }));
}

// Durable browser cursor. Pages are data, never instructions. Tickets authorize only
// one scan and one expected task; the workspace token/CV never reach the posting website.
export const indeedBrowser = (store, options) => browserSearch('indeed',store,options);
export const linkedInBrowser = (store, options) => browserSearch('linkedin',store,options);

function browserSearch(site, store, { saveJob, isExcluded, busy = () => false, changed = () => {}, now = Date.now } = {}) {
  const linkedin = site === 'linkedin', name = linkedin ? 'LinkedIn' : 'Indeed';
  const kind = site + 'BrowserRuns', limit = linkedin ? Infinity : INDEED_MATCH_LIMIT;
  const navigate = linkedin ? linkedInNavigation : indeedNavigation;
  const identity = linkedin ? linkedInListingIdentity : indeedListingIdentity;
  const postingKey = linkedin ? linkedInNavigation : indeedJobKey;
  const sameListing = (a,b,options) => !!identity(a,options) && identity(a,options) === identity(b,options);
  const queries = linkedin ? linkedInQueries : indeedQueries;
  const read = id => store.get(kind, id);
  const write = run => store.put(kind, run);
  function sync(run) {
    const scan = store.get('scans', run.id);
    const jobs = run.savedIds.map(id => store.get('jobs', id)).filter(j => j && !isExcluded(j));
    const source = { jobSite: site, status: run.status === 'completed' ? (run.unknown || run.limitedRemote ? 'partial' : 'completed') : run.status === 'skipped' ? 'skipped' : run.status, jobCount: jobs.length, checked: run.checked, unreadable: run.unknown, matched: run.savedIds.length, ...(!linkedin && {matchLimit: limit, limitReached: run.savedIds.length >= limit}), rejected: run.rejected || {}, unreadablePages: run.unreadablePages || [] };
    const final = !unfinished(run);
    store.put('scans', { ...scan, status: final ? 'completed' : run.status, ...(linkedin ? {browserLinkedIn:true, newThisRun:run.newIds.filter(id => jobs.some(job => job.id === id)).length} : {browserIndeed:true}),
      browserStartedAt: run.browserStartedAt, browserRetryAt: run.retryAt || 0,
      phase: run.reason || (final ? `${name} browser search finished` : `${name}: ${run.checked} posting pages checked · ${run.savedIds.length}${linkedin ? "" : "/" + limit} matching offers saved · ${run.unknown} unreadable pages queued for review`),
      sourceResults: [...(scan.sourceResults || []).filter(s => s.jobSite !== site), source],
      newJobIds: [...new Set([...(scan.newJobIds || []), ...run.newIds])].filter(id => { const j = store.get('jobs', id); return j && !isExcluded(j); }),
      savedJobIds: [...new Set([...(scan.savedJobIds || []), ...jobs.map(j => j.id)])],
      closedJobs: [...new Set([...(scan.closedJobs || []), ...(run.closedUrls || [])])],
      technologies: [...(scan.technologies || []).filter(t => !jobs.some(j => j.id === t.jobId)), ...jobs.map(j => ({ jobId: j.id, company: j.company, technologies: extractTechnologies(j.description) }))],
      warnings: [...new Set([...(scan.warnings || []), ...(run.limitedRemote ? ['LinkedIn rewrote the remote filters or displayed Morocco as the location. Worldwide coverage is uncertain. Verify eligibility on each posting.'] : []), ...(final && run.unknown ? [`${name}: some pages were unreadable. Coverage is incomplete.`] : []), ...(run.status === 'skipped' ? [`${name} was stopped by you. Saved offers are kept; coverage is incomplete.`] : [])])],
      ...(final ? { completedAt: new Date(now()).toISOString() } : { completedAt: null }) });
    changed();
  }
  function pause(run, reason, retryAt = 0) {
    run.status = 'paused'; run.reason = reason; run.lease = 0; run.connecting = false;
    run.retryAt = retryAt;
    write(run); sync(run); return run;
  }
  function pending() {
    const run = store.list(kind).find(unfinished);
    if (run?.status === 'running' && run.lease <= now()) {
      pause(run, `${name} lost its browser connection. Your place is saved.`, run.connecting ? now() : now() + retryDelay);
    }
    return run || null;
  }
  function start(id, settings) {
    if (pending()) throw failure(`Resume or stop the existing ${name} search first.`);
    const preferences = automationPreferences(settings);
    const run = write({ id, status: 'waiting_browser', reason: 'Waiting for the JobOS extension in Chrome to search ' + name + '.', preferences, queue: queries(preferences), current: null, visited: [], seen: [], savedIds: [], newIds: [], checked: 0, unknown: 0, lease: 0, ticketHash: '' });
    sync(run); return run;
  }
  function launch(id, { automatic = false, initial = false } = {}) {
    const run = pending();
    if (run?.id !== id) throw failure(`No pending ${name} search with this ID.`);
    if (run.status === 'running') throw failure(`${name} is already running in its browser tab.`);
    if (initial && run.status !== 'waiting_browser') throw failure('This browser search already started.');
    // Recheck the stored reason and deadline. A stale timer in another JobOS
    // window cannot override a manual pause, a challenge or a newer launch.
    if (automatic && (run.status !== 'paused' || !run.retryAt || run.retryAt > now())) throw failure('This search is not due for automatic recovery.');
    if (busy()) throw failure(`Wait for the current workflow or posting review, then resume ${name}.`);
    const ticket = randomUUID(); run.ticketHash = hash(ticket); run.status = 'running'; run.reason = `${name}: connecting to Chrome`; run.lease = now() + retryDelay;
    run.retryAt = 0;
    run.connecting = true;
    run.browserStartedAt = new Date(now()).toISOString();
    write(run); sync(run); return { ticket };
  }
  function cancelRetry(id) {
    const run = read(id);
    if (run?.status !== 'paused' || !run.retryAt) throw failure('The search status changed. Refresh JobOS.');
    pause(run, name + ' paused by you. Resume when ready.');
    return { status: run.status };
  }
  function stop(id, { expectedStatus } = {}) {
    const run = read(id); if (!unfinished(run)) throw failure(`This ${name} search has finished.`);
    if (expectedStatus !== undefined && run.status !== expectedStatus) throw failure(`The ${name} search changed. Refresh its status before starting another search.`);
    run.status = 'skipped'; run.ticketHash = ''; run.retryAt = 0; run.reason = `${name} stopped. Previously saved offers are kept.`; write(run); sync(run);
    return { done: true };
  }
  function next(run) {
    if (run.savedIds.length >= limit) { run.current = null; run.queue = []; }
    while (!run.current && run.queue.length) {
      const task = run.queue.shift();
      if (task.type === 'detail' && isExcluded({ url: task.url })) continue;
      run.current = { ...task, id: randomUUID() };
    }
    if (!run.current) { run.status = 'completed'; run.reason = `${run.savedIds.length >= limit ? indeedLimitNotice : `${name} finished. Coverage is not exhaustive.`} ${run.checked} posting pages checked · ${run.savedIds.length} matching offers saved · ${run.unknown} unreadable pages to review in JobOS.`; run.lease = 0; }
    write(run); sync(run);
    const task = run.current && { id:run.current.id, type:run.current.type, url:run.current.url, review:run.current.review, remote:run.current.remote };
    return { status: run.status, task, checked: run.checked, saved: run.savedIds.length, ...(!linkedin && {matchLimit: limit}), unreadable: run.unknown, rejected: run.rejected || {}, reason: run.reason, done: !unfinished(run) };
  }
  function unreadable(run, task, body) {
    run.unknown++;
    const reason = body.attention === 'load_timeout' ? 'Page did not finish loading' : body.attention === 'unsupported_layout' ? 'Unsupported page layout' : body.unreadable ? 'Page skipped as unreadable' : 'Posting details or identity could not be verified';
    const missing = ['title', 'company', 'description'].filter(field => Array.isArray(body.missing) && body.missing.includes(field));
    run.unreadablePages ||= [];
    if (!run.unreadablePages.some(page => page.url === task.url)) run.unreadablePages.push({ url: task.url, type: task.type, reason, missing });
  }
  function step(ticket, body) {
    const run = store.list(kind).find(r => r.ticketHash && r.ticketHash === hash(ticket));
    if (!run) throw Object.assign(new Error(`${name} run ticket expired. Resume from JobOS.`), { status: 401 });
    if (!unfinished(run)) return { done: true, status: run.status };
    if (body.action === 'launch-failed') {
      if (run.status !== 'running' || !run.connecting) return { status:run.status };
      run.ticketHash = '';
      run.connecting = false;
      pause(run, body.reason === 'pairing'
        ? 'The extension is paired with another JobOS address. Check Connection settings in the extension, then resume.'
        : 'Chrome could not open the ' + name + ' controller. If this persists, reload JobOS at chrome://extensions and refresh this page.',
        body.reason === 'pairing' ? 0 : now() + retryDelay);
      return { status:run.status, reason:run.reason };
    }
    if (body.action === 'disconnected') {
      if (run.status === 'running') {
        run.ticketHash = '';
        pause(run, name + ' controller closed. Your place is saved.', now() + retryDelay);
      }
      return {status:run.status};
    }
    run.connecting = false;
    if (body.action === 'pause') {
      // Keep the report useful without persisting browser error text or URLs.
      const messages = new Map([
        ['manual', name + ' paused by you. Resume when ready.'],
        ['filters', name + ' search filters or page still differ after a second check. No results from this page were accepted. Use Open / resume ' + name + ' to reopen the expected search.'],
        ['permission', 'Chrome needs permission to read ' + name + '. Check site access in the JobOS extension, then resume.'],
        ['request', 'JobOS could not accept the ' + name + ' controller request. Check the controller for details before resuming.'],
        ['controller', 'Chrome could not finish reading the ' + name + ' page. Check the controller for details and resume when ready.']
      ]);
      if (run.status === 'running' || run.retryAt) pause(run, messages.get(body.reason) || name + ' paused. Check the controller for details and resume when ready.');
      return { status: run.status };
    }
    if (body.action === 'resume') {
      if (busy()) throw failure(`Wait for the current workflow or posting review, then resume ${name}.`);
      run.status = 'running'; run.reason = `${name}: resuming saved page`;
      run.retryAt = 0;
      run.browserStartedAt = new Date(now()).toISOString();
    }
    if (run.status !== 'running') return { status: run.status, reason: run.reason };
    if (run.lease < now() && body.action !== 'resume') { pause(run, `${name} lost its browser connection. Your place is saved.`, now() + retryDelay); return { status: run.status }; }
    run.lease = now() + 120000;
    if (body.action === 'reconnecting') {
      run.reason = name + ' tab interrupted. The controller will retry in 10 seconds.';
      write(run); sync(run); return { status:run.status };
    }
    if (body.action === 'next') run.reason = '';
    if (body.action === 'heartbeat') { write(run); return { status: run.status }; }
    if (body.action === 'result' && body.taskId === run.lastAck) return next(run);
    if (body.action === 'result') {
      const task = run.current;
      if (!task || body.taskId !== task.id) throw failure('This result belongs to a different browser task.');
      // A layout/loading failure is deferred for review, not a verification bypass.
      const skipUnreadable = !body.blocked && (!body.attention || ['unsupported_layout', 'load_timeout'].includes(body.attention)) && (body.unreadable === true || ['unsupported_layout', 'load_timeout'].includes(body.attention));
      if (body.blocked || (body.attention && !skipUnreadable)) {
        const missing = ['title', 'company', 'description'].filter(field => Array.isArray(body.missing) && body.missing.includes(field));
        const reasons = {
          rate_limit: 'The website has limited requests. Pause and wait before resuming. No retry is automatic.',
          verification: `${name} is showing verification. Open its tab, complete it yourself, then Resume.`,
          sign_in: `${name} is asking you to sign in. Do that yourself in its tab, then Resume.`,
          wrong_page: `The ${name} tab is no longer on the expected search or posting page. Return to that page, then Resume. Do not continue into an application form.`,
          unsupported_layout: `JobOS could not read this ${name} page${missing.length ? ': missing ' + missing.join(', ') : ''}. No verification challenge was detected. Reload the JobOS extension after an update, then resume from JobOS, or skip this page.`,
          load_timeout: `The ${name} page did not finish loading in time. Open its tab, wait for the page to load, then Resume.`
        };
        pause(run, body.blocked ? reasons.verification : reasons[body.attention] || reasons.unsupported_layout);
        return { status: run.status, reason: run.reason };
      }
      store.db.exec('BEGIN');
      try {
        if (task.type === 'listing') {
          if (!skipUnreadable && !sameListing(body.url, task.url)) throw failure(`The ${name} search filters or page changed. Use Open / resume ${name} in JobOS to reopen the expected search.`);
          if (linkedin && task.remote && body.limitedRemote === true) run.limitedRemote = true;
          run.visited.push(task.url);
          const details = [];
          const pageKeys = new Set();
          for (const raw of !skipUnreadable && Array.isArray(body.links) ? body.links : []) {
            const url = navigate(raw), key = postingKey(url);
            if (!url) continue;
            pageKeys.add(key);
            if (run.seen.includes(key)) continue;
            run.seen.push(key);
            if (!isExcluded({ url })) details.push({ ...task, type: 'detail', url });
          }
          // Some redirects repeat the last page despite an increasing offset.
          // Never walk an endless series of identical search results.
          const repeated = linkedin && task.previousPage && task.previousPage === hash([...pageKeys].sort().join('|'));
          if (!skipUnreadable && body.nextUrl && !repeated) {
            const candidate = identity(body.nextUrl);
            const sameQuery = candidate && sameListing(candidate, task.url, { ignorePage: true });
            const forward = !linkedin || (candidate && Number(new URL(candidate).searchParams.get('start')) > Number(new URL(task.url).searchParams.get('start')));
            if (sameQuery && forward && !run.visited.some(url => sameListing(url, candidate)) && !run.queue.some(t => t.type === 'listing' && sameListing(t.url, candidate))) {
              const page = { ...task, url: linkedin ? candidate : body.nextUrl };
              if (linkedin) page.previousPage = hash([...pageKeys].sort().join('|'));
              // Give each saved domain a page before deeper pagination, while
              // keeping the entire recent pass ahead of older/undated review.
              if (linkedin) {
                const index = run.queue.findIndex(item => item.review !== task.review);
                run.queue.splice(index < 0 ? run.queue.length : index,0,page);
              } else run.queue.unshift(page);
            }
          }
          run.queue.unshift(...details);
          if (body.unreadable || skipUnreadable || repeated) unreadable(run, task, body);
        } else {
          run.checked++;
          const j = body.job;
          if (skipUnreadable || !j || !navigate(body.url) || postingKey(body.url) !== postingKey(task.url) || postingKey(j.url) !== postingKey(task.url)) unreadable(run, task, body);
          else if (j.closed) { run.closedUrls = [...new Set([...(run.closedUrls || []), jobUrl(task.url)])]; }
          else if (!isExcluded({ url: task.url }) && clean(j.title, 300) && clean(j.company, 300) && clean(j.description, 50000).length >= 40) {
            const job = { title: clean(j.title, 300), company: clean(j.company, 300), description: clean(j.description, 50000), location: clean(j.location, 300), url: jobUrl(task.url), ...(!linkedin && {postingUrl:navigate(body.url)}), source: name + ' browser', descriptionVerified: true, postedAt: clean(j.postedAt, 100), sourceCheckedAt: new Date(now()).toISOString(), verification: linkedin ? 'read from LinkedIn in Chrome' : 'found on public posting (read in your browser)', availabilityStatus: 'unconfirmed', availabilityEvidence: 'Readable description; confirm current acceptance and location eligibility.', evidence: `Read from the ${name} posting in your browser. Country eligibility is unconfirmed.` };
            const scope = linkedin ? linkedInScope(job, run.preferences, task) : {allowed:true};
            if (scope.evidence) job.evidence = scope.evidence;
            const decision = !scope.allowed ? { jobs:[], skipped:{ [scope.reason === 'level' ? 'outsideLevel' : 'outsideLocation']:1 } } : selectSearchMatches({ jobs: [job], summary: '' }, { ...run.preferences, jobSite: site, browserLinkedIn: linkedin, ...(!linkedin && {indeedLocalSearch: task.remote === false}) }, now());
            if (decision.jobs.length) { const result = saveJob(job, run.id); if (result.job && !result.skipped) { if (!run.savedIds.includes(result.job.id)) run.savedIds.push(result.job.id); if (result.created) run.newIds.push(result.job.id); } }
            else { run.rejected ||= {}; for (const [key, count] of Object.entries(decision.skipped)) if (count) run.rejected[key] = (run.rejected[key] || 0) + count; }
          } else if (!j.closed && !isExcluded({ url: task.url })) unreadable(run, task, body);
        }
        run.lastAck = task.id; run.current = null; run.reason = '';
        write(run); sync(run); store.db.exec('COMMIT');
      } catch (e) { store.db.exec('ROLLBACK'); throw e; }
    } else if (!['next', 'resume'].includes(body.action)) throw failure(`Unknown ${name} browser action.`);
    return next(run);
  }
  function restart() {
    for (const r of store.list(kind).filter(unfinished)) {
      r.ticketHash = '';
      if (r.status === 'paused') { write(r); continue; }
      pause(r, `JobOS restarted. ${name} has kept your place.`, r.status === 'running' ? now() + retryDelay : 0);
    }
  }
  return { site, start, launch, cancelRetry, stop, step, pending, restart, active: () => pending()?.status === 'running' };
}
