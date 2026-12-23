import type { NextFunction, Request, RequestHandler, Response } from "express";

import { STELLAR_TESTNET } from "../constants.js";
import { atomicToUsd } from "../core/money.js";
import { newEventId } from "../store/store.js";
import type { EventSource, LedgerEvent, LedgerStore } from "../types.js";
import type { ReplayOptions } from "./replay.js";
import type { RouteSpec, SettledInfo } from "./x402-adapter.js";

export type { RouteSpec, SettledInfo } from "./x402-adapter.js";

export interface LeashSellerOptions {
  network?: string;
  payTo: string;
  facilitatorUrl?: string;
  ozApiKey?: string;
  routes: Record<string, RouteSpec>;
  store: LedgerStore;
  source?: EventSource;
  /** Paid-response replay for buyers that lost an answer; on by default. See buildSellerMiddleware. */
  replay?: ReplayOptions | false;
}

type BuildSellerMiddleware = typeof import("./x402-adapter.js").buildSellerMiddleware;

export async function recordSettlement(
  store: LedgerStore,
  s: SettledInfo,
  routes: Record<string, RouteSpec>,
  source: EventSource,
): Promise<LedgerEvent | null> {
  if (!s.success || !s.txHash) {
    return null;
  }

  let host = "";
  let pathname = s.url;
  try {
    const parsed = new URL(s.url);
    host = parsed.host;
    pathname = parsed.pathname;
  } catch {
    // Keep the raw string as the path; route matching below may still hit.
  }

  let route: string | undefined;
  for (const key of Object.keys(routes)) {
    const space = key.indexOf(" ");
    const path = space === -1 ? key : key.slice(space + 1);
    if (path === pathname) {
      route = key;
      break;
    }
  }
  const method = route ? route.slice(0, route.indexOf(" ")) : "GET";

  const event: LedgerEvent = {
    id: newEventId(Date.now()),
    ts: Date.now(),
    type: "settled",
    role: "seller",
    agentId: s.payer ?? "unknown",
    url: s.url,
    host,
    method,
    route,
    network: s.network,
    asset: s.asset,
    amountAtomic: s.amountAtomic,
    amountUsd: atomicToUsd(s.amountAtomic, s.asset) ?? 0,
    payTo: s.payTo,
    payer: s.payer,
    txHash: s.txHash,
    source,
  };
  await store.append(event);
  return event;
}

export function leashSeller(
  opts: LeashSellerOptions,
  deps?: { buildSellerMiddleware?: BuildSellerMiddleware },
): RequestHandler {
  const source = opts.source ?? "live";
  let middlewarePromise: Promise<RequestHandler> | null = null;

  function getMiddleware(): Promise<RequestHandler> {
    if (!middlewarePromise) {
      middlewarePromise = (async () => {
        const build =
          deps?.buildSellerMiddleware ??
          (await import("./x402-adapter.js")).buildSellerMiddleware;
        return build({
          network: opts.network ?? STELLAR_TESTNET,
          payTo: opts.payTo,
          facilitatorUrl: opts.facilitatorUrl ?? "https://x402.org/facilitator",
          ozApiKey: opts.ozApiKey,
          routes: opts.routes,
          ...(opts.replay !== undefined ? { replay: opts.replay } : {}),
          onSettled: async (s) => {
            await recordSettlement(opts.store, s, opts.routes, source);
          },
        });
      })();
    }
    return middlewarePromise;
  }

  return (req: Request, res: Response, next: NextFunction) => {
    getMiddleware()
      .then((middleware) => middleware(req, res, next))
      .catch(next);
  };
}
