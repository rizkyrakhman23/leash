# Leash

**The trust layer for AI agents that pay x402 APIs in USDC on Stellar.**

Website: https://rizkyrakhman23.github.io/leash/ (one page, every claim linked to a transaction, data file or code).

[![CI](https://github.com/rizkyrakhman23/leash/actions/workflows/ci.yml/badge.svg)](https://github.com/rizkyrakhman23/leash/actions/workflows/ci.yml)

## For judges: two minutes

1. **Open the live Observatory** (nothing to install): https://rizkyrakhman23.github.io/leash/observatory/ . Press an example button, it reads public Stellar mainnet data in your browser.
2. **See the finding made with it, updated daily**: https://rizkyrakhman23.github.io/leash/live/ . Every x402 settlement of the Built on Stellar facilitator on mainnet (4,416), re-scored for independent repeat buyers, cross-checked hash by hash against another public count. Method, limits and our own corrections: [docs/MAINNET_REPORT.md](docs/MAINNET_REPORT.md).
3. **Run it yourself, no keys needed**: `npm install && npm test && npx tsc --noEmit` (125 tests), then `npm run demo:seed && npm run demo:dashboard` and open http://localhost:4021/leash (simulated data, labelled as such). Checked from a fresh clone on 23 Dec 2026.

On-chain proof: spend limits are enforced by a Soroban contract on testnet, even against the agent's own key. See [On-chain spend limits](#on-chain-spend-limits-even-a-stolen-key-cannot-overspend) for the run and its transactions. The demo video is https://youtu.be/yL9sKKCqm5o .

x402 lets an agent pay for an HTTP API per request. It works, and it leaves three problems open. Leash closes them, and each one has a live, checkable proof.

| Problem | What Leash does | Proof you can open |
|---|---|---|
| An agent key is a blank cheque | **Leash policy engine**: budgets, allow-lists, kill switch, audit log, and a new **solvency rule** (an agent may only spend what it has earned). **Backed on-chain** by a Soroban allowance vault: the agent wallet stays empty and every payment must be drawn from the vault, inside caps the contract enforces | `npm run demo:vault-pay`: two buys refused by the contract, then the same key fails to pay without Leash. `npm run demo:solvency` blocks an agent with `INSOLVENT` |
| Nobody can show that an agent can run as a business | **Orbit Analyst**: a self-funding agent that sells reports and buys its own inputs, with a public profit and loss | `/orbit/`: every revenue and cost row links to a Stellar transaction |
| "Repeat usage" is easy to fake and hard to measure | **Observatory**: paste any seller address, get repeat usage from public chain data, with self-funded and single-operator traffic called out | `/observatory/` |

**Live Observatory (no install, runs in your browser, reads public Horizon, mainnet and testnet): https://rizkyrakhman23.github.io/leash/observatory/**

**First finding with it: [How much of x402 usage on Stellar mainnet comes back?](docs/MAINNET_REPORT.md)** ([live page](https://rizkyrakhman23.github.io/leash/live/), updated every day by GitHub Actions). Every settlement of the Built on Stellar facilitator, 4,416 payments to 45 sellers: 29 sellers have at most one independent buyer, 39% of payments come from the seller itself or accounts it funded, and where a seller has several independent buyers, 12 of 16 keep at least one that returns. Every seller also gets a README badge with its own number.

There is also an **MCP server**, so Claude, Cursor or any MCP agent can pay Stellar APIs under a Leash policy and check a seller before paying it.

## On-chain spend limits: even a stolen key cannot overspend

Most spend guards live in the agent's own process. If the key leaks, or the code is bypassed, the guard is gone. Leash can put the limit in a contract instead:

1. The agent wallet holds **no USDC**.
2. When the policy allows a payment, Leash first **draws what the payment needs** from the allowance vault ([`contracts/allowance-vault`](contracts/allowance-vault/README.md)) into the agent wallet, then pays the x402 seller. If an earlier payment failed after its draw, that USDC is still in the wallet and is spent first, so only the shortfall is drawn and nothing strands.
3. The contract caps each draw and each UTC day per agent. If it refuses, nothing is paid (`VAULT_DENIED`, with the contract's reason).

```ts
createLeash({ agentId, secretKey, policy,
  vault: { asset: USDC_TESTNET_SAC, draw: (amount) => vaultDraw(vaultConfig, secretKey, amount) } });
```

Run on Stellar testnet on 22 Dec 2026 at 19:20 UTC (`npm run demo:vault-pay`), vault `CARTTX2PFE4GIX2DSFDKPZIF5QKEYU5E6VZOLMLX24US4GSYTKZYETB3` holding $2.00 testnet USDC, agent capped at $0.10 per draw and $0.12 per day. The off-chain policy was set loose on purpose, so every refusal below comes from the contract:

| Step | Result | Transactions |
|---|---|---|
| Buy $0.01 | vault draw, then x402 payment | [draw](https://stellar.expert/explorer/testnet/tx/cfac1b0150f96f98c8afa7df5049ffb1381755473565059d12b9af6bb79ee2ae), [payment](https://stellar.expert/explorer/testnet/tx/b673e44815b6def1a34dc4d05ae09a89beb0e752427ab1ffa02d399afa912e0e) |
| Buy $0.05 | vault draw, then x402 payment | [draw](https://stellar.expert/explorer/testnet/tx/016ca9e7bbd88f8deaedccccb47adb5b9c140f0a32bd90ebb36410c1b107eb0e), [payment](https://stellar.expert/explorer/testnet/tx/2b5f2dbe3f9b21264904906c6afe53f47573f3bc558c0a3536c11115a7392cf3) |
| Buy $0.75 | **refused by the contract**: above the per-draw maximum (error #5) | none, nothing moved |
| Buy $0.05 | vault draw, then x402 payment | [draw](https://stellar.expert/explorer/testnet/tx/2ff638ee788fdc596f02e0bb3e64eca53706dcded10aafdae68b9d218b343239), [payment](https://stellar.expert/explorer/testnet/tx/49c7356055689ce0a8feb5a29f28190b4b6a1be9209ff6bf1845be3f6e548042) |
| Buy $0.05 | **refused by the contract**: above the daily cap (error #6) | none |
| **Same key, without Leash**, pay $0.05 directly | **cannot pay**: the wallet holds 0 USDC | none |

After the run the vault held $1.89 and the agent wallet 0 USDC. The MCP server does the same when `LEASH_VAULT_CONTRACT_ID` is set: through `leash_fetch` a $0.001 call was paid with its [vault draw](https://stellar.expert/explorer/testnet/tx/723ad44f1f8f7cf5482ff358fa0a47e996ce1305fe4f70f32b05e74c3c99324c) and [payment](https://stellar.expert/explorer/testnet/tx/dacfac852120916602b473859118278b119f18edeb1a9d81dafd13f1a6664aa6), and a $0.01 call was refused with the contract's daily-cap reason (`npx tsx scripts/mcp-smoke.mts <url>`). To set up your own vault on testnet: `npm run setup:vault`.

**One storage record per agent, not one per day.** This is the vault's second deployment. The first (`CBFPTQWVSATOCVCZHOSG3LBUKX6PPKU4SHUBLX4EGCDU77LSKG4LP5SD`, the same run at 11:18 UTC) kept each agent's daily total in a new storage entry per UTC day. A new Soroban entry pays rent up front for its whole lifetime (30 days here), so the first draw of each day paid it: 5.69 XLM of testnet rent at 11:18 UTC ([that draw](https://stellar.expert/explorer/testnet/tx/4f40ddecef3df55f9f7c5a200792a3e75e4f89b59a6c3eab0313885ef99944c7)). Testnet rent moves a lot: at 19:18 UTC the same day a comparable new entry cost 0.06 XLM ([set_agent](https://stellar.expert/explorer/testnet/tx/1295fff798cd751eec5fc1e7bdd9402872ae09f2147721ebb35916f0091d6cb4)). Either way the daily entry was not needed. The contract now keeps the day's total in the agent's own record, so a draw only rewrites an entry that already exists: each of the three draws above charged 0 rent (`rent_fee_charged` in its transaction metadata), and the test `a_new_day_adds_no_storage_entry` checks that a new UTC day adds no entry. Rent is still paid when the lifetime of an existing entry is topped up, which for the vault's own entries happens when fewer than about 15 days remain. The first vault's $1.867 went back to the treasury ([withdraw](https://stellar.expert/explorer/testnet/tx/76cb6e08b9e9d656206a7103960b90d658618a9eee111605a6cdbd29a880d7ef)) before the new vault was funded ([deposit](https://stellar.expert/explorer/testnet/tx/d0b547788b8bce85966db74d7b2513b9f7b50256799c3dd39298c48f5ce298f8)).

### Paying APIs that other teams run

On 22 Dec 2026 we looked for x402 sellers on Stellar testnet that someone else runs. Coinbase's x402 Bazaar lists 2,192 Stellar resources, all on mainnet. From the testnet facilitators' own settlements since 15 Dec we matched sellers to public repositories and found two hosted services that answer with a testnet payment request: [Encore402](https://github.com/encore402/encore402) (`encore402.sieralabs.com`, $0.01 per call, settled by the Rail402 facilitator) and [Pledge](https://github.com/Prashant-thakur77/pledge) (`pledge.prashantthakur.dev`, $0.001 per check, settled by the x402.org facilitator).

`npm run demo:third-party` pays them under a policy that allows only those two hosts and pins each seller's payee address, with a second agent capped at $0.02 a day. Each settlement is read back from Horizon and checked: payer, payee, exact amount, and which facilitator paid the fee.

First run, 22 Dec 2026 around 12:16 UTC, on the first vault:

| Step | Result | Transactions |
|---|---|---|
| Encore402 `/api/fee-stats`, $0.01 | paid from USDC left by two earlier failed attempts, no new draw. Read back: payer is our agent, payee is Encore402, exactly 0.01 USDC, fee paid by Rail402 | [payment](https://stellar.expert/explorer/testnet/tx/7be675d00606d8907d4a8a58836179638d18d163e61eb47d5f6c2a7ac7ed8d22) |
| Encore402 `/api/ledger-head`, $0.01 | vault draw of only the $0.009 shortfall, then paid. Same checks pass | [draw](https://stellar.expert/explorer/testnet/tx/a941d2745e2b2e979e7aa9408b82ec9271215546b7cd49548865a1b1dd8784bc), [payment](https://stellar.expert/explorer/testnet/tx/9d1ab0bb93371652e1de891c87cd76b8ab6590d940411ab10f1ed3d731c15027) |
| Encore402, a call past the $0.02 daily cap | **refused by the contract** (error #6) | none |
| Pledge `/v1/check/…`, $0.001 | **refused by the x402.org facilitator**, `fee_exceeds_maximum`; no money moved | none |

Second run, 22 Dec 2026 at 19:24 UTC, on the current vault:

| Step | Result | Transactions |
|---|---|---|
| Pledge `/v1/check/…`, $0.001 | vault draw, then **paid**: the fee was back under x402.org's ceiling (see below). Read back: payer is our agent, payee is Pledge, exactly 0.001 USDC, fee paid by x402.org | [draw](https://stellar.expert/explorer/testnet/tx/1238a786064186fb781f0fa438a6e0a91771e3ab46d3e6df1c9cb04b9655ede0), [payment](https://stellar.expert/explorer/testnet/tx/8868e7aa6b84100d4651b07f022e54d15883ccaa6b418dd27cb349bef7968b04) |
| Encore402 `/api/fee-stats`, $0.01 | vault draw, then the payment **settled on chain**, but Encore402 answered `409 already_paid_use_recovery` ("Payment already settled. Use POST /api/recovery/challenge and POST /api/recovery/claim…"). Encore402's recovery protocol lets the payer claim the paid response with a signed challenge; Leash does not implement it yet, so this call was paid and the data did not arrive | [draw](https://stellar.expert/explorer/testnet/tx/99664a5b1fd6663af96724305a23a4101593b81377c400708f1a01be1d0f2f9c), [payment](https://stellar.expert/explorer/testnet/tx/ed985389d8cf284447fb00ab6285d877fd8b56d1e19aaa974feedd6e2af4085a) |
| Encore402, two more calls | **refused by the contract**: past the $0.02 daily cap (error #6) | none |

What the first attempt taught us, and what we changed:

- **Leash stranded money on a failed payment.** The first run drew from the vault before paying, then both payments failed (see below), leaving $0.011 in the agent wallet and using up the day's cap. Leash now spends what the wallet already holds first and draws only the shortfall (`walletBalance` in `VaultFunding`); the two Encore402 rows of the first run are that fix working live. The on-chain limit is unchanged: the wallet is filled only by capped draws.
- **Encore402 requires an `Idempotency-Key` header** on paid calls, its protection against paying twice on a retry. Leash passes request headers through, so the demo sends one.
- **The x402.org testnet facilitator stopped settling standard payments, not only ours.** Its verify step refuses a payment when the simulated resource fee plus 100 stroops is above `maxTransactionFeeStroops`, 50,000 by default in `@x402/stellar`. On 22 Dec 2026 the resource fee of a standard x402 payment rose all day while its size stayed the same: 16,810 stroops at 07:00 UTC, 39,261 at 11:26 and 51,304 at 12:16 (as written in settled transactions), then 102,633 when simulated at 16:42. Our payments are built by the official `@x402/stellar` client and use the same resources as other teams' account-to-account payments settled that day (about 1.08 million instructions, 376 bytes read, 308 written), so the rise is the network's price, not our payload. At 16:42 UTC x402.org's `/verify` answered `simulation-derived fee 102733 stroops exceeds ceiling 50000 stroops` for a payment to Encore402, Rail402's `/verify` accepted the same payment, and x402.org's fee account had recorded no settlement since 11:22 UTC. The demo seller now runs its own facilitator by default (see Quickstart); our own `.env` points `FACILITATOR_URL` at Rail402. The 50,000 default is already discussed upstream for smart-account payers ([x402-foundation/x402#3515](https://github.com/x402-foundation/x402/issues/3515)); this day shows plain account payers can pass it too. By 19:20 UTC the same day the fee was back to 16,683 stroops (every payment in the vault run above), and x402.org settled our Pledge payment again ([8868e7aa](https://stellar.expert/explorer/testnet/tx/8868e7aa6b84100d4651b07f022e54d15883ccaa6b418dd27cb349bef7968b04)). We report it as measured on that day, not as a permanent property of either facilitator.
- **Leash refunded a payment that had moved.** For Encore402's 409 Leash wrote `failed` and gave the $0.01 back to the off-chain budget, although Encore402 had settled it. Leash now asks the chain before it refunds a failed call; see [When a seller says a paid call failed](#when-a-seller-says-a-paid-call-failed).

## When a seller says a paid call failed

A paid call can fail after the agent has signed its payment. The seller may settle the payment and then answer with an error, as Encore402 did above, or keep the signed payment and answer 500. If the ledger refunds every failed call, it undercounts spend, and a budget read from that ledger lets the agent go past its limit.

Leash refunds a failed call only when the chain shows the money did not move. An x402 payment on Stellar is a Soroban authorization the agent signs: move this amount of this token to this seller, usable until a given ledger. The facilitator copies it unchanged into the transaction it submits. So Leash reads Horizon:

- If a successful transaction carries the agent's signed authorization, byte for byte, the call is recorded as **settled**, with that transaction's hash.
- If the authorization has expired and no transaction carried it, the call is recorded as **failed** and refunded to the budget.

Until one of the two is true, the payment counts as spent. The check runs in the background, so the caller gets the seller's answer at once; `await leash.flush()` waits for the outcomes. The real Encore402 settlement of 22 Dec is a test fixture: the transaction Rail402 submitted carries our agent's signed authorization byte for byte (`test/chain-check.test.ts`).

Run on Stellar testnet on 23 Dec 2026 at 04:06 UTC (`npm run demo:chain-check`), against a local seller that fails in both ways, 0.001 USDC per call:

| Step | Seller | Leash ledger | Transaction |
|---|---|---|---|
| Leash before this change (`chainCheck: false`) | settles, answers 409 | **failed**, refunded at once, although the money moved | [4651573d](https://stellar.expert/explorer/testnet/tx/4651573d0be66faaa816bc02f4b4f567607c29f93ea7fe71571aa253422f609a) |
| Leash now | settles, answers 409 | **settled**, with the hash the seller did not report | [3cff3f4d](https://stellar.expert/explorer/testnet/tx/3cff3f4dfb043625234555465bebe17e9dd11266ba10c8557d112590b700079b) |
| Leash now | keeps the signed payment, answers 500 | **failed** 37 s after the call, once the authorization had expired unused (ledger 6395039) | none |

Read back from Horizon apart from Leash, both settlements are 0.001 USDC from the agent to the seller, and the agent's balance fell by exactly 0.002 USDC.

Proving that a payment did not happen takes until its authorization expires. That is the seller's `maxTimeoutSeconds`: 300 s by default in x402 servers, 30 s on the second route above. If Horizon cannot be read for 10 minutes, the payment stays counted as spent. `chainCheck: false` restores the old immediate refund.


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
npm test                # 125 tests: policy engine, solvency rule, vault funding, chain check, analytics, parser, heuristics, facilitator
npx tsc --noEmit        # type check
npm run demo:seed && npm run demo:dashboard   # seller dashboard with labelled simulated history
```

**Full testnet run** (needs a Circle testnet USDC faucet drop for one account):

The hosted page is a static build of the same engine (`npm run build:site` writes `docs/observatory/`, served by GitHub Pages). It needs no server: the report is computed in your browser from the public Horizon API. Examples on the page are real mainnet USDC sellers whose addresses come from the public feed of another entry, `stellar-x402-tracker`. As a cross-check, for the first example seller the Observatory counted 326 x402 payments where that tracker lists 325; we did not investigate the difference of one, and the Observatory scans only the latest 1,000 operations of a busy seller (the page says when a scan is truncated). Payments in tokens other than Circle USDC are not counted by design.

## Quickstart (testnet)

```bash
npm install
npm run demo:setup      # keys, Friendbot, USDC trustlines, a facilitator fee payer, writes .env
# fund agent A at https://faucet.circle.com (Stellar testnet), then:
npm run demo:fund
npm run demo:analyst    # creates the Orbit Analyst account with a small float
npm run demo:seller     # upstream paid API on :4021, with its own facilitator on :4030
npm run demo:hub        # analyst + /orbit/ + /observatory/ + /leash/ on :4023
npm run demo:customers  # customers buy reports; run it again on other days
npm run demo:chain-check  # a seller that fails after payment; Leash settles it from the chain
```

**Facilitator.** With `FACILITATOR_URL` unset, `demo:seller` runs the official `@x402/stellar` facilitator itself. It pays settlement fees in testnet XLM from `FACILITATOR_SECRET`, with a ceiling of 1,000,000 stroops (`FACILITATOR_MAX_FEE_STROOPS`), and settles one payment at a time. This is because x402.org's 50,000-stroop ceiling refused every standard testnet payment on 22 Dec 2026 (see [Paying APIs that other teams run](#paying-apis-that-other-teams-run)). Set `FACILITATOR_URL` to use x402.org or another facilitator instead. An `.env` made before this change gets the key with `npm run setup:facilitator`. Checked live on 22 Dec 2026 (UTC): [payment d08f9a6e](https://stellar.expert/explorer/testnet/tx/d08f9a6ee4793ccb992dd5248bc5819aac2a157dae162edba04deda022ec0b03) settled through it with a fee of 93,339 stroops, above the ceiling x402.org enforces.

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

Verified on Stellar testnet in this repository's history: real x402 payments through the public facilitator; ledger revenue equal to the seller's on-chain USDC balance change; the Observatory's payment count and revenue equal to the ledger for the same address; the analyst's wallet balance equal to float plus revenue minus cost; three paid and two `INSOLVENT` calls in the solvency proof; a paid and a blocked call through the MCP server; a payment a seller settled and then answered 409 to, recorded as settled from the chain, and a payment a seller held, refunded only after its authorization expired. Unit tests cover the policy engine, solvency rule, chain check, analytics, on-chain parser, integrity heuristics and P&L (`npm test`).

Not claimed:

- Testnet only. Unaudited hackathon software; do not put mainnet funds behind it without your own review.
- The demo customers share one funder, so the Observatory correctly calls them one operator. Independent repeat usage needs independent users; we did not fabricate any.
- Observatory signals are heuristics from public data. A shared funder on testnet is a weak signal because faucets fund unrelated accounts.
- The ledger is an append-only JSONL file for one writer process; it is not a database.
- The Soroban allowance vault (`contracts/allowance-vault/`) passes its 14 tests and is wired into Leash on testnet (USDC vault `CARTTX2PFE4GIX2DSFDKPZIF5QKEYU5E6VZOLMLX24US4GSYTKZYETB3`, run above). It is not audited. Its guarantee holds only while the vault is the agent wallet's only source of the payment asset. A draw that is not followed by a payment (a seller or facilitator error) leaves that amount in the agent wallet until the next payment spends it. Two earlier deployments run the first version of the contract: the USDC vault `CBFPTQWVSATOCVCZHOSG3LBUKX6PPKU4SHUBLX4EGCDU77LSKG4LP5SD` (emptied on 22 Dec 2026) and an XLM vault, `CCZHB7GT7FCVS7EX2IHLW5WVCJMZND6A3C4KOENGIPYQZOAV5K5CLDB2`, that shows the contract alone.
- Leash does not implement Encore402's recovery protocol, which lets a payer claim a paid response with a signed challenge. When a seller settles and then refuses, Leash now records the payment as settled from the chain (see [When a seller says a paid call failed](#when-a-seller-says-a-paid-call-failed)), but the agent still does not get the data. The 22 Dec Encore402 call above was recorded by the earlier version, as failed.
- Policy amounts are enforced in USD for USDC only. Other assets are denied with `ASSET_NOT_PRICED`.

## Roadmap

- Audit the allowance vault; let the vault pay the seller directly (contract account) so no amount ever rests in the agent wallet.
- Support sellers' recovery protocols (Encore402's signed challenge), so a payment a seller has taken also returns its data.
- Pay-on-valid-response: hold a payment until the response passes a schema or hash check, refund otherwise.
- A hosted Observatory with a weekly ecosystem report; pubnet funder allow-lists for exchanges.
- MPP session mode, multi-process ledger locking, approval webhooks.

## License

MIT. See `LICENSE`.
