# DoraHacks submission text

Copy-paste source for the Stellar Hacks: Full Orbit form. Replace every `<PLACEHOLDER>` with real values from the final run before submitting. Re-read the numbers against the live pages first.

## Project name

Leash

## Tagline (max 80 chars)

On-chain spend limits for AI agents paying x402 APIs on Stellar

## Short description (max 300 chars)

Leash gives x402 agents on Stellar on-chain spend limits and a solvency rule, runs an agent that pays for its inputs from its sales (Orbit Analyst, every row a Stellar tx), and ships an Observatory that measures real repeat usage from chain data and flags self-funded traffic. Plus an MCP server.

## Long description

x402 makes an HTTP API payable per request in USDC on Stellar. It leaves three problems open, and Leash addresses each with something you can open and check.

**1. An agent key is a blank cheque.** The x402 SDK caps one payment but is stateless. Leash adds the stateful layer: kill switch, host and payee allow-lists, per-payment and rolling-window caps, rate limit, lifetime budget, approval threshold, and a fail-closed audit ledger. It also adds a solvency rule: an agent may only spend what it has earned plus a small float. `npm run demo:solvency` runs it on testnet: three purchases settle, the next two are blocked with INSOLVENT before any money moves.

**2. An agent that has to earn what it spends.** Orbit Analyst sells a $0.05 market note over x402, built since 23 Dec from real Stellar data (the XLM/USDC order book and trades on the mainnet DEX, and x402 settlements on mainnet; before that the note was a placeholder with a random price), and buys those inputs for about $0.012 from an upstream x402 seller, under the solvency rule. Its customers are our own scripts, which the Observatory counts as one operator: it shows the mechanics, not demand. Its P&L page (`npm run demo:hub`, then `/orbit/`) shows revenue, cost, profit, margin, wallet balance read from Horizon, the solvency gauge, a payment-flow graph and the latest transactions, each linking to the Stellar explorer. If it cannot afford its inputs it answers 503 before quoting a price, so no customer is charged for work it cannot do.

**3. Repeat usage is easy to fake and hard to measure.** Stellar Development Foundation cares about repeat usage, not volume alone. The Observatory takes any seller address and reads public Horizon data: it recognises x402 settlements by their transaction shape, looks up who funded the biggest payers, and reports raw repeat rate, repeat rate without high-risk payers, and repeat rate over independent entities (payers that share a funder merge into one; payers whose funding cannot be traced are left out, so the count is a lower bound). No integration is needed, so a judge can paste any submission's payTo address. Pointed at our own demo it says the truth: 19 payments over four UTC days (20 to 23 Dec), all three paying agents came back on another day (raw repeat 3 of 3), but they share one funder, so the independent-entity view counts one operator.

An MCP server exposes the same pieces to Claude, Cursor or any MCP agent: pay under a policy, read status, check a seller before paying.

What is verified on testnet: ledger revenue equals the on-chain balance change; Observatory counts equal the ledger for the same address; the analyst's wallet equals float plus revenue minus cost; paid and blocked calls through MCP. The Soroban allowance vault (14 of 14 tests) is wired into Leash on testnet: the agent wallet holds no USDC, each allowed payment is first drawn from vault `CARTTX2PFE4GIX2DSFDKPZIF5QKEYU5E6VZOLMLX24US4GSYTKZYETB3`, a $0.75 buy and a buy over the daily cap were refused by the contract, and the same key could not pay at all without Leash (`npm run demo:vault-pay`, tx links in the README). The MCP server uses it too. One command reproduces the vault proof with no setup: `npm run demo:vault` creates accounts with Friendbot, issues its own test dollar instead of faucet USDC, deploys a vault, pays a local x402 seller through Leash three times, is refused by the contract twice, and shows a draw of the whole vault, sent straight to the network with the agent's key, failing inside a ledger. Leash also paid an API another team runs (Encore402, two $0.01 calls settled by the Rail402 facilitator, each read back from the chain), under a host allow-list and pinned payee; a call to a second team's API (Pledge) was first refused by the x402.org facilitator's fee ceiling, then paid once the network fee fell (both documented in the README). When a seller says a paid call failed, Leash refunds it only after the chain shows the money did not move: a payment a seller settled and then answered 409 to is recorded as settled, found on chain by the authorization the agent signed (`npm run demo:chain-check`, tx links in the README). When the paid answer is lost after settlement, Leash sends the same signed payment again with its x402 payment id and a Leash seller replays the answer; the chain settles a signed authorization once, so the seller is paid once (`npm run demo:vault`). Cost per payment (`npm run bench`, testnet, five buys each): a median 9.36 s with the x402 client alone, 10.11 s with Leash in front (network noise; Leash's own decision takes 0.18 ms), and 14.92 s with the vault, which adds one transaction and 0.00087 XLM. Twenty hard questions, OpenZeppelin's audited spending limits among them, are answered with evidence in `docs/FAQ.md`. What is not claimed: independent repeat users (our demo customers share one funder), anyone outside this project using Leash, mainnet use, an audit; the vault caps amounts, not recipients. Heuristic signals are labelled as signals.

## Challenges

- x402 packages move fast; every SDK call lives in two adapter files and was checked against the installed type definitions.
- Measuring repeat usage honestly needs a definition that resists self-dealing. The Observatory shows raw and independent figures side by side instead of picking the flattering one.
- Budget checks must be atomic: a mutex around check and append, plus an allowed-minus-failed accounting rule.
- A seller can take the money and still answer with an error. Leash refunds a failed call only once the chain shows the agent's signed authorization expired unused.

## What is next

- Audit the allowance vault, and let it pay sellers directly so nothing rests in the agent wallet.
- Pay-on-valid-response with refund.
- A hosted Observatory and a weekly ecosystem report; pubnet funder allow-lists.

## Links to fill in

- Repository: https://github.com/rizkyrakhman23/leash
- Video: https://youtu.be/yL9sKKCqm5o
- Live demo: https://rizkyrakhman23.github.io/leash/observatory/ (static page, runs in the browser against public Horizon, mainnet and testnet; paste any x402 seller address or click an example)
- USDC vault wired into Leash (testnet): `CARTTX2PFE4GIX2DSFDKPZIF5QKEYU5E6VZOLMLX24US4GSYTKZYETB3` (second deployment, one storage record per agent; the first, `CBFPTQWVSATOCVCZHOSG3LBUKX6PPKU4SHUBLX4EGCDU77LSKG4LP5SD`, created a new entry per agent per day and was emptied on 22 Dec 2026); refused-by-contract run and tx links: https://github.com/rizkyrakhman23/leash#on-chain-spend-limits-a-stolen-key-takes-at-most-the-daily-cap
- First vault (testnet XLM): `CCZHB7GT7FCVS7EX2IHLW5WVCJMZND6A3C4KOENGIPYQZOAV5K5CLDB2`; example txs: https://stellar.expert/explorer/testnet/tx/7c12593f426ec4df30989e6bbe9190166f4f45f78d22693dc21eeb10f24adc83 and https://stellar.expert/explorer/testnet/tx/a6e612785ba1d68ce9cc2d0456ad8b686eb22ec407a52cea9f94a1cce4897b58
- Orbit Analyst address: `GDP6PHYIQFIGG5NKIONS6CMAXGUHMPYFCQKEBS3YXGJM6ISGQAGN344O` (testnet)
- Demo seller address: `GBIJ27JR4P2SNCLN55UA2XWWMTHM6YMUWGRXBLQ5B57QQGJCS3EVVYVF` (testnet)
- Live mainnet report, updated daily (every Built on Stellar facilitator settlement, 4,420 payments worth $12.92 to 45 sellers as of 23 Dec 2026, cross-checked against the public tracker feed): https://rizkyrakhman23.github.io/leash/live/ . Method and limits: https://github.com/rizkyrakhman23/leash/blob/main/docs/MAINNET_REPORT.md
- Payments counted by the Observatory on 23 Dec 2026: 19 payments, $0.95, 3 agents that count as one operator (re-read the Observatory right before submitting; the number grows if the daily script runs again)
