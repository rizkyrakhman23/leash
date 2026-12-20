# DoraHacks submission text

Copy-paste source for the Stellar Hacks: Full Orbit form. Replace every `<PLACEHOLDER>` with real values from the final run before submitting. Re-read the numbers against the live pages first.

## Project name

Leash

## Tagline (max 80 chars)

The trust layer for AI agents paying x402 APIs on Stellar

## Short description (max 300 chars)

Leash gives x402 agents on Stellar spend limits and a solvency rule, proves agents can run as businesses with Orbit Analyst (public P&L, every row a Stellar tx), and ships an Observatory that measures real repeat usage from chain data and flags self-funded traffic. Plus an MCP server.

## Long description

x402 makes an HTTP API payable per request in USDC on Stellar. It leaves three problems open, and Leash addresses each with something you can open and check.

**1. An agent key is a blank cheque.** The x402 SDK caps one payment but is stateless. Leash adds the stateful layer: kill switch, host and payee allow-lists, per-payment and rolling-window caps, rate limit, lifetime budget, approval threshold, and a fail-closed audit ledger. It also adds a rule we have not seen elsewhere, the solvency rule: an agent may only spend what it has earned plus a small float. `npm run demo:solvency` runs it on testnet: three purchases settle, the next two are blocked with INSOLVENT before any money moves.

**2. Nobody has shown an agent running as a business.** Orbit Analyst sells a $0.05 report over x402 and buys about $0.012 of inputs from an upstream x402 seller to build it, under the solvency rule. Its public page shows revenue, cost, profit, margin, wallet balance read from Horizon, the solvency gauge, a payment-flow graph and the latest transactions, each linking to the Stellar explorer. If it cannot afford its inputs it answers 503 before quoting a price, so no customer is charged for work it cannot do.

**3. Repeat usage is easy to fake and hard to measure.** Stellar Development Foundation cares about repeat usage, not volume alone. The Observatory takes any seller address and reads public Horizon data: it recognises x402 settlements by their transaction shape, looks up who funded the biggest payers, and reports raw repeat rate, repeat rate without high-risk payers, and repeat rate over independent entities (payers that share a funder merge into one). No integration is needed, so a judge can paste any submission's payTo address. Pointed at our own demo it says the truth: three paying agents, one operator, no repeat yet.

An MCP server exposes the same pieces to Claude, Cursor or any MCP agent: pay under a policy, read status, check a seller before paying.

What is verified on testnet: ledger revenue equals the on-chain balance change; Observatory counts equal the ledger for the same address; the analyst's wallet equals float plus revenue minus cost; paid and blocked calls through MCP. What is not claimed: independent repeat users (our demo customers share one funder), mainnet use, an audit, or a deployed vault contract. Heuristic signals are labelled as signals.

## Challenges

- x402 packages move fast; every SDK call lives in two adapter files and was checked against the installed type definitions.
- Measuring repeat usage honestly needs a definition that resists self-dealing. The Observatory shows raw and independent figures side by side instead of picking the flattering one.
- Budget checks must be atomic: a mutex around check and append, plus an allowed-minus-failed accounting rule.

## What is next

- Compile, deploy and prove the Soroban allowance vault as an on-chain funding source.
- Pay-on-valid-response with refund.
- A hosted Observatory and a weekly ecosystem report; pubnet funder allow-lists.

## Links to fill in

- Repository: `<REPO_URL>`
- Video: `<VIDEO_URL>`
- Live demo: `<DEMO_URL>`
- Orbit Analyst address: `GDP6PHYIQFIGG5NKIONS6CMAXGUHMPYFCQKEBS3YXGJM6ISGQAGN344O` (testnet)
- Demo seller address: `GBIJ27JR4P2SNCLN55UA2XWWMTHM6YMUWGRXBLQ5B57QQGJCS3EVVYVF` (testnet)
- Payments counted at submission: `<N>` (read from the Observatory, not typed from memory)
