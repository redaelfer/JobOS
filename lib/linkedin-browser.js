import { searchQueries } from './web-search.js';
import { indeedScopeDecision } from './indeed-policy.js';
import { wantsEntryLevel } from './search-policy.js';

const root = 'https://www.linkedin.com';
// The signed-in search-results layout drops a plain location string and may
// silently use the last selected city. Pin the two regions used by JobOS.
const geoId = place => /^(morocco|maroc)$/i.test(place) ? '102787409' : /^worldwide$/i.test(place) ? '92000000' : '';
function address(value) {
  try {
    const url = new URL(value);
    return url.origin === root && !url.username && !url.password ? url : null;
  } catch { return null; }
}

export function linkedInNavigation(value) {
  const url = address(value);
  const id = url?.pathname.match(/^\/jobs\/view\/(?:[^/]+-)?([1-9]\d{0,19})\/?$/)?.[1];
  if (!id || url.searchParams.getAll('currentJobId').some(other => other !== id)) return '';
  return root + '/jobs/view/' + id + '/';
}

// Only accept the requested search. A selected preview, tracking IDs and UI
// locale are presentation state. Never follow server-supplied navigation URLs.
export function linkedInListingIdentity(value, { ignorePage = false } = {}) {
  const url = address(value);
  if (!url || !/^\/jobs\/(?:search|search-results)\/?$/.test(url.pathname)) return '';
  const params = url.searchParams;
  const normalized = new URLSearchParams();
  for (const field of ['keywords', 'location', 'geoId', 'sortBy', 'f_TPR', 'f_WT', 'start']) {
    if (params.getAll(field).length > 1) return '';
    const raw = (params.get(field) || '').trim();
    if (field === 'start') {
      if (raw && (!/^\d+$/.test(raw) || !Number.isSafeInteger(+raw))) return '';
      if (!ignorePage && +raw) normalized.set(field,String(+raw));
    } else if (raw) normalized.set(field,raw);
  }
  if (!normalized.has('location') && normalized.has('geoId')) {
    const place = ['Morocco','Worldwide'].find(name => geoId(name) === normalized.get('geoId'));
    if (place) normalized.set('location',place);
  }
  if (normalized.has('geoId') && normalized.get('geoId') !== geoId(normalized.get('location'))) return '';
  normalized.sort();
  if (!normalized.has('keywords') || !normalized.has('location') || normalized.get('sortBy') !== 'DD') return '';
  if ([...params.keys()].some(k => k.startsWith('f_') && !['f_TPR','f_WT'].includes(k))) return '';
  return root + '/jobs/search/?' + normalized;
}

export function linkedInQueries(preferences) {
  const site = 'site:linkedin.com/jobs/view';
  const local = preferences.location.replace(/\s*(?:and|et|,)\s*(?:remote|télétravail|à distance).*$/i,'').trim() || 'Morocco';
  const region = /^(?:morocco|maroc)$|remote|distance|télétravail/i.test(preferences.location) ? 'Morocco Maroc' : preferences.location || 'Morocco Maroc';
  const queries = searchQueries({...preferences, jobSite:'linkedin',includeEmployerSites:false});
  return [false, ...(preferences.includeReview === false ? [] : [true])].flatMap(review => queries.map(query => {
    const remote = query.endsWith('remote Morocco worldwide EMEA ' + site);
    const suffix = (remote ? 'remote Morocco worldwide EMEA' : region) + ' ' + site;
    const keywords = query.endsWith(suffix) ? query.slice(0,-suffix.length).trim() : query.replace(site,'').trim();
    const url = new URL('/jobs/search/',root);
    url.searchParams.set('keywords',keywords);
    const place = remote ? 'Worldwide' : local;
    url.searchParams.set('location', place);
    if (geoId(place)) url.searchParams.set('geoId', geoId(place));
    url.searchParams.set('sortBy','DD');
    if (!review) url.searchParams.set('f_TPR','r' + preferences.maxAgeDays * 86400);
    if (remote) url.searchParams.set('f_WT','2');
    return { type:'listing',url:url.href,review,remote };
  }));
}

// Use the same Morocco and junior-remote evidence checks as the existing
// browser search for this profile, independently of the Indeed-only setting.
export function linkedInScope(job, preferences, task) {
  if (!wantsEntryLevel(preferences.level) || !/^(?:morocco|maroc)(?:\s*(?:and|et|,)\s*(?:remote|télétravail|à distance).*)?$/i.test(preferences.location.trim())) return { allowed:true };
  return indeedScopeDecision(job, { indeedLocalSearch:!task.remote, allowRemote:/remote|télétravail|distance/i.test(preferences.location) });
}
