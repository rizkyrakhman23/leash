import "dotenv/config";

import { explorerTxUrl, formatUsd, usdToAtomic } from "../src/index.js";
import {
  vaultDeposit,
  vaultDraw,
  vaultSetAgent,
  vaultStatus,
  vaultAgentAddress,
  vaultNetworkPassphrase,
  type VaultConfig,
} from "../src/buyer/vault.js";

/**
 * Proves the allowance vault on testnet. Requires a deployed vault and:
 * VAULT_CONTRACT_ID, VAULT_OWNER_SECRET, AGENT_A_SECRET in .env.
 * The owner account must hold testnet USDC and a trustline.
 */

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`${name} is not set. Deploy the vault first, see contracts/allowance-vault/README.md.`);
    process.exit(1);
  }
  return value;
}

const network = process.env.STELLAR_NETWORK ?? "stellar:testnet";
const cfg: VaultConfig = {
  rpcUrl:
    process.env.STELLAR_RPC_URL ??
    (network === "stellar:pubnet"
      ? "https://mainnet.sorobanrpc.com"
      : "https://soroban-testnet.stellar.org"),
  networkPassphrase: vaultNetworkPassphrase(network),
  contractId: requiredEnv("VAULT_CONTRACT_ID"),
};
const ownerSecret = requiredEnv("VAULT_OWNER_SECRET");
const agentSecret = requiredEnv("AGENT_A_SECRET");
const agentAddress = vaultAgentAddress(agentSecret);

function atomicToUsdDisplay(atomic: string): string {
  return formatUsd(Number(atomic) / 1e7);
}

async function printStatus(label: string): Promise<void> {
  const status = await vaultStatus(cfg, agentAddress);
  console.log(
    `${label}: vault balance ${atomicToUsdDisplay(status.balanceAtomic)}, agent spent today ${atomicToUsdDisplay(status.spentTodayAtomic)}, config ${
      status.config
        ? `active=${status.config.active} per-draw ${atomicToUsdDisplay(status.config.perDrawMaxAtomic)} daily ${atomicToUsdDisplay(status.config.dailyCapAtomic)}`
        : "none"
    }`,
  );
}

async function tryDraw(usd: number, expectation: string): Promise<void> {
  try {
    const { txHash } = await vaultDraw(cfg, agentSecret, usdToAtomic(usd));
    console.log(
      `draw ${formatUsd(usd)} OK (${expectation}) tx ${txHash} ${explorerTxUrl(network, txHash)}`,
    );
  } catch (error) {
    console.log(
      `draw ${formatUsd(usd)} BLOCKED ON-CHAIN (${expectation}): ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

async function main(): Promise<void> {
  await printStatus("Before");

  const setAgent = await vaultSetAgent(
    cfg,
    ownerSecret,
    agentAddress,
    usdToAtomic(0.5),
    usdToAtomic(1),
  );
  console.log(`set_agent per-draw $0.50 daily $1.00 tx ${setAgent.txHash}`);

  const deposit = await vaultDeposit(cfg, ownerSecret, usdToAtomic(3));
  console.log(`deposit $3.00 tx ${deposit.txHash}`);

  await tryDraw(0.4, "expected success");
  await tryDraw(0.8, "expected failure OverPerDrawMax");
  await tryDraw(0.4, "expected success, daily total $0.80");
  await tryDraw(0.4, "expected failure OverDailyCap");

  await printStatus("After");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
