// fetch_profit.mjs — pull real GAAP quarterly data from SEC EDGAR XBRL companyfacts API.
// Output: data/profit.json  ($M, currency USD-M)
//
// Root causes fixed vs the original version (audit 2026-10-26):
//  1. Tag switch mid-history: single-tag "pick one winner" dropped every quarter covered only
//     by the older tag (GOOGL 2021-09..2024-03 gap: Revenues stops 2021-06, resumes 2024-06,
//     while RevenueFromContractWithCustomer* covers the gap). FIX: UNION all candidate tags
//     per period end, earlier tag in the list wins on overlap (keeps prior values stable).
//  2. Fiscal Q4 never filed as a quarterly fact (calendar-year filers GOOGL/META/AMZN Dec-Q,
//     NVDA/AVGO Jan/Nov-Q appear in the 10-K only as a ~365-day annual period).
//     FIX: derive Q4 = FY(annual fact) − Q1 − Q2 − Q3 for every metric, per fiscal year.
//  3. TSM files under ifrs-full with ANNUAL facts only (20-F) — no quarterly XBRL exists on
//     EDGAR; cannot be included without fabricating numbers → stays in skipped[] (documented).
// Usage: NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:7897 node fetch_profit.mjs
import fs from 'node:fs';
import path from 'node:path';

const UA = 'ProfitBridgeDashboard research contact@example.com';
// registry: ticker/cik/names come from data/companies.json; extra fetch-only companies stay inline
const REGISTRY = JSON.parse(fs.readFileSync(path.join('data', 'companies.json'), 'utf8'));
const EXTRA = [
  { ticker: 'AVGO', cik: 1730168, name: 'Broadcom Inc.' },
];
const COMPANIES = [...REGISTRY.map(c => ({ ticker: c.ticker, cik: c.cik, name: c.nameEn, frequency: c.frequency || 'q' })), ...EXTRA];

// metric → ordered tag candidates (union; earlier tag wins an overlapping period end).
// `gross` falls back to revenue − cost when no GrossProfit fact exists for a period
// (GOOGL files CostOfRevenue, AMZN CostOfSales — real filed data, not fabricated).
const TAGS = {
  revenue: ['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'RevenueFromContractWithCustomerIncludingAssessedTax', 'SalesRevenueNet'],
  gross: ['GrossProfit'],
  cost: ['CostOfRevenue', 'CostOfRevenues', 'CostOfSales', 'CostOfGoodsAndServicesSold'],
  opInc: ['OperatingIncomeLoss'],
  // netInc 不在这张「标签并集」表里：它需要按期末做优先级解析（us-gaap 归母 → IFRS 归母 →
  // IFRS Total − 少数股东），见下方 collectNetInc()。历史教训：旧版把 us-gaap 的 `ProfitLoss`
  // 与 ifrs-full 的 `ProfitLoss` 混在同一并集，两者都是「含少数股东的总利润」，IFRS 申报人因此
  // 整体多算一个 NCI（SONY/TME/TSM/DIDIY，2026-12-01 审计）。
  rd: ['ResearchAndDevelopmentExpense', 'TechnologyAndContentExpense'],
  sga: ['SellingGeneralAndAdministrativeExpense'],
  tax: ['IncomeTaxExpenseBenefit', 'IncomeTaxExpense'],
};
// IFRS-only filers (ifrs-full taxonomy: TSM/SPOT/TME) don't use us-gaap tags — also try
// these aliases under 'ifrs-full' (union; us-gaap facts still win on overlapping ends
// because collectTag returns us-gaap first and collectMetric keeps the first tag hit).
const IFRS_TAGS = {
  revenue: ['Revenue', 'RevenueFromContractsWithCustomers'],
  gross: ['GrossProfit'],
  cost: ['CostOfSales'],
  opInc: ['OperatingIncomeLoss'],
  // 同样没有 netInc：IFRS 用 ifrs-full:ProfitLossAttributableToOwnersOfParent（归母），
  // 缺失该概念时才用 ProfitLoss − ProfitLossAttributableToNoncontrollingInterests 派生。
  rd: ['ResearchAndDevelopmentExpense'],
  sga: ['SellingGeneralAndAdministrativeExpense'],
  tax: ['IncomeTaxExpense'],
};
const DERIVED_KEYS = ['revenue', 'gross', 'cost', 'opInc', 'netInc', 'rd', 'sga', 'tax'];
// 真实毛亏公司白名单（源头即负毛利，非脏数据）：存储半导体下行 / Model S 爬坡 / 早期平台补贴。
const NEG_GROSS_OK = new Set(['MU', 'TSLA', 'PDD']);

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function getJSON(url) {
  let err;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Encoding': 'gzip, deflate' } });
      if (res.status === 429 || res.status >= 500) throw new Error('HTTP ' + res.status);
      if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + url);
      return await res.json();
    } catch (e) {
      err = e;
      if (attempt === 6) throw e;
      await sleep(1200 * attempt);
    }
  }
  throw err;
}

const days = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400000);

// For one XBRL tag: map of period-end → best fact, split into quarterly (85–100d) and
// annual (330–400d, 10-K full-year periods used for Q4 derivation).
// `taxonomies` defaults to both; netInc passes a single taxonomy because US GAAP and IFRS tag the
// same concept names with different meaning (us-gaap ProfitLoss = total, ifrs-full ProfitLoss = total).
function collectTag(facts, tag, cur, taxonomies = ['us-gaap', 'ifrs-full']) {
  const units = taxonomies.flatMap(tax => {
    const node = facts?.facts?.[tax]?.[tag];
    return node?.units && Array.isArray(node.units[cur]) ? [node.units[cur]] : [];
  }).flat();
  if (!units.length) return null;
  const q = new Map(), a = new Map();
  const score = x => (x.form === '10-Q' ? 2 : x.form === '10-K' ? 1 : 0) + (x.fp === 'Q' ? 0.5 : 0);
  for (const f of units) {
    if (!f.start || !f.end) continue;
    const d = days(f.start, f.end);
    const tgt = d >= 85 && d <= 100 ? q : (d >= 330 && d <= 400 ? a : null);
    if (!tgt) continue;
    const prev = tgt.get(f.end);
    if (!prev || score(f) > score(prev) || (score(f) === score(prev) && f.fy > prev.fy)) tgt.set(f.end, f);
  }
  return { q, a };
}

// Union across candidate tags for one metric: { q: end→val, a: end→val }.
// Earlier tag in the list wins on overlapping ends (keeps previously published values stable).
// Company reporting currency: foreign private issuers file in their reporting currency
// (SPOT EUR, SONY JPY, TME CNY, TSM TWD+USD). Prefer USD when the company reports in both
// (TSM), else use the currency of its primary revenue tags — values are stored as filed.
function pickCurrency(facts) {
  const cands = ['us-gaap', 'ifrs-full'].flatMap(tax =>
    ['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenue', 'RevenueFromContractsWithCustomers']
      .map(t => facts?.facts?.[tax]?.[t]?.units).filter(Boolean));
  const keys = [...new Set(cands.flatMap(u => Object.keys(u)))].filter(k => /^[A-Z]{3}$/.test(k));
  if (keys.includes('USD')) return 'USD';
  return keys[0] || 'USD';
}

function collectMetric(facts, tagList, cur) {
  const out = { q: new Map(), a: new Map(), used: [] };
  for (const tag of tagList) {
    const c = collectTag(facts, tag, cur);
    if (!c) continue;
    out.used.push(tag);
    for (const [end, f] of c.q) if (!out.q.has(end)) out.q.set(end, f.val);
    for (const [end, f] of c.a) if (!out.a.has(end)) out.a.set(end, f.val);
  }
  return out.used.length ? out : null;
}

// Net income resolution — the station column is 归母 (net income attributable to owners of the
// parent), so per period end the first available source wins, in this order:
//   1. us-gaap:NetIncomeLoss — SEC's own label is "Net Income (Loss) Attributable to Parent", i.e.
//      already 归母. This is the US GAAP branch and is intentionally unchanged.
//   2. ifrs-full:ProfitLossAttributableToOwnersOfParent — the IFRS 归母 bottom line
//      (includes discontinued operations, same column as the 20-F R4/R2 statement).
//   3. ifrs-full:ProfitLoss − ifrs-full:ProfitLossAttributableToNoncontrollingInterests — derived
//      归母 for a period that only tags the year's total plus NCI (no attributable fact).
//   4. us-gaap:ProfitLoss — TOTAL incl. NCI, kept only as an absolute last resort for a filer that
//      never tags NetIncomeLoss; it must never outrank 2/3 (that was the 2026-12-01 root cause).
// `used` records which sources actually contributed, for the fetch log / spot checks.
function collectNetInc(facts, cur) {
  const out = { q: new Map(), a: new Map(), used: [] };
  const valMap = (tax, tag) => {
    const c = collectTag(facts, tag, cur, [tax]);
    if (!c) return null;
    const m = { q: new Map(), a: new Map() };
    for (const [end, f] of c.q) m.q.set(end, f.val);
    for (const [end, f] of c.a) m.a.set(end, f.val);
    return m;
  };
  const merge = (m, label) => {
    if (!m) return;
    let hit = 0;
    for (const s of ['q', 'a']) for (const [end, v] of m[s]) if (!out[s].has(end)) { out[s].set(end, v); hit++; }
    if (hit) out.used.push(label);
  };
  merge(valMap('us-gaap', 'NetIncomeLoss'), 'us-gaap:NetIncomeLoss');
  merge(valMap('ifrs-full', 'ProfitLossAttributableToOwnersOfParent'), 'ifrs-full:ProfitLossAttributableToOwnersOfParent');
  const total = valMap('ifrs-full', 'ProfitLoss');
  const nci = valMap('ifrs-full', 'ProfitLossAttributableToNoncontrollingInterests');
  if (total) {
    const derived = { q: new Map(), a: new Map() };
    for (const s of ['q', 'a']) {
      for (const [end, v] of total[s]) {
        if (out[s].has(end) || !nci || !nci[s].has(end)) continue;
        derived[s].set(end, v - nci[s].get(end));
      }
    }
    merge(derived, 'derived:ifrs-full ProfitLoss − ProfitLossAttributableToNoncontrollingInterests');
  }
  merge(valMap('us-gaap', 'ProfitLoss'), 'us-gaap:ProfitLoss (total incl. NCI, last resort)');
  return out.used.length ? out : null;
}

// Derive the fiscal Q4 (annual period minus the 3 quarters inside it) for one metric.
// Returns { end, val, derived:true } for annual ends that have no quarterly fact but do have the
// three intra-year quarterly ends (within 290 days before the FY end). Value gates (REPORT §四 A1):
//   * revenue 派生值 <=0 -> 记为 failure 并丢弃（负/零季度不可能是真实收入）；
//   * revenue/gross 派生值 > 3× 该年最大季度 -> 记为 failure（疑「年度值被当季度」/基准混用）；
//   * 其余 metric(netInc/opInc 等可为负) 只做量级护栏，不做 v<=0 硬约束。
function deriveQ4(metric, ticker, failures, key) {
  if (!metric) return [];
  const out = [];
  for (const [fyEnd, aval] of metric.a) {
    if (metric.q.has(fyEnd)) continue;
    const intra = [...metric.q.keys()].filter(e => {
      const d = days(e, fyEnd);
      return d > 0 && d < 290;
    }).sort();
    if (intra.length !== 3) continue;
    const sum = intra.reduce((s, e) => s + metric.q.get(e), 0);
    const v = aval - sum;
    if (!Number.isFinite(v)) continue;
    if (key === 'revenue' && v <= 0) {
      failures.push({ ticker, kind: 'derivedQ4<=0', end: fyEnd, key, val: v });
      continue;
    }
    const mx = Math.max(...intra.map(e => metric.q.get(e)));
    if ((key === 'revenue' || key === 'gross') && mx > 0 && v > mx * 3) {
      failures.push({ ticker, kind: 'derivedQ4>3xMaxQuarter', end: fyEnd, key, val: v, maxQuarter: mx });
    }
    out.push({ end: fyEnd, val: v, derived: true });
  }
  return out;
}

async function fetchCompany(c) {
  const freq = c.frequency === 'annual' ? 'annual' : 'q';
  const facts = await getJSON(`https://data.sec.gov/api/xbrl/companyfacts/CIK${String(c.cik).padStart(10, '0')}.json`);
  const entityName = facts.entityName || c.name;
  const cur = pickCurrency(facts);
  const picked = {}, failures = [];
  for (const [key, tags] of Object.entries(TAGS)) {
    const tagList = [...tags, ...(IFRS_TAGS[key] || [])];
    picked[key] = collectMetric(facts, tagList, cur);
    if (!picked[key] && key === 'revenue') {
      failures.push({ ticker: c.ticker, kind: 'metric-missing', reason: `no XBRL facts for ${key} (tags: ${tags.join(', ')})` });
    }
  }
  // netInc 单独解析（归母口径，见 collectNetInc）：不能和其它 metric 一起做标签并集，
  // 因为 us-gaap:NetIncomeLoss（归母）与 ifrs-full:ProfitLoss（含少数股东）同名字段语义不同。
  picked.netInc = collectNetInc(facts, cur);
  if (!picked.netInc) {
    failures.push({ ticker: c.ticker, kind: 'metric-missing', reason: 'no XBRL facts for netInc (tried us-gaap:NetIncomeLoss, ifrs-full:ProfitLossAttributableToOwnersOfParent, derived ifrs-full ProfitLoss − ProfitLossAttributableToNoncontrollingInterests)' });
  }
  if (!picked.revenue || !picked.netInc) return { ticker: c.ticker, cik: c.cik, name: entityName, status: 'skipped', reason: 'missing revenue/net income XBRL data', failures };

  const derivedEnds = new Set(); // revenue 为派生 Q4 的财年末（打 derived 标记 + derived gross>revenue 断言）
  if (freq === 'q') {
    // merge derived Q4s into the quarterly maps
    for (const key of DERIVED_KEYS) {
      for (const { end, val } of deriveQ4(picked[key], c.ticker, failures, key)) {
        picked[key].q.set(end, val);
        if (key === 'revenue') derivedEnds.add(end);
      }
    }
  }
  // gross fallback: revenue − cost where GrossProfit absent (both cadences)
  const seriesMap = freq === 'annual' ? 'a' : 'q';
  for (const [end, rev] of picked.revenue[seriesMap]) {
    if (picked.gross?.[seriesMap].has(end)) continue;
    const cost = picked.cost?.[seriesMap].get(end);
    if (cost != null) {
      if (!picked.gross) picked.gross = { q: new Map(), a: new Map(), used: ['derived: revenue − cost'] };
      picked.gross[seriesMap].set(end, rev - cost);
    }
  }

  const ends = [...picked.revenue[seriesMap].keys()].sort();
  const quarters = [];
  for (const end of ends) {
    const q = { end };
    for (const key of DERIVED_KEYS) {
      const v = picked[key]?.[seriesMap].get(end);
      if (v != null) q[key] = Math.round(v / 1e6 * 10) / 10; // USD → $M
    }
    delete q.cost;
    if (q.revenue == null || q.netInc == null) continue;
    if (derivedEnds.has(end)) q.derived = true; // 标记派生 Q4（REPORT §四 A1/A2）
    quarters.push(q);
  }
  // full continuous history: keep the longest consecutive run whose period ends are all
  // inside the cadence window (q: 80–100d; annual: 300–400d), strict suffix. No cap —
  // full history is kept (user directive: no truncation); EDGAR XBRL coverage is what it is.
  const [loD, hiD] = freq === 'annual' ? [300, 400] : [80, 100];
  let start = quarters.length - 1;
  while (start > 0) {
    const d = days(quarters[start - 1].end, quarters[start].end);
    if (d < loD || d > hiD) break;
    start--;
  }
  const keep = quarters.slice(start);
  const minKeep = freq === 'annual' ? 5 : 12;
  if (keep.length < minKeep) return { ticker: c.ticker, cik: c.cik, name: entityName, status: 'skipped', reason: `only ${keep.length} continuous ${freq === 'annual' ? 'annual' : 'quarterly'} periods found (EDGAR XBRL)`, failures };
  return { ticker: c.ticker, cik: c.cik, name: entityName, status: 'ok', frequency: freq, currency: cur, quarters: keep, failures };
}

// ---- internal consistency checks (per quarter, on the fetched values) ----
function checkCompany(tk, quarters) {
  const issues = [];
  for (const q of quarters) {
    // ---- value gates (REPORT §四 A2) ----
    if (q.revenue == null) issues.push(`${q.end}: revenue null`);
    else if (q.revenue <= 0) issues.push(`${q.end}: revenue<=0 (${q.revenue})`);
    if (q.gross != null && q.gross < 0 && !NEG_GROSS_OK.has(tk)) issues.push(`${q.end}: gross<0 (${q.gross})`);
    if (q.revenue != null && q.netInc != null && q.revenue > 0 && Math.abs(q.netInc) > q.revenue * 3) issues.push(`${q.end}: |netInc| ${q.netInc} > 3×revenue ${q.revenue}`);
    if (q.derived && q.gross != null && q.revenue != null && q.gross > q.revenue) issues.push(`${q.end}: derived Q4 gross ${q.gross} > revenue ${q.revenue} (基准混用!)`);
    if (q.gross != null && q.gross > q.revenue * 1.005) issues.push(`${q.end}: gross ${q.gross} > revenue ${q.revenue}`);
    if (q.gross != null && q.opInc != null && q.opInc > q.gross * 1.005) issues.push(`${q.end}: opInc ${q.opInc} > gross ${q.gross}`);
    if (q.opInc != null && q.netInc != null && q.tax != null) {
      // netInc should not wildly exceed opInc − tax (>20% slack) unless extra line items exist — record, don't drop
      const resid = q.opInc - q.tax - q.netInc;
      if (Math.abs(resid) > Math.max(1, Math.abs(q.netInc)) * 0.2) issues.push(`${q.end}: netInc chain resid ${resid.toFixed(1)} (opInc ${q.opInc} − tax ${q.tax} − netInc ${q.netInc})`);
    }
    // consecutive-quarter sanity: gaps larger than 100 days are reported by the caller
  }
  return issues;
}
function checkCoverage(tk, quarters, freq = 'q') {
  const [loD, hiD] = freq === 'annual' ? [300, 400] : [80, 105];
  const issues = [];
  for (let i = 1; i < quarters.length; i++) {
    const d = days(quarters[i - 1].end, quarters[i].end);
    if (d < loD || d > hiD) issues.push(`${tk}: gap ${quarters[i - 1].end} → ${quarters[i].end} (${d}d)`);
  }
  return issues;
}

// ---- write guard: never let a partial run overwrite a fuller file ----
function guard(prev, companies, failures, validateTks = null) {
  const prevCount = prev ? Object.keys(prev.companies || {}).length : null;
  const newCount = Object.keys(companies).length;
  const floor = Math.max(prevCount ?? 0, 10);
  if (newCount < floor) {
    throw new Error(`write guard: refusing to write profit.json with ${newCount} companies (floor=${floor}` +
      (prevCount != null ? `, previous file had ${prevCount}` : '') + '). A partial run would destroy full data.');
  }
  for (const [tk, c] of Object.entries(companies)) {
    if (validateTks && !validateTks.has(tk)) continue; // pre-existing entry carried through a merge — already validated when written
    if (c.frequency === 'hk-mixed' || c.frequency === 'mixed') {
      // mixed-frequency entries: validate continuity per periodType group
      // (annual group 300–400d; interim/q1/q3 single-quarter group 70–250d), not one-size-fits-all
      const groups = {};
      for (const q of c.quarters) (groups[q.periodType || 'q'] ||= []).push(q);
      for (const [pt, g] of Object.entries(groups)) {
        const real = g.filter(q => q.revenue != null).sort((a, b) => a.end < b.end ? -1 : 1);
        const annual = pt === 'annual';
        const loD = annual ? 300 : 70, hiD = annual ? 400 : 250;
        for (let i = 1; i < real.length; i++) {
          const d = days(real[i - 1].end, real[i].end);
          if (d < loD || d > hiD) {
            console.log(`GUARD-NOTE ${tk}: ${pt} group gap ${real[i - 1].end} → ${real[i].end} (${d}d, expected ${loD}–${hiD}) — kept (mixed-frequency as-disclosed).`);
          }
        }
      }
      continue;
    }
    const annual = c.frequency === 'annual';
    const minKeep = annual ? 5 : 12, loD = annual ? 300 : 80, hiD = annual ? 400 : 100;
    if (!c.quarters || c.quarters.length < minKeep) {
      throw new Error(`write guard: ${tk} has only ${c.quarters?.length ?? 0} ${annual ? 'annual' : 'quarterly'} periods (<${minKeep}) — refusing to write.`);
    }
    // calendar continuity: consecutive period ends must be inside the cadence window; any
    // gap outside it is a hole (q: 80–100d; annual: 300–400d per task spec)
    for (let i = 1; i < c.quarters.length; i++) {
      const d = days(c.quarters[i - 1].end, c.quarters[i].end);
      if (d < loD || d > hiD) {
        throw new Error(`write guard: ${tk} calendar gap ${c.quarters[i - 1].end} → ${c.quarters[i].end} (${d}d, allowed ${loD}–${hiD}) — refusing to write a holed file.`);
      }
    }
  }
  // ---- value gate (REPORT §四 A3): 写盘前拒绝脏核心值 ----
  for (const [tk, c] of Object.entries(companies)) {
    if (validateTks && !validateTks.has(tk)) continue;
    if (c.frequency === 'hk-mixed' || c.frequency === 'mixed') continue; // 交给 merge_batches 的 additivity 校验
    for (const q of c.quarters) {
      if (q.revenue == null) throw new Error(`value guard: ${tk} ${q.end} revenue missing/null — refusing to write.`);
      if (q.revenue <= 0) throw new Error(`value guard: ${tk} ${q.end} revenue<=0 (${q.revenue}) — refusing to write.`);
      if (q.gross != null && q.gross > q.revenue * 1.005) throw new Error(`value guard: ${tk} ${q.end} gross ${q.gross} > revenue ${q.revenue} — refusing to write.`);
    }
  }
  if (failures.length && process.env.ALLOW_FAILURES !== '1') {
    // metric-missing failures mean a company was dropped — surface but allow (skipped[] carries them)
    for (const f of failures) console.log('GUARD-NOTE failure recorded: ' + JSON.stringify(f));
  }
}

const results = [];
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null;
for (const c of COMPANIES) {
  if (ONLY && !ONLY.has(c.ticker)) continue;
  process.stdout.write(`fetching ${c.ticker} ... `);
  try {
    const r = await fetchCompany(c);
    console.log(r.status === 'ok' ? `${r.quarters.length} quarters (${r.quarters[0].end}..${r.quarters.at(-1).end})` : `SKIPPED (${r.reason})`);
    results.push(r);
  } catch (e) {
    console.log('ERROR ' + e.message);
    results.push({ ticker: c.ticker, cik: c.cik, name: c.name, status: 'error', reason: e.message, failures: [{ ticker: c.ticker, kind: 'fetch', reason: e.message }] });
  }
  await sleep(350); // SEC rate limit ~10 req/s, be polite
}

const companies = {}, notes = [], failures = [];
for (const r of results) {
  if (r.failures) failures.push(...r.failures);
  if (r.status === 'ok') {
    companies[r.ticker] = { name: r.name, cik: r.cik, currency: `${r.currency}-M`, quarters: r.quarters };
    if (r.currency !== 'USD') notes.push(`${r.ticker}: reported in ${r.currency}, values stored as filed (millions of ${r.currency})`);
    if (r.frequency === 'annual') companies[r.ticker].frequency = 'annual';
    for (const i of checkCompany(r.ticker, r.quarters)) notes.push(`${r.ticker}: consistency — ${i}`);
    for (const i of checkCoverage(r.ticker, r.quarters, r.frequency)) notes.push(`${r.ticker}: coverage — ${i}`);
  } else {
    failures.push({ ticker: r.ticker, kind: r.status, reason: r.reason });
  }
}
const prev = (() => { try { return JSON.parse(fs.readFileSync(path.join('data', 'profit.json'), 'utf8')); } catch { return null; } })();
if (!ONLY) guard(prev, companies, failures); // full run: protect against partial overwrite (ONLY runs merge instead, guarded below)

// MERGE=1 (with ONLY): targeted backfill — update just the fetched tickers inside the
// existing profit.json, preserving batch-merged entries (hk-mixed/mixed etc.) that EDGAR
// cannot regenerate. Stale notes about merged tickers are dropped, guard re-runs on the
// merged whole.
if (process.env.MERGE === '1' && ONLY && prev) {
  const fetchedTks = new Set(Object.keys(companies)); // freshly fetched only, before carrying prev entries
  for (const [tk, c] of Object.entries(prev.companies)) {
    if (companies[tk]) continue; // freshly fetched wins
    companies[tk] = c;
  }
  const keepNotes = prev.notes.filter(n => !(n.includes(': ') && fetchedTks.has(n.split(':')[0])));
  notes.unshift(...keepNotes);
  guard(null, companies, failures, fetchedTks);
}

const out = {
  ...(process.env.MERGE === '1' && prev ? {
    // merge mode: carry prev-only fields (skipped[], profitPreview, …) that this ONLY run
    // could not regenerate instead of dropping them
    skipped: prev.skipped, profitPreview: prev.profitPreview,
  } : {}),
  updated: new Date().toISOString(),
  source: 'SEC EDGAR XBRL companyfacts API (US-GAAP and ifrs-full tags; quarterly periods 85-100d, fiscal Q4 derived as FY minus Q1-Q3 where the 10-K has no quarterly facts; 20-F foreign private issuers use annual periods 300-400d with frequency:"annual"; foreign filers stored in their reporting currency — currency field is <ISO>-M)',
  sourceUrl: 'https://data.sec.gov/api/xbrl/companyfacts/',
  companies,
  skipped: results.filter(r => r.status !== 'ok').map(r => ({ ticker: r.ticker, status: r.status, reason: r.reason })),
  units: '$M',
  notes,
  failures,
};
fs.mkdirSync('data', { recursive: true });
fs.writeFileSync(path.join('data', 'profit.json'), JSON.stringify(out, null, 2));
// file:// fallback payload: double-clicking index.html without a server still works
fs.writeFileSync(path.join('data', 'profit.json.js'),
  'window.__PROFIT_DATA = ' + JSON.stringify(out) + ';\n');
console.log(`\nwrote data/profit.json: ${Object.keys(companies).length} companies, skipped: ${out.skipped.map(s => s.ticker).join(', ') || 'none'}, ${notes.length} notes`);
for (const n of notes) console.log('NOTE ' + n);
for (const f of failures) console.log('FAIL ' + JSON.stringify(f));
