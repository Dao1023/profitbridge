#!/usr/bin/env node
/**
 * patch_rows_2026-11-26_opinc_wave3.mjs — TME / BABA / DIDIY 32 opInc cells -> as-reported.
 *
 * 22 OVERRIDE cells (TME 16 quarters, BABA 5 quarters, DIDIY 1 quarter):
 *   stockanalysis normalized operating income moves items the companies report INSIDE operating
 *   profit to below the line. TME operating profit includes interest income + other gains, net
 *   (20-F FY2025 R2: 14,535 - 941 - 3,916 + 1,054 + 2,632 = 13,364) -> all TME periods understated;
 *   BABA SA adds goodwill/asset impairments back -> 5 quarters overstated; DIDIY SA adds back the
 *   2021Q3 asset writedown -2,200 -> loss understated.
 * 10 ADD-FIELD cells (TME annual FY2016-FY2025):
 *   the annual rows carry gross but never carried opInc. These use the new `add:true` patch type of
 *   scripts/lib/row_patches.mjs: the row object is rebuilt with opInc inserted after `gross`
 *   (fixed anchor rule: gross -> revenue -> end), never appended at the end of the object.
 *
 * Semantics:
 *   * only opInc may be written; every target period must exist; override rows must already carry
 *     opInc (key order never moves), add rows must not (or already equal the target value).
 *   * before applying, on-disk value must equal `old` (overrides) / field absent (adds);
 *     already-new is accepted as an idempotent no-op.
 *   * asserts every other period is byte-identical, company metadata/order unchanged, and for add
 *     rows that the new key sits exactly at the documented anchor.
 *   * writes data/profit.json + data/profit.json.js mirror and deep-equals the mirror.
 *
 * 用法:
 *   node scripts/patch_rows_2026-11-26_opinc_wave3.mjs            # apply
 *   node scripts/patch_rows_2026-11-26_opinc_wave3.mjs --dry
 *
 * 退出码: 0 = applied or already applied; 1 = verification failure (nothing written)
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert';
import { loadPatches, applyRowPatches, PATCHABLE_FIELDS } from './lib/row_patches.mjs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const argOf = (name) => {
  const a = process.argv.find(x => x.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3) : null;
};
const DRY = process.argv.includes('--dry') || process.env.DRY === '1';
const DEFAULT_PATCH_FILE = 'data/staging/patches/2026-11-26_opinc_wave3.json';
const PATCH_FILE = argOf('patch-file') || DEFAULT_PATCH_FILE;
const PROFIT = path.join(ROOT, 'data/profit.json');
const MIRROR = path.join(ROOT, 'data/profit.json.js');
const EXPECTED = 32;

const die = (msg) => { console.error('FAIL ' + msg); process.exit(1); };
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const clone = (o) => JSON.parse(JSON.stringify(o));

const { doc, patches } = loadPatches(ROOT, PATCH_FILE);
const badFields = [...new Set(patches.map(p => p.field))].filter(f => f !== 'opInc');
if (badFields.length) die(`patch file may only contain opInc; found ${badFields.join(', ')}`);
if (patches.length !== EXPECTED) die(`expected ${EXPECTED} opInc patches, found ${patches.length}`);
const nAdd = patches.filter(p => p.add === true).length;
if (nAdd !== 10) die(`expected 10 add-field patches, found ${nAdd}`);

const profit = JSON.parse(fs.readFileSync(PROFIT, 'utf8'));
const before = clone(profit);
const beforeSha = sha(PROFIT);

// ---------- 0) pre-conditions + key-order baseline ----------
const rows = new Map(); // "tk|end" -> { row, keys, json, periodType, add }
for (const p of patches) {
  const co = profit.companies?.[p.ticker];
  if (!co) die(`company ${p.ticker} not found in data/profit.json`);
  const q = (co.quarters || []).find(x => x.end === p.end);
  if (!q) die(`${p.ticker} ${p.end}: period not found`);
  const has = Object.prototype.hasOwnProperty.call(q, p.field);
  if (p.add === true) {
    if (has && q[p.field] !== p.value) die(`${p.ticker} ${p.end}: field exists with ${q[p.field]} (expected absent or ${p.value})`);
  } else {
    if (!has) die(`${p.ticker} ${p.end}: field '${p.field}' absent — override requires the key to already exist`);
    if (q[p.field] !== p.old && q[p.field] !== p.new) {
      die(`${p.ticker} ${p.end} ${p.field}: on-disk value ${q[p.field]} !== expected old ${p.old} (and !== new ${p.new})`);
    }
  }
  rows.set(`${p.ticker}|${p.end}`, { row: q, keys: Object.keys(q), json: JSON.stringify(q), periodType: q.periodType, add: p.add === true });
}

// ---------- 1) apply ----------
let res;
try { res = applyRowPatches(profit, patches, { label: 'patch_rows_opinc_wave3' }); }
catch (e) { die(e.message); }

// ---------- 2) post-conditions ----------
const errs = [];
for (const [key, meta] of rows) {
  const [tk, end] = key.split('|');
  const q = profit.companies[tk].quarters.find(x => x.end === end);
  const keysNow = Object.keys(q);
  const patch = patches.find(p => p.ticker === tk && p.end === end);
  if (meta.add) {
    if (meta.keys.includes('opInc')) {
      // idempotent second run: the key is already there, order must not move
      if (JSON.stringify(keysNow) !== JSON.stringify(meta.keys)) errs.push(`${key}: add re-run changed key order`);
    } else {
      const anchor = ['gross', 'revenue', 'end'].find(k => meta.keys.includes(k));
      const expectedKeys = [];
      for (const k of meta.keys) { expectedKeys.push(k); if (k === anchor) expectedKeys.push('opInc'); }
      if (JSON.stringify(keysNow) !== JSON.stringify(expectedKeys)) {
        errs.push(`${key}: add key order ${JSON.stringify(keysNow)} != expected ${JSON.stringify(expectedKeys)}`);
      }
    }
    if (q.opInc !== patch.value) errs.push(`${key}: opInc ${q.opInc} != ${patch.value}`);
    // every other field untouched (compare with opInc stripped from both sides; on a re-run the
    // pre-image already has the key)
    const strip = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'opInc'));
    if (JSON.stringify(strip(q)) !== JSON.stringify(strip(meta.row))) errs.push(`${key}: add changed another field`);
  } else {
    if (JSON.stringify(keysNow) !== JSON.stringify(meta.keys)) errs.push(`${key}: key order changed ${meta.keys} -> ${keysNow}`);
    const asBefore = clone(q);
    const wasApplied = (res.applied || []).some(a => a.ticker === tk && a.end === end && a.field === patch.field);
    asBefore[patch.field] = wasApplied ? patch.old : patch.new;
    if (JSON.stringify(asBefore) !== meta.json) errs.push(`${key}: unexpected change beyond ${patch.field}`);
  }
}
// every other row byte-identical
let checked = 0;
for (const [tk, co] of Object.entries(profit.companies)) {
  const oldCo = before.companies[tk];
  const oldQ = oldCo.quarters || [], newQ = co.quarters || [];
  if (oldQ.length !== newQ.length) { errs.push(`${tk}: period count ${oldQ.length} -> ${newQ.length}`); continue; }
  for (let i = 0; i < newQ.length; i++) {
    const k = `${tk}|${newQ[i].end}`;
    if (rows.has(k)) continue;
    if (JSON.stringify(oldQ[i]) !== JSON.stringify(newQ[i])) errs.push(`${k}: row changed although not a patch target`);
    checked++;
  }
  const meta = (o) => JSON.stringify(Object.fromEntries(Object.entries(o).filter(([k2]) => k2 !== 'quarters')));
  if (meta(oldCo) !== meta(co)) errs.push(`${tk}: company metadata changed`);
}
for (const k of Object.keys(before)) if (!(k in profit)) errs.push(`top-level key ${k} removed`);
if (JSON.stringify(Object.keys(before)) !== JSON.stringify(Object.keys(profit))) errs.push('top-level key order changed');
if (JSON.stringify(Object.keys(before.companies)) !== JSON.stringify(Object.keys(profit.companies))) errs.push('company order changed');
if (checked + rows.size !== Object.values(profit.companies).reduce((s, c) => s + c.quarters.length, 0)) {
  errs.push('row accounting mismatch (expected every row visited exactly once)');
}
if (errs.length) { console.error(errs.join('\n')); die('post-patch integrity assertions failed; nothing written'); }

// ---------- 3) write + mirror ----------
const summary = {
  patchFile: path.relative(ROOT, path.join(ROOT, PATCH_FILE)),
  applied: res.applied,
  already: res.already,
  untouchedRowsChecked: checked,
  addField: nAdd,
};
if (DRY) {
  console.log(JSON.stringify({ dry: true, ...summary }, null, 2));
  process.exit(0);
}
if (!res.applied.length) {
  console.log(JSON.stringify({ noop: true, sha256: beforeSha, ...summary }, null, 2));
  process.exit(0);
}
profit.updated = new Date().toISOString().slice(0, 10);
fs.writeFileSync(PROFIT, JSON.stringify(profit, null, 2) + '\n');
fs.writeFileSync(MIRROR, 'window.__PROFIT_DATA = ' + JSON.stringify(profit) + ';\n');
const mirrorPayload = fs.readFileSync(MIRROR, 'utf8').replace(/^window\.__PROFIT_DATA = /, '').replace(/;\n$/, '');
assert.deepStrictEqual(JSON.parse(mirrorPayload), profit, 'mirror data/profit.json.js != data/profit.json');
console.log(JSON.stringify({ ...summary, beforeSha, afterSha: sha(PROFIT), afterMirrorSha: sha(MIRROR), metaId: doc._meta && doc._meta.id }, null, 2));
