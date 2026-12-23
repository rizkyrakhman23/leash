import "dotenv/config";

import type { Server } from "node:http";

import { Keypair } from "@stellar/stellar-sdk";
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader } from "@x402/core/http";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import express from "express";

import { createLeash } from "../src/buyer/leash-buyer.js";
import { USDC_TESTNET_SAC } from "../src/constants.js";
import { parseSettlement } from "../src/observatory/facilitator.js";
import { createLocalFacilitator } from "../src/server/local-facilitator.js";
import { JsonlStore } from "../src/store/jsonl-store.js";
import type { LeashPolicy } from "../src/types.js";

/**
 * What Leash does when a seller says a paid call failed. Stellar testnet, about a minute.
 *
 * A local seller has two routes. Each fails in a way a real seller can after it has received the
 * agent's signed payment:
 *   /takes-payment-then-409    settles the payment, then answers 409 without saying so. Encore402
 *                              did this to Leash on 22 Dec 2026 (its own recovery protocol).
 *   /keeps-signature-then-500  checks the payment, never settles it, answers 500.
 *
 * Leash with chainCheck: false (how it worked before) refunds a failure at once, so money that did
 * leave the wallet drops out of the budget. Leash by default asks the chain: it finds the payment
 * by the authorization the agent signed, and refunds a failure only once that authorization has
 * expired unused.
 *
 * Needs AGENT_A_SECRET (testnet USDC), STELLAR_RECIPIENT and FACILITATOR_SECRET in .env.
 * Spends 0.002 testnet USDC.
 */

const PORT = 4031;
const NETWORK = "stellar:testnet";
const HORIZON = "https://horizon-testnet.stellar.org";
const USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const PRICE_ATOMIC = "10000";

function required(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`${name} is not set in .env (see the comment at the top of demo/chain-check.ts).`);
    process.exit(1);
  }
  return v;
}

const recipient = required("STELLAR_RECIPIENT");
const agentSecret = required("AGENT_A_SECRET");
const agent = Keypair.fromSecret(agentSecret).publicKey();
const local = createLocalFacilitator({ secretKey: required("FACILITATOR_SECRET"), network: NETWORK });
const link = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;

/** What the seller really did, as the seller knows it. The buyer is never told. */
const sellerSettled: string[] = [];

function requirements(maxTimeoutSeconds: number): PaymentRequirements {
  return {
    scheme: "exact",
    network: NETWORK,
    asset: USDC_TESTNET_SAC,
    amount: PRICE_ATOMIC,
    payTo: recipient,
    maxTimeoutSeconds,
    extra: { areFeesSponsored: true },
  };
}

const app = express();

function paidRoute(
  path: string,
  maxTimeoutSeconds: number,
  afterPayment: (payload: PaymentPayload, reqs: PaymentRequirements) => Promise<{ status: number; body: unknown }>,
): void {
  app.get(path, async (req, res) => {
    const reqs = requirements(maxTimeoutSeconds);
    const signature = req.header("PAYMENT-SIGNATURE");
    if (!signature) {
      const required402 = {
        x402Version: 2,
        error: "Payment required",
        resource: { url: `http://localhost:${PORT}${path}`, mimeType: "application/json" },
        accepts: [reqs],
      };
      res.status(402).set("PAYMENT-REQUIRED", encodePaymentRequiredHeader(required402)).json({});
      return;
    }
    const payload = decodePaymentSignatureHeader(signature);
    const verified = (await local.facilitator.verify(payload, reqs)) as { isValid: boolean; invalidReason?: string };
    if (!verified.isValid) {
      res.status(402).json({ error: verified.invalidReason });
      return;
    }
    const out = await afterPayment(payload, reqs);
    res.status(out.status).json(out.body);
  });
}

paidRoute("/takes-payment-then-409", 60, async (payload, reqs) => {
  const settled = (await local.facilitator.settle(payload, reqs)) as { success: boolean; transaction?: string; errorReason?: string };
  if (!settled.success || !settled.transaction) {
    console.log(`  (seller) settlement failed: ${settled.errorReason}; this step proves nothing, run again`);
    return { status: 500, body: { error: "settlement_failed" } };
  }
  sellerSettled.push(settled.transaction);
  console.log(`  (seller) took the payment: ${link(settled.transaction)}, now answers 409`);
  return { status: 409, body: { error: "already_paid_use_recovery" } };
});

paidRoute("/keeps-signature-then-500", 30, async () => {
  console.log("  (seller) holds the signed payment, settles nothing, answers 500");
  return { status: 500, body: { error: "internal_error" } };
});

async function usdc(address: string): Promise<number> {
  const account = (await (await fetch(`${HORIZON}/accounts/${address}`)).json()) as {
    balances?: { asset_code?: string; asset_issuer?: string; balance: string }[];
  };
  const line = account.balances?.find((b) => b.asset_code === "USDC" && b.asset_issuer === USDC_ISSUER);
  return Number(line?.balance ?? 0);
}

async function readBack(hash: string): Promise<string> {
  const tx = (await (await fetch(`${HORIZON}/transactions/${hash}`)).json()) as { created_at: string };
  const ops = (await (await fetch(`${HORIZON}/transactions/${hash}/operations`)).json()) as { _embedded: { records: unknown[] } };
  const s = parseSettlement(ops._embedded.records as never, { hash, ts: Date.parse(tx.created_at) }, USDC_ISSUER);
  if (!s) {
    return "not a settlement";
  }
  return `${s.payer === agent ? "from our agent" : `FROM ${s.payer}`}, ${s.payTo === recipient ? "to the seller" : `TO ${s.payTo}`}, ${Number(s.amountAtomic) / 1e7} USDC`;
}

const store = new JsonlStore("data/ledger.chain-check.jsonl");
const policy: LeashPolicy = {
  version: 1,
  perPaymentMaxUsd: 0.01,
  allowNetworks: [NETWORK],
  allowHosts: [`localhost:${PORT}`],
  allowPayTo: [recipient],
};
const before = createLeash({ agentId: "chain-check-off", secretKey: agentSecret, network: NETWORK, policy, store, chainCheck: false });
const now = createLeash({ agentId: "chain-check-on", secretKey: agentSecret, network: NETWORK, policy, store });

async function outcome(agentId: string): Promise<string> {
  const events = await store.list({ agentId });
  const last = events[events.length - 1];
  if (!last || last.type === "allowed") {
    return "no outcome yet (counted as spent)";
  }
  const hash = last.txHash ? ` ${link(last.txHash)}` : "";
  return `${last.type.toUpperCase()}${hash}${last.message ? `: ${last.message}` : ""}`;
}

async function call(label: string, leash: ReturnType<typeof createLeash>, path: string): Promise<void> {
  console.log(`\n${label}\n  GET ${path}`);
  const res = await leash.fetch(`http://localhost:${PORT}${path}`);
  console.log(`  HTTP ${res.status} ${await res.text()}`);
}

async function main(): Promise<void> {
  const server = await new Promise<Server>((resolve, reject) => {
    const s = app.listen(PORT, (error?: Error) => (error ? reject(error) : resolve(s)));
  });
  const startUsdc = await usdc(agent);
  console.log(`Agent ${agent} holds ${startUsdc} USDC. Each call costs ${Number(PRICE_ATOMIC) / 1e7} USDC.`);

  await call("1. Leash with chainCheck: false (before this change), seller takes the money then answers 409", before, "/takes-payment-then-409");
  console.log(`  Leash ledger: ${await outcome("chain-check-off")}`);

  await call("2. Leash as it is now, same seller, same answer", now, "/takes-payment-then-409");
  console.log("  Leash is reading the chain…");
  await now.flush();
  console.log(`  Leash ledger: ${await outcome("chain-check-on")}`);

  await call("3. Leash as it is now, seller keeps the signed payment and answers 500", now, "/keeps-signature-then-500");
  console.log("  Leash waits until the signed authorization can no longer be used (about 30 s)…");
  await now.flush();
  console.log(`  Leash ledger: ${await outcome("chain-check-on")}`);

  console.log("\nRead back from the chain, apart from Leash:");
  for (const hash of sellerSettled) {
    console.log(`  ${hash.slice(0, 12)}…: ${await readBack(hash)}`);
  }
  await new Promise((r) => setTimeout(r, 3000));
  const endUsdc = await usdc(agent);
  console.log(
    `\nAgent USDC: ${startUsdc} -> ${endUsdc} (${(startUsdc - endUsdc).toFixed(7)} left the wallet, in ${sellerSettled.length} payments the seller answered 409 to).`,
  );
  server.close();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
