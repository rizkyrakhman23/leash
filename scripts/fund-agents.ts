import "dotenv/config";
import {
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";

/**
 * Sends 2 testnet USDC from agent A to agents B and C, after agent A was
 * funded from the Circle faucet. Skips with a message if A holds < 5 USDC.
 */

const USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");
const usdc = new Asset("USDC", USDC_ISSUER);

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`${name} is not set. Run \`npm run demo:setup\` first.`);
    process.exit(1);
  }
  return value;
}

async function main(): Promise<void> {
  const agentA = Keypair.fromSecret(requiredEnv("AGENT_A_SECRET"));
  const agentB = Keypair.fromSecret(requiredEnv("AGENT_B_SECRET"));
  const agentC = Keypair.fromSecret(requiredEnv("AGENT_C_SECRET"));

  const account = await horizon.loadAccount(agentA.publicKey());
  const balanceLine = account.balances.find(
    (line) =>
      line.asset_type !== "native" &&
      "asset_code" in line &&
      line.asset_code === "USDC" &&
      "asset_issuer" in line &&
      line.asset_issuer === USDC_ISSUER,
  );
  const balance = balanceLine ? Number(balanceLine.balance) : 0;
  console.log(`Agent A USDC balance: ${balance}`);

  if (balance < 5) {
    console.log(
      "Skipping: agent A has less than 5 USDC. Fund it at https://faucet.circle.com (Stellar testnet) first.",
    );
    return;
  }

  for (const target of [agentB, agentC]) {
    const source = await horizon.loadAccount(agentA.publicKey());
    const tx = new TransactionBuilder(source, {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({
          destination: target.publicKey(),
          asset: usdc,
          amount: "2",
        }),
      )
      .setTimeout(60)
      .build();
    tx.sign(agentA);
    const result = await horizon.submitTransaction(tx);
    console.log(
      `Sent 2 USDC to ${target.publicKey()} tx ${result.hash} https://stellar.expert/explorer/testnet/tx/${result.hash}`,
    );
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
