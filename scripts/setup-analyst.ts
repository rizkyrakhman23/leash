import "dotenv/config";
import { appendFile } from "node:fs/promises";

import {
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  rpc,
  type xdr,
} from "@stellar/stellar-sdk";

/**
 * Creates the Orbit Analyst testnet account: friendbot XLM, USDC trustline,
 * and a small USDC float sent from agent A. The secret goes into .env only.
 * Safe to re-run: it does nothing when ANALYST_SECRET already exists.
 */

const USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const FLOAT_USDC = process.env.ANALYST_FLOAT_USDC ?? "0.5";
const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");
const rpcServer = new rpc.Server("https://soroban-testnet.stellar.org");
const usdc = new Asset("USDC", USDC_ISSUER);

async function submit(source: Keypair, op: xdr.Operation): Promise<string> {
  const account = await horizon.loadAccount(source.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(op)
    .setTimeout(60)
    .build();
  tx.sign(source);
  const res = await horizon.submitTransaction(tx);
  return res.hash;
}

async function main(): Promise<void> {
  if (process.env.ANALYST_SECRET) {
    console.log("ANALYST_SECRET already exists in .env, nothing to do.");
    return;
  }
  const agentASecret = process.env.AGENT_A_SECRET;
  if (!agentASecret) {
    throw new Error("AGENT_A_SECRET is missing. Run `npm run demo:setup` first.");
  }
  const analyst = Keypair.random();
  console.log("Funding the analyst account with Friendbot...");
  await rpcServer.fundAddress(analyst.publicKey());
  await new Promise((r) => setTimeout(r, 2000));
  console.log("Adding the USDC trustline...");
  await submit(analyst, Operation.changeTrust({ asset: usdc }));

  console.log(`Sending a ${FLOAT_USDC} USDC starting float from agent A...`);
  const hash = await submit(
    Keypair.fromSecret(agentASecret),
    Operation.payment({ destination: analyst.publicKey(), asset: usdc, amount: FLOAT_USDC }),
  );
  await appendFile(".env", `ANALYST_SECRET=${analyst.secret()}\n`, { encoding: "utf8" });
  console.log("Saved ANALYST_SECRET to .env (not printed).");
  console.log(`Analyst address: ${analyst.publicKey()}`);
  console.log(`Float tx: https://stellar.expert/explorer/testnet/tx/${hash}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
