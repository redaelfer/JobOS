import http from 'node:http';
import { indeedBrowser, linkedInBrowser, indeedNavigation } from './lib/indeed-browser.js';
import { indeedScope } from './lib/indeed-policy.js';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, extname, dirname, join } from 'node:path';
import { employerInbox, preservePostingContacts } from './lib/employer-inbox.js';
import { offerLanguage } from './public/offer-language.js';
import { openStore } from './lib/store.js';
import { studentDefaults, internshipKind } from './lib/student.js';
import { setupLocalSearch, ensureLocalSearch } from './lib/local-search.js';
import { clean, validateJob, matchJob, jobUrl } from './lib/domain.js';
import { extractEmailJobs, pollMailbox, mailboxConfigured } from './lib/email.js';
import { extractResume } from './lib/resume.js';
import { createAIBackend } from './lib/ai.js';
import { credentialStore, publicAI, updateAIConfig, validateModel } from './lib/ai-config.js';
import { setupLocalModel, listLocalModels } from './lib/local-models.js';
import { searchPreferences, hydrateSavedJobs } from './lib/discovery.js';
import { outsideEntryLevel } from './lib/search-policy.js';
import { performAutomatedScan } from './lib/automation.js';
import { buildOpportunities } from './lib/opportunities.js';
import { availabilityReport, browserReviewStep, closeUnavailableJobs, startAvailabilityCheck, startBrowserReview } from './lib/availability.js';
import { automationPreferences, preferenceFingerprint } from './lib/profile.js';
import { cvWorkspace, validateTailoring, validateLatex, starterLatex, sourceHash, tailoringFailure, reportCvChanges } from './lib/tailoring.js';
import { createHash } from 'node:crypto';
import { scanSites } from './lib/job-sites.js';
import { validateTailoringAnalysis, tailoringAnalysisVersion } from './lib/tailoring-analysis.js';
const root = fileURLToPath(new URL('./public/', import.meta.url));
export function createApp({ student = false, dbPath = resolve('data/jobos.sqlite'), cvPath = resolve('main.tex'), artifactRoot = resolve('data/applications'), latexCompiler, tailorer, analyzer, ranker, searcher, researcher, hydrator = hydrateSavedJobs, statusChecker, credentialsPath = dbPath === ':memory:' ? null : join(dirname(dbPath), 'ai-credentials.json'), aiFactory = createAIBackend, aiOptions = {}, localSetup = setupLocalModel, localModels = listLocalModels, searchSetup = setupLocalSearch, searchReady = ensureLocalSearch, availabilityFetcher, credentialEnv = process.env } = {}) {
  const store = openStore(dbPath, student ? studentDefaults : {});
  aiOptions = { linkedinTiming: {}, ...aiOptions };
  const credentials = credentialStore(credentialsPath, credentialEnv);
  const aiSnapshot = () => publicAI(store.get('settings', 'main').ai, credentials);
  const backend = (config = store.get('settings', 'main').ai) => { const provider = aiFactory(config, credentials, aiOptions); return { ...provider, status: statusChecker || provider.status, tailor: tailorer || provider.tailor, analyzeTailoring: analyzer || provider.analyzeTailoring, rank: ranker || provider.rank, search: searcher || provider.search, research: researcher || provider.research }; };
  const prepareSearch = async progress => {
    const ai = aiSnapshot();
    if (ai.provider !== 'codex' && ai.searchProvider === 'searxng') await searchReady(ai.searchBaseUrl, progress);
  };
  const cv = cvWorkspace(cvPath, artifactRoot, latexCompiler);
  let polling = false, mailbox = { configured: mailboxConfigured(), lastCheck: null, error: null };
  let activeRun = false;
  const waitingForModel = () => student && !store.get('settings', 'main').studentModelReady;
  const workflowBusy = () => activeRun || linkedin.active() || indeed.active();
  const employers = employerInbox(store, backend, workflowBusy, waitingForModel);
  function enableStudentResearch(ai) {
    const settings = store.get('settings', 'main');
    store.put('settings', { ...settings, ...(ai ? { ai } : {}), studentModelReady: true });
    for (const task of store.list('employerQueue')) {
      if (task.status === 'waiting_model') store.put('employerQueue', { ...task, status: 'pending' });
    }
    employers.schedule();
  }
  const browserOptions = {
    saveJob(job, runId) {
      const result = ingest(job);
      if (result.created) employers.enqueue(result.job, runId);
      return result;
    },
    isExcluded: job => isExcluded(job),
    busy: () => activeRun || availabilityReport(store)?.status === 'running',
    changed: () => employers.schedule()
  };
  const indeed = indeedBrowser(store, browserOptions), linkedin = linkedInBrowser(store, browserOptions);
  const pendingBrowser = () => linkedin.pending() || indeed.pending();
  const postingId = url => createHash('sha256').update(jobUrl(url)).digest('hex');
  const dismissedUrls = () => store.list('dismissedJobs').map(record => record.url);
  const isDismissed = job => { const url = typeof job === 'string' ? job : job?.url; return !!url && (!!store.get('dismissedJobs', postingId(url)) || store.list('dismissedJobs').some(record => jobUrl(record.url) === jobUrl(url))); };
  // Closing is reversible. Derive exclusions from the current stages, separate
  // from permanent deletion records. Late provider results consult the same set.
  let excludedCache;
  function excludedPostings() {
    return excludedCache ??= new Set([...dismissedUrls(), ...store.list('jobs').filter(j => j.expiredAt || j.stage === 'Closed').map(j => j.url)].filter(Boolean).map(jobUrl));
  }
  const isExcluded = job => !!job.expiredAt || job.stage === 'Closed' || (!!job.url && excludedPostings().has(jobUrl(job.url)));
  function updateAlert(job) {
    const settings = store.get('settings', 'main');
    if (job.expiredAt || job.stage === 'Closed' || outsideEntryLevel(job, settings.searchLevel)) return;
    const existing = store.list('alerts').find(a => a.jobId === job.id);
    const match = matchJob(job, settings);
    if (existing) store.put('alerts', { ...existing, title: job.title, company: job.company });
    else if (match.matched) store.put('alerts', { jobId: job.id, title: job.title, company: job.company, read: false, reasons: match.reasons, createdAt: new Date().toISOString() });
  }
  function ingest(input) {
    const metadata = Object.fromEntries(['verification', 'evidence', 'postedAt', 'sourceCheckedAt', 'discoveryBucket', 'availabilityStatus', 'availabilityEvidence', 'discoveryProvider', 'discoveryModel'].filter(key => key in input).map(key => [key, clean(input[key], key === 'evidence' ? 2000 : 300)]));
    if (input.postingUrl && jobUrl(input.postingUrl) === jobUrl(input.url)) metadata.postingUrl = indeedNavigation(input.postingUrl);
    const job = { ...validateJob(input), ...metadata };
    if (isDismissed(job)) return { job: null, created: false, skipped: true, reason: 'You previously deleted this posting. It will not be added again.' };
    const existing = job.url && store.list('jobs').find(j => j.url && jobUrl(j.url) === job.url);
    if (existing) {
      if (existing.expiredAt) return { job: existing, created: false, skipped: true, reason: 'This posting is in your Expired archive.' };
      if (existing.stage === 'Closed') return { job: existing, created: false, skipped: true, reason: 'You closed this posting. Reopen it in Applications to see it again.' };
      if (input.descriptionVerified || (['LinkedIn email', 'Codex LinkedIn search', 'Codex employer search', 'AI LinkedIn search', 'AI employer search'].includes(existing.source) && job.source === 'LinkedIn extension') || (['Codex LinkedIn search', 'Codex employer search', 'AI LinkedIn search', 'AI employer search', 'Codex Indeed search', 'AI Indeed search'].includes(existing.source) && ['Codex LinkedIn search', 'Codex employer search', 'AI LinkedIn search', 'AI employer search', 'Codex Indeed search', 'AI Indeed search'].includes(job.source) && !existing.description && job.description)) {
        const enriched = store.put('jobs', { ...existing, ...metadata, title: job.title, company: job.company, location: job.location || existing.location, description: job.description || existing.description, lastSeenAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
        updateAlert(enriched);
        return { job: enriched, created: false, updated: true };
      }
      const detailsChanged = Object.entries(metadata).some(([key, value]) => key !== 'sourceCheckedAt' && value !== (existing[key] || ''));
      const refreshed = input.verification || input.sourceCheckedAt ? store.put('jobs', { ...existing, ...metadata, ...(input.verification ? { lastSeenAt: new Date().toISOString() } : {}), ...(detailsChanged ? { updatedAt: new Date().toISOString() } : {}) }) : existing;
      return { job: refreshed, created: false };
    }
    const now = new Date().toISOString();
    const created = store.put('jobs', { ...job, createdAt: now, detectedAt: now, updatedAt: now, ...(input.verification ? { lastSeenAt: now } : {}) });
    if (created.stage === 'Closed') excludedCache = undefined;
    updateAlert(created);
    return { job: created, created: true };
  }
  const opportunities = () => buildOpportunities({ jobs: store.list('jobs'), rankings: store.list('rankings'), pendingEmployers: store.list('employerQueue').filter(t => ['pending', 'waiting_model'].includes(t.status)).map(t => t.name), companies: store.list('companies'), contacts: store.list('contacts'), settings: store.get('settings', 'main') });
  async function checkMail() {
    if (polling) return { busy: true };
    polling = true;
    try { const imported = await pollMailbox(ingest); mailbox = { configured: true, lastCheck: new Date().toISOString(), error: null }; return { imported }; }
    catch (e) { mailbox.error = mailboxConfigured() ? 'Mailbox check failed. Check your IMAP settings and connection.' : e.message; throw new Error(mailbox.error); }
    finally { polling = false; }
  }
  const server = http.createServer(async (req, res) => {
    const send = (status, value) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); };
    try {
      const allowedHosts = [`127.0.0.1:${server.address().port}`, `localhost:${server.address().port}`];
      if (!allowedHosts.includes(req.headers.host)) return send(403, { error: 'Invalid host.' });
      const origin = req.headers.origin;
      const local = !origin || allowedHosts.some(h => origin === `http://${h}`);
      const extension = /^chrome-extension:\/\/[a-p]{32}$/.test(origin || '');
      if (!local && !extension) return send(403, { error: 'Origin not allowed.' });
      if (extension) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-JobOS-Token, X-JobOS-Review, X-JobOS-Search'); res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS'); }
      const url = new URL(req.url, `http://${req.headers.host}`), path = url.pathname;
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
      if (extension && !['/api/capture', '/api/availability-check/browser', '/api/indeed/browser', '/api/linkedin/browser'].includes(path)) return send(403, { error: 'Extension access is limited to capture, search and posting reviews.' });
      let body = {};
      if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
        if (!req.headers['content-type']?.startsWith('application/json')) return send(415, { error: 'JSON required.' });
        let raw = ''; for await (const chunk of req) { raw += chunk; if (Buffer.byteLength(raw) > (path === '/api/resume' ? 3000000 : 1500000)) { send(413, { error: 'Request too large.' }); return; } }
        try { body = JSON.parse(raw || '{}'); } catch { return send(400, { error: 'Invalid JSON.' }); }
        if (!body || Array.isArray(body) || typeof body !== 'object') return send(400, { error: 'JSON object required.' });
      }
      if (path === '/api/indeed/browser' && req.method === 'POST') return send(200, indeed.step(req.headers['x-jobos-search'], body));
      if (path === '/api/linkedin/browser' && req.method === 'POST') return send(200, linkedin.step(req.headers['x-jobos-search'], body));
      if (path === '/api/availability-check/browser' && req.method === 'POST') return send(200, browserReviewStep(store, req.headers['x-jobos-review'], body));
      if (['/api/availability-check/expire', '/api/availability-check/close'].includes(path) && req.method === 'POST') {
        if (req.headers['x-jobos-token'] !== store.get('settings', 'main').token) return send(401, { error: 'JobOS token required to close offers.' });
        const result = closeUnavailableJobs(store, body, path.endsWith('/expire'));
        if (result.expired || result.closed) excludedCache = undefined;
        return send(200, result);
      }
      if (path === '/api/availability-check' && req.method === 'POST') {
        if (req.headers['x-jobos-token'] !== store.get('settings', 'main').token) return send(401, { error: 'JobOS token required to check saved offers.' });
        if (linkedin.active() || indeed.active()) return send(409, { error: 'Pause the browser search before starting a posting review.' });
        if (body.mode === 'browser') return send(202, startBrowserReview(store));
        return send(202, startAvailabilityCheck(store, availabilityFetcher));
      }
      if (path === '/api/student/health' && req.method === 'GET' && student) return send(200, { edition: 'JobOS-Student' });
      if (path === '/api/state' && req.method === 'GET') {
        pendingBrowser(); // Detect a disconnected controller and release its workflow lock.
        const jobs = store.list('jobs');
        if (student) for (const job of jobs) job.internshipKind = internshipKind(job);
        const level = store.get('settings', 'main').searchLevel;
        const hiddenAlertIds = new Set(jobs.filter(j => j.expiredAt || j.stage === 'Closed' || outsideEntryLevel(j, level)).map(j => j.id));
        return send(200, { ...(student ? { student: true, waitingEmployers: store.list('employerQueue').filter(t => t.status === 'waiting_model').length } : {}), availabilityCheck: availabilityReport(store), employerLookupsPending: store.list('employerQueue').filter(t => t.status === 'pending').length, ai: aiSnapshot(), modelDownloads: store.list('modelDownloads').slice(0, 1), jobs, dismissedJobUrls: dismissedUrls(), contacts: store.list('contacts'), reminders: store.list('reminders'), alerts: store.list('alerts').filter(a => !hiddenAlertIds.has(a.jobId)), settings: store.get('settings', 'main'), mailbox, rankings: store.list('rankings').slice(0, 10), searches: store.list('searches').slice(0, 5), companies: store.list('companies'), scans: store.list('scans').slice(0, 10), opportunities: opportunities(), tailorings: store.list('tailorings').slice(0, 20).map(({ latex, email, changes, questions, analysis, ...run }) => run) });
      }
      if (path === '/api/opportunities' && req.method === 'GET') {
        const feed = opportunities();
        return send(200, { ...feed, items: feed.items.filter(item => item.stage !== 'Closed') });
      }
      if (path === '/api/resume' && req.method === 'POST') {
        const resume = await extractResume(body);
        store.put('settings', { ...store.get('settings', 'main'), resume: resume.text, resumeFilename: resume.filename });
        return send(200, { ...resume, characters: resume.text.length });
      }
      if (path.startsWith('/api/ai/')) {
        if (req.headers['x-jobos-token'] !== store.get('settings', 'main').token) return send(401, { error: 'JobOS token required for AI settings.' });
        if (path === '/api/ai/config' && req.method === 'GET') return send(200, aiSnapshot());
        if (path === '/api/ai/config' && req.method === 'PUT') {
          if (workflowBusy()) return send(409, { error: 'Wait for the current AI workflow or model download before changing providers.' });
          if ((origin && !body.expectedRevision) || ('expectedRevision' in body && body.expectedRevision !== aiSnapshot().revision)) return send(409, { error: 'AI settings changed or this page is outdated. Reload saved settings in AI models before saving.' });
          const settings = store.get('settings', 'main'), config = updateAIConfig(settings.ai, body);
          credentials.save(body.keys, body.clearKeys); store.put('settings', { ...settings, ai: config, ...(student ? { studentModelReady: false } : {}) });
          return send(200, aiSnapshot());
        }
        if (path === '/api/ai/models' && req.method === 'GET') return send(200, { models: await backend().models() });
        if (path === '/api/ai/local/models' && req.method === 'GET') return send(200, { models: await localModels() });
        const downloadId = path.match(/^\/api\/ai\/local\/download\/([^/]+)$/)?.[1];
        if (downloadId && req.method === 'GET') { const run = store.get('modelDownloads', downloadId); return send(run ? 200 : 404, run || { error: 'Download not found.' }); }
        if (path === '/api/ai/local/select' && req.method === 'POST') {
          if (workflowBusy()) return send(409, { error: 'Wait for the current workflow or download before selecting a model.' });
          const model = validateModel(body.model);
          if ('expectedRevision' in body && body.expectedRevision !== aiSnapshot().revision) return send(409, { error: 'AI settings changed. Reload saved settings before selecting a model.' });
          activeRun = true;
          try {
            const installed = await localModels();
            if (!installed.some(item => item.name === model || item.name === model + ':latest')) throw new Error('Download this model before using it.');
            const settings = store.get('settings', 'main');
            store.put('settings', { ...settings, ...(student ? { studentModelReady: false } : {}), ai: updateAIConfig(settings.ai, { provider: 'ollama', model, baseUrl: 'http://127.0.0.1:11434' }) });
            return send(200, aiSnapshot());
          } finally { activeRun = false; employers.schedule(); }
        }
        if (path === '/api/ai/search/local/setup' && req.method === 'POST') {
          if (workflowBusy()) return send(409, { error: 'Wait for the current AI workflow or setup to finish.' });
          activeRun = true;
          let run = store.put('modelDownloads', { status: 'running', tool: 'searxng', model: 'SearXNG', phase: 'Preparing local web search', createdAt: new Date().toISOString() });
          Promise.resolve().then(() => searchSetup(phase => { run = store.put('modelDownloads', { ...run, phase }); })).then(() => store.put('modelDownloads', { ...run, status: 'completed', phase: 'Local SearXNG is ready. Select Local model + local search, then Test live search.', completedAt: new Date().toISOString() })).catch(error => store.put('modelDownloads', { ...run, status: 'failed', error: /Start Docker Desktop/.test(error.message) ? 'Start Docker Desktop, then retry Install / start local search in AI models.' : 'Local search setup could not finish. Check Docker Desktop, port 8888 and LOCAL-SETUP.md.', completedAt: new Date().toISOString() })).finally(() => { activeRun = false; employers.schedule(); });
          return send(202, { id: run.id, status: run.status });
        }
        if (['/api/ai/test', '/api/ai/search-test'].includes(path) && req.method === 'POST') {
          if (workflowBusy()) return send(409, { error: 'Wait for the current AI workflow before testing a model.' });
          if ('expectedRevision' in body && body.expectedRevision !== aiSnapshot().revision) return send(409, { error: 'AI settings changed. Reload saved settings in AI models before testing.' });
          activeRun = true;
          try {
            const result = path === '/api/ai/search-test' ? await backend().testSearch() : await backend().status('rank', true);
            if (student && path === '/api/ai/test' && result.ready) enableStudentResearch();
            return send(200, result);
          } finally { activeRun = false; employers.schedule(); }
        }
        if (path === '/api/ai/local/setup' && req.method === 'POST') {
          const guided = student && body.studentSetup === true;
          if (guided && (body.model !== 'qwen3:4b' || !body.expectedRevision)) throw new Error('Use the student setup button to install Qwen.');
          if (workflowBusy()) return send(409, { error: 'An AI workflow or model download is already running.' });
          if ('expectedRevision' in body && body.expectedRevision !== aiSnapshot().revision) return send(409, { error: 'AI settings changed. Reload saved settings before downloading.' });
          const profile = aiSnapshot().profiles.ollama;
          const model = validateModel(body.model ?? profile.model);
          if (/cloud/i.test(model)) throw new Error('Choose a downloaded local model, not a cloud model.');
          if (body.model === undefined && profile.baseUrl !== 'http://127.0.0.1:11434') throw new Error('Portable setup uses http://127.0.0.1:11434. Set that local address first.');
          activeRun = true;
          let run = store.put('modelDownloads', { status: 'running', studentSetup: guided, phase: guided ? 'Préparation d’Ollama' : 'Preparing local Ollama', model, createdAt: new Date().toISOString() });
          const progress = phase => { run = store.put('modelDownloads', { ...run, phase }); };
          Promise.resolve().then(async () => {
            if (guided) await employers.wait();
            const installed = guided && await localModels().catch(() => []);
            if (!installed || !installed.some(item => item.name === model)) await localSetup(model, progress);
            if (guided) {
              progress('Vérification du modèle local…');
              const config = updateAIConfig(store.get('settings', 'main').ai, { provider: 'ollama', model, baseUrl: 'http://127.0.0.1:11434' });
              const result = await backend(config).status('rank', true);
              if (!result.ready) throw new Error('Local model test failed');
              enableStudentResearch(config);
            }
            store.put('modelDownloads', { ...run, status: 'completed', phase: guided ? 'Ollama et Qwen sont prêts.' : 'Download complete. Refresh installed models, click Use this model, then Test saved model.', completedAt: new Date().toISOString() });
          }).catch(() => store.put('modelDownloads', { ...run, status: 'failed', completedAt: new Date().toISOString(), error: guided ? 'Installation ou test interrompu. Vérifiez la connexion, la mémoire et l’espace disque, puis réessayez.' : 'Local setup could not finish. Check available disk space/network, install Ollama from its official site if needed, then retry.' })).finally(() => { activeRun = false; employers.schedule(); });
          return send(202, { id: run.id, status: run.status });
        }
        return send(404, { error: 'AI endpoint not found.' });
      }
      if (path.startsWith('/api/codex/')) {
        if (req.headers['x-jobos-token'] !== store.get('settings', 'main').token) return send(401, { error: 'JobOS token required for AI workflow endpoints.' });
        if (path === '/api/codex/cv-source' && req.method === 'GET') return send(200, await cv.load());
        if (path === '/api/codex/cv-source' && req.method === 'PUT') return send(200, await cv.save(body.source, body.expectedHash));
        if (path === '/api/codex/cv-source/starter' && req.method === 'POST') {
          const master = await cv.load(); if (master.exists) return send(409, { error: 'main.tex already exists. Reload or edit it instead.' });
          return send(201, await cv.save(starterLatex(store.get('settings', 'main').resume), master.hash));
        }
        if (path === '/api/codex/tailor' && req.method === 'POST') {
          if (workflowBusy()) return send(409, { error: 'An AI workflow or model download is already running. Wait for it to finish.' });
          if (body.analysisOnly !== undefined && typeof body.analysisOnly !== 'boolean') throw new Error('Choose whether to analyze the offer or generate a draft.');
          if (body.analysisId !== undefined && (typeof body.analysisId !== 'string' || body.analysisId.length > 80)) throw new Error('Invalid offer analysis reference.');
          const job = store.get('jobs', body.jobId); if (!job || job.description.length < 40) throw new Error('Choose a saved opportunity with a full description.');
          const master = await cv.load(); if (!master.exists) throw new Error('Add and save your main.tex CV first.');
          const source = validateLatex(master.source), resume = '';
          if (source.length + resume.length + job.description.length > 160000) throw new Error('The CV and job input are too long. Shorten the master CV or job description.');
          const language = body.language || offerLanguage(job); if (!['English', 'French'].includes(language)) throw new Error('Choose English or French.');
          const recipientEmail = clean(body.recipientEmail, 254), recipientName = clean(body.recipientName, 200);
          if (recipientEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) throw new Error('Enter a valid recipient email, or leave it blank.');
          const ai = backend(), ready = await ai.status('tailor'); if (!ready.ready) return send(503, { error: ready.message });
          if (workflowBusy()) return send(409, { error: 'An AI workflow is already running.' }); activeRun = true;
          const analysisOnly = body.analysisOnly === true, input = { source, resume, job, language, recipientName };
          const cached = body.analysisId ? store.get('tailorings', body.analysisId) : null;
          const reusable = ['completed', 'failed'].includes(cached?.status) && cached.analysisReady && cached.analysisVersion === tailoringAnalysisVersion && cached.jobId === job.id && cached.language === language && cached.sourceHash === master.hash && cached.resumeHash === sourceHash(resume) && cached.jobUpdatedAt === job.updatedAt && cached.provider === ai.provider && cached.model === ai.model;
          let run = store.put('tailorings', { provider: ai.provider, model: ai.model, providerLabel: ai.providerLabel, mode: analysisOnly ? 'analysis' : 'draft', phase: 'Reading the offer and identifying CV/email priorities', jobId: job.id, title: job.title, company: job.company, language, recipientEmail, recipientName, templateLocked: true, sourceHash: master.hash, resumeHash: sourceHash(resume), jobUpdatedAt: job.updatedAt, createdAt: new Date().toISOString(), status: 'running' });
          Promise.resolve().then(async () => {
            await employers.wait();
            const analysis = reusable ? cached.analysis : validateTailoringAnalysis(await ai.analyzeTailoring(input), input);
            run = store.put('tailorings', { ...run, analysis, analysisReady: true, analysisVersion: tailoringAnalysisVersion, ...(reusable ? { analysisFromId: cached.id } : {}), phase: analysisOnly ? 'Offer analysis ready to review' : 'Writing the CV and email using the offer analysis' });
            if (analysisOnly) return store.put('tailorings', { ...run, status: 'completed', completedAt: new Date().toISOString() });
            const output = await ai.tailor({ ...input, analysis });
            const result = reportCvChanges(validateTailoring(output, source), source, language); const files = await cv.savePackage(run.id, result, recipientEmail);
            store.put('tailorings', { ...run, ...result, ...files, status: 'completed', completedAt: new Date().toISOString() });
          }).catch(error => store.put('tailorings', { ...run, status: 'failed', completedAt: new Date().toISOString(), ...tailoringFailure(error) })).finally(() => { activeRun = false; employers.schedule(); });
          return send(202, { id: run.id, status: run.status });
        }
        const tailoringMatch = path.match(/^\/api\/codex\/tailor\/([^/]+)(?:\/files\/([^/]+))?$/);
        if (tailoringMatch) {
          const [, id, file] = tailoringMatch, run = store.get('tailorings', id); if (!run) return send(404, { error: 'CV draft not found.' });
          if (file && req.method === 'GET') {
            if (run.status !== 'completed' || !run.files?.includes(file)) return send(404, { error: 'File not found.' });
            const text = await cv.readPackageFile(id, file); res.writeHead(200, { 'Content-Type': file === 'main.pdf' ? 'application/pdf' : 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${file}"` }); return res.end(text);
          }
          if (!file && req.method === 'GET') return send(200, { ...run, stale: run.sourceHash !== (await cv.load()).hash || run.resumeHash !== sourceHash('') || run.jobUpdatedAt !== store.get('jobs', run.jobId)?.updatedAt });
          if (!file && req.method === 'PUT') {
            if (workflowBusy()) return send(409, { error: 'Wait for the current AI workflow or model download to finish before updating a draft.' });
            if (run.status !== 'completed') throw new Error('Wait for this draft to finish.');
            if (run.mode === 'analysis') throw new Error('Generate a CV and email from this analysis before editing draft files.');
            let result = validateTailoring({ ...run, latex: body.latex ?? run.latex, email: body.email ?? run.email });
            const recipientEmail = body.recipientEmail === undefined ? run.recipientEmail : clean(body.recipientEmail, 254);
            if (recipientEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) throw new Error('Enter a valid recipient email.');
            activeRun = true;
            try {
              const currentMaster = await cv.load();
              if (currentMaster.hash === run.sourceHash || body.confirmCurrentInputs) result = reportCvChanges(result, currentMaster.source, run.language);
              const files = await cv.savePackage(id, result, recipientEmail);
              const reviewedInputs = body.confirmCurrentInputs === true ? { sourceHash: (await cv.load()).hash, resumeHash: sourceHash(''), jobUpdatedAt: store.get('jobs', run.jobId)?.updatedAt } : {};
              const saved = store.put('tailorings', { ...run, ...result, ...files, ...reviewedInputs, recipientEmail, reviewedAt: new Date().toISOString() });
              return send(200, { ...saved, stale: saved.sourceHash !== (await cv.load()).hash || saved.resumeHash !== sourceHash('') || saved.jobUpdatedAt !== store.get('jobs', saved.jobId)?.updatedAt });
            } finally { activeRun = false; employers.schedule(); }
          }
        }
        if (path === '/api/codex/status' && req.method === 'GET') return send(200, await backend().status());
        const browserScanId = path.match(/^\/api\/codex\/scan\/([^/]+)\/browser$/)?.[1];
        if (browserScanId && req.method === 'POST') {
          const manager = store.get('scans', browserScanId)?.browserLinkedIn ? linkedin : indeed;
          if (body.action === 'stop') return send(200, manager.stop(browserScanId, body));
          if (body.action === 'cancel-retry') return send(200, manager.cancelRetry(browserScanId));
          return send(200, manager.launch(browserScanId, { automatic:body.action === 'retry', initial:body.action === 'initial' }));
        }
        if (path === '/api/codex/scan' && req.method === 'POST') {
          const selectedSite = body.jobSite === undefined ? 'all' : body.jobSite;
          scanSites(selectedSite);
          if (body.includeEmployerSites !== undefined && typeof body.includeEmployerSites !== 'boolean') throw new Error('Employer posting inclusion must be true or false.');
          if (workflowBusy()) return send(409, { error: 'An AI workflow or model download is already running. This scan will not start twice.' });
          if (pendingBrowser()) return send(409, { error: 'Resume or stop the pending browser search first.' });
          const settings = store.get('settings', 'main');
          const browserIndeed = settings.indeedSearchMode !== 'provider' && selectedSite !== 'linkedin';
          const providerSite = browserIndeed ? 'linkedin' : selectedSite;
          const onlyBrowser = browserIndeed && selectedSite === 'indeed';
          const retry = body.retryOf ? store.get('scans', body.retryOf) : null;
          if (body.retryOf && (!retry || !retry.sourceResults?.some(s => s.jobSite === selectedSite && ['failed', 'partial', 'skipped'].includes(s.status)))) throw new Error('Select an incomplete source from a saved search.');
          if (selectedSite === 'linkedin' && settings.linkedinSearchMode !== 'provider') {
            if (availabilityReport(store)?.status === 'running') return send(409, { error: 'Finish the current posting review before searching LinkedIn in Chrome.' });
            store.db.exec('BEGIN');
            try {
              const run = store.put('scans', { jobSite: 'linkedin', includeEmployerSites: false, searchProvider: 'linkedin-browser',
                ...(retry ? { retryOf: retry.id } : {}), newJobIds: [], sourceResults: [], createdAt: new Date().toISOString() });
              linkedin.start(run.id, settings);
              store.db.exec('COMMIT');
              return send(202, { id: run.id, status: 'waiting_browser' });
            } catch (error) { store.db.exec('ROLLBACK'); throw error; }
          }
          const includeEmployerSites = retry ? retry.includeEmployerSites !== false : body.includeEmployerSites !== false;
          const ai = backend(), ready = onlyBrowser ? { ready: true } : await ai.status('scan'); if (!ready.ready && !browserIndeed) return send(503, { error: ready.message });
          if (workflowBusy() || pendingBrowser()) return send(409, { error: 'A search or AI workflow is already running or waiting for your browser.' });
          activeRun = true;
          const priorIds = retry?.newJobIds || [], priorSources = (retry?.sourceResults || []).filter(s => s.jobSite !== selectedSite);
          let run = store.put('scans', { searchProvider: ai.provider === 'codex' ? 'codex' : aiSnapshot().searchProvider, searchBaseUrl: aiSnapshot().searchBaseUrl, provider: ai.provider, model: ai.model, providerLabel: ai.providerLabel, jobSite: selectedSite, includeEmployerSites, ...(retry ? { retryOf: retry.id } : {}), newJobIds: priorIds, sourceResults: priorSources, status: 'running', phase: 'Starting discovery', createdAt: new Date().toISOString() });
          const progress = phase => { run = store.put('scans', { ...run, phase }); };
          const checkpoint = details => { run = store.put('scans', { ...run, ...details, newJobIds: [...new Set([...priorIds, ...(details.newJobIds || [])])], sourceResults: [...priorSources, ...(details.sourceResults || [])] }); };
          const finish = () => { if (browserIndeed) indeed.start(run.id, settings); };
          Promise.resolve().then(() => employers.wait()).then(() => { if (!ready.ready) throw new Error(ready.message || 'LinkedIn search connection unavailable'); return onlyBrowser ? null : prepareSearch(progress); }).then(() => onlyBrowser ? { sourceResults: [], newJobIds: [], savedJobIds: [], warnings: [], technologies: [], closedJobs: [], summary: '' } : performAutomatedScan({
            settings, searchSite: providerSite, includeEmployerSites, knownJobs: store.list('jobs'), ignoredUrls: [...excludedPostings()], isIgnored: isExcluded, search: ai.search, progress, checkpoint,
            saveJob: job => { const result = ingest(job); if (result.created) employers.enqueue(result.job, run.id); return result; }
          })).then(result => { checkpoint({ ...result, status: 'completed', completedAt: new Date().toISOString() }); finish(); })
            .catch(error => { checkpoint({ status: 'failed', newJobIds: run.newJobIds, sourceResults: error.sourceResults || scanSites(providerSite).map(jobSite => ({ jobSite, status: 'failed', error: clean(error.message, 500) })), warnings: [clean(error.message, 500)], closedJobs: [], technologies: run.technologies || [], completedAt: new Date().toISOString(), error: clean(error.message, 500) }); finish(); })
            .finally(() => { activeRun = false; employers.schedule(); });
          return send(202, { id: run.id, status: run.status });
        }
        const scanId = path.match(/^\/api\/codex\/scan\/([^/]+)$/)?.[1];
        if (scanId && req.method === 'GET') { const run = store.get('scans', scanId); return send(run ? 200 : 404, run || { error: 'Scan not found.' }); }
        if (path === '/api/codex/search' && req.method === 'POST') {
          if (workflowBusy()) return send(409, { error: 'An AI workflow or model download is already running. Wait for it to finish.' });
          const preferences = { ...searchPreferences({ indeedOpportunityScope: store.get('settings', 'main').indeedOpportunityScope, ...body }), knownUrls: store.list('jobs').filter(job => !isExcluded(job)).map(job => job.url).filter(Boolean), excludedUrls: [...excludedPostings()] };
          const ai = backend(), ready = await ai.status('search'); if (!ready.ready) return send(503, { error: ready.message });
          if (workflowBusy()) return send(409, { error: 'An AI workflow is already running.' });
          activeRun = true;
          store.put('settings', { ...store.get('settings', 'main'), searchDomains: preferences.domains.join(', '), searchLocation: preferences.location, searchLevel: preferences.level, searchExclude: preferences.exclude, searchMaxAgeDays: preferences.maxAgeDays, searchIncludeReview: preferences.includeReview });
          let run = store.put('searches', { provider: ai.provider, model: ai.model, providerLabel: ai.providerLabel, status: 'running', createdAt: new Date().toISOString(), preferences });
          Promise.resolve().then(() => employers.wait()).then(() => prepareSearch(phase => { run = store.put('searches', { ...run, phase }); })).then(() => ai.search(preferences)).then(result => {
            const jobs = result.jobs.filter(job => !isExcluded(job));
            return store.put('searches', { ...run, ...result, jobs, summary: jobs.length === result.jobs.length ? result.summary : `${jobs.length} opportunities retained after excluding closed or deleted postings.`, status: 'completed', completedAt: new Date().toISOString() });
          }).catch(error => store.put('searches', { ...run, status: 'failed', error: clean(error.message, 500) })).finally(() => { activeRun = false; employers.schedule(); });
          return send(202, { id: run.id, status: run.status });
        }
        const searchMatch = path.match(/^\/api\/codex\/search\/([^/]+)(\/save)?$/);
        if (searchMatch) {
          const run = store.get('searches', searchMatch[1]); if (!run) return send(404, { error: 'Search not found.' });
          if (req.method === 'GET' && !searchMatch[2]) return send(200, run);
          if (req.method === 'POST' && searchMatch[2]) {
            if (run.status !== 'completed' || !Number.isInteger(body.index) || !run.jobs?.[body.index]) throw new Error('Choose a job from a completed search.');
            const job = run.jobs[body.index], result = ingest({ ...job, notes: [job.verification, job.postedAt ? `Posted: ${job.postedAt}` : '', `Search evidence: ${job.evidence}`].filter(Boolean).join('\n') });
            return send(result.created ? 201 : 200, result);
          }
        }
        if (path === '/api/codex/rank' && req.method === 'POST') {
          if (workflowBusy()) return send(409, { error: 'An analysis is already running. Wait for it to finish.' });
          const resume = clean(store.get('settings', 'main').resume, 50000);
          if (resume.length < 40) throw new Error('Upload or paste your CV before ranking jobs.');
          if (!Array.isArray(body.jobIds) || !body.jobIds.length || body.jobIds.length > 10 || new Set(body.jobIds).size !== body.jobIds.length) throw new Error('Select between 1 and 10 distinct jobs.');
          const jobs = body.jobIds.map(id => store.get('jobs', id));
          if (jobs.some(j => !j || j.description.trim().length < 40)) throw new Error('Every selected job needs a description of at least 40 characters. Capture or paste its full description first.');
          if (jobs.reduce((n, j) => n + j.description.length, resume.length) > 120000) throw new Error('Selected content is too long. Rank fewer jobs at once.');
          const ai = backend(), ready = await ai.status('rank'); if (!ready.ready) return send(503, { error: ready.message });
          // Re-check after the asynchronous sign-in check to prevent concurrent starts.
          if (workflowBusy()) return send(409, { error: 'An analysis is already running.' });
          activeRun = true;
          const settings = store.get('settings', 'main');
          const run = store.put('rankings', { provider: ai.provider, model: ai.model, providerLabel: ai.providerLabel, status: 'running', createdAt: new Date().toISOString(), jobIds: body.jobIds, researchContacts: body.researchContacts === true, resumeHash: createHash('sha256').update(resume).digest('hex'), preferencesHash: preferenceFingerprint(settings), jobUpdatedAt: Object.fromEntries(jobs.map(j => [j.id, j.updatedAt])) });
          Promise.resolve().then(() => employers.wait()).then(() => ai.rank({ resume, jobs, preferences: automationPreferences(settings), researchContacts: run.researchContacts })).then(result => store.put('rankings', { ...run, status: 'completed', completedAt: new Date().toISOString(), ...result })).catch(error => store.put('rankings', { ...run, status: 'failed', error: clean(error.message, 500) })).finally(() => { activeRun = false; employers.schedule(); });
          return send(202, { id: run.id, status: run.status });
        }
        const runId = path.match(/^\/api\/codex\/rank\/([^/]+)$/)?.[1];
        if (runId && req.method === 'GET') { const run = store.get('rankings', runId); return send(run ? 200 : 404, run || { error: 'Analysis not found.' }); }
      }
      if (path === '/api/export' && req.method === 'GET') { res.setHeader('Content-Disposition', 'attachment; filename=jobos-workspace.json'); const { token, ...settings } = store.get('settings', 'main'); return send(200, { version: 1, companies: store.list('companies'), exportedAt: new Date().toISOString(), jobs: store.list('jobs'), dismissedJobs: store.list('dismissedJobs'), contacts: store.list('contacts'), reminders: store.list('reminders'), alerts: store.list('alerts'), settings }); }
      if ((path === '/api/jobs' || path === '/api/capture') && req.method === 'POST') {
        if (path === '/api/capture' && req.headers['x-jobos-token'] !== store.get('settings', 'main').token) return send(401, { error: 'Pair the extension with the token in Settings.' });
        const result = ingest(body); return send(result.created ? 201 : 200, result);
      }
      if (path === '/api/jobs/close-selected' && req.method === 'POST') {
        if (req.headers['x-jobos-token'] !== store.get('settings', 'main').token) return send(401, { error: 'JobOS token required to close offers.' });
        const selected = body.jobs;
        if (!Array.isArray(selected) || !selected.length || selected.some(j => !j || typeof j.id !== 'string' || typeof j.expectedUrl !== 'string' || typeof j.expectedStage !== 'string') || new Set(selected.map(j => j.id)).size !== selected.length) throw Error('Select one or more distinct offers to close.');
        store.db.exec('BEGIN IMMEDIATE');
        try {
          const jobs = selected.map(item => {
            const job = store.get('jobs', item.id);
            if (!job || job.stage === 'Closed' || job.expiredAt || (job.url || '') !== item.expectedUrl || job.stage !== item.expectedStage) throw Object.assign(Error('A selected offer changed. Refresh the list and check your selection again. No offers were closed.'), { status: 409 });
            return job;
          });
          const updatedAt = new Date().toISOString();
          for (const job of jobs) store.put('jobs', { ...job, stage: 'Closed', updatedAt });
          store.db.exec('COMMIT');
          excludedCache = undefined;
          return send(200, { closed: jobs.length, jobIds: jobs.map(j => j.id) });
        } catch (error) { store.db.exec('ROLLBACK'); throw error; }
      }
      const item = path.match(/^\/api\/(jobs|contacts|reminders|alerts)\/([^/]+)$/);
      if (item) {
        const [, kind, id] = item, existing = store.get(kind, id);
        if (!existing) return send(404, { error: 'Record not found.' });
        if (req.method === 'DELETE') {
          store.db.exec('BEGIN');
          try {
            if (kind === 'jobs') preservePostingContacts(store, existing);
            if (kind === 'jobs' && existing.url) store.put('dismissedJobs', { id: postingId(existing.url), url: jobUrl(existing.url), deletedAt: new Date().toISOString() });
            store.remove(kind, id);
            if (kind === 'jobs') for (const k of ['reminders', 'alerts']) for (const r of store.list(k)) if (r.jobId === id) store.remove(k, r.id);
            store.db.exec('COMMIT');
            if (kind === 'jobs') excludedCache = undefined;
          } catch (error) { store.db.exec('ROLLBACK'); throw error; }
          return send(200, { ok: true });
        }
        if (req.method === 'PATCH') {
          let fields;
          if (kind === 'jobs') {
            if ('expectedUrl' in body && body.expectedUrl !== existing.url) return send(409, { error: 'The posting link changed. Check this offer again before closing it.' });
            fields = validateJob({ ...existing, ...body });
            if (existing.expiredAt && fields.url !== existing.url) return send(409, { error: 'The original link is kept as evidence for an expired posting. Save a different opening separately.' });
            if (isDismissed(fields)) return send(409, { error: 'You previously deleted this posting. It will not be added again.' });
            if (fields.url && store.list('jobs').some(j => j.id !== id && j.url && jobUrl(j.url) === fields.url)) return send(409, { error: 'This job URL is already saved.' });
          } else if (kind === 'reminders') fields = { done: body.done === true };
          else if (kind === 'alerts') fields = { read: body.read === true };
          else fields = contact({ ...existing, ...body });
          const saved = store.put(kind, { ...existing, ...fields, updatedAt: new Date().toISOString() });
          if (kind === 'jobs') { excludedCache = undefined; updateAlert(saved); }
          return send(200, saved);
        }
      }
      if (path === '/api/contacts' && req.method === 'POST') return send(201, store.put('contacts', contact(body)));
      if (path === '/api/reminders' && req.method === 'POST') {
        if (!clean(body.title) || !Number.isFinite(Date.parse(body.dueAt))) throw new Error('A reminder title and valid due date are required.');
        if (body.jobId && !store.get('jobs', body.jobId)) throw new Error('Choose an existing job.');
        return send(201, store.put('reminders', { title: clean(body.title, 300), dueAt: new Date(body.dueAt).toISOString(), jobId: body.jobId || '', done: false }));
      }
      if (path === '/api/settings' && req.method === 'PUT') {
        const settings = store.get('settings', 'main');
        if ('linkedinSearchMode' in body) {
          if (!['browser','provider'].includes(body.linkedinSearchMode)) throw new Error('Choose Chrome or the configured search provider for LinkedIn.');
          if (workflowBusy() || pendingBrowser()) return send(409, { error: 'Finish or stop the current search before changing the LinkedIn connection.' });
          settings.linkedinSearchMode = body.linkedinSearchMode;
        }
        if ('indeedOpportunityScope' in body) {
          const scope = indeedScope(body.indeedOpportunityScope);
          if (scope !== (settings.indeedOpportunityScope || 'preferences') && (workflowBusy() || indeed.pending())) return send(409, { error: 'Finish or stop the current search before changing the Indeed opportunity scope.' });
          settings.indeedOpportunityScope = scope;
        }
        if ('indeedSearchMode' in body) { if (!['browser', 'provider'].includes(body.indeedSearchMode)) throw new Error('Choose browser or configured provider for Indeed.'); if (indeed.pending()) return send(409, { error: 'Finish or stop the Indeed browser search before changing its mode.' }); settings.indeedSearchMode = body.indeedSearchMode; }
        if ('searchDomains' in body || 'searchMaxAgeDays' in body || 'searchIncludeReview' in body) {
          const preferences = searchPreferences({ domains: body.searchDomains ?? settings.searchDomains, location: body.searchLocation, level: body.searchLevel, exclude: body.searchExclude, maxAgeDays: body.searchMaxAgeDays ?? settings.searchMaxAgeDays, includeReview: body.searchIncludeReview ?? settings.searchIncludeReview });
          settings.searchMaxAgeDays = preferences.maxAgeDays;
          settings.searchIncludeReview = preferences.includeReview;
        }
        if ('minimumFit' in body) {
          const score = Number(body.minimumFit);
          if (!Number.isInteger(score) || score < 0 || score > 100 || body.minimumFit === '') throw new Error('Minimum fit must be a whole number from 0 to 100.');
          settings.minimumFit = score;
        }
        for (const key of ['name', 'keywords', 'locations', 'exclude', 'resume', 'searchDomains', 'searchLocation', 'searchLevel', 'searchExclude', 'automationId', 'automationCadence']) if (key in body) settings[key] = clean(body[key], key === 'resume' ? 50000 : 1000);
        return send(200, store.put('settings', settings));
      }
      if (path === '/api/import-email' && req.method === 'POST') {
        const jobs = await extractEmailJobs(clean(body.raw, 1400000)); let imported = 0;
        for (const job of jobs) if (ingest(job).created) imported++;
        return send(200, { found: jobs.length, imported });
      }
      if (path === '/api/check-mail' && req.method === 'POST') { try { return send(200, await checkMail()); } catch (e) { return send(400, { error: e.message }); } }
      if (path.startsWith('/api/')) return send(404, { error: 'Route not found.' });
      if (req.method !== 'GET') return send(405, { error: 'Method not allowed.' });
      const files = { '/': 'index.html', '/offer-language.js': 'offer-language.js', '/help-view.js': 'help-view.js', '/user-guide.md': '../USER-GUIDE.md', '/freellmapi-guide.md': '../FREELLMAPI.md', '/app.js': 'app.js', '/style.css': 'style.css', '/domain.js': '../lib/domain.js', '/job-sites.js': '../lib/job-sites.js', '/search-warnings.js': '../lib/search-warnings.js', '/opportunities-view.js': 'opportunities-view.js', '/application-tools.js': 'application-tools.js', '/tailoring-view.js': 'tailoring-view.js', '/job-order.js': 'job-order.js', '/ai-settings-view.js': 'ai-settings-view.js' };
      if (!files[path]) return send(404, { error: 'File not found.' });
      const content = await readFile(resolve(root, files[path]));
      res.writeHead(200, { 'Content-Type': ({ '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.md': 'text/plain; charset=utf-8' })[extname(files[path])], 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'" }); res.end(content);
    } catch (e) { send(e.status || 400, { error: e.message || 'Request failed.' }); }
  });
  server.once('close', () => employers.stop());
  server.once('listening', () => {
    linkedin.restart();
    indeed.restart();
    employers.schedule();
    for (const kind of ['rankings', 'searches', 'scans', 'tailorings', 'modelDownloads', 'availabilityChecks']) for (const run of store.list(kind)) if (run.status === 'running') store.put(kind, { ...run, status: kind === 'availabilityChecks' && run.mode === 'browser' ? 'paused' : 'failed', error: 'The server restarted during this workflow. Please retry.' });
  });
  return { server, store, ingest, checkMail };
}
function contact(body) {
  if (!clean(body.name)) throw new Error('Contact name is required.');
  const email = clean(body.email, 300); if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address.');
  return { name: clean(body.name, 200), company: clean(body.company, 200), role: clean(body.role, 200), email, linkedin: jobUrl(body.linkedin), notes: clean(body.notes) };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = createApp();
  app.server.listen(Number(process.env.PORT || 4317), '127.0.0.1', () => console.log(`JobOS is ready at http://127.0.0.1:${app.server.address().port}`));
  if (mailboxConfigured()) { app.checkMail().catch(() => {}); setInterval(() => app.checkMail().catch(() => {}), 300000).unref(); }
}
