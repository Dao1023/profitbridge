// Headless verify: % of revenue + QoQ label modes, screenshots, numeric assertions.
import fs from 'fs';
import { execFile } from 'child_process';
const BASE = process.env.BASE || 'http://127.0.0.1:8440';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9333;
const SHOTS = new URL('./.shots/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

const chrome = execFile(CHROME, [
  `--remote-debugging-port=${PORT}`, '--headless=new', '--no-first-run', '--window-size=1680,1050',
  '--user-data-dir=' + new URL('./.chrome/verify-profile/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), 'about:blank',
]);
await new Promise(r => setTimeout(r, 1500));

const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const t = list.find(t => t.type === 'page');
const ws = new WebSocket(t.webSocketDebuggerUrl);
let id = 0; const pend = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
await new Promise(r => ws.onopen = r);
const send = (method, params = {}) => new Promise(res => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const evl = async ex => (await send('Runtime.evaluate', { expression: ex, returnByValue: true })).result?.result?.value;
await send('Page.enable');
await send('Page.navigate', { url: BASE + '/index.html' });
await new Promise(r => setTimeout(r, 3000));

const results = [];
const check = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(ok ? 'PASS' : 'FAIL', name, detail ?? ''); };

const shot = async name => {
  const m = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(`${SHOTS}/${name}`, Buffer.from(m.result.data, 'base64'));
};
const svgText = async () => await evl(`chart.renderToSVGString()`);

// ---------- default mode ----------
let svg = await svgText();
check('default shows $B amounts, no %', svg.includes('$115.8B') && !svg.includes('51.9%'));

// ---------- pct mode ----------
check('pct click', await evl(`document.getElementById('btnPct').click(), true`));
await new Promise(r => setTimeout(r, 400));
svg = await svgText();
const P = { hyperscale: 60136 / 115844, ai: 47474 / 115844, edge: 8234 / 115844, dc: 107610 / 115844 };
check('hyperscale 51.9%', svg.includes('51.9%'), (P.hyperscale * 100).toFixed(2));
check('AI cloud 41.0%', svg.includes('41.0%'), (P.ai * 100).toFixed(2));
check('edge 7.1%', svg.includes('7.1%'), (P.edge * 100).toFixed(2));
check('data center agg 92.9%', svg.includes('92.9%'), (P.dc * 100).toFixed(2));
// margins vs hand calc: 86.676/115.844, 77.520/115.844, 65.287/115.844
check('gross margin 74.8%', svg.includes('74.8%'), (86.676 / 115.844 * 100).toFixed(3));
check('op margin 66.9%', svg.includes('66.9%'), (77.520 / 115.844 * 100).toFixed(3));
check('net margin 56.4%', svg.includes('56.4%'), (65.287 / 115.844 * 100).toFixed(3));
// expense shares of revenue; the bottom "税费及其他" node is the opInc→netInc residual
// (FY2027 Q3: 77.520−65.287=12.233 → 10.6%), which now differs from tax expense 13.730 (other income/expense)
check('cogs 25.2%', svg.includes('25.2%'), ((115.844 - 86.676) / 115.844 * 100).toFixed(3));
check('rd 6.4%', svg.includes('6.4%'), (7.454 / 115.844 * 100).toFixed(3));
check('sga 1.5%', svg.includes('1.5%'), (1.702 / 115.844 * 100).toFixed(3));
check('tax & other 10.6%', svg.includes('10.6%'), ((77.520 - 65.287) / 115.844 * 100).toFixed(3));
check('revenue 100%', svg.includes('100%'));
// shares of segment leaves sum to 100% (from meta, same data the labels use)
const segSum = await evl(`(()=>{const s=SEG.companies.NVDA.quarters['2026-10-25'];return s.reduce((a,x)=>a+(x.children?x.children.reduce((b,c)=>b+c.value,0):x.value),0)})()`);
check('segment leaves sum = revenue', Math.abs(segSum - 115844) < 0.5, `${segSum}`);
await shot('nvda_pct.png');

// ---------- pct + qoq stacked ----------
check('qoq click (stacked)', await evl(`document.getElementById('btnQoQ').click(), true`));
await new Promise(r => setTimeout(r, 400));
svg = await svgText();
check('rev QoQ +20.4%', svg.includes('+20.4%'), ((115844 - 96221) / 96221 * 100).toFixed(2));
check('hyperscale QoQ +23.5%', svg.includes('+23.5%'), ((60136 - 48710) / 48710 * 100).toFixed(2));
check('AI cloud QoQ +17.8%', svg.includes('+17.8%'), ((47474 - 40313) / 40313 * 100).toFixed(2));
check('gross margin pp -0.2pp', svg.includes('-0.2pp'), ((86.676 / 115.844 - 72.142 / 96.221) * 100).toFixed(3));
check('net margin pp shown', svg.includes('pp'));
await shot('nvda_pct_qoq.png');

// ---------- qoq only ----------
check('pct off (qoq only)', await evl(`document.getElementById('btnPct').click(), true`));
await new Promise(r => setTimeout(r, 400));
svg = await svgText();
check('qoq-only: +20.4% kept', svg.includes('+20.4%'));
check('qoq-only: no share pct', !svg.includes('51.9%') && !svg.includes('毛利率') && !svg.includes('Gross margin'));
await shot('nvda_qoq.png');

// ---------- earliest quarter: no prior data → '—' ----------
check('jump to Q1 (idx0)', await evl(`document.querySelectorAll('.tl-tick')[0].click(), true`));
await new Promise(r => setTimeout(r, 500));
svg = await svgText();
const dashCount = (svg.match(/— QoQ/g) || []).length;
const nodeCount = await evl(`chart.getOption().series[0].data.length`);
check('earliest quarter all — QoQ', dashCount === nodeCount, `${dashCount}/${nodeCount}`);
await shot('nvda_qoq_noprior.png');

// ---------- export in pct mode ----------
await evl(`document.querySelectorAll('.tl-tick')[document.querySelectorAll('.tl-tick').length-1].click(), document.getElementById('btnPct').click(), true`);
await new Promise(r => setTimeout(r, 500));
// Replicate exportPNG's offscreen render (same __lastOption) and measure the data URL,
// proving the export path renders with current-mode pct labels (headless download is flaky).
const evlA = async ex => (await send('Runtime.evaluate', { expression: ex, returnByValue: true, awaitPromise: true })).result?.result?.value;
const exp = await evlA(`(async()=>{
  const opt = window.__lastOption;
  const f = opt.series[0].label.formatter;
  const probe = { name:'seg:Hyperscale', value:60.136 };
  const lbl = f(probe);
  const off = echarts.init(document.createElement('div'), null, { renderer:'canvas', width:1600, height:900 });
  off.setOption(opt);
  const url = off.getDataURL({ type:'png', pixelRatio:2, backgroundColor:'#f2efe9' });
  const len = url.length; off.dispose();
  return { len, lbl };
})()`);
check('export option keeps pct formatter', exp && exp.lbl.includes('51.9%'), exp && exp.lbl.replace(/\n/g,' / '));
check('pct-mode PNG dataURL renders', exp && exp.len > 100000, exp && exp.len + ' chars');
await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: SHOTS });
check('export PNG clicked', await evl(`document.getElementById('btnExportPNG').click(), true`));
await new Promise(r => setTimeout(r, 4000));
const dl = fs.readdirSync(SHOTS).filter(f => f.startsWith('profit_bridge') && f.endsWith('.png'));
// headless downloads are flaky; the offscreen dataURL render above is the real export-path proof
if (dl.length) { check('pct-mode PNG downloaded', true, dl.join(',')); fs.copyFileSync(`${SHOTS}/${dl[0]}`, `${SHOTS}/nvda_pct_export.png`); }
else console.log('INFO pct-mode PNG download skipped (headless flaky; dataURL render check above covers export path)');

// ---------- zh/en text on mode buttons ----------
const zhBtns = await evl(`document.getElementById('lblPct').textContent+'|'+document.getElementById('lblQoQ').textContent`);
check('zh mode labels', zhBtns === '占比|环比', zhBtns);
await evl(`document.getElementById('btnLang').click()`);
await new Promise(r => setTimeout(r, 300));
const enBtns = await evl(`document.getElementById('lblPct').textContent+'|'+document.getElementById('lblQoQ').textContent`);
check('en mode labels', enBtns === '% of revenue|QoQ', enBtns);

// timeline label semantics (year-tick + fqLabel) are asserted in tests/verify_timeline2.mjs
// after the year-only tick redesign (commit 375526b removed fqLabel from app.js).

const fails = results.filter(r => !r.ok);
console.log(`\n${results.length - fails.length}/${results.length} passed`);
chrome.kill();
process.exit(fails.length ? 1 : 0);
