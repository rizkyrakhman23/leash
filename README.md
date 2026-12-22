# Leash

**The trust layer for AI agents that pay x402 APIs in USDC on Stellar.**

[![CI](https://github.com/rizkyrakhman23/leash/actions/workflows/ci.yml/badge.svg)](https://github.com/rizkyrakhman23/leash/actions/workflows/ci.yml)

## For judges: two minutes

1. **Open the live Observatory** (nothing to install): https://rizkyrakhman23.github.io/leash/observatory/ . Press an example button, it reads public Stellar mainnet data in your browser.
2. **See the finding made with it, updated daily**: https://rizkyrakhman23.github.io/leash/live/ . Every x402 settlement of the Built on Stellar facilitator on mainnet (4,416), re-scored for independent repeat buyers, cross-checked hash by hash against another public count. Method, limits and our own corrections: [docs/MAINNET_REPORT.md](docs/MAINNET_REPORT.md).
3. **Run it yourself, no keys needed**: `npm install && npm test && npx tsc --noEmit` (81 tests), then `npm run demo:seed && npm run demo:dashboard` and open http://localhost:4021/leash (simulated data, labelled as such). Checked from a fresh clone on 22 Dec 2026.

On-chain proof: the Soroban allowance vault is deployed on testnet (contract `CCZHB7GT7FCVS7EX2IHLW5WVCJMZND6A3C4KOENGIPYQZOAV5K5CLDB2`, see [contracts/allowance-vault](contracts/allowance-vault/README.md)); the demo video is https://youtu.be/6ol0CFbWvDg .

x402 lets an agent pay for an HTTP API per request. It works, and it leaves three problems open. Leash closes them, and each one has a live, checkable proof.

| Problem | What Leash does | Proof you can open |
|---|---|---|
| An agent key is a blank cheque | **Leash policy engine**: budgets, allow-lists, kill switch, audit log, and a new **solvency rule** (an agent may only spend what it has earned) | `npm run demo:solvency` blocks an agent with `INSOLVENT` after its float is gone, on testnet |
| Nobody can show that an agent can run as a business | **Orbit Analyst**: a self-funding agent that sells reports and buys its own inputs, with a public profit and loss | `/orbit/`: every revenue and cost row links to a Stellar transaction |
| "Repeat usage" is easy to fake and hard to measure | **Observatory**: paste any seller address, get repeat usage from public chain data, with self-funded and single-operator traffic called out | `/observatory/` |

**Live Observatory (no install, runs in your browser, reads public Horizon, mainnet and testnet): https://rizkyrakhman23.github.io/leash/observatory/**

**First finding with it: [How much of x402 usage on Stellar mainnet comes back?](docs/MAINNET_REPORT.md)** ([live page](https://rizkyrakhman23.github.io/leash/live/), updated every day by GitHub Actions). Every settlement of the Built on Stellar facilitator, 4,416 payments to 45 sellers: 29 sellers have at most one independent buyer, 39% of payments come from the seller itself or accounts it funded, and where a seller has several independent buyers, 12 of 16 keep at least one that returns. Every seller also gets a README badge with its own number.

There is also an **MCP server**, so Claude, Cursor or any MCP agent can pay Stellar APIs under a Leash policy and check a seller before paying it.

## Why this matters to Stellar

The x402 SDK already caps one payment, but it is stateless and cannot hold a daily budget or a kill switch. Stellar Development Foundation says it cares about repeat usage, not volume alone, and volume is exactly what a seller can fake by paying itself. Leash gives agent builders the safety layer they need before they hold money, and gives the ecosystem an honest way to measure whether agents come back. Both are open source (MIT) and run on public data.

## The solvency rule

```ts
policy: { version: 1, solvency: { seedFloatUsd: 0.05, maxSpendRatio: 0.5 } }
```

Lifetime spend may never exceed `seedFloatUsd + maxSpendRatio x revenue`. A selling agent therefore cannot go bankrupt: if customers stop paying, it stops buying. Orbit Analyst runs on this rule.

## Orbit Analyst

Customers pay the analyst $0.05 per report over x402. To build the report it pays an upstream data seller about $0.012 over x402. It also refreshes a price on a timer, like any business with overheads. On the `/orbit/` page you see revenue, cost, profit, margin, wallet balance read from Horizon, the solvency gauge, a payment-flow graph and the latest transactions with explorer links. If the analyst cannot afford its inputs it answers HTTP 503 `out_of_working_capital` before quoting a price, so a customer is never charged for a report it cannot build.

## Observatory

`GET /observatory/api/report?address=G...&network=testnet|pubnet`

It reads the seller's operations from Horizon and recognises an x402 settlement by its shape: one contract call, one USDC transfer, fees paid by a third party. It then looks up who first funded the biggest payers and reports three repeat rates side by side:

- **Raw**: every paying address counts.
- **Without high-risk payers**: removes payers funded by the seller or equal to it.
- **Independent entities**: payers that share a funder (and a funder that also pays) merge into one entity.

Signals are `SELF_PAYMENT`, `FUNDED_BY_SELLER`, `SAME_FUNDER_CLUSTER`, `CONCENTRATED_REVENUE` and `SINGLE_BURST`. They are heuristics, written as signals and never as accusations. Pointed at this project's own demo seller (22 Dec 2026) it reports what is true: 13 payments over three UTC days, all three paying agents came back on another day, and all three share one funder, so one independent operator.

## How to run

**Fastest check, no keys (about 1 minute):**

```bash
npm install
npm test                # 80 tests: policy engine, solvency rule, analytics, parser, heuristics
npx tsc --noEmit        # type check
npm run demo:seed && npm run demo:dashboard   # seller dashboard with labelled simulated history
```

**Full testnet run** (needs a Circle testnet USDC faucet drop for one account):

The hosted page is a static build of the same engine (`npm run build:site` writes `docs/observatory/`, served by GitHub Pages). It needs no server: the report is computed in your browser from the public Horizon API. Examples on the page are real mainnet USDC sellers whose addresses come from the public feed of another entry, `stellar-x402-tracker`. As a cross-check, for the first example seller the Observatory counted 326 x402 payments where that tracker lists 325; we did not investigate the difference of one, and the Observatory scans only the latest 1,000 operations of a busy seller (the page says when a scan is truncated). Payments in tokens other than Circle USDC are not counted by design.

## Quickstart (testnet)

```bash
npm install
npm run demo:setup      # keys, Friendbot, USDC trustlines, writes .env
# fund agent A at https://faucet.circle.com (Stellar testnet), then:
npm run demo:fund
npm run demo:analyst    # creates the Orbit Analyst account with a small float
npm run demo:seller     # upstream paid API on :4021
npm run demo:hub        # analyst + /orbit/ + /observatory/ + /leash/ on :4023
npm run demo:customers  # customers buy reports; run it again on other days
```

Offline, no keys: `npm run demo:seed` then `npm run demo:dashboard` shows the seller dashboard with labelled simulated history.

## MCP server

```json
{ "mcpServers": { "leash": {
  "command": "npx", "args": ["tsx", "src/mcp/server.ts"],
  "env": { "LEASH_AGENT_SECRET": "S...", "STELLAR_NETWORK": "stellar:testnet" } } } }
```

Tools: `leash_fetch` (pay if the policy allows, otherwise return the exact rule that blocked it), `leash_status`, `observatory_report`. The secret stays in the server process and is never shown to the model. The default policy is deliberately tight: $0.05 per payment and $0.50 per day.

## Library usage

```ts
import { createLeash, LeashDeniedError, JsonlStore } from "leash-x402-stellar";

const leash = createLeash({
  agentId: "research-bot",
  secretKey: process.env.AGENT_A_SECRET!,
  policy: { version: 1, perPaymentMaxUsd: 0.05, limits: [{ window: "day", maxUsd: 0.5, scope: "agent" }], allowHosts: ["api.example.com"] },
  store: new JsonlStore("data/ledger.jsonl"),
});
try {
  const res = await leash.fetch("https://api.example.com/report");
} catch (e) {
  if (e instanceof LeashDeniedError) console.log("Blocked:", e.code, e.message);
}
```

Seller side: `app.use(leashSeller({ payTo, routes, store }))`. Spend accounting: spent = sum of `allowed` events minus the `allowed` events that a `failed` event points back at; `settled` events carry the transaction hash; `denied` never counts as spend.

## What is verified, and what is not

Verified on Stellar testnet in this repository's history: real x402 payments through the public facilitator; ledger revenue equal to the seller's on-chain USDC balance change; the Observatory's payment count and revenue equal to the ledger for the same address; the analyst's wallet balance equal to float plus revenue minus cost; three paid and two `INSOLVENT` calls in the solvency proof; a paid and a blocked call through the MCP server. Unit tests cover the policy engine, solvency rule, analytics, on-chain parser, integrity heuristics and P&L (`npm test`).

Not claimed:

- Testnet only. Unaudited hackathon software; do not put mainnet funds behind it without your own review.
- The demo customers share one funder, so the Observatory correctly calls them one operator. Independent repeat usage needs independent users; we did not fabricate any.
- Observatory signals are heuristics from public data. A shared funder on testnet is a weak signal because faucets fund unrelated accounts.
- The ledger is an append-only JSONL file for one writer process; it is not a database.
- The Soroban allowance vault (`contracts/allowance-vault/`) is compiled, passes its 12 tests and is deployed on testnet at `CCZHB7GT7FCVS7EX2IHLW5WVCJMZND6A3C4KOENGIPYQZOAV5K5CLDB2` (testnet XLM as the vault token), with in-cap draws accepted and over-cap draws rejected on chain (details and tx links in its README). It is not audited and not yet wired into the TypeScript policy engine.
- Policy amounts are enforced in USD for USDC only. Other assets are denied with `ASSET_NOT_PRICED`.

## Roadmap

- Wire the deployed allowance vault into the policy engine as an on-chain funding source.
- Pay-on-valid-response: hold a payment until the response passes a schema or hash check, refund otherwise.
- A hosted Observatory with a weekly ecosystem report; pubnet funder allow-lists for exchanges.
- MPP session mode, multi-process ledger locking, approval webhooks.

## License

MIT. See `LICENSE`.
