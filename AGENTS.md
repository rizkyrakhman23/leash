# AGENTS.md

How to run, check and change this repository. Written for AI coding agents and for people.

## Run the demo: one command

```bash
npm install
npm run demo:vault
```

Node 20 or newer. About two minutes on Stellar testnet. No keys, no `.env`, no faucet to click:
the script creates fresh accounts (Friendbot funds the first, which creates the rest), issues its
own test dollar (DEMOUSD) instead of testnet USDC, deploys the allowance vault from
`contracts/allowance-vault/build/allowance_vault.wasm`, and runs a local x402 seller with a local
facilitator on free ports. It prints a link for every transaction. Expected result: three payments
paid, two refused by the contract (errors #5 and #6), the same key unable to pay without Leash,
and a draw of the whole vault failing inside a ledger. On the second buy the seller cuts the
connection right after it settles; Leash sends the same signed payment again, gets the answer,
and the seller is paid once.

## Checks

```bash
npm test              # 157 tests, offline, no keys
npx tsc --noEmit      # type check of src, demo, scripts and test
npm run build         # the library, src to dist (also run by npm install, through prepare)
npm run bench         # cost and latency per payment on testnet, about four minutes, no keys
```

`examples/first-decision.mjs` runs against the built package with no network; CI packs the library,
installs it in an empty project and runs that example on every push.

The contract has its own tests, which need Rust: `cd contracts/allowance-vault && cargo test`
(14 tests). Rebuilding the wasm needs the Stellar CLI (`stellar contract build`); the committed
copy, which the demo deploys, has sha256 `114c5fb2f283a71d8c9546db3940d761d2ac65ba4e784c370d7226b86a53a429`.
CI (`.github/workflows/ci.yml`) runs the type check and `npm test` on every push to `main` and
every pull request.

## Environment variables

None for `demo:vault`, `npm test` or the type check. The other demos run on keys in `.env`, which
`npm run demo:setup` writes for you; [.env.example](.env.example) lists every variable the code
reads, with no values. `.env` holds testnet secrets and is git-ignored. Never commit it, print it,
or paste a secret into code, docs or a commit message.

## Where things are

| Path | What it holds |
|---|---|
| `src/core/` | Policy engine and money conversion. Pure functions: no I/O, no clock (time comes in on the payment intent). |
| `src/buyer/` | `createLeash` (the buyer wrapper), the x402 client adapter, the vault client, the chain check before refunds. |
| `src/seller/` | x402 seller middleware and settlement metering. |
| `src/server/` | A local x402 facilitator (official `@x402/stellar` scheme). |
| `src/observatory/`, `src/analytics/` | Read Horizon, recognise x402 settlements, score repeat usage. |
| `src/orbit/` | Orbit Analyst, the self-funding agent. |
| `src/mcp/` | The MCP server (`npm run mcp`). |
| `contracts/allowance-vault/` | The Soroban contract (Rust), its tests and the built wasm. |
| `demo/` | Runnable demos and the benchmark. The comment at the top of each file says what it needs; `demo/testnet-kit.ts` holds the shared testnet helpers. |
| `examples/` | Code for people who install the package. |
| `docs/bench/` | Benchmark runs, with every transaction linked. |
| `scripts/` | Testnet setup, the site build, the daily mainnet report. |
| `docs/` | The GitHub Pages site and the mainnet report. |

## Rules for changes

- Anything that moves money runs on testnet. Do not add a mainnet payment path without a review.
- Keep amounts as atomic strings (7 decimals) until the policy converts them to USD. Leash prices
  only USDC, plus tokens listed in `testnetUsdAssets` on testnet. Every other asset is denied with
  `ASSET_NOT_PRICED`.
- Write a test for every behaviour change, and run `npm test` and `npx tsc --noEmit` before a commit.
- A claim in the README or on the site needs a link to a transaction, a data file or a test. Say
  what is not done.
