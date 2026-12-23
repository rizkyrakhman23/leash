# Leash

**Spend limits for an AI agent that pays x402 APIs on Stellar. A Soroban contract caps what the agent's key can take out, per payment and per day, so a stolen key loses at most one day's cap.**

[![CI](https://github.com/rizkyrakhman23/leash/actions/workflows/ci.yml/badge.svg)](https://github.com/rizkyrakhman23/leash/actions/workflows/ci.yml)

Website: https://rizkyrakhman23.github.io/leash/ (every claim links to a transaction, a data file or code). Video, 2:34: https://youtu.be/yL9sKKCqm5o . For coding agents: [AGENTS.md](AGENTS.md).

## Who it is for

You are building an AI agent that pays for APIs per request with [x402](https://www.x402.org) on Stellar. To pay, the agent needs a key and money, and that key is a blank cheque. The x402 client checks each payment on its own (by default it refuses one above $1). Anything stricter lives in the agent's own process, which a leaked key or a bug walks straight past.

Leash gives that agent four things:

1. **A cap the key cannot break.** The agent wallet holds nothing. Before each payment Leash draws the exact amount from a Soroban allowance vault, and the contract enforces a per-draw maximum and a daily cap. It limits how much, not who gets paid: a thief with the key can still take up to the day's cap. [How it works](#on-chain-spend-limits-a-stolen-key-takes-at-most-the-daily-cap).
2. **A policy checked before any money moves**: per-payment and rolling caps, host and payee lists, a kill switch, a rate limit, a lifetime budget, an approval threshold, and a solvency rule (an agent may spend only what it has earned, plus a small float). Every decision goes to an audit ledger. [Policy](#the-policy-and-the-solvency-rule).
3. **Paid calls that go wrong.** If the paid answer is lost on the way back, Leash sends the same signed payment again and a Leash seller answers from its store; the chain settles a signed payment only once, so the agent gets what it paid for and never pays twice. A paid call that "failed" is refunded to the budget only after the chain shows the money did not move. [Details](#when-a-seller-says-a-paid-call-failed).
4. **A look at the seller before paying.** The Observatory reads a seller's payments from the chain and says how many come from independent buyers who come back. [Observatory](#observatory).

The same pieces are exposed as an [MCP server](#mcp-server), so Claude, Cursor or any MCP agent can pay under a policy and check a seller first.

## How to run

One command, about two minutes, on Stellar testnet. No keys, no `.env`, no faucet. Node 20 or newer.

```bash
npm install
npm run demo:vault
```

Every account is new: Friendbot, the testnet faucet, funds the first, which creates the rest. Testnet USDC needs a faucet you click by hand, so the run issues its own test dollar, DEMOUSD, and tells Leash to price it at $1 (`testnetUsdAssets`, honoured on testnet only). Then it deploys the allowance vault, lets the agent draw $0.10 at a time and $0.12 a day, deposits $2.00, starts a local x402 seller (the official `@x402/express` middleware, settled on testnet by a local facilitator) and buys through Leash. Leash's own policy is set loose, so every refusal comes from the contract. Each transaction is printed as a link.

A run from a fresh clone of commit `f2c891a` on 23 Dec 2026, 07:22 to 07:24 UTC, vault [`CA2HULNDNNDHMJ3EIEUIXXOE2NBKQ7UC4DZSPKJZDL375JUUU64ULCF6`](https://stellar.expert/explorer/testnet/contract/CA2HULNDNNDHMJ3EIEUIXXOE2NBKQ7UC4DZSPKJZDL375JUUU64ULCF6):

| Step | Result | On chain |
|---|---|---|
| Buy $0.01 | the vault pays the agent $0.01, the agent pays the seller | [draw](https://stellar.expert/explorer/testnet/tx/9ccb58db8f7f9b610fe7b36788978e62211cb1fa9a4491a685230841c6580d38), [payment](https://stellar.expert/explorer/testnet/tx/4f5962e22164e80dd0bff6d0752590a782cbc4041408f46702b1627c5b514436) |
| Buy $0.05; the seller cuts the connection right after it settles | **the answer is lost** (`fetch failed`); Leash sends the same signed payment again and the seller replays the answer: HTTP 200, one payment | [draw](https://stellar.expert/explorer/testnet/tx/1f11dce44770d0dae590e5b92e0581e23c940403d543d220921eb562eb749753), [payment](https://stellar.expert/explorer/testnet/tx/d72e5f60c50198a82fcb45a3a2b940271574b24ed05ff2d92cc275f0d85d86c6) |
| Buy $0.75 | **refused by the contract**: above the per-draw maximum (error #5) | nothing moved |
| Buy $0.05 | paid; the agent has drawn $0.11 today | [draw](https://stellar.expert/explorer/testnet/tx/e8e7e9c326dda58cb853785e6f6daa76ca31e854f3ba507d0f7b3576dccc41ae), [payment](https://stellar.expert/explorer/testnet/tx/23511d4924ef48c8181d2707c0b9f6dcd6200218f2adfe0a3b4503ae7e1c5c46) |
| Buy $0.05 | **refused by the contract**: over the $0.12 daily cap (error #6) | nothing moved |
| Stolen key, no Leash: pay the seller directly | **refused**: the agent wallet holds nothing | nothing moved |
| Stolen key, no Leash: draw the whole vault, $1.89, straight to the network | **failed inside ledger 6397402**: the contract refused it (error #5) | [failed transaction](https://stellar.expert/explorer/testnet/tx/da0e7e29193735f033cd6351a5603ec3c9b390a241f7ed3e9ea0addd17164efc) |

Read back from Horizon after the run: the vault holds $1.89, the agent wallet $0, and the seller was credited three times, $0.01, $0.05 and $0.05, each from the agent: the buy whose answer was lost was paid once. The thief's transaction calls `draw` for 18,900,000 units (1.89 DEMOUSD) and is recorded as failed.

Checks that need no network:

```bash
npm test          # 157 tests: policy, solvency, vault funding, chain check, paid-answer replay, analytics, parser, facilitator
npx tsc --noEmit  # type check
```

Environment variables: none for the commands above. The full testnet stack ([Quickstart](#quickstart-testnet)) runs on keys that `npm run demo:setup` writes to `.env`; [.env.example](.env.example) lists every variable the code reads, without values.

## For judges

- **Run** `npm install && npm run demo:vault`, then `npm test` and `npx tsc --noEmit`. Checked from a fresh clone on 23 Dec 2026.
- **Open without installing**: the [Observatory](https://rizkyrakhman23.github.io/leash/observatory/), which reads public Horizon in your browser, and the [live mainnet report](https://rizkyrakhman23.github.io/leash/live/), updated every day.
- **Contract IDs and transactions** (testnet): the USDC allowance vault `CARTTX2PFE4GIX2DSFDKPZIF5QKEYU5E6VZOLMLX24US4GSYTKZYETB3` and [its run](#on-chain-spend-limits-a-stolen-key-takes-at-most-the-daily-cap); the DEMOUSD vault and failed theft above; the Orbit Analyst account `GDP6PHYIQFIGG5NKIONS6CMAXGUHMPYFCQKEBS3YXGJM6ISGQAGN344O`; a payment recorded from the chain after the seller called it failed, [3cff3f4d](https://stellar.expert/explorer/testnet/tx/3cff3f4dfb043625234555465bebe17e9dd11266ba10c8557d112590b700079b); payments to APIs other teams run, [Encore402](https://stellar.expert/explorer/testnet/tx/9d1ab0bb93371652e1de891c87cd76b8ab6590d940411ab10f1ed3d731c15027) and [Pledge](https://stellar.expert/explorer/testnet/tx/8868e7aa6b84100d4651b07f022e54d15883ccaa6b418dd27cb349bef7968b04).
- **Use it as a library**: in an empty folder, `npm install github:rizkyrakhman23/leash @stellar/stellar-sdk`, copy `node_modules/leash-x402-stellar/examples/first-decision.mjs` next to it and run it with `node`. Leash refuses a $0.50 call before anything is signed, with no network and no funded key. CI does the same with the packed library on every push.
- **Cost per payment**: `npm run bench`, results in [What it costs per payment](#what-it-costs-per-payment).
- **Hard questions**, answered with evidence: [docs/FAQ.md](docs/FAQ.md). It covers OpenZeppelin's spending limits, what the vault does not cap, a paid call whose answer is lost, the $12.92 market, and the gaps a review raised.
- **What is not done** is listed in [What is verified, and what is not](#what-is-verified-and-what-is-not).

<a name="on-chain-spend-limits-even-a-stolen-key-cannot-overspend"></a>

## On-chain spend limits: a stolen key takes at most the daily cap

Most spend guards live in the agent's own process. If the key leaks, or the code is bypassed, the guard is gone. Leash puts the limit in a contract instead:

1. The agent wallet holds none of the payment token.
2. When the policy allows a payment, Leash draws what the payment needs from the allowance vault ([`contracts/allowance-vault`](contracts/allowance-vault/README.md)) into the agent wallet, then pays the x402 seller. Money left by a payment that failed after its draw is spent first, so only the shortfall is drawn and nothing strands.
3. The contract caps each draw and each UTC day per agent. If it refuses, nothing is paid (`VAULT_DENIED`, with the contract's reason).

What the contract does not do: it limits how much the agent's key can take out, not who receives it. The host and payee lists are Leash checks, off-chain, so a thief who skips Leash can still send up to one day's cap anywhere. The cap also holds only while the vault is the agent wallet's only source of the token.

```ts
createLeash({ agentId, secretKey, policy,
  vault: { asset: USDC_TESTNET_SAC, draw: (amount) => vaultDraw(vaultConfig, secretKey, amount) } });
```

The same flow with real testnet USDC ran on 22 Dec 2026 at 19:20 UTC (`npm run demo:vault-pay`, after `npm run setup:vault` and a Circle faucet drop), vault `CARTTX2PFE4GIX2DSFDKPZIF5QKEYU5E6VZOLMLX24US4GSYTKZYETB3` holding $2.00, agent capped at $0.10 per draw and $0.12 per day:

| Step | Result | Transactions |
|---|---|---|
| Buy $0.01 | vault draw, then x402 payment | [draw](https://stellar.expert/explorer/testnet/tx/cfac1b0150f96f98c8afa7df5049ffb1381755473565059d12b9af6bb79ee2ae), [payment](https://stellar.expert/explorer/testnet/tx/b673e44815b6def1a34dc4d05ae09a89beb0e752427ab1ffa02d399afa912e0e) |
| Buy $0.05 | vault draw, then x402 payment | [draw](https://stellar.expert/explorer/testnet/tx/016ca9e7bbd88f8deaedccccb47adb5b9c140f0a32bd90ebb36410c1b107eb0e), [payment](https://stellar.expert/explorer/testnet/tx/2b5f2dbe3f9b21264904906c6afe53f47573f3bc558c0a3536c11115a7392cf3) |
| Buy $0.75 | **refused by the contract**: above the per-draw maximum (error #5) | none, nothing moved |
| Buy $0.05 | vault draw, then x402 payment | [draw](https://stellar.expert/explorer/testnet/tx/2ff638ee788fdc596f02e0bb3e64eca53706dcded10aafdae68b9d218b343239), [payment](https://stellar.expert/explorer/testnet/tx/49c7356055689ce0a8feb5a29f28190b4b6a1be9209ff6bf1845be3f6e548042) |
| Buy $0.05 | **refused by the contract**: above the daily cap (error #6) | none |
| **Same key, without Leash**, pay $0.05 directly | **cannot pay**: the wallet holds 0 USDC | none |

After the run the vault held $1.89 and the agent wallet 0 USDC. The MCP server uses the vault too when `LEASH_VAULT_CONTRACT_ID` is set: through `leash_fetch` a $0.001 call was paid with its [vault draw](https://stellar.expert/explorer/testnet/tx/723ad44f1f8f7cf5482ff358fa0a47e996ce1305fe4f70f32b05e74c3c99324c) and [payment](https://stellar.expert/explorer/testnet/tx/dacfac852120916602b473859118278b119f18edeb1a9d81dafd13f1a6664aa6), and a $0.01 call was refused with the contract's daily-cap reason (`npx tsx scripts/mcp-smoke.mts <url>`).

The contract keeps each agent's daily total in the agent's own record, so a draw on a new UTC day adds no storage entry and pays no new rent (test `a_new_day_adds_no_storage_entry`; each draw in the run above charged 0 rent). Its first version opened a new entry per agent per day, and the first draw of a day paid 5.69 XLM of testnet rent, so it was replaced. That history and every deployment are in the [contract README](contracts/allowance-vault/README.md).

## What it costs per payment

`npm run bench` (about four minutes on testnet, no keys) sets up the same world as `demo:vault` and has three agents buy the same $0.001 item, one buy at a time: the official x402 client with nothing in front of it, Leash in front of the same client, and Leash with the vault. Each agent makes one warm-up buy, then five that count. Each buy is timed from the call to the paid response, and the fee of every transaction is read back from Horizon. Run on 23 Dec 2026, 08:05 to 08:09 UTC ([full output, every transaction linked](docs/bench/2026-12-23.txt)):

| Agent | Median time per buy | Slowest | Transactions per buy | Fee per buy |
|---|---|---|---|---|
| x402 only | 9.36 s | 10.79 s | 1 | 0.0011653 XLM, paid by the facilitator ([example](https://stellar.expert/explorer/testnet/tx/9cef45fd3712e383dbcba795819d32c2767a1c7421fe9e2cfc7924de1614c425)) |
| Leash | 10.11 s | 14.62 s | 1 | the same |
| Leash with the vault | 14.92 s | 15.53 s | 2 | the same, plus 0.0008733 XLM for the draw, paid by the agent ([example](https://stellar.expert/explorer/testnet/tx/eb475d5899bfa612faa5e2b2b9a42d49e9ac44f8a57923f81c2f09efa98a9faf)): about $0.0001 at 0.1134 USDC per XLM |

- Leash's policy adds no time you can see next to the network. Its own decision, with every rule checked over a ledger of 1,000 payments, takes a median of 0.18 ms. The 0.75 s gap between the first two rows is network noise: the run before it, seven minutes earlier, had them the other way round, 10.33 s and 9.92 s ([output](docs/bench/2026-12-23-first-run.txt); its decision timing was measured wrong and is corrected above).
- The vault costs one more transaction per payment: one more ledger, about 5.5 s, and 0.00087 XLM.
- Five buys per row is a small sample. Testnet resource prices are not mainnet's and moved a lot on 22 Dec ([docs/THIRD_PARTY.md](docs/THIRD_PARTY.md)), so read the fees as the size of the cost, not a quote.

## The policy and the solvency rule

Leash checks every payment before the x402 client signs it, in this order: kill switch, network allow-list, a USD price for the asset, host deny- and allow-lists, payee deny- and allow-lists, per-payment maximum, a rate limit per minute, a lifetime budget, the solvency rule, rolling windows (per hour, day and so on), and an approval threshold. A refusal names its rule (`PER_PAYMENT_MAX`, `HOST_NOT_ALLOWED`, `INSOLVENT` and so on), and every decision is appended to the ledger. Field reference: [docs/POLICY.md](docs/POLICY.md).

```ts
policy: { version: 1, solvency: { seedFloatUsd: 0.05, maxSpendRatio: 0.5 } }
```

Lifetime spend may never exceed `seedFloatUsd + maxSpendRatio x revenue`. A selling agent therefore cannot go bankrupt: if customers stop paying, it stops buying. `npm run demo:solvency` shows it on testnet: three purchases settle, the next two are blocked with `INSOLVENT` before any money moves.

**Orbit Analyst** runs on this rule. Customers pay it $0.05 per report over x402; to build a report it pays an upstream seller about $0.012 over x402 for real public data: the XLM/USDC order book and 24 h trades of the Stellar mainnet DEX, and x402 settlements on mainnet ([`src/orbit/market.ts`](src/orbit/market.ts); a source that fails answers 502, so nobody is charged). Its customers are our own scripts, so it shows how an agent lives within its earnings, not that anyone wants the report. Its `/orbit/` page shows revenue, cost, profit, margin, the wallet balance read from Horizon and the latest transactions with explorer links. If it cannot afford its inputs it answers HTTP 503 `out_of_working_capital` before quoting a price, so no customer is charged for a report it cannot build.

## When a seller says a paid call failed

Leash sellers run the official `@x402/express` middleware, which settles a payment only after the route answered below 400: a route that fails cancels the settlement, so nobody pays for an error. Two cases remain, and Leash handles both.

### When the paid answer is lost

The seller settled, but the answer never arrived: a dropped connection, a proxy timeout. Leash uses the official x402 payment-identifier extension. A Leash seller declares it on every route, and Leash gives each payment a fresh id (`leash_` and 32 hex characters). When the seller declared the extension and a paid call throws, or answers 402 or 5xx, Leash sends the same request once more with the same signed payment. The seller keeps each settled answer for 10 minutes under its payment id ([`src/seller/replay.ts`](src/seller/replay.ts)) and sends it again without settling: the response carries the original `PAYMENT-RESPONSE` and a `leash-replayed` header. A seller that never settled the payment can settle it now. Either way it is paid once: the resend carries the same Soroban authorization, and the chain accepts an authorization's nonce only once. A request whose body is a stream is not resent. An id that comes back with a different signed payment gets a 409.

`npm run demo:vault` shows it: on the second buy the seller cuts the connection right after it settles. Leash's ledger records the call as settled ("sent the same signed payment again ... and the seller replayed the paid response"), the agent gets HTTP 200, and Horizon credits the seller three times for three settled buys, $0.11 in all ([the run](#how-to-run)). The store lives in the seller's memory, so it does not survive a restart and is not shared between processes.

### When the seller keeps the money and answers with an error

A paid call can fail after the agent has signed its payment. The seller may settle the payment and then answer with an error, as Encore402 did to us on 22 Dec, or keep the signed payment and answer 500. If the ledger refunds every failed call, it undercounts spend, and a budget read from that ledger lets the agent go past its limit.

Leash refunds a failed call only when the chain shows the money did not move. An x402 payment on Stellar is a Soroban authorization the agent signs: move this amount of this token to this seller, usable until a given ledger. The facilitator copies it unchanged into the transaction it submits. So Leash reads Horizon:

- If a successful transaction carries the agent's signed authorization, byte for byte, the call is recorded as **settled**, with that transaction's hash.
- If the authorization has expired and no transaction carried it, the call is recorded as **failed** and refunded to the budget.

Until then the payment counts as spent. The check runs in the background (`await leash.flush()` waits for it). Its test fixture is the real Encore402 settlement of 22 Dec, which carries our agent's signed authorization byte for byte (`test/chain-check.test.ts`).

Run on Stellar testnet on 23 Dec 2026 at 04:06 UTC (`npm run demo:chain-check`), against a local seller that fails in both ways, 0.001 USDC per call:

| Step | Seller | Leash ledger | Transaction |
|---|---|---|---|
| Leash before this change (`chainCheck: false`) | settles, answers 409 | **failed**, refunded at once, although the money moved | [4651573d](https://stellar.expert/explorer/testnet/tx/4651573d0be66faaa816bc02f4b4f567607c29f93ea7fe71571aa253422f609a) |
| Leash now | settles, answers 409 | **settled**, with the hash the seller did not report | [3cff3f4d](https://stellar.expert/explorer/testnet/tx/3cff3f4dfb043625234555465bebe17e9dd11266ba10c8557d112590b700079b) |
| Leash now | keeps the signed payment, answers 500 | **failed** 37 s after the call, once the authorization had expired unused (ledger 6395039) | none |

Horizon, read apart from Leash, shows both settlements as 0.001 USDC from the agent to the seller; the agent's balance fell by exactly 0.002. A refund waits until the authorization expires, at the seller's `maxTimeoutSeconds` (300 s by default in x402 servers). If Horizon cannot be read for 10 minutes, the payment stays counted as spent. `chainCheck: false` restores the old immediate refund.

## Paying APIs that other teams run

On 22 Dec 2026 Leash paid x402 APIs that other teams run on testnet (`npm run demo:third-party`), under a policy that allows only their hosts and pins each seller's payee: [Encore402](https://github.com/encore402/encore402) ($0.01 per call, settled by the Rail402 facilitator) and [Pledge](https://github.com/Prashant-thakur77/pledge) ($0.001, settled by x402.org), with a second agent capped by the vault at $0.02 a day. Each settlement was read back from Horizon: payer, payee, exact amount and which facilitator paid the fee. A call past the daily cap was refused by the contract.

The runs found three problems:

- **Leash stranded money on a failed payment**: USDC drawn for a payment that then failed stayed in the wallet and used up the cap. Fixed: Leash spends what the wallet holds first and draws only the shortfall.
- **Leash refunded a payment that had moved**: Encore402 settled one payment and then answered 409. Fixed by the chain check above.
- **The x402.org testnet facilitator refused every standard payment for hours**, because the network's resource fee for a payment rose from 16,810 to 102,633 stroops in a day, above the 50,000-stroop default ceiling of `@x402/stellar`. Reported as measured; the demo seller now runs its own facilitator.

Both run tables, every transaction and the fee measurements: [docs/THIRD_PARTY.md](docs/THIRD_PARTY.md).

## Observatory

`GET /observatory/api/report?address=G...&network=testnet|pubnet`, or the [hosted page](https://rizkyrakhman23.github.io/leash/observatory/), which computes the same report in your browser from the public Horizon API.

It reads a seller's operations from Horizon and recognises an x402 settlement by its shape: one contract call, one USDC transfer, fees paid by a third party. It looks up who first sent USDC to the biggest payers and reports three repeat rates side by side: **raw** (every paying address), **without high-risk payers** (payers funded by the seller, or the seller itself, removed) and **independent entities** (only payers whose USDC is traced to someone other than the seller; payers that share a funder merge into one). A payer it cannot trace is reported apart and never counted as independent, so the independent figure is a lower bound. Signals are `SELF_PAYMENT`, `FUNDED_BY_SELLER`, `SAME_FUNDER_CLUSTER`, `CONCENTRATED_REVENUE`, `SINGLE_BURST` and `FUNDING_UNKNOWN`; they are heuristics, written as signals and never as accusations, and how often they are wrong has not been measured. Pointed at our own demo seller it says what is true: all three paying agents came back on other days, and all three share one funder, so one independent operator.

**What it found on mainnet**: [How much of x402 usage on Stellar mainnet comes back?](docs/MAINNET_REPORT.md) ([live page](https://rizkyrakhman23.github.io/leash/live/), updated every day by GitHub Actions). On 23 Dec 2026, every settlement of the Built on Stellar facilitator since March: 4,420 payments worth $12.92 in total, to 45 sellers. The market is real and tiny. 33 sellers had at most one independent buyer we could trace. 39% of payments came from the seller itself or accounts it funded, but 1,357 of those 1,723 went to one seller; at the other 44 the share is 11.9%. Where a seller had several independent buyers, 9 of 12 kept at least one that returns. 207 payments (4.7%) came from 26 payers whose USDC we could not trace; they are not counted as independent. The count matches another public tracker hash for hash, and every seller gets a README badge with its own number.

## Quickstart (testnet)

The full stack, with testnet USDC:

```bash
npm install
npm run demo:setup      # keys, Friendbot, USDC trustlines, a facilitator fee payer, writes .env
# fund agent A at https://faucet.circle.com (Stellar testnet), then:
npm run demo:fund
npm run demo:analyst    # creates the Orbit Analyst account with a small float
npm run demo:seller     # upstream paid API on :4021, with its own facilitator on :4030
npm run demo:hub        # analyst + /orbit/ + /observatory/ + /leash/ on :4023
npm run demo:customers  # customers buy reports; run it again on other days
npm run setup:vault && npm run demo:vault-pay   # the USDC vault run above
npm run demo:chain-check  # a seller that fails after payment; Leash settles it from the chain
```

With `FACILITATOR_URL` unset, `demo:seller` runs the official `@x402/stellar` facilitator itself, paying settlement fees in testnet XLM from `FACILITATOR_SECRET` with a ceiling of 1,000,000 stroops (`FACILITATOR_MAX_FEE_STROOPS`). Set `FACILITATOR_URL` to use x402.org or another facilitator. Offline, no keys: `npm run demo:seed && npm run demo:dashboard` shows the seller dashboard at http://localhost:4021/leash with labelled simulated history.

## MCP server

```json
{ "mcpServers": { "leash": {
  "command": "npx", "args": ["tsx", "src/mcp/server.ts"],
  "env": { "LEASH_AGENT_SECRET": "S...", "STELLAR_NETWORK": "stellar:testnet" } } } }
```

From a clone, as above. After installing the package, the same server is the `leash-mcp` command: `"command": "npx", "args": ["leash-mcp"]`.

Tools: `leash_fetch` (pay if the policy allows, otherwise return the exact rule that blocked it), `leash_status`, `observatory_report`. The secret stays in the server process and is never shown to the model. The default policy is deliberately tight: $0.05 per payment and $0.50 per day.

## Library usage

Not on npm. Install it from GitHub, which builds `dist/` on install, or from a tarball made with `npm pack` in a clone:

```bash
npm install github:rizkyrakhman23/leash @stellar/stellar-sdk
```

From an empty folder this took 320 s from a git URL (a local clone, the path npm also takes for GitHub) and 225 s from the tarball, on our laptop (a 4-thread AMD FX). npm 11.20 prints a warning that the package's `prepare` script is not on its allow list; it still ran the build. [`examples/first-decision.mjs`](examples/first-decision.mjs) is the first decision offline: a local API asks 0.50 USDC, the policy allows $0.10, and Leash refuses before signing. A real agent looks like this:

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

Verified on Stellar testnet, with the transactions linked above: the vault funds every allowed payment and refuses draws above its caps, including a draw submitted straight to the network with the agent's own key (`npm run demo:vault`, from a fresh clone); real x402 payments through public facilitators and our own; ledger revenue equal to the seller's on-chain balance change; the Observatory's payment count and revenue equal to the ledger for the same address; the analyst's wallet equal to float plus revenue minus cost; three paid and two `INSOLVENT` calls in the solvency proof; a paid and a blocked call through the MCP server; a payment a seller settled and then answered 409 to, recorded as settled from the chain, and a payment a seller held, refunded only after its authorization expired; a paid answer lost after settlement, fetched again with the same signed payment and paid once (`npm run demo:vault`). Unit tests cover the rest (`npm test`).

Not claimed:

- Testnet only. Unaudited hackathon software; do not put mainnet funds behind it without your own review.
- The demo customers share one funder, so the Observatory correctly calls them one operator. Independent repeat usage needs independent users; we did not fabricate any.
- Observatory signals are heuristics from public data. A shared funder on testnet is a weak signal, because faucets fund unrelated accounts.
- The ledger is an append-only JSONL file for one writer process, not a database.
- The allowance vault passes its 14 tests and runs on testnet; it is not audited. Its cap holds only while the vault is the agent wallet's only source of the payment token, and it limits amounts, not recipients. A draw not followed by a payment (a seller or facilitator error) leaves that amount in the agent wallet until the next payment spends it.
- Leash does not implement Encore402's recovery protocol, which lets a payer claim a paid response with a signed challenge. When a seller settles and then refuses, Leash records the payment as settled from the chain, but the agent still does not get the data.
- Policy amounts are priced in USD for USDC only, plus tokens listed in `testnetUsdAssets` on testnet (DEMOUSD in the demo). Every other asset is denied with `ASSET_NOT_PRICED`.

## Roadmap

- Audit the allowance vault; let the vault pay the seller directly (contract account) so no amount ever rests in the agent wallet.
- Support sellers' recovery protocols (Encore402's signed challenge), so a payment a seller has taken also returns its data.
- Pay-on-valid-response: hold a payment until the response passes a schema or hash check, refund otherwise.
- A hosted Observatory with a weekly ecosystem report; pubnet funder allow-lists for exchanges.
- MPP session mode, multi-process ledger locking, approval webhooks.

## License

MIT. See `LICENSE`.
