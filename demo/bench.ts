import { Asset, Keypair, Operation } from "@stellar/stellar-sdk";
import express from "express";

import { createLeash } from "../src/buyer/leash-buyer.js";
import { tokenBalance, vaultDeposit, vaultDraw, vaultSetAgent, type VaultConfig } from "../src/buyer/vault.js";
import { createX402Fetch, decodeSettleHeader } from "../src/buyer/x402-adapter.js";
import { usdToAtomic } from "../src/core/money.js";
import { evaluatePolicy } from "../src/core/policy.js";
import { fetchXlmUsdcQuote } from "../src/orbit/market.js";
import { buildSellerMiddleware } from "../src/seller/x402-adapter.js";
import { startLocalFacilitator } from "../src/server/local-facilitator.js";
import type { LeashPolicy, LedgerEvent, PaymentIntent } from "../src/types.js";
import {
  HORIZON_URL,
  NETWORK,
  PASSPHRASE,
  RPC_URL,
  TOKEN_CODE,
  classic,
  deployVault,
  friendbot,
  listen,
  retry,
  soroban,
  txUrl,
} from "./testnet-kit.js";

/**
 * What Leash adds to a payment, measured on Stellar testnet. One command, no keys: `npm run bench`.
 * Optional: `npm run bench -- --n 8` (buys per agent, default 5). About three minutes.
 *
 * The same setup as demo:vault: Friendbot, a test dollar (DEMOUSD), an allowance vault, and a local
 * x402 seller with a local facilitator. Three agents buy the same $0.001 item, one buy at a time:
 *   x402 only     the official x402 client, nothing in front of it
 *   Leash         Leash's policy and ledger in front of the same client, the wallet holding the money
 *   Leash+vault   the same, with an empty wallet that the vault funds draw by draw
 * Each agent's first buy is a warm-up and is not counted. For every counted buy: the wall-clock time
 * from the call to the paid response, and the fee of each transaction it caused, read back from
 * Horizon (fee_charged). Testnet fees follow the same fee model as mainnet, but the price of
 * resources differs and changes during the day.
 */

const n = Number(process.argv[process.argv.indexOf("--n") + 1]) || 5;
const PRICE_USD = 0.001;
const stroopsToXlm = (stroops: number) => stroops / 1e7;
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

interface Buy {
  ms: number;
  payment: string;
  draw?: string;
}

async function feeOf(hash: string): Promise<{ stroops: number; paidBy: string }> {
  return retry(`reading ${hash.slice(0, 8)} from Horizon`, async () => {
    const res = await fetch(`${HORIZON_URL}/transactions/${hash}`);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const tx = (await res.json()) as { fee_charged: string; fee_account: string; successful: boolean };
    if (!tx.successful) {
      throw new Error(`transaction ${hash} failed`);
    }
    return { stroops: Number(tx.fee_charged), paidBy: tx.fee_account };
  });
}

/**
 * Leash's own work per payment: one policy decision, which every rule passes, over a ledger of
 * 1,000 earlier payments made in the last 17 hours.
 */
function decisionMicros(policy: LeashPolicy, url: string, payTo: string): number {
  const now = Date.now();
  const intent: PaymentIntent = {
    agentId: "bench",
    url,
    host: new URL(url).host,
    method: "GET",
    network: NETWORK,
    asset: "CTOKEN",
    amountAtomic: "10000",
    amountUsd: PRICE_USD,
    payTo,
    nowMs: now,
  };
  const history: LedgerEvent[] = Array.from({ length: 1000 }, (_, i) => ({
    id: `e${i}`,
    ts: now - i * 60_000,
    type: "allowed",
    role: "buyer",
    agentId: "bench",
    url: intent.url,
    host: intent.host,
    method: "GET",
    network: NETWORK,
    asset: "CTOKEN",
    amountAtomic: "10",
    amountUsd: 0.000001,
    payTo,
    source: "live",
  }));
  const decision = evaluatePolicy(policy, intent, history);
  if (!decision.allow) {
    throw new Error(`the timed decision must be an allowed payment, got ${decision.code}`);
  }
  const runs: number[] = [];
  for (let i = 0; i < 2000; i += 1) {
    const start = performance.now();
    evaluatePolicy(policy, intent, history);
    runs.push((performance.now() - start) * 1000);
  }
  return median(runs.slice(200));
}

/** The policy every Leash agent in the benchmark runs: realistic, and loose enough to allow each buy. */
function policyFor(host: string, payTo: string): LeashPolicy {
  return {
    version: 1,
    perPaymentMaxUsd: 0.01,
    limits: [{ window: "day", maxUsd: 1, scope: "agent" }],
    allowHosts: [host],
    allowPayTo: [payTo],
    maxPaymentsPerMinute: 60,
  };
}

async function main(): Promise<void> {
  const started = Date.now();
  console.log(`Leash benchmark on Stellar testnet: ${n} counted buys per agent of a $${PRICE_USD} item.\n`);

  const issuer = Keypair.random();
  const owner = Keypair.random();
  const rawAgent = Keypair.random();
  const leashAgent = Keypair.random();
  const vaultAgent = Keypair.random();
  const seller = Keypair.random();
  const feePayer = Keypair.random();
  const token = new Asset(TOKEN_CODE, issuer.publicKey());
  const tokenId = token.contractId(PASSPHRASE);
  const sample = "https://api.example.com/item";
  const decisionUs = decisionMicros(policyFor(new URL(sample).host, seller.publicKey()), sample, seller.publicKey());

  console.log("Setting up: accounts, a test dollar, a vault, a local seller and facilitator...");
  await friendbot(issuer.publicKey());
  const holders = [owner, rawAgent, leashAgent, vaultAgent, seller];
  await classic(
    issuer,
    [
      ...[owner, rawAgent, leashAgent, vaultAgent, seller, feePayer].map((k) =>
        Operation.createAccount({ destination: k.publicKey(), startingBalance: k === feePayer ? "200" : "50" }),
      ),
      ...holders.map((k) => Operation.changeTrust({ asset: token, source: k.publicKey() })),
      Operation.payment({ destination: owner.publicKey(), asset: token, amount: "10" }),
      Operation.payment({ destination: rawAgent.publicKey(), asset: token, amount: "1" }),
      Operation.payment({ destination: leashAgent.publicKey(), asset: token, amount: "1" }),
    ],
    holders,
  );
  await soroban(issuer, Operation.createStellarAssetContract({ asset: token }));
  const { vaultId } = await deployVault(owner, tokenId);
  const cfg: VaultConfig = { rpcUrl: RPC_URL, networkPassphrase: PASSPHRASE, contractId: vaultId };
  await vaultSetAgent(cfg, owner.secret(), vaultAgent.publicKey(), usdToAtomic(0.01), usdToAtomic(1));
  await vaultDeposit(cfg, owner.secret(), usdToAtomic(1));

  const facilitator = await startLocalFacilitator({ secretKey: feePayer.secret(), port: 0 });
  const app = express();
  app.use(
    buildSellerMiddleware({
      network: NETWORK,
      payTo: seller.publicKey(),
      facilitatorUrl: facilitator.url,
      routes: { "GET /item": { price: { amount: usdToAtomic(PRICE_USD), asset: tokenId }, description: "An item" } },
      onSettled: async () => undefined,
    }),
  );
  app.get("/item", (_req, res) => {
    res.json({ item: "paid content" });
  });
  const shop = await listen(app);
  const url = `${shop.url}/item`;

  const policy = policyFor(new URL(shop.url).host, seller.publicKey());

  try {
    const raw = createX402Fetch({
      secretKey: rawAgent.secret(),
      network: NETWORK,
      hooks: { before: async () => undefined, failed: async () => undefined },
      allowedAssets: [{ network: NETWORK, asset: tokenId }],
    });
    const leashOnly = createLeash({ agentId: "bench-leash", secretKey: leashAgent.secret(), network: NETWORK, policy, testnetUsdAssets: [tokenId] });
    let lastDraw: string | undefined;
    let lastSettled: string | undefined;
    const record = (e: LedgerEvent) => {
      if (e.type === "allowed" && e.fundingTxHash) lastDraw = e.fundingTxHash;
      if (e.type === "settled" && e.txHash) lastSettled = e.txHash;
    };
    const leashVault = createLeash({
      agentId: "bench-vault",
      secretKey: vaultAgent.secret(),
      network: NETWORK,
      policy,
      testnetUsdAssets: [tokenId],
      vault: {
        asset: tokenId,
        draw: (amountAtomic) => vaultDraw(cfg, vaultAgent.secret(), amountAtomic),
        walletBalance: () => tokenBalance(cfg, tokenId, vaultAgent.publicKey()),
      },
      onEvent: record,
    });
    const leashOnlyEvents: string[] = [];
    const modes: { name: string; buy: () => Promise<Omit<Buy, "ms">> }[] = [
      {
        name: "x402 only",
        buy: async () => {
          const res = await raw.fetch(url);
          const settle = decodeSettleHeader(res.headers);
          await res.text();
          if (!res.ok || !settle?.txHash) throw new Error(`x402 only: HTTP ${res.status}`);
          return { payment: settle.txHash };
        },
      },
      {
        name: "Leash",
        buy: async () => {
          const res = await leashOnly.fetch(url);
          const settle = decodeSettleHeader(res.headers);
          await res.text();
          if (!res.ok || !settle?.txHash) throw new Error(`Leash: HTTP ${res.status}`);
          leashOnlyEvents.push(settle.txHash);
          return { payment: settle.txHash };
        },
      },
      {
        name: "Leash+vault",
        buy: async () => {
          lastDraw = undefined;
          lastSettled = undefined;
          const res = await leashVault.fetch(url);
          await res.text();
          if (!res.ok || !lastSettled) throw new Error(`Leash+vault: HTTP ${res.status}`);
          return { payment: lastSettled, draw: lastDraw };
        },
      },
    ];

    const results = new Map<string, Buy[]>();
    for (const mode of modes) {
      console.log(`\n${mode.name}`);
      const buys: Buy[] = [];
      for (let i = 0; i <= n; i += 1) {
        const start = performance.now();
        const done = await mode.buy();
        const ms = Math.round(performance.now() - start);
        const links = [`payment ${txUrl(done.payment)}`, ...(done.draw ? [`draw ${txUrl(done.draw)}`] : [])].join("  ");
        console.log(`  ${i === 0 ? "warm-up" : `buy ${i}`.padEnd(7)}  ${String(ms).padStart(6)} ms  ${links}`);
        if (i > 0) buys.push({ ms, ...done });
      }
      results.set(mode.name, buys);
    }

    console.log("\nReading every fee back from Horizon...");
    let xlmUsd: number | undefined;
    try {
      xlmUsd = (await fetchXlmUsdcQuote()).mid;
    } catch {
      xlmUsd = undefined;
    }
    const usd = (xlm: number) => (xlmUsd ? ` ($${(xlm * xlmUsd).toFixed(5)})` : "");
    console.log(`\nResults: ${n} counted buys each, ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`);
    console.log("  mode          median    max   tx per buy   median fee per buy, XLM");
    for (const mode of modes) {
      const buys = results.get(mode.name) ?? [];
      const paymentFees: number[] = [];
      const drawFees: number[] = [];
      for (const b of buys) {
        const p = await feeOf(b.payment);
        if (p.paidBy !== feePayer.publicKey()) throw new Error(`payment ${b.payment} was not paid by the facilitator`);
        paymentFees.push(p.stroops);
        if (b.draw) {
          const d = await feeOf(b.draw);
          if (d.paidBy !== vaultAgent.publicKey()) throw new Error(`draw ${b.draw} was not paid by the agent`);
          drawFees.push(d.stroops);
        }
      }
      const ms = buys.map((b) => b.ms);
      const pay = stroopsToXlm(median(paymentFees));
      const fee = drawFees.length
        ? `${pay.toFixed(7)} payment (facilitator) + ${stroopsToXlm(median(drawFees)).toFixed(7)}${usd(stroopsToXlm(median(drawFees)))} draw (agent)`
        : `${pay.toFixed(7)} payment (facilitator)`;
      console.log(
        `  ${mode.name.padEnd(12)}  ${(median(ms) / 1000).toFixed(2).padStart(5)} s  ${(Math.max(...ms) / 1000).toFixed(2).padStart(5)} s   ${String(drawFees.length ? 2 : 1).padStart(5)}        ${fee}`,
      );
    }
    console.log(
      `\n  Leash's own decision per payment (every rule checked, ledger of 1,000 payments): median ${decisionUs.toFixed(1)} µs.`,
    );
    if (xlmUsd) console.log(`  XLM priced at ${xlmUsd.toFixed(4)} USDC, the mid of the mainnet XLM/USDC order book now.`);
    console.log(`\nDone in ${Math.round((Date.now() - started) / 1000)} s. Every link above is a Stellar testnet transaction.`);
  } finally {
    for (const s of [shop.server, facilitator.server]) {
      s.close();
      s.closeAllConnections();
    }
  }
}

main().catch((error: unknown) => {
  console.error(`\nThe benchmark stopped: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
