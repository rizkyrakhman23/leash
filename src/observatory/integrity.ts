import { utcDay } from "../analytics/cohorts.js";
import type { ChainPayment } from "./chain.js";

export type FlagCode =
  | "SELF_PAYMENT"
  | "FUNDED_BY_SELLER"
  | "SAME_FUNDER_CLUSTER"
  | "CONCENTRATED_REVENUE"
  | "SINGLE_BURST"
  | "FUNDING_UNKNOWN";

export type FlagSeverity = "high" | "medium" | "low";

export interface Flag {
  code: FlagCode;
  severity: FlagSeverity;
  detail: string;
}

export interface PayerAssessment {
  payer: string;
  payments: number;
  usd: number;
  firstTs: number;
  lastTs: number;
  activeDays: number;
  funder?: string;
  entityId: string;
  flags: Flag[];
  /** False when any high-severity flag is present. */
  organic: boolean;
  /**
   * True when the payer is organic and its USDC was traced to an account other than the
   * seller. Only verified payers count as independent buyers: a payer we could not trace is
   * reported apart, never assumed independent.
   */
  verified: boolean;
}

export interface Cluster {
  funder: string;
  payers: string[];
}

export interface Assessment {
  payers: PayerAssessment[];
  clusters: Cluster[];
  /** entityId -> payers that collapse into it. */
  entities: Map<string, string[]>;
}

const HOUR_MS = 3_600_000;

/**
 * Heuristics, not proof. High severity means the payment is very likely not an
 * independent customer. Medium means "ask questions". The report words these
 * as signals and never as accusations.
 */
export function assessPayers(
  payments: ChainPayment[],
  funders: Map<string, string | undefined>,
  payTo: string,
): Assessment {
  const byPayer = new Map<string, ChainPayment[]>();
  for (const p of payments) {
    const list = byPayer.get(p.payer);
    if (list) {
      list.push(p);
    } else {
      byPayer.set(p.payer, [p]);
    }
  }
  const totalUsd = payments.reduce((sum, p) => sum + p.amountUsd, 0);

  // Payers that share a funder form a cluster (a possible single operator).
  const byFunder = new Map<string, string[]>();
  for (const payer of byPayer.keys()) {
    const funder = funders.get(payer);
    if (funder && funder !== payTo) {
      const list = byFunder.get(funder);
      if (list) {
        list.push(payer);
      } else {
        byFunder.set(funder, [payer]);
      }
    }
  }
  const clusters: Cluster[] = [];
  const entityOf = new Map<string, string>();
  for (const [funder, payers] of byFunder) {
    // A funder that also pays the seller is the same operator as the accounts it funded.
    const funderPays = byPayer.has(funder);
    if (payers.length >= 2 || funderPays) {
      const members = funderPays ? [funder, ...payers] : [...payers];
      clusters.push({ funder, payers: members.sort() });
      for (const payer of members) {
        entityOf.set(payer, `cluster:${funder.slice(0, 6)}`);
      }
    }
  }

  const entities = new Map<string, string[]>();
  const result: PayerAssessment[] = [];
  for (const [payer, list] of byPayer) {
    const sorted = [...list].sort((a, b) => a.ts - b.ts);
    const usd = list.reduce((sum, p) => sum + p.amountUsd, 0);
    const days = new Set(list.map((p) => utcDay(p.ts)));
    const funder = funders.get(payer);
    const entityId = entityOf.get(payer) ?? payer;
    const flags: Flag[] = [];

    if (payer === payTo) {
      flags.push({ code: "SELF_PAYMENT", severity: "high", detail: "The payer is the seller's own address." });
    }
    if (funder !== undefined && funder === payTo) {
      flags.push({
        code: "FUNDED_BY_SELLER",
        severity: "high",
        detail: "This payer's USDC was first sent by the seller itself.",
      });
    }
    if (entityOf.has(payer)) {
      const cluster = clusters.find((c) => c.payers.includes(payer));
      const size = cluster?.payers.length ?? 0;
      flags.push({
        code: "SAME_FUNDER_CLUSTER",
        severity: "medium",
        detail: `${size} paying addresses are linked through one funding account, so they may be one operator.`,
      });
    }
    if (totalUsd > 0 && usd / totalUsd > 0.6) {
      flags.push({
        code: "CONCENTRATED_REVENUE",
        severity: "medium",
        detail: `This payer is ${Math.round((usd / totalUsd) * 100)}% of the seller's revenue.`,
      });
    }
    if (funder === undefined && payer !== payTo) {
      flags.push({
        code: "FUNDING_UNKNOWN",
        severity: "low",
        detail: "We could not trace where this payer's USDC came from, so it is not counted as an independent buyer.",
      });
    }
    if (list.length >= 3 && sorted[sorted.length - 1].ts - sorted[0].ts < HOUR_MS) {
      flags.push({
        code: "SINGLE_BURST",
        severity: "low",
        detail: "All payments happened within one hour, so there is no sign of coming back later.",
      });
    }

    const organic = !flags.some((f) => f.severity === "high");
    result.push({
      payer,
      payments: list.length,
      usd,
      firstTs: sorted[0].ts,
      lastTs: sorted[sorted.length - 1].ts,
      activeDays: days.size,
      funder,
      entityId,
      flags,
      organic,
      verified: organic && funder !== undefined,
    });
    const members = entities.get(entityId);
    if (members) {
      members.push(payer);
    } else {
      entities.set(entityId, [payer]);
    }
  }
  result.sort((a, b) => b.usd - a.usd);
  return { payers: result, clusters, entities };
}
