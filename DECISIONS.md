# Decisions

- WP1: Added `@types/node` as a dev dependency because the JSONL store uses Node built-ins and strict TypeScript needs their types.
- WP1: Ledger filters treat `sinceMs` and `untilMs` as inclusive bounds.
- WP1: A `failed` event refunds the `allowed` event it references even if the failure was recorded after the spending window closed, and duplicate failures for one allowed event refund only once.
- WP1: Host deny patterns support the same exact and `*.example.com` wildcard matching as host allow patterns.
- WP2: Added `@types/express` as a dev dependency; Express 5 ships no bundled types.
- WP2: `leash-buyer.ts` and `leash-seller.ts` load their x402 adapters lazily via dynamic import, so unit tests with fakes never load `@x402/*` packages. Settle-header decoding in the buyer is a local base64/JSON decode for the same reason; the adapter still exports `decodeSettleHeader` using the SDK decoder.
- WP2: If the paid fetch resolves while a denial is recorded in the call context, the denial is thrown as `LeashDeniedError` instead of returning the response.
- WP4: Added `demo:dashboard`, `demo:fund` and `demo:vault` npm scripts alongside the specified ones.
- WP4: Simulated seed return probabilities were tuned down (loyal 45%, others 12%, decaying) so the repeat rate lands near 58% instead of an implausible 92%.
- WP6: `revoke` of an unknown agent returns `AgentNotActive`; `withdraw` above the vault balance returns `InsufficientVaultBalance`.
- Finisher: `sendFile` now uses `root` so a dot-directory in the project path (for example `.gemini`) does not make Express return 404 for the dashboard page.
- Finisher: solvency rule added to the policy (`INSOLVENT`), with revenue passed in by the caller and a fail-closed default of zero revenue.
- Finisher: Observatory recognises x402 by transaction shape (one invoke op, one USDC transfer, fee paid by a third party). A funder that also pays the seller is merged into the same entity as the accounts it funded.
- Finisher: Orbit Analyst quotes no price (HTTP 503) when its solvency headroom is below the estimated input cost, so customers are never charged for work it cannot do.
- Orbit Analyst, 2026-12-21: overnight the idle price refresh (125 purchases) used the whole spending cap, so the analyst refused orders (HTTP 503) and, with zero headroom, could not earn the revenue that would raise the cap. The solvency rule itself behaved correctly (53 INSOLVENT blocks, spend stopped exactly at the cap, no customer was charged). Fixes: idle purchases now keep a reserve of one report's input cost, and the operator raised the starting float from $0.05 to $0.10 once. The earlier ledger history was left untouched.
- Vault, 2026-12-22 (UTC): the first USDC vault kept each agent's daily total under a new persistent key `Spent(agent, day)`, so the first draw of every UTC day created an entry and paid its 30-day rent up front (5.69 XLM on testnet at 11:18 UTC; a comparable new entry cost 0.06 XLM at 19:18 UTC). The daily total now lives in the agent's record (`day`, `spent`), `set_agent` keeps it when caps change, and `a_new_day_adds_no_storage_entry` checks that a new day adds no entry. Redeployed as `CARTTX2PFE4GIX2DSFDKPZIF5QKEYU5E6VZOLMLX24US4GSYTKZYETB3`; the first vault was emptied with `withdraw` and left on chain so its links keep working. `setup-vault-usdc.ts` now tops up the treasury only when it holds less than $2, and retries the first simulation after a deploy (RPC briefly failed to simulate `init` on the new contract).
