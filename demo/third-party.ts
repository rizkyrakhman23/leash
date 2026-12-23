import "dotenv/config";

import { Networks } from "@stellar/stellar-sdk";

import { USDC_TESTNET_SAC } from "../src/constants.js";
import { formatUsd } from "../src/core/money.js";
import { createLeash, LeashDeniedError } from "../src/buyer/leash-buyer.js";
import { randomUUID } from "node:crypto";

import { tokenBalance, vaultDraw, vaultStatus, vaultAgentAddress, type VaultConfig } from "../src/buyer/vault.js";
import { parseSettlement } from "../src/observatory/facilitator.js";
import { JsonlStore } from "../src/store/jsonl-store.js";

/**
 * Leash pays x402 APIs that other teams run on Stellar testnet, through two different
 * facilitators, with every payment drawn first from the on-chain allowance vault.
 *
 *   Pledge   https://pledge.prashantthakur.dev   $0.001 per check, x402.org facilitator
 *   Encore402 https://encore402.sieralabs.com    $0.01 per call,  Rail402 facilitator
 *
 * The agent may draw $0.02 per UTC day from the vault, so at most two Encore402 calls pass in a
 * day and the contract refuses the rest. USDC left in the agent wallet by a payment that failed
 * after its draw is spent first. Each paid settlement is then read back from Horizon and
 * checked: payer, payee, exact amount, and which facilitator paid the fee.
 *
 * On 22 Dec 2026 the x402.org facilitator refused standard Stellar testnet payments once their
 * simulated resource fee passed the 50,000-stroop default ceiling of @x402/stellar (51,304 at
 * 12:16 UTC, 102,633 at 16:42; the payment's size did not change, the network's price did).
 * The Pledge buy fails while that lasts; no money is lost, the drawn USDC stays for the next buy.
 *
 * Needs `npx tsx scripts/setup-vault-usdc.ts THIRD_PARTY_AGENT_SECRET 0.02 0.02` done once.
 * The daily cap is per UTC day, so the full story shows on the first run of a day.
 */

const HORIZON = "https://horizon-testnet.stellar.org";
const USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const FACILITATORS: Record<string, string> = {
  GC5OLUZ4WANPN6VT7YGTK2SRMZG762KOVKJXHWIO4K57UBASO2FMNRET: "x402.org facilitator",
  GDSB5RG7NZVRJMS7KWTPUWTXNVX7W4X5HMALNGASBCPWAUKHN3IESI24: "Rail402 facilitator",
};
// Pinned from each seller's own 402 answer. If a seller starts asking to be paid elsewhere, Leash refuses.
const PLEDGE_PAY_TO = "GDFYZGWSDJANB57CCLV2FFNMV4WBMQUZK37CUJUIUJP52PXGNTT6EXCY";
const ENCORE_PAY_TO = "GBOB7J5RBWILGEQ6HAXZLSOLZZN5GKFZWGXARK6NKB6XKCIIHF2YJUNK";
const KEY = "79e637f0d72623f0227571d3af06dfad35feb264c24ee2da67a6aef33d452525";

const cfg: VaultConfig = {
  rpcUrl: "https://soroban-testnet.stellar.org",
  networkPassphrase: Networks.TESTNET,
  contractId: required("VAULT_USDC_CONTRACT_ID"),
};
const agentSecret = required("THIRD_PARTY_AGENT_SECRET");
const agent = vaultAgentAddress(agentSecret);
const link = (hash?: string) => (hash ? `https://stellar.expert/explorer/testnet/tx/${hash}` : "");

function required(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`${name} is not set. Run: npx tsx scripts/setup-vault-usdc.ts THIRD_PARTY_AGENT_SECRET 0.02 0.02`);
    process.exit(1);
  }
  return v;
}

async function horizon<T>(path: string): Promise<T> {
  for (let i = 0; i < 10; i += 1) {
    const r = await fetch(`${HORIZON}${path}`);
    if (r.ok) return (await r.json()) as T;
    await new Promise((res) => setTimeout(res, 1500));
  }
  throw new Error(`Horizon did not answer ${path}`);
}

/** Read a settlement back from the chain, independently of what the seller or Leash said. */
async function verify(hash: string, payTo: string, priceAtomic: string): Promise<string> {
  const tx = await horizon<{ fee_account: string; created_at: string }>(`/transactions/${hash}`);
  const ops = await horizon<{ _embedded: { records: unknown[] } }>(`/transactions/${hash}/operations`);
  const s = parseSettlement(ops._embedded.records as never, { hash, ts: Date.parse(tx.created_at) }, USDC_ISSUER);
  const checks = [
    s?.payer === agent ? "payer is our agent" : "PAYER MISMATCH",
    s?.payTo === payTo ? "payee is the seller" : "PAYEE MISMATCH",
    s?.amountAtomic === priceAtomic ? `exactly ${Number(priceAtomic) / 1e7} USDC` : `AMOUNT ${s?.amountAtomic}`,
    `fee paid by the ${FACILITATORS[tx.fee_account] ?? `unknown fee account ${tx.fee_account}`}`,
  ];
  return checks.join(", ");
}

const leash = createLeash({
  agentId: "third-party-agent",
  secretKey: agentSecret,
  network: "stellar:testnet",
  store: new JsonlStore("data/ledger.third-party.jsonl"),
  policy: {
    version: 1,
    perPaymentMaxUsd: 0.05,
    allowNetworks: ["stellar:testnet"],
    allowHosts: ["pledge.prashantthakur.dev", "encore402.sieralabs.com"],
    allowPayTo: [PLEDGE_PAY_TO, ENCORE_PAY_TO],
  },
  vault: {
    asset: USDC_TESTNET_SAC,
    draw: (amountAtomic) => vaultDraw(cfg, agentSecret, amountAtomic),
    walletBalance: () => tokenBalance(cfg, USDC_TESTNET_SAC, agent),
  },
  onEvent: (e) => {
    if (e.type === "allowed") {
      console.log(e.fundingTxHash ? `  vault draw OK ${link(e.fundingTxHash)}` : "  covered by USDC already drawn earlier, no new draw");
    }
    if (e.type === "settled") console.log(`  paid ${formatUsd(e.amountUsd)} ${link(e.txHash)}`);
    if (e.type === "failed") console.log(`  payment failed: ${e.message}`);
  },
});

const settled: { hash: string; payTo: string; priceAtomic: string }[] = [];

async function buy(label: string, url: string, payTo: string, priceAtomic: string, headers?: Record<string, string>): Promise<void> {
  console.log(`\n${label}\n  GET ${url}`);
  try {
    const res = await leash.fetch(url, headers ? { headers } : undefined);
    const body = (await res.text()).replace(/\s+/g, " ").slice(0, 140);
    console.log(`  HTTP ${res.status}: ${body}`);
    const header = res.headers.get("PAYMENT-RESPONSE");
    const hash = header ? (JSON.parse(Buffer.from(header, "base64").toString("utf8")) as { transaction?: string }).transaction : undefined;
    if (hash) settled.push({ hash, payTo, priceAtomic });
  } catch (error) {
    if (error instanceof LeashDeniedError) {
      console.log(`  BLOCKED [${error.code}] ${error.message}`);
    } else {
      console.log(`  error: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

async function main(): Promise<void> {
  const before = await vaultStatus(cfg, agent);
  console.log(`Vault ${cfg.contractId}\nAgent ${agent}: may draw $0.02 a day, drew ${formatUsd(Number(before.spentTodayAtomic) / 1e7)} today`);

  await buy("1. Pledge, invoice check ($0.001)", `https://pledge.prashantthakur.dev/v1/check/${KEY}`, PLEDGE_PAY_TO, "10000");
  await buy("2. Encore402, facilitator fee stats ($0.01)", "https://encore402.sieralabs.com/api/fee-stats", ENCORE_PAY_TO, "100000", {
    // Encore402 refuses paid calls without one: its protocol against double payment on retries.
    "Idempotency-Key": randomUUID(),
  });
  await buy("3. Encore402, ledger head ($0.01)", "https://encore402.sieralabs.com/api/ledger-head", ENCORE_PAY_TO, "100000", {
    "Idempotency-Key": randomUUID(),
  });
  await buy("4. Encore402, fee stats again ($0.01, past the $0.02 daily cap)", "https://encore402.sieralabs.com/api/fee-stats", ENCORE_PAY_TO, "100000", {
    "Idempotency-Key": randomUUID(),
  });

  await leash.flush();
  console.log("\nRead back from the chain:");
  for (const s of settled) {
    console.log(`  ${s.hash.slice(0, 12)}…: ${await verify(s.hash, s.payTo, s.priceAtomic)}`);
  }
  const after = await vaultStatus(cfg, agent);
  console.log(`\nAfter: the agent drew ${formatUsd(Number(after.spentTodayAtomic) / 1e7)} today; the vault holds ${formatUsd(Number(after.balanceAtomic) / 1e7)}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
