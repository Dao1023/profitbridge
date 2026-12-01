#!/usr/bin/env node
/**
 * verify_row_patch_addfield.mjs — locks the `add:true` (add-field) patch type in
 * scripts/lib/row_patches.mjs.
 *
 * Why: TME's 10 annual rows carried gross but never carried opInc. Assigning
 * `row.opInc = v` would append the key at the END of the object, which breaks the canonical key
 * order and makes merge_batches' rebuild differ from disk. The add-field patch rebuilds the row and
 * inserts the field at a fixed anchor: after `gross` if present, else after `revenue`, else after
 * `end`. This test pins that rule, idempotency, and the refuse-on-existing guard.
 *
 * 用法: node tests/verify_row_patch_addfield.mjs
 * 退出码: 0 = pass; 1 = fail
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPatches, applyRowPatches, DEFAULT_PATCH_FILES } from '../scripts/lib/row_patches.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
let fails = 0;
const ok = (cond, msg, detail) => {
  if (cond) console.log('ok  ', msg);
  else { console.error('FAIL', msg); if (detail !== undefined) console.error(String(detail).slice(0, 2000)); fails++; }
};
const throws = (fn, needle, msg) => {
  try { fn(); ok(false, msg, 'did not throw'); }
  catch (e) { ok(String(e.message).includes(needle), msg, e.message); }
};

const mk = (quarters) => ({ companies: { TST: { quarters } }, updated: '2026-11-26' });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-addfield-'));
const writePatch = (name, body) => {
  const p = path.join(tmp, name);
  fs.writeFileSync(p, JSON.stringify(body));
  return p;
};

// ---------- A) anchor rule: gross > revenue > end ----------
{
  const profit = mk([
    { end: '2020-12-31', revenue: 100, gross: 40, netInc: 5 },
    { end: '2021-12-31', revenue: 100, netInc: 5 },
    { end: '2022-12-31' },
  ]);
  const patches = [
    { ticker: 'TST', end: '2020-12-31', field: 'opInc', add: true, value: 7 },
    { ticker: 'TST', end: '2021-12-31', field: 'opInc', add: true, value: 8 },
    { ticker: 'TST', end: '2022-12-31', field: 'opInc', add: true, value: 9 },
  ];
  const res = applyRowPatches(profit, patches, { label: 'test-add' });
  const [a, b, c] = profit.companies.TST.quarters;
  ok(res.applied.length === 3, 'three add-field patches applied');
  ok(JSON.stringify(Object.keys(a)) === JSON.stringify(['end', 'revenue', 'gross', 'opInc', 'netInc']),
    'inserted after gross', Object.keys(a));
  ok(JSON.stringify(Object.keys(b)) === JSON.stringify(['end', 'revenue', 'opInc', 'netInc']),
    'inserted after revenue when gross absent', Object.keys(b));
  ok(JSON.stringify(Object.keys(c)) === JSON.stringify(['end', 'opInc']),
    'inserted after end when gross/revenue absent', Object.keys(c));
  ok(a.opInc === 7 && b.opInc === 8 && c.opInc === 9, 'values written');
  ok(res.applied.every(x => x.add === true && x.insertedAfter), 'applied entries record anchor');

  // ---------- B) idempotent second run: no mutation, reported as already ----------
  const snapshot = JSON.stringify(profit);
  const res2 = applyRowPatches(profit, patches, { label: 'test-add-2' });
  ok(res2.applied.length === 0 && res2.already.length === 3, 'second run is a no-op (already=3)');
  ok(JSON.stringify(profit) === snapshot, 'second run leaves payload byte-identical');
}

// ---------- C) existing field with a DIFFERENT value is refused (no double insert) ----------
{
  const profit = mk([{ end: '2020-12-31', revenue: 100, gross: 40, opInc: 1 }]);
  const before = JSON.stringify(profit);
  throws(() => applyRowPatches(profit, [
    { ticker: 'TST', end: '2020-12-31', field: 'opInc', add: true, value: 2 },
  ], { label: 'test-exists' }), 'field-exists', 'add on an existing different value throws field-exists');
  ok(JSON.stringify(profit) === before, 'refused add leaves payload untouched');
}

// ---------- D) loadPatches validation for add patches ----------
{
  const good = writePatch('good.json', { patches: [
    { ticker: 'TST', end: '2020-12-31', field: 'opInc', add: true, value: 2 },
  ] });
  ok(loadPatches(ROOT, good).patches[0].add === true, 'loadPatches accepts add:true + value');

  const withOld = writePatch('with-old.json', { patches: [
    { ticker: 'TST', end: '2020-12-31', field: 'opInc', add: true, value: 2, old: 1, new: 2 },
  ] });
  throws(() => loadPatches(ROOT, withOld), 'must not carry old/new', 'add patch carrying old/new is rejected');

  const noValue = writePatch('no-value.json', { patches: [
    { ticker: 'TST', end: '2020-12-31', field: 'opInc', add: true },
  ] });
  throws(() => loadPatches(ROOT, noValue), 'add requires a finite value', 'add patch without value is rejected');

  const dup = writePatch('dup.json', { patches: [
    { ticker: 'TST', end: '2020-12-31', field: 'opInc', add: true, value: 2 },
    { ticker: 'TST', end: '2020-12-31', field: 'opInc', add: true, value: 3 },
  ] });
  throws(() => loadPatches(ROOT, dup), 'duplicate patch', 'duplicate add patches are rejected');
}

// ---------- E) override regression: value changes, key order stays ----------
{
  const profit = mk([{ end: '2020-12-31', revenue: 100, gross: 40, opInc: 1 }]);
  const keys = Object.keys(profit.companies.TST.quarters[0]);
  applyRowPatches(profit, [{ ticker: 'TST', end: '2020-12-31', field: 'opInc', old: 1, new: 2 }], { label: 'test-ovr' });
  ok(profit.companies.TST.quarters[0].opInc === 2, 'override writes new value');
  ok(JSON.stringify(Object.keys(profit.companies.TST.quarters[0])) === JSON.stringify(keys), 'override keeps key order');
}

// ---------- F) every committed default patch file still loads ----------
{
  let n = 0;
  for (const f of DEFAULT_PATCH_FILES) {
    const { patches } = loadPatches(ROOT, f);
    n += patches.length;
    ok(patches.length > 0, `loads ${f}`);
  }
  ok(n >= 32, `default patch files carry >= 32 patches (got ${n})`);
  const wave = loadPatches(ROOT, 'data/staging/patches/2026-11-26_opinc_wave3.json').patches;
  ok(wave.length === 32, 'wave3 patch file has 32 patches', wave.length);
  ok(wave.filter(p => p.add === true).length === 10, 'wave3 has 10 add-field patches');
  ok(wave.filter(p => p.add === true).every(p => p.ticker === 'TME' && p.field === 'opInc'),
    'all add-field patches are TME opInc');
}

// ---------- G) SONY 20 格（15 覆盖 + 5 新增年度字段）落在磁盘上且键序正确 ----------
{
  const sony = loadPatches(ROOT, 'data/staging/patches/2026-12-01_sony_opinc.json').patches;
  ok(sony.length === 20, `SONY patch file has 20 patches (got ${sony.length})`);
  ok(sony.every(p => p.ticker === 'SONY' && p.field === 'opInc'), 'SONY patch file only touches SONY opInc');
  const sonyAdds = sony.filter(p => p.add === true);
  ok(sonyAdds.length === 5, `SONY has 5 add-field patches (got ${sonyAdds.length})`);
  ok(sony.length - sonyAdds.length === 15, 'SONY has 15 override patches');
  ok(JSON.stringify(sonyAdds.map(p => p.end).sort()) ===
    JSON.stringify(['2022-03-31', '2023-03-31', '2024-03-31', '2025-03-31', '2026-03-31']),
    'SONY add-field periods are exactly FY2022-FY2026 annuals');

  const profit = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/profit.json'), 'utf8'));
  for (const p of sony) {
    const q = (profit.companies.SONY.quarters || []).find(x => x.end === p.end);
    ok(!!q, `SONY ${p.end} exists on disk`);
    if (!q) continue;
    const keys = Object.keys(q);
    if (p.add === true) {
      ok(q[p.field] === p.value, `SONY ${p.end} add ${p.field} == ${p.value} (got ${q[p.field]})`);
      ok(keys.indexOf(p.field) === keys.indexOf('gross') + 1,
        `SONY ${p.end} ${p.field} sits immediately after gross`, keys);
      ok(keys.includes('gross'), `SONY ${p.end} has a gross anchor`);
    } else {
      ok(q[p.field] === p.new, `SONY ${p.end} override ${p.field} == ${p.new} (got ${q[p.field]})`);
    }
  }
}

console.log(fails ? `\nFAILED (${fails})` : '\nALL PASS');
process.exit(fails ? 1 : 0);
