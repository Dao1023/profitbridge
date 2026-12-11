// audit_tencent_cashflow.mjs — 00700.HK 现金流三项（capex/dividendsPaid/buyback）逐期对源审计
//   一手来源：港交所年报合并现金流量表（RMB'Million，流出列负数）
//   站内：data/metrics.json（本站约定：流出项记正数；净额 ocf/icf 带符号）
//   上游：东方财富 RPT_HKF10_FN_CASHFLOW_PC（流出项 AMOUNT 为负）
// 用法：NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:7897 node scripts/audit_tencent_cashflow.mjs
// 退出码：任一格站内值 / 年报值偏差 >1% → 1（否则 0）。只读，不写任何文件。
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const MET = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'metrics.json'), 'utf8'));
const TK = '00700.HK';
const TOL = 0.01; // 1%

// 港交所年报合并现金流量表原文（RMB 百万元，按报表符号：流出为负）
//   capex        = 「购买物业、设备及器材，在建工程及投资物业」
//   divShare     = 「已付予本公司股东的股息」
//   divNCI       = 「已付予非控股权益的股息」
//   buyback      = 「回购股份付款」
//   withheld     = 「购买/代扣股份奖励计划股份付款」
const AR = {
  2022: { page: 141, capex: -22679, divShare: -12952, divNCI: -2165, buyback: -29307, withheld: -2882 },
  2023: { page: 138, capex: -21008, divShare: -20983, divNCI: -805, buyback: -43767, withheld: -4378 },
  2024: { page: 133, capex: -62927, divShare: -28859, divNCI: -2385, buyback: -102331, withheld: -3420 },
  2025: { page: 139, capex: -87482, divShare: -37535, divNCI: -2372, buyback: -73312, withheld: -4869 },
};
const ARFILE = {
  2022: 'https://www1.hkexnews.hk/listedco/listconews/sehk/2023/0406/2023040601848.pdf',
  2023: 'https://www1.hkexnews.hk/listedco/listconews/sehk/2024/0408/2024040801822.pdf',
  2024: 'https://www1.hkexnews.hk/listedco/listconews/sehk/2025/0408/2025040800667.pdf',
  2025: 'https://www1.hkexnews.hk/listedco/listconews/sehk/2026/0409/2026040901231.pdf',
};

const EM = {
  Referer: 'https://emweb.securities.eastmoney.com/',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) profitbridge-audit/1.0',
};
function emUrl(reportName, filter, size = 5000, sortKey = 'REPORT_DATE') {
  const q = new URLSearchParams({
    reportName, columns: 'ALL', filter, pageNumber: '1', pageSize: String(size),
    sortColumns: sortKey, sortTypes: '-1', source: 'WEB', client: 'WEB',
  });
  return `https://datacenter-web.eastmoney.com/api/data/v1/get?${q}`;
}

const r2 = (v) => Math.round(v * 100) / 100;
const pct = (a, b) => (b === 0 ? (a === 0 ? 0 : Infinity) : Math.abs(a - b) / Math.abs(b));
const fmt = (v) => (v == null ? 'null' : v.toLocaleString('en-US'));

let bad = 0;
const cells = [];

if (process.env.NO_LIVE === '1') {
  console.log('（NO_LIVE=1：跳过东财复取，只对年报）');
} else {
  const r = await fetch(emUrl('RPT_HKF10_FN_CASHFLOW_PC', '(SECUCODE="00700.HK")'), { headers: EM });
  if (!r.ok) throw new Error(`EM HTTP ${r.status}`);
  const rows = (await r.json()).result.data;
  globalThis.EM_ROWS = rows;
}
const emRows = globalThis.EM_ROWS || null;
const live = (year, name) => {
  if (!emRows) return null;
  const hit = emRows.find((x) => x.DATE_TYPE_CODE === '001' && String(x.REPORT_DATE).startsWith(String(year)) && x.STD_ITEM_NAME === name);
  return hit ? Number(hit.AMOUNT) : null;
};

const c = MET.companies[TK];
for (const y of c.years) {
  const year = y.end.slice(0, 4);
  const a = AR[year];
  if (!a) continue;
  const cf = y.cashflow;
  const arDiv = a.divShare + a.divNCI;          // 年报两项合计（负数）
  const arBuy = a.buyback + a.withheld;         // 回购 + 代扣奖励股份（负数）
  const L = {
    capex: live(year, '购建固定资产'),
    dividendsPaid: live(year, '已付股息(融资)'),
    buyback: live(year, '回购股份'),
  };
  const rows = [
    ['capex', cf.capex, -a.capex, L.capex == null ? null : -L.capex, `「购买物业、设备及器材」p.${a.page}`],
    ['dividendsPaid', cf.dividendsPaid, -arDiv, L.dividendsPaid == null ? null : -L.dividendsPaid, `「已付股息」p.${a.page}（股东 ${-a.divShare} + 非控股 ${-a.divNCI}）`],
    ['buyback', cf.buyback, -arBuy, L.buyback == null ? null : -L.buyback, `「回购股份」p.${a.page}（回购 ${-a.buyback} + 代扣奖励 ${-a.withheld}）`],
  ];
  for (const [f, json, ar, lv, note] of rows) {
    const d = pct(json, ar);
    const flag = d > TOL ? '✗' : '✓';
    if (d > TOL) bad++;
    cells.push({ year, f, json, ar, lv, d });
    console.log(`${flag} ${year} ${f.padEnd(13)} json=${fmt(json).padStart(8)}  年报=${fmt(ar).padStart(8)}  东财=${fmt(lv).padStart(8)}  Δ=${(d * 100).toFixed(3)}%  ${note}`);
  }
}

console.log('\n约定对照：');
console.log('  年报（港交所）   capex / 已付股息 / 回购  → 负数（流出列负号）');
console.log('  东财 HKF10       capex / 已付股息 / 回购  → 负数');
console.log('  本站 metrics.json capex / dividendsPaid / buyback → 正数（19 家一致，流出为正）');
console.log(`\n共 ${cells.length} 格，>1% 偏差 ${bad} 格。`);
process.exit(bad ? 1 : 0);
