// smoke.mjs — headless visual smoke test.
// Drives the page over CDP, sets beta/c from the URL parameters, screenshots,
// and reports the live metrics the page itself computed (not our own maths).

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9334;
const URLBASE = 'http://127.0.0.1:8123/';
const OUT = process.argv[2] || 'shots';
const CASES = JSON.parse(
  process.argv[3] ? fs.readFileSync(process.argv[3], 'utf8') : '[]'
);

fs.mkdirSync(OUT, { recursive: true });
const profile = path.join(process.env.TEMP || '.', 'cdp-smoke-' + Date.now());

const chrome = spawn(CHROME, [
  '--headless=new', '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader',
  '--window-size=1440,900', '--no-sandbox', '--hide-scrollbars',
  '--user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) headless-smoke',
  '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + profile,
  'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
await sleep(2600);

const list = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json();
const page = list.find(t => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const errors = [];
const warns = [];

ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
  if (msg.method === 'Runtime.exceptionThrown') {
    const d = msg.params.exceptionDetails;
    errors.push(d.exception?.description || d.text);
  }
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    errors.push((msg.params.args || []).map(a => a.description || a.value).join(' '));
  }
});
const send = (method, params = {}) => new Promise(res => {
  const i = ++id; pending.set(i, res);
  ws.send(JSON.stringify({ id: i, method, params }));
});
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) return { __error: r.result.exceptionDetails.text };
  return r.result?.result?.value;
};

await new Promise(r => ws.addEventListener('open', r, { once: true }));
await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Runtime.enable');
await send('Page.enable');
await send('Page.navigate', { url: URLBASE });
await sleep(11000);

const ready = await evaluate('!!window.__relativity');
console.log('page ready:', ready);

const results = [];
for (const c of CASES) {
  await evaluate(`(() => {
    const R = window.__relativity;
    if (!R) return 'no handle';
    R.state.set(Object.assign({ paused: false }, ${JSON.stringify(c.state || {})}));
    return 'ok';
  })()`);
  await sleep(c.settle || 2600);
  const metrics = await evaluate(`(() => {
    const R = window.__relativity;
    const s = R.state;
    return JSON.stringify({
      beta: s.beta, c: s.c, gamma: 1 / Math.sqrt(1 - Math.min(s.beta, 0.999999) ** 2),
      view: s.viewMode, effects: {
        delay: s.showLightDelay, doppler: s.showDoppler, aberration: s.showAberration,
        contraction: s.showContraction, time: s.showTimeDilation,
        terrell: s.showTerrell, beaming: s.showBeaming, world: s.showWorldUI,
      },
      scale: R.scene.getObjectByName('buildings-glass') ? 'ok' : 'missing',
    });
  })()`);

  const dbg = await evaluate('window.__dbgRig ? window.__dbgRig() : \'n/a\'');
  console.log('    rig:', dbg);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const file = path.join(OUT, c.name + '.png');
  fs.writeFileSync(file, Buffer.from(shot.result.data, 'base64'));
  results.push({ name: c.name, metrics, file });
  console.log(c.name, '->', file);
  console.log('   ', metrics);
}

console.log('--- ERRORS ---');
console.log(errors.slice(0, 8).join('\n') || '(none)');

ws.close();
chrome.kill();
try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
process.exit(0);
