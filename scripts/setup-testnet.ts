import { access, writeFile } from "node:fs/promises";

import {
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  rpc,
} from "@stellar/stellar-sdk";

/**
 * Generates testnet keypairs for the recipient and three agents, funds them
 * with Friendbot, adds USDC trustlines, and writes .env (or .env.generated
 * if .env already exists). Secrets are written to the file only, never
 * printed.
 */

const USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");
const rpcServer = new rpc.Server("https://soroban-testnet.stellar.org");

async function addTrustline(kp: Keypair): Promise<void> {
  const account = await horizon.loadAccount(kp.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.changeTrust({ asset: new Asset("USDC", USDC_ISSUER) }),
    )
    .setTimeout(60)
    .build();
  tx.sign(kp);
  await horizon.submitTransaction(tx);
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const recipient = Keypair.random();
  const agentA = Keypair.random();
  const agentB = Keypair.random();
  const agentC = Keypair.random();
  // Pays settlement fees in XLM for the local facilitator; needs no USDC trustline.
  const facilitator = Keypair.random();
  const all = [recipient, agentA, agentB, agentC];

  console.log("Funding accounts with Friendbot (testnet XLM)...");
  await Promise.all(
    [...all, facilitator].map((kp) => rpcServer.fundAddress(kp.publicKey())),
  );
  await new Promise((r) => setTimeout(r, 2000));

  console.log("Adding USDC trustlines...");
  await Promise.all(all.map((kp) => addTrustline(kp)));

  const envBody = [
    "STELLAR_NETWORK=stellar:testnet",
    `STELLAR_RECIPIENT=${recipient.publicKey()}`,
    `AGENT_A_SECRET=${agentA.secret()}`,
    `AGENT_B_SECRET=${agentB.secret()}`,
    `AGENT_C_SECRET=${agentC.secret()}`,
    "# FACILITATOR_URL unset: demo:seller runs its own facilitator, paying fees from FACILITATOR_SECRET.",
    "# On 22 Dec 2026 x402.org refused every standard testnet payment (fee above its 50,000-stroop ceiling).",
    "# FACILITATOR_URL=https://x402.org/facilitator",
    `FACILITATOR_SECRET=${facilitator.secret()}`,
    "OZ_API_KEY=",
    "LEDGER_PATH=data/ledger.jsonl",
    "PORT=4021",
    "",
  ].join("\n");

  const target = (await exists(".env")) ? ".env.generated" : ".env";
  await writeFile(target, envBody, { encoding: "utf8", mode: 0o600 });

  console.log(`Wrote ${target} (secrets are in the file, not printed here).`);
  if (target === ".env.generated") {
    console.log("An .env already existed, so nothing was overwritten.");
    console.log("Merge .env.generated into .env yourself when ready.");
  }
  console.log("");
  console.log("Public keys:");
  console.log(`  recipient: ${recipient.publicKey()}`);
  console.log(`  agent A:   ${agentA.publicKey()}`);
  console.log(`  agent B:   ${agentB.publicKey()}`);
  console.log(`  agent C:   ${agentC.publicKey()}`);
  console.log(`  facilitator fee payer: ${facilitator.publicKey()}`);
  console.log("");
  console.log("Next manual steps:");
  console.log(
    "1. Open https://faucet.circle.com , choose Stellar testnet, paste the address of agent A only.",
  );
  console.log(
    "2. Run `npx tsx scripts/fund-agents.ts` to split the USDC to agents B and C.",
  );
  console.log("3. Run `npm run demo:seller`, then `npm run demo:agents`.");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
