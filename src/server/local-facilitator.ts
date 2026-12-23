import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

import { x402Facilitator } from "@x402/core/facilitator";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/facilitator";
import express, { Router } from "express";
import type { Request, Response } from "express";

/**
 * A facilitator you run yourself, for the testnet demo.
 *
 * Why: on 22 Dec 2026 the resource fee of a standard Stellar x402 payment rose from 16,810 to
 * 102,633 stroops in one day while the payment's size stayed the same. The public x402.org
 * facilitator keeps @x402/stellar's default ceiling of 50,000 stroops, so it refused every such
 * payment. The fee is paid in XLM by the facilitator's own account (Friendbot money on testnet),
 * so here the ceiling is a setting, 1,000,000 stroops (0.1 XLM) by default.
 *
 * It is the official @x402/stellar facilitator scheme behind the three routes the official HTTP
 * client calls: GET /supported, POST /verify, POST /settle.
 */

type Caip2 = `${string}:${string}`;

export const LOCAL_FACILITATOR_MAX_FEE_STROOPS = 1_000_000;
export const LOCAL_FACILITATOR_PORT = 4030;

/** The part of x402Facilitator the routes use, so tests can pass a stub. */
export interface FacilitatorLike {
  getSupported(): unknown;
  verify(payload: PaymentPayload, requirements: PaymentRequirements): Promise<unknown>;
  settle(payload: PaymentPayload, requirements: PaymentRequirements): Promise<unknown>;
}

export interface LocalFacilitatorOptions {
  /** Secret of a funded account that signs and pays the settlement fees. */
  secretKey: string;
  network?: string;
  /** Ceiling in stroops for the fee of one settlement. */
  maxTransactionFeeStroops?: number;
  rpcUrl?: string;
}

export function createLocalFacilitator(opts: LocalFacilitatorOptions): {
  facilitator: x402Facilitator;
  address: string;
  maxTransactionFeeStroops: number;
} {
  const network = (opts.network ?? "stellar:testnet") as Caip2;
  const signer = createEd25519Signer(opts.secretKey, network);
  const maxTransactionFeeStroops =
    opts.maxTransactionFeeStroops ?? LOCAL_FACILITATOR_MAX_FEE_STROOPS;
  const scheme = new ExactStellarScheme([signer], {
    maxTransactionFeeStroops,
    ...(opts.rpcUrl ? { rpcConfig: { url: opts.rpcUrl } } : {}),
  });
  return {
    facilitator: new x402Facilitator().register(network, scheme),
    address: signer.address,
    maxTransactionFeeStroops,
  };
}

/**
 * GET /supported, POST /verify and POST /settle over a facilitator.
 * Settlements run one at a time: they are signed by one account, and two at once would race
 * for its sequence number.
 */
export function facilitatorRouter(facilitator: FacilitatorLike): Router {
  const router = Router();
  router.use(express.json({ limit: "256kb" }));
  let settling: Promise<unknown> = Promise.resolve();

  router.get("/supported", (_req: Request, res: Response) => {
    res.json(facilitator.getSupported());
  });

  const handle = (kind: "verify" | "settle") => async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      paymentPayload?: PaymentPayload;
      paymentRequirements?: PaymentRequirements;
    };
    if (!body.paymentPayload || !body.paymentRequirements) {
      res.status(400).json({ error: "paymentPayload and paymentRequirements are required" });
      return;
    }
    const { paymentPayload, paymentRequirements } = body;
    try {
      const run = () => facilitator[kind](paymentPayload, paymentRequirements);
      let result: unknown;
      if (kind === "settle") {
        const next = settling.then(run, run);
        settling = next.catch(() => undefined);
        result = await next;
      } else {
        result = await run();
      }
      res.json(result);
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  };

  router.post("/verify", handle("verify"));
  router.post("/settle", handle("settle"));
  return router;
}

/** Starts the facilitator on its own port (0 picks a free one) and resolves once it is listening. */
export async function startLocalFacilitator(
  opts: LocalFacilitatorOptions & { port?: number },
): Promise<{ url: string; address: string; maxTransactionFeeStroops: number; server: Server }> {
  const local = createLocalFacilitator(opts);
  const port = opts.port ?? LOCAL_FACILITATOR_PORT;
  const app = express();
  app.use(facilitatorRouter(local.facilitator));
  const server = await new Promise<Server>((resolve, reject) => {
    const s = app.listen(port, (error?: Error) => (error ? reject(error) : resolve(s)));
    s.on("error", reject);
  });
  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    address: local.address,
    maxTransactionFeeStroops: local.maxTransactionFeeStroops,
    server,
  };
}
