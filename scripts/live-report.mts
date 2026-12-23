// Living mainnet report: x402 settlements read straight from the Built on Stellar facilitator,
// re-scored with the Observatory engine, written as static files for GitHub Pages.
//
//   npx tsx scripts/live-report.mts [outDir]        (default docs/live)
//
// Incremental: state.json keeps the newest facilitator transaction already read, so a daily run
// only fetches what is new. The first run reads the full history (a few thousand requests).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { fetchUsdcFunder, horizonFor, type ChainPayment } from "../src/observatory/chain.js";
import {
  BUILT_ON_STELLAR_FEE_ACCOUNT,
  USDC_ISSUER_PUBNET,
  fetchFacilitatorTxs,
  fetchSettlement,
  type FacilitatorTx,
} from "../src/observatory/facilitator.js";
import { buildReport } from "../src/observatory/report.js";
import { badgeSvg } from "../src/observatory/badge.js";

const outDir = process.argv[2] ?? "docs/live";
const cfg = horizonFor("pubnet");
mkdirSync(join(outDir, "badge"), { recursive: true });

type Row = [hash: string, ts: number, payer: string, payTo: string, amountAtomic: string];
const read = <T,>(name: string, fallback: T): T =>
  existsSync(join(outDir, name)) ? (JSON.parse(readFileSync(join(outDir, name), "utf8")) as T) : fallback;
const write = (name: string, data: unknown) => writeFileSync(join(outDir, name), JSON.stringify(data) + "\n");

interface State {
  newestToken?: string;
  txsRead: number;
  skippedMultiOperation: number;
  skippedNotOneUsdcTransfer: number;
}
const fresh: State = { txsRead: 0, skippedMultiOperation: 0, skippedNotOneUsdcTransfer: 0 };
const loaded = read<State>("state.json", fresh);
// Without a resume point the whole history is walked again, so the counters start over.
const state: State = loaded.newestToken ? { ...fresh, ...loaded } : { ...fresh };
const rows = read<Row[]>("settlements.json", []);
const funders = read<Record<string, string | null>>("funders.json", {});
const known = new Set(rows.map((r) => r[0]));

// 1. New settlement transactions, oldest first so a checkpoint is always a safe resume point.
const txs: FacilitatorTx[] = (await fetchFacilitatorTxs(BUILT_ON_STELLAR_FEE_ACCOUNT, cfg, { stopAtToken: state.newestToken })).reverse();
console.log(`${txs.length} new facilitator transactions`);
for (let i = 0; i < txs.length; i += 1) {
  const tx = txs[i];
  state.txsRead += 1;
  if (tx.operationCount !== 1) {
    state.skippedMultiOperation += 1;
  } else if (!known.has(tx.hash)) {
    const s = await fetchSettlement(tx, cfg, USDC_ISSUER_PUBNET);
    if (s) {
      rows.push([s.txHash, s.ts, s.payer, s.payTo, s.amountAtomic]);
      known.add(s.txHash);
    } else {
      state.skippedNotOneUsdcTransfer += 1;
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  state.newestToken = tx.pagingToken;
  if (i % 100 === 99 || i === txs.length - 1) {
    write("settlements.json", rows);
    write("state.json", state);
    console.log(`  ${i + 1}/${txs.length}`);
  }
}
rows.sort((a, b) => a[1] - b[1]);

// 2. Re-score every seller with the Observatory engine, fed with facilitator data.
const bySeller = new Map<string, ChainPayment[]>();
for (const [txHash, ts, payer, payTo, amountAtomic] of rows) {
  const list = bySeller.get(payTo) ?? [];
  list.push({ txHash, ts, payer, payTo, amountAtomic, amountUsd: Number(amountAtomic) / 1e7, feeAccount: BUILT_ON_STELLAR_FEE_ACCOUNT, x402Like: true });
  bySeller.set(payTo, list);
}
const now = Date.now();
interface SellerRow {
  seller: string;
  payments: number;
  revenueUsd: number;
  payingAddresses: number;
  independentEntities: number;
  independentRepeat: number;
  rawRepeat: number;
  highRiskPayers: number;
  paymentsFromHighRisk: number;
  unverifiedPayers: number;
  paymentsFromUnverified: number;
  topPayerSharePct: number;
  firstDay: string;
  lastDay: string;
}
const sellers: SellerRow[] = [];
const untracedPayers = new Set<string>();
for (const [address, payments] of bySeller) {
  const r = await buildReport(address, "pubnet", {
    now: () => now,
    fetchPayments: async () => ({ payments, operationsScanned: payments.length, pages: 0, truncated: false, accountExists: true }),
    fetchFunder: async (payer, c) => {
      if (!(payer in funders)) {
        funders[payer] = (await fetchUsdcFunder(payer, c)) ?? null;
        await new Promise((res) => setTimeout(res, 150));
      }
      return funders[payer] ?? undefined;
    },
  });
  const top = Math.max(...r.payers.map((p) => p.payments));
  for (const p of r.payers) {
    if (p.organic && !p.verified) untracedPayers.add(p.payer);
  }
  sellers.push({
    seller: address,
    payments: r.scan.x402Payments,
    revenueUsd: Math.round(r.metrics.totals.revenueUsd * 1e4) / 1e4,
    payingAddresses: r.payers.length,
    independentEntities: r.views.independent.entities,
    independentRepeat: r.views.independent.repeatEntities,
    rawRepeat: r.views.raw.repeatEntities,
    highRiskPayers: r.payers.filter((p) => !p.organic).length,
    paymentsFromHighRisk: r.payers.filter((p) => !p.organic).reduce((n, p) => n + p.payments, 0),
    unverifiedPayers: r.unverified.payers,
    paymentsFromUnverified: r.unverified.payments,
    topPayerSharePct: Math.round((100 * top) / r.scan.x402Payments),
    firstDay: new Date(r.scan.firstTs!).toISOString().slice(0, 10),
    lastDay: new Date(r.scan.lastTs!).toISOString().slice(0, 10),
  });
  writeFileSync(join(outDir, "badge", `${address}.svg`), badgeSvg(r.views.independent.repeatEntities, r.views.independent.entities));
}
write("funders.json", funders);
sellers.sort((a, b) => b.payments - a.payments);

// 3. Headline numbers.
const sum = (f: (s: SellerRow) => number) => sellers.reduce((n, s) => n + f(s), 0);
const multi = sellers.filter((s) => s.independentEntities >= 2);
const payments = sum((s) => s.payments);
const pct = (part: number, whole: number) => (whole ? Math.round((1000 * part) / whole) / 10 : 0);
// The self-generated share can hinge on one seller: say how much, and what is left without it.
const highRiskTop = [...sellers].sort((a, b) => b.paymentsFromHighRisk - a.paymentsFromHighRisk)[0];
const highRiskTotal = sum((s) => s.paymentsFromHighRisk);
const totals = {
  payments,
  volumeUsd: Math.round(sum((s) => s.revenueUsd) * 100) / 100,
  sellers: sellers.length,
  payingAddresses: new Set(rows.map((r) => r[2])).size,
  sellersByIndependentEntities: {
    none: sellers.filter((s) => s.independentEntities === 0).length,
    one: sellers.filter((s) => s.independentEntities === 1).length,
    twoToFour: sellers.filter((s) => s.independentEntities >= 2 && s.independentEntities <= 4).length,
    fivePlus: sellers.filter((s) => s.independentEntities >= 5).length,
  },
  sellersWithSeveralIndependentBuyers: multi.length,
  ofThoseWithAReturningBuyer: multi.filter((s) => s.independentRepeat > 0).length,
  paymentsFromHighRiskPayers: sum((s) => s.paymentsFromHighRisk),
  paymentsFromHighRiskPct: pct(highRiskTotal, payments),
  highRiskTopSeller: highRiskTop && highRiskTop.paymentsFromHighRisk > 0
    ? {
        seller: highRiskTop.seller,
        payments: highRiskTop.paymentsFromHighRisk,
        shareOfSelfGeneratedPct: pct(highRiskTop.paymentsFromHighRisk, highRiskTotal),
        selfGeneratedPctAtOtherSellers: pct(highRiskTotal - highRiskTop.paymentsFromHighRisk, payments - highRiskTop.payments),
      }
    : null,
  paymentsFromUnverifiedPayers: sum((s) => s.paymentsFromUnverified),
  paymentsFromUnverifiedPct: pct(sum((s) => s.paymentsFromUnverified), payments),
  unverifiedPayers: untracedPayers.size,
  independentEntitySellerPairs: sum((s) => s.independentEntities),
  ofThoseReturned: sum((s) => s.independentRepeat),
  firstDay: rows.length ? new Date(rows[0][1]).toISOString().slice(0, 10) : null,
  lastDay: rows.length ? new Date(rows[rows.length - 1][1]).toISOString().slice(0, 10) : null,
};

// 4. Daily activity straight from the settlements, and one headline snapshot per run day.
const daily = new Map<string, { payments: number; volumeUsd: number; sellers: Set<string>; payers: Set<string> }>();
for (const [, ts, payer, payTo, amountAtomic] of rows) {
  const d = new Date(ts).toISOString().slice(0, 10);
  const e = daily.get(d) ?? { payments: 0, volumeUsd: 0, sellers: new Set(), payers: new Set() };
  e.payments += 1;
  e.volumeUsd += Number(amountAtomic) / 1e7;
  e.sellers.add(payTo);
  e.payers.add(payer);
  daily.set(d, e);
}
const history = read<{ day: string; totals: typeof totals }[]>("history.json", []).filter((h) => h.day !== new Date(now).toISOString().slice(0, 10));
history.push({ day: new Date(now).toISOString().slice(0, 10), totals });
write("history.json", history);

write("latest.json", {
  generatedAt: new Date(now).toISOString(),
  source: {
    horizon: cfg.baseUrl,
    facilitator: "Built on Stellar (OpenZeppelin Channels)",
    feeAccount: BUILT_ON_STELLAR_FEE_ACCOUNT,
    usdcIssuer: USDC_ISSUER_PUBNET,
    transactionsRead: state.txsRead,
    skippedMultiOperation: state.skippedMultiOperation,
    skippedNotOneUsdcTransfer: state.skippedNotOneUsdcTransfer,
  },
  totals,
  daily: [...daily.entries()].map(([day, e]) => ({ day, payments: e.payments, volumeUsd: Math.round(e.volumeUsd * 1e4) / 1e4, sellers: e.sellers.size, payers: e.payers.size })),
  sellers,
});
console.log(JSON.stringify(totals, null, 1));
