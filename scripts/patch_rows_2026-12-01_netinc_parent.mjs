#!/usr/bin/env node
/**
 * patch_rows_2026-12-01_netinc_parent.mjs — TME (CIK 1744676) 9 + DIDIY (CIK 1764757) 2 annual
 * netInc cells: IFRS "ProfitLoss" (total, incl. non-controlling interests) -> attributable to owners
 * of the parent (ifrs-full:ProfitLossAttributableToOwnersOfParent).
 *
 * 11 cells total (TME 2016-12-31..2025-12-31 annual, DIDIY 2024-12-31 / 2025-12-31).
 * 刻意不动的相邻格：DIDIY 2022-12-31 (US GAAP 归母 -23,783.3) 与 2023-12-31 (493.5) —— 它们是 US GAAP
 * 归母原值，与同年度 US GAAP 的 opInc/gross 自洽，改 IFRS 重述值属口径切换（产品决定暂不做）；
 * TSM 4 行（total-vs-parent 差 0.05–0.09%，未改）；TME 2018-12-31（本批未核）。
 *
 * Red lines enforced here:
 *   * only TME / DIDIY; only netInc; only the eleven audited annual ends;
 *   * before applying, the on-disk value must equal `old` (already-new is an idempotent no-op);
 *   * only those eleven cells may change — every other row, key order, company metadata and the
 *     top-level key order is asserted unchanged;
 *   * writes data/profit.json + data/profit.json.js mirror and deep-equals the mirror.
 *
 * 用法:
 *   node scripts/patch_rows_2026-12-01_netinc_parent.mjs            # apply
 *   node scripts/patch_rows_2026-12-01_netinc_parent.mjs --dry
 *
 * 退出码: 0 = applied or already applied; 1 = verification failure (nothing written)
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { loadPatches, applyRowPatches } from './lib/row_patches.mjs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const DRY = process.argv.includes('--dry') || process.env.DRY === '1';
const PATCH_FILE = 'data/staging/patches/2026-12-01_netinc_parent.json';
const PROFIT = path.join(ROOT, 'data/profit.json');
const MIRROR = path.join(ROOT, 'data/profit.json.js');
const TICKERS = ['TME', 'DIDIY'];
const EXPECTED = new Set([
  'TME|2016-12-31', 'TME|2017-12-31', 'TME|2019-12-31', 'TME|2020-12-31', 'TME|2021-12-31',
  'TME|2022-12-31', 'TME|2023-12-31', 'TME|2024-12-31', 'TME|2025-12-31',
  'DIDIY|2024-12-31', 'DIDIY|2025-12-31',
]);
// 站内 old 值是已四舍五入过的「Total」，与 20-F 精确 Total 有 ≤0.05 的展示差，故 old − new 与 NCI
// 允许 0.1 的容差；TME 为整数，实际差为 0。
const NCI_TOL = 0.1;

const die = (msg) => { console.error('FAIL ' + msg); process.exit(1); };
const clone = (o) => JSON.parse(JSON.stringify(o));

const { patches } = loadPatches(ROOT, PATCH_FILE);
if (patches.length !== EXPECTED.size) die(`expected ${EXPECTED.size} patches, found ${patches.length}`);
if (patches.some(p => !TICKERS.includes(p.ticker))) die(`patch file may only contain ${TICKERS.join('/')}`);
if (patches.some(p => p.field !== 'netInc')) die('patch file may only contain netInc');
if (patches.some(p => p.add)) die('add-field patches are not supported by this writer');
for (const p of patches) {
  if (!EXPECTED.has(`${p.ticker}|${p.end}`)) die(`${p.ticker} ${p.end}: not in the audited eleven`);
  if (!/^\d{10}-\d{2}-\d{6}$/.test(String(p.accn || ''))) die(`${p.ticker} ${p.end}: missing/invalid accn`);
  if (typeof p.note !== 'string' || !p.note.trim()) die(`${p.ticker} ${p.end}: missing note`);
  if (typeof p.nci !== 'number' || Math.abs((p.old - p.new) - p.nci) > NCI_TOL) {
    die(`${p.ticker} ${p.end}: old − new (${p.old - p.new}) !== NCI ${p.nci} (tol ${NCI_TOL})`);
  }
}

const profit = JSON.parse(fs.readFileSync(PROFIT, 'utf8'));
const before = clone(profit);

// ---------- 0) pre-conditions ----------
for (const p of patches) {
  const q = (profit.companies?.[p.ticker]?.quarters || []).find(x => x.end === p.end);
  if (!q) die(`${p.ticker} ${p.end}: period not found`);
  if (!Object.prototype.hasOwnProperty.call(q, 'netInc')) die(`${p.ticker} ${p.end}: netInc absent`);
  if (q.netInc !== p.old && q.netInc !== p.new) {
    die(`${p.ticker} ${p.end} netInc: on-disk ${q.netInc} !== old ${p.old} (and !== new ${p.new})`);
  }
}

// ---------- 1) apply ----------
let res;
try { res = applyRowPatches(profit, patches, { label: 'patch_rows_netinc_parent' }); }
catch (e) { die(e.message); }

// ---------- 2) post-conditions ----------
const errs = [];
const changes = [];
for (const [tk, co] of Object.entries(profit.companies)) {
  const oldCo = before.companies[tk];
  const oq = oldCo.quarters || [], nq = co.quarters || [];
  if (oq.length !== nq.length) { errs.push(`${tk}: period count ${oq.length} -> ${nq.length}`); continue; }
  for (let i = 0; i < nq.length; i++) {
    if (JSON.stringify(oq[i]) === JSON.stringify(nq[i])) continue;
    for (const k of new Set([...Object.keys(oq[i]), ...Object.keys(nq[i])])) {
      if (JSON.stringify(oq[i][k]) === JSON.stringify(nq[i][k])) continue;
      changes.push(`${tk}|${nq[i].end}|${k}: ${oq[i][k]} -> ${nq[i][k]}`);
      if (!TICKERS.includes(tk) || k !== 'netInc' || !EXPECTED.has(`${tk}|${nq[i].end}`)) {
        errs.push(`illegal target ${tk}|${nq[i].end}|${k}`);
      }
    }
    if (JSON.stringify(Object.keys(oq[i])) !== JSON.stringify(Object.keys(nq[i]))) errs.push(`${tk}|${nq[i].end}: key order changed`);
  }
  const meta = (o) => JSON.stringify(Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'quarters')));
  if (meta(oldCo) !== meta(co)) errs.push(`${tk}: company metadata changed`);
}
if (changes.length !== res.applied.length) errs.push(`expected ${res.applied.length} changed cells (applied patches), got ${changes.length}`);
for (const k of Object.keys(before)) if (!(k in profit)) errs.push(`top-level key ${k} removed`);
if (JSON.stringify(Object.keys(before)) !== JSON.stringify(Object.keys(profit))) errs.push('top-level key order changed');
if (JSON.stringify(Object.keys(before.companies)) !== JSON.stringify(Object.keys(profit.companies))) errs.push('company order changed');
if (errs.length) { console.error(errs.join('\n')); die('post-patch integrity assertions failed; nothing written'); }

// ---------- 3) write + mirror ----------
const summary = { patchFile: PATCH_FILE, applied: res.applied, already: res.already, changes };
if (DRY) { console.log(JSON.stringify({ dry: true, ...summary }, null, 2)); process.exit(0); }
if (!res.applied.length) { console.log(JSON.stringify({ noop: true, ...summary }, null, 2)); process.exit(0); }
profit.updated = new Date().toISOString().slice(0, 10);
fs.writeFileSync(PROFIT, JSON.stringify(profit, null, 2) + '\n');
fs.writeFileSync(MIRROR, 'window.__PROFIT_DATA = ' + JSON.stringify(profit) + ';\n');
const mirrorPayload = fs.readFileSync(MIRROR, 'utf8').replace(/^window\.__PROFIT_DATA = /, '').replace(/;\s*$/, '');
assert.deepStrictEqual(JSON.parse(mirrorPayload), profit, 'mirror data/profit.json.js != data/profit.json');
console.log(JSON.stringify({ ...summary, updated: profit.updated }, null, 2));
