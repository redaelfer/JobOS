// Runs in the isolated world of the one search tab. Return only posting
// identifiers, navigation state and posting dates. Never read session storage.
export function readLinkedInPage(task) {
  const here = new URL(location.href), expected = new URL(task.url);
  const wrong = { attention: 'wrong_page' };
  if (here.origin !== 'https://www.linkedin.com' || here.origin !== expected.origin) return wrong;
  const visible = el => !el.closest('[hidden],[aria-hidden="true"],[inert]') && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  const shown = selectors => [...document.querySelectorAll(selectors)].filter(visible);
  const text = el => (el?.innerText || '').replace(/\s+/g, ' ').trim();
  const notices = [document.title, ...shown('h1,[role=alert],[role=dialog] h2,main > pre').map(text)].join('\n');
  if (/too many requests|rate limit (?:reached|exceeded)|commercial use limit|limite d.utilisation|trop de requêtes|^429\b/im.test(notices)) return { attention: 'rate_limit' };
  if (/^\/(?:checkpoint|challenge|security-verification|captcha)/i.test(here.pathname)
    || /additional verification required|security check|verify (?:you|your)|quick security|access denied|unusual activity|contrôle de sécurité|vérification de sécurité|vérifiez votre identité/i.test(notices)
    || shown('iframe[src*="captcha"],iframe[src*="challenge"],#captcha-internal').length) return { attention: 'verification' };
  if (/^\/(?:login|signup|uas\/login|authwall|start\/join)/i.test(here.pathname)
    || /sign in to linkedin|connexion à linkedin|join linkedin|connectez-vous|se connecter à linkedin/i.test(notices)
    || shown('input[type="password"],nav a[href*="/login"],.authwall,.contextual-sign-in-modal,.authwall-join-form').length) return { attention: 'sign_in' };
  const main = document.querySelector('main,[role="main"]') || document.body;
  if (!main) return {};
  const view = /^\/jobs\/view\/(?:[^/]+-)?([1-9]\d{0,19})\/?$/;
  if (task.type === 'listing') {
    if (!/^\/jobs\/(?:search|search-results)\/?$/.test(here.pathname)) return wrong;
    // The signed-in search-results layout often drops the text location.
    // Accept the requested geographic ID, or verify the visible location.
    const place = expected.searchParams.get('location'), geo = expected.searchParams.get('geoId');
    const normalize = value => value.trim().toLowerCase().replace(/^maroc$/, 'morocco').replace(/^monde entier$/, 'worldwide');
    const selected = shown('[aria-label^="Location "],[aria-label^="Lieu "],[aria-label^="Localisation "]')
      .find(el => el.matches('button,[role=button]'));
    const displayed = selected?.getAttribute('aria-label').replace(/^(?:Location|Lieu|Localisation)\s+/i,'');
    if (geo && here.searchParams.has('geoId') && here.searchParams.get('geoId') !== geo) return wrong;
    // On the current signed-in page the Remote control can be represented
    // by a rewritten filter. Require visual confirmation, never assume that
    // dropping a filter is safe. The geography can still be narrowed.
    const remoteRequested = expected.searchParams.get('f_WT') === '2';
    const remoteSelected = remoteRequested && shown('input[type="checkbox"]:checked').some(el =>
      /^(?:remote|à distance|télétravail|عن بعد)$/i.test(text(el.parentElement)));
    // Navigating to the signed-in layout rewrites the URL before the filter
    // chips have loaded. Wait for the rendered Remote checkbox. On timeout
    // this page goes to manual review, never into the matching offers.
    if (remoteRequested && !here.searchParams.has('f_WT') && here.pathname.startsWith('/jobs/search-results') && !remoteSelected) return {};
    const narrowed = remoteSelected && geo && here.searchParams.get('geoId') === geo &&
      normalize(place) === 'worldwide' && displayed && normalize(displayed) === 'morocco';
    if (geo && displayed && normalize(displayed) !== normalize(place) && !narrowed) return wrong;
    const rewritten = remoteSelected && !here.searchParams.has('f_WT') && here.pathname.startsWith('/jobs/search-results');
    if (rewritten) {
      here.searchParams.set('f_WT','2');
      here.searchParams.delete('f_SAL');
    }
    if (!here.searchParams.has('location') || (geo && !here.searchParams.has('geoId'))) {
      const match = geo && here.searchParams.get('geoId') === geo || displayed && normalize(displayed) === normalize(place)
        || shown('input[id*="jobs-search-box-location"],input[aria-label*="location" i],input[aria-label*="lieu" i]').some(el => normalize(el.value) === normalize(place));
      if (!match) return {};
      if (!here.searchParams.has('location')) here.searchParams.set('location',place);
      if (geo && !here.searchParams.has('geoId')) here.searchParams.set('geoId',geo);
    }
    // Do not pass tracking, preview, or other personal parameters to JobOS.
    const url = new URL('/jobs/search/', here.origin);
    for (const [key,value] of here.searchParams) {
      if ((geo && key === 'geoId') || key.startsWith('f_') || ['location','keywords','sortBy','start'].includes(key)) url.searchParams.append(key,value);
    }
    const root = document.querySelector('.jobs-search-results-list,.scaffold-layout__list,.jobs-search-results__list,[data-testid="jobs-search-results-list"]') || main;
    const ids = new Set();
    // On the new layout each button and a child repeat the same ID. The
    // only /jobs/view/ link can belong to the selected preview on the right.
    const cards = root.querySelectorAll('[componentkey^="job-card-component-ref-"]');
    for (const el of cards.length ? cards : root.querySelectorAll('[data-occludable-job-id],[data-job-id],a[href*="/jobs/view/"],a[href*="currentJobId="]')) {
      if (el.closest('aside,nav,footer,[hidden],.jobs-details,.jobs-search__job-details--container,[data-view-name="job-details"],[class*="recommendation"],[class*="similar-job"]')) continue;
      let id = el.getAttribute('componentkey')?.match(/^job-card-component-ref-([1-9]\d{0,19})$/)?.[1] || el.dataset.occludableJobId || el.dataset.jobId;
      if (!id && el.href) {
        const target = new URL(el.href, here.href);
        if (target.origin !== here.origin || target.username || target.password) continue;
        id = target.pathname.match(view)?.[1];
        if (!id && /^\/jobs\/(?:search|search-results)\/?$/.test(target.pathname) && el.closest('li,[role=listitem],[data-view-name*="job-card"]')) id = target.searchParams.get('currentJobId');
      }
      if (/^[1-9]\d{0,19}$/.test(id || '')) ids.add(id);
    }
    const empty = /no (?:matching |search )?(?:jobs|results)(?: found| match| for| available)?\b|aucun(?:e)? (?:offre|résultat|emploi)|nous n.avons trouvé aucune/i;
    if (!ids.size && !shown('main h1,main h2,main h3,[role=status],.jobs-search-no-results-banner,.jobs-search-results-list__text').some(el => empty.test(text(el)))) return {};
    const offset = Number(expected.searchParams.get('start') || 0);
    const page = Math.floor(offset / 25) + 1;
    const next = shown('button,a[aria-label],a[rel=next],.artdeco-pagination__button--next').find(el => {
      if (el.matches(':disabled,[aria-disabled=true]') || el.closest('aside,.jobs-details,[data-view-name="job-details"]')) return false;
      return el.matches('a[rel=next],.artdeco-pagination__button--next') || /^(?:next(?: page)?|suivant(?:e)?|page suivante)$/i.test(el.getAttribute('aria-label') || text(el)) ||
        new RegExp('^(?:(?:go to|aller à la) )?page ' + (page + 1) + '$','i').test(el.getAttribute('aria-label'));
    });
    const more = new URL(expected);
    more.searchParams.set('start', String(offset + 25));
    return { ready:true, limitedRemote:!!(narrowed || rewritten), url:url.href, links:[...ids].map(id => here.origin + '/jobs/view/' + id + '/'), nextUrl:next && ids.size ? more.href : '' };
  }
  const id = here.pathname.match(view)?.[1];
  if (!id || id !== expected.pathname.match(view)?.[1] || here.searchParams.getAll('currentJobId').some(value => value !== id)) return wrong;
  const card = main.querySelector('.job-details-jobs-unified-top-card,.jobs-unified-top-card,.top-card-layout,[data-testid="job-details"]') || main;
  const heading = card.querySelector('h1');
  const remote = [...card.querySelectorAll('button,span,[data-testid="workplace-type"]')].some(el =>
    visible(el) && !el.closest('li,aside,nav,#job-details,.jobs-description__content,[data-view-name="job-description"]') &&
    /^(?:remote|télétravail|à distance|عن بعد)$/i.test(text(el)));
  const metadata = [...card.querySelectorAll('time,.job-details-jobs-unified-top-card__primary-description-container,.jobs-unified-top-card__subtitle-primary-grouping,p,span')]
    .filter(el => visible(el) && !el.closest('li,aside,nav,#job-details,.jobs-description__content,[data-view-name="job-description"],[data-testid="job-description"],[class*="similar-job"]')
      && (!heading || (heading.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)));
  const iso = metadata.find(el => el.matches('time[datetime]') && /^\d{4}-\d{2}-\d{2}/.test(el.dateTime))?.dateTime;
  const relative = /(?:\d+|an?)\s+(?:minute|hour|day|week|month|year)s? ago|il y a (?:\d+|une?) (?:minute|heure|jour|semaine|mois|an)s?|قبل [0-9٠-٩۰-۹]+ [\u0600-\u06FF]+/i;
  const postedAt = iso || metadata.map(text).filter(s => s.length < 300).map(s => s.match(relative)?.[0]).find(Boolean) || '';
  return { url:expected.href, postedAt, remote, detail:true };
}
