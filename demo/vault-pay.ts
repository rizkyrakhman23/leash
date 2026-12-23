import "dotenv/config";

import { Networks } from "@stellar/stellar-sdk";

import { USDC_TESTNET_SAC } from "../src/constants.js";
import { formatUsd } from "../src/core/money.js";
import { createLeash, LeashDeniedError } from "../src/buyer/leash-buyer.js";
import { tokenBalance, vaultDraw, vaultStatus, vaultAgentAddress, type VaultConfig } from "../src/buyer/vault.js";
import { createX402Fetch } from "../src/buyer/x402-adapter.js";

/**
 * On-chain spend limits for an x402 agent, on Stellar testnet.
 *
 * The agent wallet holds no USDC. Before each payment the Leash policy allows, the agent draws
 * exactly the price from the allowance vault contract. The contract caps each draw at $0.10 and
 * each UTC day at $0.12. Then the same key tries to pay directly, without Leash: it cannot,
 * because the vault is the wallet's only source of money.
 *
 * Needs `npm run demo:seller` running, and `npx tsx scripts/setup-vault-usdc.ts` done once.
 * The daily cap is per UTC day, so the full story shows on the first run of a day.
 */

const SELLER = process.env.SELLER_URL ?? "http://localhost:4021";
const cfg: VaultConfig = {
  rpcUrl: "https://soroban-testnet.stellar.org",
  networkPassphrase: Networks.TESTNET,
  contractId: required("VAULT_USDC_CONTRACT_ID"),
};
const agentSecret = required("VAULT_AGENT_SECRET");
const agent = vaultAgentAddress(agentSecret);
const link = (hash?: string) => (hash ? `https://stellar.expert/explorer/testnet/tx/${hash}` : "");

function required(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`${name} is not set. Run: npx tsx scripts/setup-vault-usdc.ts`);
    process.exit(1);
  }
  return v;
}

async function agentUsdc(): Promise<string> {
  const r = (await fetch(`https://horizon-testnet.stellar.org/accounts/${agent}`).then((x) => x.json())) as {
    balances: { asset_code?: string; balance: string }[];
  };
  return r.balances.find((b) => b.asset_code === "USDC")?.balance ?? "0";
}

async function status(label: string): Promise<void> {
  const s = await vaultStatus(cfg, agent);
  console.log(
    `${label}: vault holds ${formatUsd(Number(s.balanceAtomic) / 1e7)}, agent drew ${formatUsd(Number(s.spentTodayAtomic) / 1e7)} today, agent wallet holds ${await agentUsdc()} USDC`,
  );
}

const leash = createLeash({
  agentId: "vault-agent",
  secretKey: agentSecret,
  network: "stellar:testnet",
  // The off-chain policy is deliberately loose here, so every refusal below comes from the contract.
  policy: { version: 1, perPaymentMaxUsd: 1, killSwitch: false },
  vault: {
    asset: USDC_TESTNET_SAC,
    draw: (amountAtomic) => vaultDraw(cfg, agentSecret, amountAtomic),
    walletBalance: () => tokenBalance(cfg, USDC_TESTNET_SAC, agent),
  },
  onEvent: (e) => {
    if (e.type === "allowed") console.log(`  vault draw ${formatUsd(e.amountUsd)} OK ${link(e.fundingTxHash)}`);
    if (e.type === "settled") console.log(`  paid ${formatUsd(e.amountUsd)} to the seller ${link(e.txHash)}`);
    if (e.type === "failed") console.log(`  payment failed: ${e.message}`);
  },
});

async function buy(path: string, price: string): Promise<void> {
  console.log(`\nBuy ${path} (${price})`);
  try {
    const res = await leash.fetch(`${SELLER}${path}`);
    console.log(`  HTTP ${res.status}`);
  } catch (error) {
    if (error instanceof LeashDeniedError) {
      console.log(`  BLOCKED [${error.code}] ${error.message}`);
    } else {
      console.log(`  error: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

async function bypass(): Promise<void> {
  console.log(`\nSame key, no Leash, no vault: pay ${SELLER}/api/report ($0.05) directly`);
  const raw = createX402Fetch({ secretKey: agentSecret, network: "stellar:testnet", hooks: { before: async () => undefined, failed: async () => {} } });
  try {
    const res = await raw.fetch(`${SELLER}/api/report`);
    console.log(`  HTTP ${res.status}${res.ok ? " (the payment went through)" : ", not paid"}`);
  } catch (error) {
    console.log(`  refused: ${(error instanceof Error ? error.message : String(error)).slice(0, 220)}`);
  }
}

async function main(): Promise<void> {
  console.log(`Vault ${cfg.contractId}, agent ${agent}`);
  await status("Before");
  await buy("/api/research", "$0.01");
  await buy("/api/report", "$0.05");
  await buy("/api/premium", "$0.75, above the $0.10 per-draw maximum");
  await buy("/api/report", "$0.05");
  await buy("/api/report", "$0.05, would pass the $0.12 daily cap");
  await bypass();
  await leash.flush();
  await status("\nAfter");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
