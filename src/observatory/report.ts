import { computeMetrics, type Metrics } from "../analytics/metrics.js";
import { STELLAR_PUBNET, STELLAR_TESTNET, explorerTxUrl } from "../constants.js";
import type { LedgerEvent } from "../types.js";
import {
  fetchPaymentsTo,
  fetchUsdcFunder,
  horizonFor,
  type ChainPayment,
  type FetchResult,
  type HorizonConfig,
} from "./chain.js";
import { assessPayers, type Cluster, type PayerAssessment } from "./integrity.js";

export interface RepeatView {
  label: string;
  entities: number;
  repeatEntities: number;
  repeatRatePct: number;
  revenueUsd: number;
}

export interface ObservatoryReport {
  address: string;
  network: "testnet" | "pubnet";
  generatedAt: number;
  scan: {
    operationsScanned: number;
    pages: number;
    truncated: boolean;
    accountExists: boolean;
    x402Payments: number;
    otherTransfers: number;
    firstTs: number | null;
    lastTs: number | null;
  };
  /** Same analytics engine the seller dashboard uses, fed with on-chain data. */
  metrics: Metrics;
  views: { raw: RepeatView; withoutHighRisk: RepeatView; independent: RepeatView };
  /** Payers with no high-risk signal whose funding we could not trace: not counted as independent. */
  unverified: { payers: number; payments: number };
  payers: (PayerAssessment & { txExample?: string })[];
  clusters: Cluster[];
  verdict: string;
  caveats: string[];
}

export interface ReportDeps {
  horizon?: HorizonConfig;
  fetchPayments?: (address: string, cfg: HorizonConfig) => Promise<FetchResult>;
  fetchFunder?: (payer: string, cfg: HorizonConfig) => Promise<string | undefined>;
  now?: () => number;
  maxFunderLookups?: number;
}

function toEvents(
  payments: ChainPayment[],
  address: string,
  network: "testnet" | "pubnet",
  agentOf: (p: ChainPayment) => string,
): LedgerEvent[] {
  const net = network === "pubnet" ? STELLAR_PUBNET : STELLAR_TESTNET;
  return payments.map((p) => ({
    id: p.txHash,
    ts: p.ts,
    type: "settled",
    role: "seller",
    agentId: agentOf(p),
    url: `${net}:${address}`,
    host: "on-chain",
    method: "TRANSFER",
    route: "on-chain USDC transfer",
    network: net,
    asset: "USDC",
    amountAtomic: p.amountAtomic,
    amountUsd: p.amountUsd,
    payTo: address,
    payer: p.payer,
    txHash: p.txHash,
    source: "live",
  }));
}

function view(label: string, metrics: Metrics): RepeatView {
  return {
    label,
    entities: metrics.totals.uniqueAgents,
    repeatEntities: metrics.repeat.repeatAgents,
    repeatRatePct: metrics.repeat.repeatRatePct,
    revenueUsd: metrics.totals.revenueUsd,
  };
}

async function mapPool<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const i = next;
      next += 1;
      out[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

export async function buildReport(
  address: string,
  network: "testnet" | "pubnet",
  deps: ReportDeps = {},
): Promise<ObservatoryReport> {
  const cfg = deps.horizon ?? horizonFor(network);
  const now = deps.now ? deps.now() : Date.now();
  const scan = await (deps.fetchPayments ?? ((a, c) => fetchPaymentsTo(a, c)))(address, cfg);
  const x402 = scan.payments.filter((p) => p.x402Like);
  const other = scan.payments.length - x402.length;

  // Funder lookup for the biggest payers only, to keep Horizon traffic small.
  const volume = new Map<string, number>();
  for (const p of x402) {
    volume.set(p.payer, (volume.get(p.payer) ?? 0) + p.amountUsd);
  }
  const topPayers = [...volume.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, deps.maxFunderLookups ?? 30)
    .map(([payer]) => payer);
  const lookup = deps.fetchFunder ?? fetchUsdcFunder;
  const funderList = await mapPool(topPayers, 4, async (payer) => {
    try {
      return [payer, await lookup(payer, cfg)] as const;
    } catch {
      return [payer, undefined] as const;
    }
  });
  const funders = new Map<string, string | undefined>(funderList);

  const assessment = assessPayers(x402, funders, address);
  const organic = new Set(assessment.payers.filter((p) => p.organic).map((p) => p.payer));
  const verified = new Set(assessment.payers.filter((p) => p.verified).map((p) => p.payer));
  const untraced = assessment.payers.filter((p) => p.organic && !p.verified);
  const unverified = { payers: untraced.length, payments: untraced.reduce((n, p) => n + p.payments, 0) };
  const entityOf = new Map(assessment.payers.map((p) => [p.payer, p.entityId] as const));

  const opts = { nowMs: now, includeSimulated: false, days: 14 };
  const rawMetrics = computeMetrics(toEvents(x402, address, network, (p) => p.payer), opts);
  const cleanMetrics = computeMetrics(
    toEvents(x402.filter((p) => organic.has(p.payer)), address, network, (p) => p.payer),
    opts,
  );
  // Independent view: only payers whose funding was traced to someone other than the
  // seller, and payers sharing a funder collapse into one entity, so a repeat means one
  // operator came back on more than one day.
  const indepMetrics = computeMetrics(
    toEvents(x402.filter((p) => verified.has(p.payer)), address, network, (p) => entityOf.get(p.payer) ?? p.payer),
    opts,
  );

  const raw = view("Raw: every paying address counts", rawMetrics);
  const withoutHighRisk = view("Without payers flagged high risk", cleanMetrics);
  const independent = view("Independent entities (funding traced, shared funders merged)", indepMetrics);

  const times = x402.map((p) => p.ts);
  const verdict = buildVerdict({ raw, withoutHighRisk, independent, unverified: unverified.payers, payments: x402.length, accountExists: scan.accountExists });

  const caveats = [
    "Signals are heuristics from public chain data. They suggest, they do not prove.",
    "An x402 payment is recognised by its shape: one contract call, one USDC transfer, fees paid by a third party (not the payer and not the seller). The facilitator is not verified here, so the count can include transfers that are not x402 and from facilitators we cannot identify. See the mainnet report for a stricter, facilitator-verified count.",
    "A payer counts as independent only when its USDC is traced to an account other than the seller. Payers we cannot trace are reported apart, so the independent figure is a lower bound.",
    "Exchanges and wallets fund many users from one account, so merging payers that share a funder can also undercount independent buyers.",
    "Funders are only looked up for the 30 biggest payers.",
  ];
  if (scan.truncated) {
    caveats.push(`Only the newest ${scan.operationsScanned} operations were scanned, older history is not included.`);
  }
  if (network === "testnet") {
    caveats.push("Testnet faucets fund many unrelated accounts; a shared funder there is a weaker signal than on pubnet.");
  }

  const explorerNetwork = network === "pubnet" ? STELLAR_PUBNET : STELLAR_TESTNET;
  const example = new Map<string, string>();
  for (const p of x402) {
    if (!example.has(p.payer)) {
      example.set(p.payer, explorerTxUrl(explorerNetwork, p.txHash));
    }
  }

  return {
    address,
    network,
    generatedAt: now,
    scan: {
      operationsScanned: scan.operationsScanned,
      pages: scan.pages,
      truncated: scan.truncated,
      accountExists: scan.accountExists,
      x402Payments: x402.length,
      otherTransfers: other,
      firstTs: times.length ? Math.min(...times) : null,
      lastTs: times.length ? Math.max(...times) : null,
    },
    metrics: rawMetrics,
    views: { raw, withoutHighRisk, independent },
    unverified,
    payers: assessment.payers.map((p) => ({ ...p, txExample: example.get(p.payer) })),
    clusters: assessment.clusters,
    verdict,
    caveats,
  };
}

function buildVerdict(a: {
  raw: RepeatView;
  withoutHighRisk: RepeatView;
  independent: RepeatView;
  unverified: number;
  payments: number;
  accountExists: boolean;
}): string {
  if (!a.accountExists) {
    return "This account does not exist on the selected network.";
  }
  if (a.payments === 0) {
    return "No x402-style payments to this address were found.";
  }
  const parts: string[] = [
    `${a.payments} payments from ${a.raw.entities} paying addresses (raw repeat rate ${a.raw.repeatRatePct}%).`,
  ];
  if (a.independent.entities < a.raw.entities) {
    parts.push(
      `They count as ${a.independent.entities} independent ${a.independent.entities === 1 ? "entity" : "entities"} (funding traced to someone other than the seller, payers with a shared funder merged), and ${a.independent.repeatEntities} of them came back on another day (${a.independent.repeatRatePct}%).`,
    );
  } else {
    parts.push(
      `${a.independent.repeatEntities} of ${a.independent.entities} independent entities came back on another day (${a.independent.repeatRatePct}%).`,
    );
  }
  if (a.unverified > 0) {
    parts.push(
      `${a.unverified} paying ${a.unverified === 1 ? "address" : "addresses"} could not be traced to a funding source and ${a.unverified === 1 ? "is" : "are"} not counted as independent.`,
    );
  }
  if (a.withoutHighRisk.entities < a.raw.entities) {
    parts.push(`${a.raw.entities - a.withoutHighRisk.entities} paying addresses carry high-risk signals and are excluded from the cleaned figures.`);
  }
  return parts.join(" ");
}
