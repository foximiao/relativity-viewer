// probe.mjs — drive headless Chrome over CDP and report console + exceptions.
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9333;
const URL_ = process.argv[2] || 'http://127.0.0.1:8123/';
const profile = 'C:\\Windows\\Temp\\cdp-profile-' + Date.now();

const chrome = spawn(CHROME, [
  '--headless=new', '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader',
  '--window-size=1440,900', '--no-sandbox', '--hide-scrollbars',
  '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + profile,
  'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
await sleep(2500);

const list = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json();
const page = list.find(t => t.type === 'page');
if (!page) { console.log('NO_PAGE'); chrome.kill(); process.exit(1); }

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const logs = [];
const errors = [];

ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
  if (msg.method === 'Runtime.consoleAPICalled') {
    const text = (msg.params.args || []).map(a => a.value ?? a.description ?? a.type).join(' ');
    logs.push('[' + msg.params.type + '] ' + text);
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    const d = msg.params.exceptionDetails;
    errors.push((d.exception?.description || d.text) + (d.url ? ' @ ' + d.url + ':' + d.lineNumber : ''));
  }
  if (msg.method === 'Log.entryAdded') {
    logs.push('[log:' + msg.params.entry.level + '] ' + msg.params.entry.text + (msg.params.entry.url ? ' @ ' + msg.params.entry.url : ''));
  }
});

const send = (method, params = {}) => new Promise(res => {
  const i = ++id;
  pending.set(i, res);
  ws.send(JSON.stringify({ id: i, method, params }));
});

await new Promise(r => ws.addEventListener('open', r, { once: true }));
await send('Runtime.enable');
await send('Log.enable');
await send('Page.enable');
await send('Page.navigate', { url: URL_ });
await sleep(14000);

const evalRes = await send('Runtime.evaluate', {
  expression: `(() => {
    const c = document.querySelector('#app canvas');
    const l = document.getElementById('loading');
    return JSON.stringify({
      hasCanvas: !!c,
      canvasW: c ? c.width : 0,
      canvasH: c ? c.height : 0,
      loadingHidden: l ? l.classList.contains('hidden') : null,
      loadingText: l ? (l.querySelector('.loading-text')||{}).textContent : null,
      panel: !!document.querySelector('.panel'),
      gl: (() => { try { return !!document.createElement('canvas').getContext('webgl2'); } catch(e){ return 'err:'+e.message; } })(),
    });
  })()`,
  returnByValue: true,
});
console.log('STATE=' + (evalRes.result?.result?.value ?? 'null'));
console.log('--- CONSOLE ---');
console.log(logs.slice(-40).join('\n') || '(none)');
console.log('--- ERRORS ---');
console.log(errors.slice(-10).join('\n') || '(none)');

ws.close();
chrome.kill();
try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
process.exit(0);
