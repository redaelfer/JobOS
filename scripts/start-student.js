import { mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createApp } from '../server.js';

const root = join(process.env.LOCALAPPDATA || homedir(), 'JobOS-Student');
const port = Number(process.env.JOBOS_STUDENT_PORT || 4317);
const address = 'http://127.0.0.1:' + port + '/';

function openBrowser() {
  console.log('JobOS Étudiant : ' + address);
  if (process.platform !== 'win32' || process.argv.includes('--no-browser')) return;
  const chrome = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
    .filter(Boolean).map(dir => join(dir, 'Google', 'Chrome', 'Application', 'chrome.exe')).find(path => existsSync(path));
  const browser = spawn(chrome || join(process.env.SystemRoot, 'explorer.exe'), [address], { stdio: 'ignore', detached: true, windowsHide: true });
  browser.on('error', () => console.log('Ouvrez le lien ci-dessus dans Chrome.'));
  browser.unref();
}

async function main() {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Port incorrect.');
  try {
    const response = await fetch(address + 'api/student/health', { redirect: 'error', signal: AbortSignal.timeout(1800) });
    if (response.ok && (await response.json()).edition === 'JobOS-Student') {
      console.log('JobOS Étudiant est déjà ouvert.');
      return openBrowser();
    }
    throw Error();
  } catch (error) {
    if (error.cause?.code !== 'ECONNREFUSED') throw Error('Port occupé. Fermez l’autre application qui utilise le port ' + port + ' puis réessayez.');
  }
  mkdirSync(root, { recursive: true });
  process.chdir(root);
  const { server, store } = createApp({ student: true, credentialEnv: {} });
  server.listen(port, '127.0.0.1');
  try { await once(server, 'listening'); }
  catch (error) { store.db.close(); throw error; }
  console.log('Gardez cette fenêtre ouverte. Pour arrêter JobOS, appuyez sur Ctrl+C.');
  openBrowser();
}
main().catch(error => {
  console.error(error.message || 'Démarrage impossible. Consultez LISEZ-MOI.txt.');
  process.exitCode = 1;
});
