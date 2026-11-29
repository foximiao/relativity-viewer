import { spawn } from 'node:child_process';
import fs from 'node:fs';
const CHROME='C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT=9391; const profile='C:\\Windows\\Temp\\cdp-fin2-'+Date.now()+Math.random();
const chrome=spawn(CHROME,['--headless=new','--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader','--window-size=1440,900','--no-sandbox','--remote-debugging-port='+PORT,'--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
await sleep(2600);
const list=await (await fetch('http://127.0.0.1:'+PORT+'/json/list')).json();
const page=list.find(t=>t.type==='page');
const ws=new WebSocket(page.webSocketDebuggerUrl);
let id=0; const pending=new Map(); const errs=[];
ws.addEventListener('message',ev=>{const m=JSON.parse(ev.data);
  if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);return;}
  if(m.method==='Runtime.exceptionThrown'){errs.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);}
});
const send=(m,p={})=>new Promise(res=>{const i=++id;pending.set(i,res);ws.send(JSON.stringify({id:i,method:m,params:p}));});
const ev=async(e)=>{const r=await send('Runtime.evaluate',{expression:e,returnByValue:true,awaitPromise:true});return r.result?.result?.value;};
await new Promise(r=>ws.addEventListener('open',r,{once:true}));
await send('Network.enable'); await send('Network.setCacheDisabled',{cacheDisabled:true});
await send('Runtime.enable'); await send('Page.enable');
const t0 = Date.now();
await send('Page.navigate',{url:'https://foximiao.github.io/relativity-viewer/?z='+Date.now()});

// poll until the loading overlay hides
let ready = false;
for (let i = 0; i < 40; i++) {
  await sleep(1500);
  const st = await ev("document.getElementById('loading') ? document.getElementById('loading').classList.contains('hidden') : false");
  if (st === true) { ready = true; break; }
}
console.log('READY=' + ready + ' after ' + Math.round((Date.now()-t0)/1000) + 's');

const out=process.argv[2];
fs.mkdirSync(out,{recursive:true});
let shot=await send('Page.captureScreenshot',{format:'png'});
fs.writeFileSync(out+'\\live-rest.png', Buffer.from(shot.result.data,'base64'));

if (ready) {
  await ev('window.__relativity.state.set({c:2}); window.__relativity.walker.keys.add("KeyW")');
  await sleep(3200);
  shot=await send('Page.captureScreenshot',{format:'png'});
  fs.writeFileSync(out+'\\live-walk.png', Buffer.from(shot.result.data,'base64'));
  await ev('window.__relativity.walker.keys.delete("KeyW")');
  const s2 = await ev("JSON.stringify({pos:[+window.__relativity.walker.position.x.toFixed(0),+window.__relativity.walker.position.z.toFixed(0)]})");
  console.log('WALKED=' + s2);
}
console.log('ERRORS:', errs.slice(0,3).join(' | ') || '(none)');
ws.close(); chrome.kill(); try{fs.rmSync(profile,{recursive:true,force:true});}catch{}
process.exit(0);
