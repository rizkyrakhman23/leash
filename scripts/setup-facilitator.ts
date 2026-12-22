import { appendFile, readFile } from "node:fs/promises";

import { Keypair, rpc } from "@stellar/stellar-sdk";

/**
 * For an .env made before the local facilitator existed: creates FACILITATOR_SECRET, funds it
 * with Friendbot (testnet XLM for settlement fees) and appends it to .env. Does nothing if
 * FACILITATOR_SECRET is already there. The secret is written to .env only, never printed.
 */

async function main(): Promise<void> {
  const env = await readFile(".env", "utf8").catch(() => "");
  if (/^\s*FACILITATOR_SECRET\s*=\s*\S/m.test(env)) {
    console.log("FACILITATOR_SECRET is already in .env; nothing to do.");
    return;
  }
  const kp = Keypair.random();
  await new rpc.Server("https://soroban-testnet.stellar.org").fundAddress(kp.publicKey());
  const sep = env === "" || env.endsWith("\n") ? "" : "\n";
  await appendFile(".env", `${sep}FACILITATOR_SECRET=${kp.secret()}\n`, { encoding: "utf8", mode: 0o600 });
  console.log(`Funded the facilitator fee payer ${kp.publicKey()} and added FACILITATOR_SECRET to .env.`);
  console.log("demo:seller runs the local facilitator when FACILITATOR_URL is not set.");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
