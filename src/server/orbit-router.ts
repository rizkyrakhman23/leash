import express from "express";
import type { Request, Response, Router } from "express";

import { computePnl } from "../orbit/pnl.js";
import type { LedgerEvent, LedgerStore } from "../types.js";

export interface OrbitExtras {
  solvency?: { floatUsd: number; ratio: number; capUsd: number; spentUsd: number; headroomUsd: number };
  balanceUsd?: number | null;
}

export function orbitRouter(opts: {
  dashboardDir: string;
  analyst: string;
  network: string;
  sellerStore: LedgerStore;
  buyerStore: LedgerStore;
  names: Record<string, string>;
  extras?: () => Promise<OrbitExtras>;
}): Router {
  const router = express.Router();

  router.get("/api/pnl", async (_req: Request, res: Response) => {
    try {
      const [sellerEvents, buyerEvents] = await Promise.all([
        opts.sellerStore.list(),
        opts.buyerStore.list(),
      ]);
      const pnl = computePnl(opts.analyst, sellerEvents as LedgerEvent[], buyerEvents as LedgerEvent[], Date.now());
      const extras = opts.extras ? await opts.extras().catch(() => ({})) : {};
      res.json({
        ...pnl,
        network: opts.network,
        names: opts.names,
        ...extras,
        explorerBase: opts.network.endsWith("pubnet")
          ? "https://stellar.expert/explorer/public"
          : "https://stellar.expert/explorer/testnet",
      });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : "Internal error" });
    }
  });

  router.use("/static", express.static(opts.dashboardDir));
  router.get("/", (_req: Request, res: Response) => {
    res.sendFile("orbit.html", { root: opts.dashboardDir });
  });
  return router;
}
