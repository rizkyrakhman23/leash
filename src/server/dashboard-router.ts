
import express from "express";
import type { Request, Response, Router } from "express";

import { computeMetrics } from "../analytics/metrics.js";
import { explorerTxUrl } from "../constants.js";
import type { LedgerEvent, LedgerStore } from "../types.js";

export function dashboardRouter(opts: {
  stores: LedgerStore[];
  network: string;
  dashboardDir: string;
}): Router {
  const router = express.Router();

  async function allEvents(): Promise<LedgerEvent[]> {
    const lists = await Promise.all(opts.stores.map((store) => store.list()));
    return lists.flat();
  }

  function fail(res: Response, error: unknown): void {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Internal error",
    });
  }

  router.get("/api/config", (_req: Request, res: Response) => {
    const explorerTxBase = explorerTxUrl(opts.network, "").replace(/\/$/, "") + "/";
    res.json({ network: opts.network, explorerTxBase });
  });

  router.get("/api/metrics", async (req: Request, res: Response) => {
    try {
      const events = await allEvents();
      const metrics = computeMetrics(events, {
        nowMs: Date.now(),
        includeSimulated: req.query.simulated === "1",
        days: 14,
      });
      res.json(metrics);
    } catch (error) {
      fail(res, error);
    }
  });

  router.get("/api/events", async (req: Request, res: Response) => {
    try {
      const includeSimulated = req.query.simulated === "1";
      const parsedLimit = Number(req.query.limit ?? 100);
      const limit = Number.isFinite(parsedLimit)
        ? Math.min(500, Math.max(1, Math.floor(parsedLimit)))
        : 100;
      const events = (await allEvents())
        .filter((event) => includeSimulated || event.source !== "simulated")
        .sort((a, b) => b.ts - a.ts)
        .slice(0, limit);
      res.json({ events });
    } catch (error) {
      fail(res, error);
    }
  });

  router.use("/static", express.static(opts.dashboardDir));
  router.get("/", (_req: Request, res: Response) => {
    // Use `root` so a dot-directory anywhere in the project path (e.g. ~/.gemini) does not trigger Express's dotfile 404.
    res.sendFile("index.html", { root: opts.dashboardDir });
  });

  return router;
}
