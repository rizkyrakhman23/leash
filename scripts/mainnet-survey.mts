// Survey: run the Observatory against every mainnet x402 USDC seller and save the raw reports.
// Seller list: a JSON array of G... addresses. We enumerated sellers from the open feed of
// github.com/charles98-deg/stellar-x402-tracker; every number we report is recomputed from Horizon.
//
// Two tiers, so the report can show how much the answer depends on how strictly "x402" is defined:
//   shape     - any USDC transfer with the x402 shape (one contract call, one USDC transfer, fee paid by a third party)
//   verified  - same, and the fee account must be a publicly documented facilitator account
//               (facilitators.json of the same feed; on mainnet: Built on Stellar / OpenZeppelin Channels)
//
// Usage: npx tsx scripts/mainnet-survey.mts <shape|verified> sellers.json out.json [facilitator-fee-account ...]
import { readFileSync, writeFileSync } from "node:fs";

import { fetchPaymentsTo, horizonFor } from "../src/observatory/chain.js";
import { buildReport } from "../src/observatory/report.js";

const [, , mode, sellersFile, outFile, ...feeAccounts] = process.argv;
if ((mode !== "shape" && mode !== "verified") || !sellersFile || !outFile) {
  throw new Error("usage: mainnet-survey.mts <shape|verified> sellers.json out.json [fee-account ...]");
}
if (mode === "verified" && feeAccounts.length === 0) throw new Error("verified mode needs at least one facilitator fee account");
const sellers: string[] = JSON.parse(readFileSync(sellersFile, "utf8"));
const allow = new Set(feeAccounts);

const deps =
  mode === "verified"
    ? {
        fetchPayments: async (address: string, cfg: Parameters<typeof fetchPaymentsTo>[1]) => {
          const res = await fetchPaymentsTo(address, cfg);
          return {
            ...res,
            payments: res.payments.map((p) => ({ ...p, x402Like: p.x402Like && p.feeAccount !== undefined && allow.has(p.feeAccount) })),
          };
        },
      }
    : {};

const results: unknown[] = [];
for (const [i, address] of sellers.entries()) {
  const t0 = Date.now();
  let lastError = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await buildReport(address, "pubnet", deps);
      results.push(r);
      console.log(`${i + 1}/${sellers.length} ${address.slice(0, 8)} ok ${r.scan.x402Payments} payments ${Date.now() - t0}ms`);
      lastError = "";
      break;
    } catch (e) {
      lastError = (e as Error).message;
      await new Promise((res) => setTimeout(res, 4000 * attempt));
    }
  }
  if (lastError) {
    console.log(`${i + 1}/${sellers.length} ${address.slice(0, 8)} FAILED ${lastError}`);
    results.push({ address, error: lastError });
  }
  writeFileSync(outFile, JSON.stringify({ mode, generatedAt: Date.now(), horizon: horizonFor("pubnet").baseUrl, results }, null, 1));
  await new Promise((res) => setTimeout(res, 800));
}
console.log("done");
