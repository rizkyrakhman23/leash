import express from "express";
import type { Request, Response, Router } from "express";

import { buildReport, type ObservatoryReport } from "../observatory/report.js";

const ADDRESS = /^G[A-Z2-7]{55}$/;
const CACHE_MS = 60_000;

export function observatoryRouter(opts: {
  dashboardDir: string;
  /** Pre-filled in the UI so a visitor can try it with one click. */
  exampleAddress?: string;
  exampleNetwork?: "testnet" | "pubnet";
}): Router {
  const router = express.Router();
  const cache = new Map<string, { at: number; report: ObservatoryReport }>();
  const inflight = new Map<string, Promise<ObservatoryReport>>();

  router.get("/api/config", (_req: Request, res: Response) => {
    res.json({
      exampleAddress: opts.exampleAddress ?? null,
      exampleNetwork: opts.exampleNetwork ?? "testnet",
    });
  });

  router.get("/api/report", async (req: Request, res: Response) => {
    const address = String(req.query.address ?? "").trim();
    const network = req.query.network === "pubnet" ? "pubnet" : "testnet";
    if (!ADDRESS.test(address)) {
      res.status(400).json({ error: "Enter a Stellar public address that starts with G and is 56 characters long." });
      return;
    }
    const key = `${network}:${address}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) {
      res.json(hit.report);
      return;
    }
    try {
      let pending = inflight.get(key);
      if (!pending) {
        pending = buildReport(address, network);
        inflight.set(key, pending);
      }
      const report = await pending;
      cache.set(key, { at: Date.now(), report });
      res.json(report);
    } catch (error) {
      res.status(502).json({
        error: error instanceof Error ? error.message : "Could not read the Stellar network",
      });
    } finally {
      inflight.delete(key);
    }
  });

  router.use("/static", express.static(opts.dashboardDir));
  router.get("/", (_req: Request, res: Response) => {
    res.sendFile("observatory.html", { root: opts.dashboardDir });
  });
  return router;
}
