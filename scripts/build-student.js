// Run from a clean Windows checkout with npm ci and npm run build:student.
// Build only from named runtime sources and a fresh production install.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile, readdir, copyFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(repo, 'output', 'student');
const version = '24.24.0';
const runtime = 'node-v' + version + '-win-x64';
const checksum = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Use a Windows x64 build host.');
await mkdir(out, {recursive:true});
const root = await mkdtemp(join(out,'stage-'));
const archive = join(out, runtime + '.zip');
let bytes = await readFile(archive).catch(() => null);
if (!bytes || sha(bytes) !== checksum) {
  const response = await fetch('https://nodejs.org/dist/v' + version + '/' + runtime + '.zip', {signal:AbortSignal.timeout(180000)});
  if (!response.ok) throw Error('Node download failed: ' + response.status);
  bytes = Buffer.from(await response.arrayBuffer());
  if (sha(bytes) !== checksum) throw Error('Node archive failed SHA-256 verification.');
  await writeFile(archive, bytes);
}
console.log('Verified official Node.js ' + version + ' Windows x64 archive.');
const node = await JSZip.loadAsync(bytes);
async function write(name, data) {
  const path = join(root,name);
  await mkdir(dirname(path), {recursive:true});
  await writeFile(path,data);
}
for (const name of ['node.exe','LICENSE']) await write('runtime/'+name, await node.file(runtime+'/'+name).async('nodebuffer'));
const appFiles = ['server.js','package.json','package-lock.json','scripts/start-student.js','DEMARRER-JOBOS.cmd','LISEZ-MOI.txt'];
const tracked = execFileSync('git',['ls-files','-z','--','lib','public','extension'],{cwd:repo,encoding:'utf8'}).split('\0').filter(Boolean);
for (const name of tracked) {
  if (!/^(lib|extension|public)\/[\w./-]+\.(js|html|css|json|png|svg)$/i.test(name)) throw Error('Review runtime asset: '+name);
  appFiles.push(name);
}
for (const name of appFiles) {
  const path = join(root,name);
  await mkdir(dirname(path),{recursive:true});
  if (name.endsWith('.cmd')) await write(name,(await readFile(join(repo,name),'utf8')).replace(/\r?\n/g,'\r\n'));
  else await copyFile(join(repo,name),path);
}
const help = await readFile(join(repo,'LISEZ-MOI.txt'));
await write('USER-GUIDE.md', help);
await write('FREELLMAPI.md', 'Passerelle facultative. Guide : https://github.com/redaelfer/JobOS/blob/master/FREELLMAPI.md\n');
execFileSync(process.execPath,[process.env.npm_execpath,'ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund','--no-bin-links'],{cwd:root,stdio:'inherit'});
const zip = new JSZip();
async function pack(dir='') {
  for(const entry of await readdir(join(root,dir),{withFileTypes:true})) {
    const rel = dir + entry.name;
    if (/^(?:data|output|test-results|\.git|\.claude)(?:\/|$)|(?:^|\/)(?:\.env(?:\..*)?|main\.tex|.*\.sqlite(?:-.*)?|ai-credentials\.json|private\.json)$/i.test(rel)) throw Error('Private path: '+rel);
    if (entry.isSymbolicLink()) throw Error('Unexpected symlink: '+rel);
    if (entry.isDirectory()) await pack(rel+'/');
    else zip.file('JobOS-Student/'+rel,await readFile(join(root,rel)));
  }
}
await pack();
const name = 'JobOS-Student-Windows-x64.zip';
const payload = await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE',compressionOptions:{level:6}});
await writeFile(join(out,name),payload);
await writeFile(join(out,name+'.sha256'),sha(payload)+'  '+name+'\n');
console.log(name, payload.length, 'bytes, SHA-256:',sha(payload));
