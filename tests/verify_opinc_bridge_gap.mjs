/* opInc 口径 / 利润桥缺口回归 (2026-11-26).
 *
 * 背景: opInc 是公司 as-reported 经营利润 (income/(loss) from operations)，含减值、资产处置、商誉
 * 减值等**经营内**其他项；而 gross − rd − sga 只覆盖三项成本。两者之差（桥缺口 gap）本身不是错，
 * 但「口径被悄悄改回聚合站标准化值」或「补数引入新的口径差」必须被抓住。
 *
 * 三层断言:
 *   A1. 精确缺口层 — 已改 as-reported 的门户 (LI/BIDU/BABA/ZH/SONY) 逐期白名单，gap 必须等于登记值 ±0.01；
 *       白名单外的门户缺口也算失败（防止悄悄新增）。
 *   A2. 精确 opInc 层 — TME 26 期（16 季 + 10 年）与 SONY 20 期（15 季 + 5 年）的 opInc 逐期锁定为
 *       as-reported 值。TME 季报不单列 rd、年报不单列 sga，gross − rd − sga 不可算（hasAll=false）；
 *       SONY 季报 rd 为 null，同样不能登记数值 gap。这里只断言 opInc 不回退到 stockanalysis 标准化值。
 *   B. 基线层 — data/bridge_gap_baseline.json 是全站快照 (779 期 / 42 家，|gap|>1%×revenue)。
 *      已有期允许 gap 变化（修数本来就会变），但**基线外的新期** → 红；提示先确证口径再重跑
 *      `node scripts/gen_bridge_gap_baseline.mjs`，并把基线更新与数据修正放同一 commit。
 *
 * SONY 20 期（2026-12-01）：季报 revenue 混 original / IFRS 17 restated / 持续经营三层口径，
 * opInc 必须配当期 revenue 的同一口径（2024-06/09/12 是持续经营 249,121/389,341/422,969，
 * 不是原始 6-K 的 279,106/455,077/469,331）；年度 9 期有完整 gross−rd−sga，进入 A1 精确缺口白名单，
 * 季度 11 期 rd=null 只能进 A2 opInc-only 白名单。明细见 docs/KNOWN_CAVEATS.md 第十七节。
 *
 * Run: node tests/verify_opinc_bridge_gap.mjs   (pure data assertions, no browser, no server)
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const P = JSON.parse(fs.readFileSync(new URL('../data/profit.json', import.meta.url), 'utf8'));
const BASELINE = JSON.parse(fs.readFileSync(new URL('../data/bridge_gap_baseline.json', import.meta.url), 'utf8'));
const PATCH = JSON.parse(fs.readFileSync(new URL('../data/staging/patches/2026-11-26_opinc.json', import.meta.url), 'utf8'));
const PATCH_SONY = JSON.parse(fs.readFileSync(new URL('../data/staging/patches/2026-12-01_sony_opinc.json', import.meta.url), 'utf8'));

const THRESHOLD = 0.01;      // 1% × revenue
const TOL = 0.01;            // 精确层容差 (CNY-M)
let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.error('FAIL', msg); fails++; } else console.log('ok  ', msg); };

const rowOf = (tk, end) => (P.companies[tk]?.quarters || []).find(q => q.end === end);
const gapOf = (q) => q.opInc - (q.gross - q.rd - q.sga);
const hasAll = (q) => [q.opInc, q.gross, q.rd, q.sga, q.revenue].every(v => typeof v === 'number' && Number.isFinite(v)) && q.revenue !== 0;

// ---------- A1. 精确缺口层：门户逐期白名单 ----------
// 每期一句话理由。LI 的 10 个唯一期覆盖 12 格 patch（8 格 opInc + 2021 两期 rd/sga 重分类，后者 gap=0）。
const EXACT = [
  // LI (12 格 patch → 10 个唯一期；audits/2026-11-26-li/README.md)
  { ticker: 'LI', end: '2021-09-30', gap: 0, reason: '2021Q3 rd/sga 第三方重分类（总额不变），gap 0；登记以防未来重算弄脏' },
  { ticker: 'LI', end: '2021-12-31', gap: 0, reason: 'FY2021 rd/sga 重分类（总额不变），gap 0' },
  { ticker: 'LI', end: '2022-12-31', gap: 0, reason: 'FY2022 opInc 与三项恰好闭合（gap 0），属 LI 12 格修正期' },
  { ticker: 'LI', end: '2023-06-30', gap: 125.402, reason: 'SA 剔除资产处置收益，as-reported 含之 → gap 125.402' },
  { ticker: 'LI', end: '2023-12-31', gap: 264.21, reason: 'FY2023 资产处置收益 264.210 在经营利润内' },
  { ticker: 'LI', end: '2024-06-30', gap: 133.773, reason: '2024Q2 资产处置收益 133.773 在经营利润内' },
  { ticker: 'LI', end: '2024-12-31', gap: 663.657, reason: 'FY2024 资产处置收益 663.657 在经营利润内' },
  { ticker: 'LI', end: '2025-06-30', gap: 287.98, reason: '2025Q2 资产处置收益 287.980 在经营利润内' },
  { ticker: 'LI', end: '2025-12-31', gap: 473.631, reason: 'FY2025 资产处置收益 473.631 在经营利润内' },
  { ticker: 'LI', end: '2026-06-30', gap: -83.228, reason: '2026Q2 资产处置损失 −83.228 在经营利润内' },
  // BIDU（本次 patch: Q3 + 同源减值的 FY2025）
  { ticker: 'BIDU', end: '2025-09-30', gap: -16190, reason: '6-K 0001193125-25-285391: Impairment of long-lived assets 16,190 在 opex 内' },
  { ticker: 'BIDU', end: '2025-12-31', gap: -16190, reason: 'FY2025 20-F 同一长期资产减值 16,190；该行 opInc 本来就 as-reported（−5,823）' },
  // BABA（本次 5 格全线改 as-reported：SA 把商誉/资产减值加回经营利润）
  { ticker: 'BABA', end: '2021-09-30', gap: -2906, reason: '三项之外的其他经营费用（SBC/重组等），SA 口径与 as-reported 差异' },
  { ticker: 'BABA', end: '2021-12-31', gap: -27978, reason: 'SA 加回商誉减值 25,141（32,209→7,068）；as-reported 与三项成本差 −27,978' },
  { ticker: 'BABA', end: '2022-06-30', gap: -2751, reason: '同上，连续小缺口' },
  { ticker: 'BABA', end: '2022-09-30', gap: -2729, reason: '同上，连续小缺口' },
  { ticker: 'BABA', end: '2022-12-31', gap: -8244, reason: 'SA 加回减值 5,525（40,556→35,031）；剩余 −8,244 为其他经营项' },
  { ticker: 'BABA', end: '2023-06-30', gap: -4510, reason: 'SA 加回减值 2,031（44,521→42,490）；剩余 −4,510 为其他经营项' },
  { ticker: 'BABA', end: '2023-09-30', gap: -2431, reason: '同上，连续小缺口' },
  { ticker: 'BABA', end: '2023-12-31', gap: -23091, reason: '6-K 0001104659-24-011604: 无形资产减值 12,084 + 商誉减值 8,490，另 2,517 其他经营费用' },
  { ticker: 'BABA', end: '2024-12-31', gap: -8237, reason: '6-K 0001104659-25-015648: SA 加回减值 6,171（47,376→41,205）' },
  { ticker: 'BABA', end: '2025-12-31', gap: -8895, reason: '6-K 0001104659-26-032060: 商誉减值 9,515，减 620 其他经营费用净额' },
  { ticker: 'BABA', end: '2026-06-30', gap: -4834, reason: '6-K 0001104659-26-099220: SA 加回减值 4,458（19,619→15,161）' },
  // DIDIY（本次 1 格；SA 把 2021Q3 资产减记 −2,200 移出经营利润）
  { ticker: 'DIDIY', end: '2021-09-30', gap: -2200, reason: '6-K 0001104659-21-154310: SA 加回资产减记 −2,200（−6,854→−9,054）' },
  // ZH（本次 patch）
  { ticker: 'ZH', end: '2025-12-31', gap: -126.344, reason: 'FY2025 20-F XBRL: GoodwillImpairmentLoss 126.344 在经营费用内' },
  // SONY（2026-12-01 第十七节）：年度行有完整 gross/rd/sga，9 期超阈值全部逐期登记。
  // FY2017–FY2021 为金融服务分部费用（及权益法）不在 gross−rd−sga 内；FY2022–FY2026 为本次 5 个新增年度字段。
  { ticker: 'SONY', end: '2017-03-31', gap: -608126, reason: 'FY2017 金融服务分部费用 910,144 + other operating expense 149,001 − 权益法 3,563，均不在 gross−rd−sga 内（既有基线）' },
  { ticker: 'SONY', end: '2018-03-31', gap: -579148, reason: 'FY2018 金融服务分部费用 1,042,163 + other operating expense 4,072 − 权益法 8,569（既有基线）' },
  { ticker: 'SONY', end: '2019-03-31', gap: -562675, reason: 'FY2019 金融服务分部费用 1,112,446，other operating income 71,568 与权益法亏损 2,999 部分抵回（既有基线）' },
  { ticker: 'SONY', end: '2020-03-31', gap: -659337, reason: 'FY2020 金融服务分部费用 1,171,875，other operating income 3,611 与权益法 9,637 部分抵回（既有基线）' },
  { ticker: 'SONY', end: '2021-03-31', gap: -943105, reason: 'FY2021 金融服务分部费用 1,488,963，权益法与其他经营项净额抵回后仍有缺口（既有基线）' },
  { ticker: 'SONY', end: '2022-03-31', gap: -666529, reason: '新增年度：rd 618,368 − 金融服务费用 1,374,037 + other operating income 65,494 + 权益法 23,646' },
  { ticker: 'SONY', end: '2023-03-31', gap: 207607, reason: '新增年度（FY2023 restated 列）：rd 735,698 − 金融服务费用 564,561 + other operating income 12,021 + 权益法 24,449' },
  { ticker: 'SONY', end: '2024-03-31', gap: -823692, reason: '新增年度：rd 742,772 − 金融服务费用 1,606,370 + other operating income 29,404 + 权益法 10,502' },
  { ticker: 'SONY', end: '2026-03-31', gap: 663777, reason: '新增年度（金融业务已终止经营，无 FS 费用）：rd 762,027 − other operating expense 34,056 − 权益法 64,194' },
];
// DIDIY 只登记本次改动的 2021-09 一格；其余期（2023-09 / 2026-06 等）未在本批回一手，
// 不强行列入门户白名单，避免用未确证的值把测试锁死；它们仍在基线快照里受「只断增」保护。
const PORTALS = ['LI', 'BIDU', 'BABA', 'ZH', 'SONY'];

// ---------- A2. 精确 opInc 层：桥不可算的 TME 逐期锁定 ----------
// TME 季报只有 revenue/gross/sga（rd 为 null）、年报只有 revenue/gross/rd（sga undefined），
// 因此 hasAll=false，无法进入上面的数值 gap 白名单。这里逐期锁定一手 6-K / 20-F 的 as-reported 值；
// 理由统一为「as-reported 营业利润含 interest income 与 other gains, net，SA 把两项移到线下」，
// 每期附一手来源 accession，便于复核。
const TME_OPINC = [
  // 季度（6-K 3M 列）
  ['2021-09-30', 919, '0000950103-21-017491', '2021Q3 3M 列'],
  ['2022-03-31', 749, '0000950103-22-008519', '2022Q1 3M 列'],
  ['2022-06-30', 1045, '0000950103-22-014028', '2022Q2 3M 列'],
  ['2022-09-30', 1261, '0000950103-22-019636', '2022Q3 3M 列'],
  ['2023-03-31', 1381, '0000950103-23-007324', '2023Q1 3M 列'],
  ['2023-06-30', 1539, '0000950103-23-012026', '2023Q2 3M 列'],
  ['2023-09-30', 1425, '0000950103-23-016209', '2023Q3 3M 列'],
  ['2024-03-31', 1959, '0000950103-24-006574', '2024Q1 3M 列'],
  ['2024-06-30', 2198, '0000950103-24-012083', '2024Q2 3M 列'],
  ['2024-09-30', 2144, '0000950103-25-014559', '2024Q3 上年同期列（当季 6-K 只给叙述值 2.14bn）'],
  ['2025-03-31', 4836, '0000950103-25-005928', '2025Q1 3M 列'],
  ['2025-06-30', 2978, '0000950103-25-010164', '2025Q2 3M 列'],
  ['2025-09-30', 2710, '0000950103-25-014559', '2025Q3 3M 列'],
  ['2026-03-31', 2647, '0000950103-26-007081', '2026Q1 3M 列'],
  ['2026-06-30', 3035, '0000950103-26-012141', '2026Q2 3M 列'],
  ['2026-09-30', 2720, '0000950103-26-017589', '2026Q3 3M 列'],
  // 年度（Q4 6-K YTD 列，均与 20-F XBRL 同值）
  ['2016-12-31', 103, '0001564590-19-012066', 'FY2016 20-F XBRL ifrs-full:ProfitLossFromOperatingActivities'],
  ['2017-12-31', 1593, '0001564590-19-012066', 'FY2017 20-F XBRL ifrs-full:ProfitLossFromOperatingActivities'],
  ['2018-12-31', 2039, '0000950103-19-003538', 'FY2018 Q4 6-K YTD 列'],
  ['2019-12-31', 4622, '0000950103-20-005308', 'FY2019 Q4 6-K YTD 列'],
  ['2020-12-31', 4710, '0000950103-21-004354', 'FY2020 Q4 6-K YTD 列'],
  ['2021-12-31', 3800, '0000950103-22-004926', 'FY2021 Q4 6-K YTD 列'],
  ['2022-12-31', 4443, '0000950103-23-004409', 'FY2022 Q4 6-K YTD 列'],
  ['2023-12-31', 6059, '0000950103-24-003969', 'FY2023 Q4 6-K YTD 列'],
  ['2024-12-31', 8710, '0000950103-25-003524', 'FY2024 Q4 6-K YTD 列'],
  ['2025-12-31', 13364, '0000950103-26-003848', 'FY2025 Q4 6-K YTD 列'],
];

// ---------- A2b. 精确 opInc 层：SONY 20 期（15 季 + 5 年）逐期锁定 ----------
// 季报 rd=null，无法登记数值 gap；年度行虽可算 gap，但 5 个新增字段本身也必须锁值。
// [end, opInc, basis, accn]；basis: original / restated-ifrs17 / restated / restated-discontinued。
const SONY_OPINC = [
  ['2021-09-30', 318459, 'original', '0001157523-21-001265'],
  ['2021-12-31', 465183, 'original', '0001157523-22-000132'],
  ['2022-03-31', 1202339, 'original', '0001193125-22-183263'],
  ['2022-06-30', 364865, 'restated-ifrs17', '0001157523-23-001290'],
  ['2022-09-30', 369403, 'restated-ifrs17', '0001157523-23-001695'],
  ['2022-12-31', 421581, 'restated-ifrs17', '0001193125-24-034797'],
  ['2023-03-31', 1302389, 'restated', '0001193125-24-167500'],
  ['2023-06-30', 253042, 'original', '0001157523-23-001290'],
  ['2023-09-30', 263009, 'original', '0001157523-23-001695'],
  ['2023-12-31', 463338, 'original', '0001193125-24-034797'],
  ['2024-03-31', 1208831, 'original', '0001193125-24-167500'],
  ['2024-06-30', 249121, 'restated-discontinued', '0001104659-25-074877'],
  ['2024-09-30', 389341, 'restated-discontinued', '0001104659-25-109515'],
  ['2024-12-31', 422969, 'restated-discontinued', '0001104659-26-010546'],
  ['2025-03-31', 1407163, 'original', '0001193125-25-143137'],
  ['2025-06-30', 339955, 'original', '0001104659-25-074877'],
  ['2025-09-30', 428974, 'original', '0001104659-25-109515'],
  ['2025-12-31', 515041, 'original', '0001104659-26-010546'],
  ['2026-03-31', 1447507, 'original', '0001193125-26-274893'],
  ['2026-06-30', 476499, 'original', '0001104659-26-088915'],
];

const exactKeys = new Set();
ok(TME_OPINC.length === 26, `TME opInc whitelist has 26 periods (got ${TME_OPINC.length}: 16 quarters + 10 annuals)`);
for (const e of EXACT) {
  const key = `${e.ticker}|${e.end}`;
  ok(!exactKeys.has(key), `whitelist key unique: ${key}`);
  exactKeys.add(key);
  const q = rowOf(e.ticker, e.end);
  ok(!!q, `${e.ticker} ${e.end} exists`);
  if (!q) continue;
  ok(hasAll(q), `${e.ticker} ${e.end} has opInc/gross/rd/sga/revenue`);
  const g = gapOf(q);
  ok(Math.abs(g - e.gap) <= TOL, `${e.ticker} ${e.end} gap = ${e.gap} ±${TOL} (got ${g.toFixed(3)}) — ${e.reason}`);
}

for (const [end, value, accn, column] of TME_OPINC) {
  const key = `TME|${end}`;
  ok(!exactKeys.has(key), `TME ${end} 只登记一次（不与缺口白名单重叠）`);
  exactKeys.add(key);
  const q = rowOf('TME', end);
  ok(!!q, `TME ${end} exists`);
  if (!q) continue;
  ok(typeof q.opInc === 'number' && Math.abs(q.opInc - value) <= TOL,
    `TME ${end} opInc = ${value} ±${TOL} (got ${q.opInc}) — as-reported 含 interest income + other gains, net；${accn} ${column}`);
}

// SONY 20 期：opInc-only 锁定，同时校验 basis/accn 元数据没有丢失
const sonyKeys = new Set();
ok(SONY_OPINC.length === 20, `SONY opInc whitelist has 20 periods (got ${SONY_OPINC.length}: 15 quarters + 5 annuals)`);
for (const [end, value, basis, accn] of SONY_OPINC) {
  const key = `SONY|${end}`;
  ok(!sonyKeys.has(key), `SONY ${end} 只登记一次`);
  sonyKeys.add(key);
  ok(['original', 'restated', 'restated-ifrs17', 'restated-discontinued'].includes(basis), `SONY ${end} basis 合法 (${basis})`);
  ok(/^\d{10}-\d{2}-\d{6}$/.test(accn), `SONY ${end} accn 合法 (${accn})`);
  const q = rowOf('SONY', end);
  ok(!!q, `SONY ${end} exists`);
  if (!q) continue;
  ok(typeof q.opInc === 'number' && Math.abs(q.opInc - value) <= TOL,
    `SONY ${end} opInc = ${value} ±${TOL} (got ${q.opInc}) — ${basis} ${accn}`);
}

// 门户公司所有超过阈值的缺口都必须在白名单里（不允许悄悄新增/漂移出白名单）
for (const tk of PORTALS) {
  for (const q of (P.companies[tk]?.quarters || [])) {
    if (!hasAll(q)) continue;
    if (Math.abs(gapOf(q)) <= THRESHOLD * Math.abs(q.revenue)) continue;
    ok(exactKeys.has(`${tk}|${q.end}`), `${tk} ${q.end} 缺口 ${gapOf(q).toFixed(3)} 已在精确白名单（门户不允许白名单外缺口）`);
  }
}

// 4 格 patch 值必须已经落在磁盘上，且 gap 与上面登记一致
ok(PATCH.patches.length === 4, `patch file has 4 patches (got ${PATCH.patches.length})`);
for (const p of PATCH.patches) {
  const q = rowOf(p.ticker, p.end);
  ok(!!q && q[p.field] === p.new, `${p.ticker} ${p.end} ${p.field} == patch new ${p.new} (got ${q?.[p.field]})`);
}

// SONY 20 格 patch（15 覆盖 + 5 新增字段）必须已经落在磁盘上
ok(PATCH_SONY.patches.length === 20, `SONY patch file has 20 patches (got ${PATCH_SONY.patches.length})`);
ok(PATCH_SONY.patches.filter(p => p.add === true).length === 5, 'SONY patch file has 5 add-field patches');
for (const p of PATCH_SONY.patches) {
  const q = rowOf(p.ticker, p.end);
  const expected = p.add === true ? p.value : p.new;
  ok(!!q && q[p.field] === expected, `${p.ticker} ${p.end} ${p.field} == SONY patch ${expected} (got ${q?.[p.field]})`);
}

// ---------- B. 基线层：全站只断增 ----------
const baseMap = new Map();
let dupBase = 0;
for (const b of BASELINE.entries || []) {
  const key = `${b.ticker}|${b.end}`;
  if (baseMap.has(key)) dupBase++;
  baseMap.set(key, b);
}
ok(dupBase === 0, `baseline keys unique (${dupBase} duplicates)`);
ok(BASELINE.thresholdPct === 1, `baseline thresholdPct == 1 (got ${BASELINE.thresholdPct})`);
ok(BASELINE.count === (BASELINE.entries || []).length, `baseline count field == entries.length (${BASELINE.count})`);

let current = 0, changed = 0;
const newGaps = [];
for (const [ticker, co] of Object.entries(P.companies)) {
  for (const q of co.quarters || []) {
    if (!hasAll(q)) continue;
    const gap = gapOf(q);
    if (Math.abs(gap) <= THRESHOLD * Math.abs(q.revenue)) continue;
    current++;
    const key = `${ticker}|${q.end}`;
    const b = baseMap.get(key);
    if (!b) { newGaps.push({ ticker, end: q.end, gap, revenue: q.revenue, pct: gap / q.revenue * 100 }); continue; }
    if (Math.abs(b.gap - gap) > TOL) changed++;
  }
}
if (newGaps.length) {
  console.error(`FAIL 出现基线外的新口径缺口 ${newGaps.length} 期（请先确证 as-reported 口径 vs 取数错误，再重跑 node scripts/gen_bridge_gap_baseline.mjs 并把基线更新与数据修正同一 commit）：`);
  for (const g of newGaps) console.error(`  ${g.ticker} ${g.end} gap=${g.gap.toFixed(3)} revenue=${g.revenue} gap%=${g.pct.toFixed(2)}%`);
  fails += newGaps.length;
} else {
  console.log(`ok   基线层：当前 ${current} 期缺口全部在基线内（无新增期；${changed} 期 gap 值变化，允许）`);
}
// 只断增不删：基线内的期即使 gap 降到阈值以下（不再出现在 current 里）也不报错，只有新期才红。

console.log(JSON.stringify({ exactGapWhitelist: EXACT.length, tmeOpincWhitelist: TME_OPINC.length, portals: PORTALS, baselineEntries: BASELINE.entries.length, currentGapPeriods: current, changedGapValues: changed, newGapPeriods: newGaps.length, fails }, null, 2));
if (fails) { console.error(`FAIL ${fails} assertion(s)`); process.exit(1); }
console.log('PASS opInc bridge-gap: exact whitelist + TME opInc whitelist + baseline no-new-period');
