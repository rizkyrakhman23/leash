import "dotenv/config";

import { randomBytes } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";

import {
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Horizon,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  rpc,
  scValToNative,
  type xdr,
} from "@stellar/stellar-sdk";

import { USDC_TESTNET_SAC } from "../src/constants.js";
import { usdToAtomic } from "../src/core/money.js";
import { vaultDeposit, vaultSetAgent, vaultStatus, type VaultConfig } from "../src/buyer/vault.js";

/**
 * Testnet only. Creates a treasury and an agent wallet, deploys an allowance vault that holds
 * testnet USDC, lets the agent draw at most $0.10 per draw and $0.12 per UTC day, and deposits
 * $2.00 from the treasury. The agent wallet gets a USDC trustline but no USDC: the vault is
 * its only source of funds. New secrets are appended to .env (never committed).
 *
 *   npx tsx scripts/setup-vault-usdc.ts [agentEnvName] [perDrawUsd] [dailyCapUsd]
 *
 * Run again with another agent name to add a second agent, with its own caps, to the same vault.
 */

const [agentEnv = "VAULT_AGENT_SECRET", perDrawArg = "0.10", dailyArg = "0.12"] = process.argv.slice(2);
const perDrawUsd = Number(perDrawArg);
const dailyCapUsd = Number(dailyArg);

const USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const usdc = new Asset("USDC", USDC_ISSUER);
const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");
const server = new rpc.Server("https://soroban-testnet.stellar.org");
const tx = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;

function secretFromEnv(name: string): Keypair {
  const existing = process.env[name];
  if (existing) {
    return Keypair.fromSecret(existing);
  }
  const kp = Keypair.random();
  appendFileSync(".env", `\n${name}=${kp.secret()}\n`);
  console.log(`Created ${name} (public ${kp.publicKey()}), secret saved to .env`);
  return kp;
}

async function ensureAccount(kp: Keypair): Promise<void> {
  try {
    await horizon.loadAccount(kp.publicKey());
  } catch {
    const res = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
    if (!res.ok) throw new Error(`friendbot failed for ${kp.publicKey()}: ${res.status}`);
    console.log(`Funded ${kp.publicKey()} with testnet XLM`);
  }
}

async function classic(kp: Keypair, op: xdr.Operation): Promise<string> {
  const account = await horizon.loadAccount(kp.publicKey());
  const t = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(op)
    .setTimeout(60)
    .build();
  t.sign(kp);
  return (await horizon.submitTransaction(t)).hash;
}

async function usdcBalance(publicKey: string): Promise<number> {
  const account = await horizon.loadAccount(publicKey);
  const line = account.balances.find((b) => "asset_code" in b && b.asset_code === "USDC" && "asset_issuer" in b && b.asset_issuer === USDC_ISSUER);
  return line ? Number(line.balance) : 0;
}

async function ensureTrustline(kp: Keypair): Promise<void> {
  const account = await horizon.loadAccount(kp.publicKey());
  const has = account.balances.some((b) => "asset_code" in b && b.asset_code === "USDC" && "asset_issuer" in b && b.asset_issuer === USDC_ISSUER);
  if (!has) {
    const hash = await classic(kp, Operation.changeTrust({ asset: usdc }));
    console.log(`USDC trustline for ${kp.publicKey().slice(0, 8)}: ${tx(hash)}`);
  }
}

async function soroban(kp: Keypair, op: xdr.Operation): Promise<{ hash: string; value: unknown }> {
  const account = await server.getAccount(kp.publicKey());
  const t = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(op)
    .setTimeout(60)
    .build();
  // Right after a deploy, RPC can briefly fail to simulate a call to the new contract: retry.
  let prepared: Awaited<ReturnType<typeof server.prepareTransaction>> | undefined;
  for (let attempt = 1; !prepared; attempt += 1) {
    try {
      prepared = await server.prepareTransaction(t);
    } catch (error) {
      if (attempt >= 5) throw error;
      await new Promise((res) => setTimeout(res, 3000));
    }
  }
  prepared.sign(kp);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") throw new Error(`submit failed: ${JSON.stringify(sent.errorResult)}`);
  for (let i = 0; i < 40; i += 1) {
    const r = await server.getTransaction(sent.hash);
    if (r.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return { hash: sent.hash, value: r.returnValue ? scValToNative(r.returnValue) : null };
    }
    if (r.status === rpc.Api.GetTransactionStatus.FAILED) throw new Error(`failed on-chain: ${sent.hash}`);
    await new Promise((res) => setTimeout(res, 1000));
  }
  throw new Error(`not confirmed: ${sent.hash}`);
}

async function main(): Promise<void> {
  const funder = Keypair.fromSecret(process.env.AGENT_A_SECRET ?? "");
  const treasury = secretFromEnv("LEASH_TREASURY_SECRET");
  const agent = secretFromEnv(agentEnv);
  for (const kp of [treasury, agent]) {
    await ensureAccount(kp);
    await ensureTrustline(kp);
  }

  let contractId = process.env.VAULT_USDC_CONTRACT_ID;
  if (!contractId) {
    // Top up the treasury from the demo funder only when it cannot cover the $2.00 deposit.
    if ((await usdcBalance(treasury.publicKey())) < 2) {
      const sent = await classic(funder, Operation.payment({ destination: treasury.publicKey(), asset: usdc, amount: "3" }));
      console.log(`3 USDC from the demo funder to the treasury: ${tx(sent)}`);
    }

    const wasm = readFileSync("contracts/allowance-vault/build/allowance_vault.wasm");
    const upload = await soroban(treasury, Operation.uploadContractWasm({ wasm }));
    const wasmHash = upload.value as Buffer;
    console.log(`Vault code uploaded: ${tx(upload.hash)}`);

    const create = await soroban(
      treasury,
      Operation.createCustomContract({ address: new Address(treasury.publicKey()), wasmHash, salt: randomBytes(32) }),
    );
    contractId = String(create.value);
    appendFileSync(".env", `\nVAULT_USDC_CONTRACT_ID=${contractId}\n`);
    console.log(`Vault deployed: ${contractId} ${tx(create.hash)}`);

    const init = await soroban(
      treasury,
      new Contract(contractId).call("init", new Address(treasury.publicKey()).toScVal(), new Address(USDC_TESTNET_SAC).toScVal()),
    );
    console.log(`init(owner = treasury, token = testnet USDC): ${tx(init.hash)}`);
  }

  const cfg: VaultConfig = { rpcUrl: "https://soroban-testnet.stellar.org", networkPassphrase: Networks.TESTNET, contractId };
  const set = await vaultSetAgent(cfg, treasury.secret(), agent.publicKey(), usdToAtomic(perDrawUsd), usdToAtomic(dailyCapUsd));
  console.log(`set_agent(${agentEnv}, per draw $${perDrawUsd}, per day $${dailyCapUsd}): ${tx(set.txHash)}`);
  const status = await vaultStatus(cfg, agent.publicKey());
  if (BigInt(status.balanceAtomic) < BigInt(usdToAtomic(1))) {
    const dep = await vaultDeposit(cfg, treasury.secret(), usdToAtomic(2));
    console.log(`deposit $2.00 into the vault: ${tx(dep.txHash)}`);
  }
  const after = await vaultStatus(cfg, agent.publicKey());
  console.log(JSON.stringify({ contractId, treasury: treasury.publicKey(), agent: agent.publicKey(), ...after }, null, 1));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : JSON.stringify(error));
  process.exit(1);
});
