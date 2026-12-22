import "dotenv/config";

import {
  LOCAL_FACILITATOR_PORT,
  startLocalFacilitator,
} from "../src/server/local-facilitator.js";

/**
 * Runs the local testnet facilitator on its own (npm run demo:facilitator).
 * demo:seller starts the same thing in-process when FACILITATOR_URL is not set, so this is only
 * needed to share one facilitator between processes you start yourself.
 */

const secretKey = process.env.FACILITATOR_SECRET;
if (!secretKey) {
  console.error("FACILITATOR_SECRET is not set. Run `npm run demo:setup` or `npm run setup:facilitator` first.");
  process.exit(1);
}

const local = await startLocalFacilitator({
  secretKey,
  network: process.env.STELLAR_NETWORK ?? "stellar:testnet",
  port: Number(process.env.FACILITATOR_PORT ?? LOCAL_FACILITATOR_PORT),
  maxTransactionFeeStroops: Number(process.env.FACILITATOR_MAX_FEE_STROOPS) || undefined,
});
console.log(
  `Local facilitator on ${local.url} (fee payer ${local.address}, ceiling ${local.maxTransactionFeeStroops} stroops)`,
);
