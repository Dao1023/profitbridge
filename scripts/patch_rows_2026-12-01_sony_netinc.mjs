#!/usr/bin/env node
/**
 * patch_rows_2026-12-01_sony_netinc.mjs — SONY (CIK 313838) 5 annual netInc cells -> attributable.
 *
 * 2022-03-31 … 2026-03-31 五个年度 netInc 原为 IFRS "ProfitLoss"（本年利润，含少数股东），
 * 本次改为 ifrs-full:ProfitLossAttributableToOwnersOfParent（归母，含终止经营）。
 * FY2022–FY2025 的差额恰为少数股东损益；FY2026 是 Total -> 归母（−302,492 = −326,865 + 24,373，
 * 归母 = 持续经营 1,030,893 + 终止经营 −1,357,758）。
 *
 * Red lines enforced here:
 *   * only SONY; only netInc; only the five audited annual ends;
 *   * before applying, the on-disk value must equal `old` (already-new is an idempotent no-op);
 *   * only those five cells may change — every other row, key order, company metadata and the
 *     top-level key order is asserted byte-identical;
 *   * writes data/profit.json + data/profit.json.js mirror and deep-equals the mirror.
 *
 * 用法:
 *   node scripts/patch_rows_2026-12-01_sony_netinc.mjs            # apply
 *   node scripts/patch_rows_2026-12-01_sony_netinc.mjs --dry
 *
 * 退出码: 0 = applied or already applied; 1 = verification failure (nothing written)
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { loadPatches, applyRowPatches } from './lib/row_patches.mjs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const DRY = process.argv.includes('--dry') || process.env.DRY === '1';
const PATCH_FILE = 'data/staging/patches/2026-12-01_sony_netinc.json';
const PROFIT = path.join(ROOT, 'data/profit.json');
const MIRROR = path.join(ROOT, 'data/profit.json.js');
const EXPECTED_ENDS = ['2022-03-31', '2023-03-31', '2024-03-31', '2025-03-31', '2026-03-31'];

const die = (msg) => { console.error('FAIL ' + msg); process.exit(1); };
const clone = (o) => JSON.parse(JSON.stringify(o));

const { patches } = loadPatches(ROOT, PATCH_FILE);
if (patches.length !== EXPECTED_ENDS.length) die(`expected ${EXPECTED_ENDS.length} patches, found ${patches.length}`);
if (patches.some(p => p.ticker !== 'SONY')) die('patch file may only contain SONY');
if (patches.some(p => p.field !== 'netInc')) die('patch file may only contain netInc');
if (patches.some(p => p.add)) die('add-field patches are not supported by this writer');
if (JSON.stringify(patches.map(p => p.end).sort()) !== JSON.stringify([...EXPECTED_ENDS].sort())) {
  die(`period set mismatch: ${patches.map(p => p.end).sort().join(',')}`);
}
for (const p of patches) {
  if (!/^\d{10}-\d{2}-\d{6}$/.test(String(p.accn || ''))) die(`${p.end}: missing/invalid accn`);
  if (typeof p.note !== 'string' || !p.note.trim()) die(`${p.end}: missing note`);
}

const profit = JSON.parse(fs.readFileSync(PROFIT, 'utf8'));
const before = clone(profit);

// ---------- 0) pre-conditions ----------
for (const p of patches) {
  const q = (profit.companies?.SONY?.quarters || []).find(x => x.end === p.end);
  if (!q) die(`SONY ${p.end}: period not found`);
  if (!Object.prototype.hasOwnProperty.call(q, 'netInc')) die(`SONY ${p.end}: netInc absent`);
  if (q.netInc !== p.old && q.netInc !== p.new) {
    die(`SONY ${p.end} netInc: on-disk ${q.netInc} !== old ${p.old} (and !== new ${p.new})`);
  }
}

// ---------- 1) apply ----------
let res;
try { res = applyRowPatches(profit, patches, { label: 'patch_rows_sony_netinc' }); }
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
      if (tk !== 'SONY' || k !== 'netInc' || !EXPECTED_ENDS.includes(nq[i].end)) errs.push(`illegal target ${tk}|${nq[i].end}|${k}`);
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
