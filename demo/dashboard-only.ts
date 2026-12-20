import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import express from "express";

import { JsonlStore } from "../src/index.js";
import { dashboardRouter } from "../src/server/dashboard-router.js";

/**
 * Serves only the dashboard from the simulated ledger. No x402, no keys.
 * Run `npm run demo:seed` first, then `npm run demo:dashboard`.
 */

const here = dirname(fileURLToPath(import.meta.url));
const dashboardDir = join(here, "..", "dashboard");
const port = Number(process.env.PORT ?? 4021);
const network = process.env.STELLAR_NETWORK ?? "stellar:testnet";

const app = express();
app.use(
  "/leash",
  dashboardRouter({
    stores: [new JsonlStore("data/ledger.simulated.jsonl")],
    network,
    dashboardDir,
  }),
);
app.get("/", (_req, res) => {
  res.redirect("/leash");
});

app.listen(port, () => {
  console.log(`Dashboard (simulated data only): http://localhost:${port}/leash`);
});
