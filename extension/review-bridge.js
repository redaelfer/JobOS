// Runs only on loopback pages. A run ticket is issued by the JobOS server.
document.documentElement.dataset.jobosBrowserReview = '1';
window.addEventListener('jobos-start-browser-review', event => {
  if (typeof event.detail !== 'string' || !/^[a-f0-9-]{36}$/.test(event.detail)) return;
  chrome.runtime.sendMessage({ type: 'start-review', ticket: event.detail }).then(ok => {
    if (!ok) window.dispatchEvent(new Event('jobos-review-launch-failed'));
  }).catch(() => window.dispatchEvent(new Event('jobos-review-launch-failed')));
});

// Chrome can load updated content scripts while still running the worker
// registered by an older unpacked extension. Check the installed manifest.
const installedVersion = chrome.runtime.getManifest().version;
document.documentElement.dataset.jobosVersion = installedVersion;
document.documentElement.dataset.jobosBackgroundRetry = '1';
const [major, minor] = installedVersion.split('.').map(Number);
for (const [site, flag] of [['indeed', 'jobosIndeedSearch'], ['linkedin', 'jobosLinkedinSearch']]) {
  if (site === 'linkedin' && major === 0 && minor < 5) continue;
  document.documentElement.dataset[flag] = '1';
  const launch = event => {
    if (typeof event.detail !== 'string' || !/^[a-f0-9-]{36}$/.test(event.detail)) return;
    const failed = reason => window.dispatchEvent(new CustomEvent('jobos-' + site + '-launch-failed', { detail: reason }));
    try {
      chrome.runtime.sendMessage({ type: 'start-' + site, ticket: event.detail, background:event.type === 'jobos-retry-' + site })
        .then(ok => { if (ok !== true) failed(ok === 'pairing' ? 'pairing' : 'worker'); })
        .catch(() => failed('worker'));
    } catch { failed('worker'); }
  };
  window.addEventListener('jobos-start-' + site, launch);
  window.addEventListener('jobos-retry-' + site, launch);
}
