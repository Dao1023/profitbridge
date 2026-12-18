/* Historical netInc correction regression (2026-11-20).
   Six single-quarter net-income values for 005930.KS / 066570.KS used stockanalysis `niToCommon`
   instead of IFRS net income attributable to owners of the parent. They are corrected through
   data/staging/patches/2026-11-20_netinc.json (old -> new, whitelisted netInc only, key order kept).

   Run: node tests/verify_historical_netinc.mjs   (pure data assertions, no browser, no server)
   Sources: DART 연결 손익계산서 '지배기업(의) 소유주지분' single-quarter column, cross-checked with
   Naver 금융 지배주주순이익 (억원, rounded) — see the patch file's _meta.sources for rcpNo/URLs.
   2026-12-01: SONY five annual netInc cells switched from ProfitLoss (total, incl. NCI) to
   attributable incl. discontinued ops via data/staging/patches/2026-12-01_sony_netinc.json;
   the six 2024-06..2025-12 quarterly rows are locked at their as-disclosed values (口径 A 未采用). */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadPatches, applyRowPatches } from '../scripts/lib/row_patches.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const P = JSON.parse(fs.readFileSync(new URL('../data/profit.json', import.meta.url), 'utf8'));
const MIRROR = fs.readFileSync(new URL('../data/profit.json.js', import.meta.url), 'utf8')
  .replace(/^window\.__PROFIT_DATA = /, '').replace(/;\s*$/, '');

let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.error('FAIL', msg); fails++; } else console.log('ok  ', msg); };
const approx = (a, b, tol) => a != null && b != null && Math.abs(a - b) <= Math.abs(b) * tol;

// DART-corrected attributable net income (KRW-M). Keep in sync with the patch file; the test also
// verifies the patch file itself, so drift between the two fails loudly instead of silently passing.
const FIX = {
  '005930.KS': {
    '2025-09-30': { old: 10552774, now: 12006461 },
    '2026-03-31': { old: 41401515, now: 47101190 },
    '2026-06-30': { old: 62564653, now: 71269468 },
  },
  '066570.KS': {
    '2025-09-30': { old: 348244, now: 385190 },
    '2026-03-31': { old: 737660, now: 815703 },
    '2026-06-30': { old: 604363, now: 668043 },
  },
};
const KEY5 = ['end', 'revenue', 'netInc', 'periodType', 'fxToUsd'];

// ---- A. the six rows carry the corrected values; the old values are gone ----
for (const [tk, rows] of Object.entries(FIX)) {
  const co = P.companies[tk];
  if (!co) { ok(false, `${tk} exists in profit.json`); continue; }
  for (const [end, v] of Object.entries(rows)) {
    const hits = co.quarters.filter(q => q.end === end);
    ok(hits.length === 1, `${tk} ${end} has exactly one row (got ${hits.length})`);
    const q = hits[0];
    if (!q) continue;
    ok(q.netInc === v.now, `${tk} ${end} netInc = ${v.now} (got ${q.netInc})`);
    ok(q.netInc !== v.old, `${tk} ${end} netInc no longer the niToCommon value ${v.old}`);
    // key set / order must be exactly the pre-existing 5-key shape: the patch writes a value, never a key
    ok(Object.keys(q).join(',') === KEY5.join(','),
      `${tk} ${end} keeps key order end,revenue,netInc,periodType,fxToUsd (got ${Object.keys(q).join(',')})`);
    ok(typeof q.periodType === 'string' && q.periodType.length > 0, `${tk} ${end} periodType retained (${q.periodType})`);
    ok(typeof q.revenue === 'number' && q.revenue > 0, `${tk} ${end} revenue untouched and > 0`);
  }
}

// ---- B. totals: the fix edits 6 rows, it never adds/removes a row ----
// 2026-11-22: batch17 adds SGCC (6 annual periods) -> 93 companies / 3748 quarters.
// 2026-11-22: batch-sgcc-q replaces those 6 annual rows with 41 single quarters -> 3783.
// 2026-11-26: batch18 adds ZH + LI 2026-09-30 -> 3785.
// 2026-12-01: batch19 adds 00151.HK(interim) + 01810.HK/03690.HK/03888.HK(q3) 2026-09-30 -> 3789.
// 2026-12-02: batch20 adds TCOM(q) 2026-09-30 (HKEX 公告) -> 3790.
// 2026-12-05: batch21 adds HPQ annual FY2026 (10-K) -> 3791. Q4 derived but not stored:
// profit.json keys periods by `end` alone, so the 2026-10-31 FY row and Q4 row cannot coexist.
// 2026-12-09: batch22 adds DELL FY2027 Q3 (10-Q, 2026-10-30) -> 3792.
// 2026-12-12: batch23 adds NVDA FY2027 Q3 (10-Q, 2026-10-25) -> 3793.
// 2026-12-16: batch24 adds ORCL FY2027 Q2 (10-Q, 2026-11-30) -> 3794.
// 2026-12-17: batch25 adds AVGO FY2026 Q4 (10-K, 2026-11-01) -> 3795.
// 2026-12-19: batch26 adds MU FY2027 Q1 (10-Q, 2026-12-03) -> 3796.
const totalQ = Object.values(P.companies).reduce((s, c) => s + c.quarters.length, 0);
ok(Object.keys(P.companies).length === 93, `companies = 93 (got ${Object.keys(P.companies).length})`);
ok(totalQ === 3796, `quarters = 3796 (got ${totalQ})`);

// ---- C. the committed patch layer is still in sync with the data: re-applying it is a no-op ----
const { patches } = loadPatches(ROOT);
ok(patches.length === 6, `patch file declares 6 value corrections (got ${patches.length})`);
const clone = JSON.parse(JSON.stringify(P));
const replay = applyRowPatches(clone, patches, { label: 'verify_historical_netinc' });
ok(replay.applied.length === 0, `patch file re-application is a no-op (applied ${replay.applied.length})`);
ok(replay.already.length === 6, `all 6 patches are already reflected in profit.json (got ${replay.already.length})`);
const fileMap = new Map(patches.map(p => [`${p.ticker}|${p.end}`, p]));
for (const [tk, rows] of Object.entries(FIX)) {
  for (const [end, v] of Object.entries(rows)) {
    const p = fileMap.get(`${tk}|${end}`);
    ok(p && p.field === 'netInc' && p.old === v.old && p.new === v.now,
      `patch file ${tk} ${end} maps ${v.old} -> ${v.now}`);
  }
}

// ---- D. no other 2025/2026 row of these two companies still holds a superseded value ----
for (const [tk, rows] of Object.entries(FIX)) {
  for (const [end, v] of Object.entries(rows)) {
    const bad = P.companies[tk].quarters.filter(q => q.end !== end && q.netInc === v.old);
    ok(bad.length === 0, `${tk} no other period still carries the superseded ${v.old}`);
  }
}

// ---- E. FY2025 regression: quarters + implied Q4 must reconcile with the FY attributable total ----
// data/profit.json stores Q1..Q3 2025 as single quarters plus the FY2025 annual row (no separate Q4 row),
// so the reconciliation is expressed through the implied Q4 = FY - ΣQ1..Q3. Q4 is independently sourced
// from Naver 금융 (2025.12. 지배주주순이익, 억원 -> KRW-M), which also pins the FY total.
const FY2025 = {
  // ticker: { fy: annual attributable netInc, q4: Naver 2025.12 attributable (KRW-M), quarters: [Q1,Q2,Q3] }
  '005930.KS': { fy: 44261000, q4: 19292100 },
  '066570.KS': { fy: 960600, q4: -828200 },
};
for (const [tk, v] of Object.entries(FY2025)) {
  const qs = P.companies[tk].quarters.filter(q => q.end >= '2025-01-01' && q.end <= '2025-12-31');
  const singles = qs.filter(q => q.periodType !== 'annual' && q.cumulative !== true);
  const annual = qs.find(q => q.periodType === 'annual');
  ok(!!annual, `${tk} has a FY2025 annual row`);
  ok(singles.length === 3, `${tk} has the three 2025 single quarters Q1..Q3 (got ${singles.length})`);
  if (!annual || singles.length !== 3) continue;
  ok(annual.netInc === v.fy || approx(annual.netInc, v.fy, 0.001),
    `${tk} FY2025 attributable netInc ≈ ${v.fy} (got ${annual.netInc})`);
  const sum3 = singles.reduce((s, q) => s + q.netInc, 0);
  const impliedQ4 = annual.netInc - sum3;
  ok(approx(impliedQ4, v.q4, 0.001),
    `${tk} FY2025 - Σ(Q1..Q3) = implied Q4 ${impliedQ4} ≈ Naver Q4 ${v.q4} within 0.1%`);
  ok(approx(sum3 + impliedQ4, annual.netInc, 1e-9), `${tk} Σquarters + implied Q4 = FY2025`);
}

// ---- F. SONY annual netInc = attributable to owners (2026-12-01); quarterly rows stay as disclosed ----
// Product decision: netInc uses the company-reported attributable bottom line INCLUDING discontinued
// operations (headline consistency). Only the five annual cells switch from ProfitLoss (total, incl.
// NCI); the six quarterly rows from 2024-06 keep their as-disclosed values. See KNOWN_CAVEATS §17-7.
const SONY_FY = {
  '2022-03-31': 882178,
  '2023-03-31': 1005277,
  '2024-03-31': 970573,
  '2025-03-31': 1141600,
  '2026-03-31': -326865,
};
const SONY_Q_FROZEN = {
  '2024-06-30': 231638,
  '2024-09-30': 338496,
  '2024-12-31': 373739,
  '2025-06-30': 236909,
  '2025-09-30': 361968,
  '2025-12-31': -1008612,
};
for (const [end, v] of Object.entries(SONY_FY)) {
  const q = P.companies.SONY.quarters.find(x => x.end === end);
  ok(q && q.netInc === v, `SONY ${end} netInc = ${v} attributable (got ${q && q.netInc})`);
}
for (const [end, v] of Object.entries(SONY_Q_FROZEN)) {
  const q = P.companies.SONY.quarters.find(x => x.end === end);
  ok(q && q.netInc === v, `SONY ${end} netInc stays as-disclosed ${v} (got ${q && q.netInc})`);
}
ok(/归母且含终止经营/.test(String(P.companies.SONY.notes || '')),
  'SONY notes document the attributable-incl-discontinued basis');
const sonyNetIncPatch = loadPatches(ROOT, 'data/staging/patches/2026-12-01_sony_netinc.json');
ok(sonyNetIncPatch.patches.length === 5
  && sonyNetIncPatch.patches.every(p => p.ticker === 'SONY' && p.field === 'netInc'),
  'SONY netInc patch file: exactly 5 SONY/netInc patches');
for (const p of sonyNetIncPatch.patches) {
  ok(SONY_FY[p.end] === p.new && p.old !== p.new,
    `patch ${p.end} maps ${p.old} -> ${p.new} (locked value ${SONY_FY[p.end]})`);
}

// ---- F2. TME 9 + DIDIY 2 annual netInc = attributable to owners (2026-12-01) ----
// Same root cause as SONY: these annual rows held ifrs-full:ProfitLoss (total, incl. NCI). The gap
// per cell is exactly that year's non-controlling interest. DIDIY 2022/2023 stay at the US GAAP
// attributable values (basis change to IFRS would be a different, product-deferred decision) and
// TSM's four 0.05-0.09% rows are deliberately untouched. See KNOWN_CAVEATS §18.
const TME_FY = {
  '2016-12-31': 82, '2017-12-31': 1326, '2019-12-31': 3982, '2020-12-31': 4155,
  '2021-12-31': 3029, '2022-12-31': 3677, '2023-12-31': 4920, '2024-12-31': 6644,
  '2025-12-31': 11056,
};
const DIDIY_FY = { '2024-12-31': 1258.329, '2025-12-31': 992.647 };
const DIDIY_USGAAP_FROZEN = { '2022-12-31': -23783.3, '2023-12-31': 493.5 };
const TSM_FROZEN = { '2020-12-31': 511008, '2021-12-31': 592880.6, '2023-12-31': 851027.7, '2024-12-31': 1157523.9 };
for (const [end, v] of Object.entries(TME_FY)) {
  const hit = P.companies.TME.quarters.filter(q => q.end === end);
  ok(hit.length === 1, `TME ${end} has exactly one row (got ${hit.length})`);
  ok(hit[0] && hit[0].netInc === v, `TME ${end} netInc = ${v} attributable (got ${hit[0] && hit[0].netInc})`);
}
for (const [end, v] of Object.entries(DIDIY_FY)) {
  const q = P.companies.DIDIY.quarters.find(x => x.end === end);
  ok(q && q.netInc === v, `DIDIY ${end} netInc = ${v} IFRS attributable (got ${q && q.netInc})`);
}
for (const [end, v] of Object.entries(DIDIY_USGAAP_FROZEN)) {
  const q = P.companies.DIDIY.quarters.find(x => x.end === end);
  ok(q && q.netInc === v, `DIDIY ${end} netInc stays US GAAP attributable ${v} (got ${q && q.netInc})`);
}
for (const [end, v] of Object.entries(TSM_FROZEN)) {
  const q = P.companies.TSM.quarters.find(x => x.end === end);
  ok(q && q.netInc === v, `TSM ${end} netInc untouched ${v} (got ${q && q.netInc})`);
}
ok(String(P.companies.TME.notes || '').includes('netInc 口径（2026-12-01）')
  && String(P.companies.TME.notes || '').includes('归母'),
  'TME notes document the attributable basis');
ok(String(P.companies.DIDIY.notes || '').includes('IFRS 1 首次采用')
  && String(P.companies.DIDIY.notes || '').includes('-11,720.334')
  && String(P.companies.DIDIY.notes || '').includes('跨准则不可直接比较'),
  'DIDIY notes document US GAAP 2022/23 vs IFRS 2024/25 + the deferred IFRS restatement values');
const parentPatch = loadPatches(ROOT, 'data/staging/patches/2026-12-01_netinc_parent.json');
ok(parentPatch.patches.length === 11
  && parentPatch.patches.every(p => (p.ticker === 'TME' || p.ticker === 'DIDIY') && p.field === 'netInc'),
  'netInc parent patch file: exactly 11 TME/DIDIY netInc patches');
const parentReplay = applyRowPatches(JSON.parse(JSON.stringify(P)), parentPatch.patches, { label: 'verify_netinc_parent' });
ok(parentReplay.applied.length === 0 && parentReplay.already.length === 11,
  `netInc parent patch re-application is a no-op (applied ${parentReplay.applied.length}, already ${parentReplay.already.length})`);
for (const p of parentPatch.patches) {
  const locked = p.ticker === 'TME' ? TME_FY[p.end] : DIDIY_FY[p.end];
  ok(locked === p.new && p.old !== p.new && typeof p.accn === 'string',
    `patch ${p.ticker} ${p.end} maps ${p.old} -> ${p.new} (locked ${locked})`);
}

// ---- F3. root cause stays fixed in the fetcher: netInc is no longer a taxonomy-blind union ----
const FETCH_SRC = fs.readFileSync(new URL('../scripts/fetch_profit.mjs', import.meta.url), 'utf8');
ok(!/netInc\s*:\s*\[/.test(FETCH_SRC.slice(FETCH_SRC.indexOf('const TAGS'), FETCH_SRC.indexOf('const DERIVED_KEYS'))),
  'fetch_profit.mjs: netInc removed from the TAGS/IFRS_TAGS unions');
ok(FETCH_SRC.includes('function collectNetInc(')
  && FETCH_SRC.includes('ProfitLossAttributableToOwnersOfParent')
  && FETCH_SRC.includes('ProfitLossAttributableToNoncontrollingInterests'),
  'fetch_profit.mjs: collectNetInc() resolves the IFRS attributable concept (with NCI fallback)');

// ---- G. mirror is a deep-equal copy (the patch writer keeps data/profit.json.js in sync) ----
ok(JSON.stringify(JSON.parse(MIRROR)) === JSON.stringify(P), 'data/profit.json.js mirror deep-equals data/profit.json');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS (historical netInc corrections)');
process.exit(fails ? 1 : 0);
