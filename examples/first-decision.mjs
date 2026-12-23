// Leash's first decision for an agent, offline: no network, no funded key, no .env.
// A local stand-in API asks for 0.50 USDC over x402; the policy allows $0.10 a payment, so Leash
// refuses before anything is signed and writes the refusal to its ledger.
//
//   npm install github:rizkyrakhman23/leash @stellar/stellar-sdk
//   node first-decision.mjs
import { createServer } from "node:http";

import { Keypair } from "@stellar/stellar-sdk";
import { createLeash, LeashDeniedError, USDC_TESTNET_SAC } from "leash-x402-stellar";

// The stand-in API answers every request with HTTP 402 and an x402 v2 payment request.
const paymentRequired = {
  x402Version: 2,
  error: "Payment required",
  resource: { url: "http://127.0.0.1/report", description: "A report", mimeType: "application/json" },
  accepts: [
    {
      scheme: "exact",
      network: "stellar:testnet",
      amount: "5000000", // 0.50 USDC, 7 decimals
      asset: USDC_TESTNET_SAC,
      payTo: Keypair.random().publicKey(),
      maxTimeoutSeconds: 300,
      extra: {},
    },
  ],
};
const api = createServer((_req, res) => {
  res.writeHead(402, { "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(paymentRequired)).toString("base64") });
  res.end("{}");
});
await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${api.address().port}/report`;

// The part an agent builder writes.
const leash = createLeash({
  agentId: "my-agent",
  secretKey: Keypair.random().secret(), // a fresh, unfunded key: nothing can be paid with it
  network: "stellar:testnet",
  policy: { version: 1, perPaymentMaxUsd: 0.1 },
});
try {
  await leash.fetch(url);
  console.log("UNEXPECTED: the call went through");
  process.exitCode = 1;
} catch (error) {
  if (!(error instanceof LeashDeniedError)) throw error;
  console.log(`Refused before signing: ${error.code} (${error.message})`);
}
const { denied, payments, spentLifetimeUsd } = await leash.summary();
console.log(`Ledger: ${denied} refused, ${payments} paid, $${spentLifetimeUsd.toFixed(2)} spent`);
api.close();
