# Architecture

Leash has two halves that share one ledger format: buyer-side spend governance and seller-side repeat-usage analytics.

## Modules

| Module | Responsibility |
|---|---|
| `src/types.ts` | Shared types: policy, payment intent, decision, ledger event, store interface. |
| `src/constants.ts` | USDC SAC addresses, network ids, window sizes, explorer links. |
| `src/core/policy.ts` | Pure policy engine. No I/O, no clock reads; time comes from the intent. |
| `src/core/money.ts` | Atomic USDC (7 decimals) to USD conversion. Unknown assets return `null`. |
| `src/core/window.ts` | Rolling-window spend and count helpers implementing the accounting rule. |
| `src/store/` | `LedgerStore` implementations: in-memory for tests, append-only JSONL for real use. |
| `src/buyer/x402-adapter.ts` | The only buyer-side file that imports `@x402/*`. Builds the paying fetch and hooks. |
| `src/buyer/leash-buyer.ts` | `createLeash()`: per-call context, mutex, policy evaluation, ledger writes, typed denials. |
| `src/seller/x402-adapter.ts` | The only seller-side file that imports `@x402/*`. Builds the payment middleware. |
| `src/seller/leash-seller.ts` | `leashSeller()` middleware and `recordSettlement()` metering. |
| `src/analytics/` | Pure metrics: repeat rate, cohorts, routes, agents, governance. |
| `src/server/dashboard-router.ts` | Express router serving the dashboard and its JSON API. |
| `dashboard/` | Static HTML, CSS and JS modules. No build step, no CDN, works offline. |
| `demo/`, `scripts/` | Demo seller, scripted agents, testnet setup, simulated seed. |
| `contracts/allowance-vault/` | Tier 2 Soroban contract: on-chain draw caps per agent key. |
| `src/buyer/vault.ts` | TypeScript client for the vault contract. |

## Data flow

Buyer side:

1. The agent calls `leash.fetch(url)`. A per-call context is created with `AsyncLocalStorage`.
2. The x402 client requests the URL, receives `402 Payment Required`, and selects payment requirements.
3. Before creating the payment, the SDK calls Leash's `onBeforePaymentCreation` hook.
4. Inside a single in-process mutex, Leash loads this agent's buyer history from the ledger, evaluates the policy, and appends an `allowed` or `denied` event. The mutex makes check-and-append atomic, so two concurrent payments cannot both pass against the same budget.
5. On deny, the hook returns `{ abort: true, reason }` and the caller gets a typed `LeashDeniedError` with a deny code.
6. On allow, the SDK signs the Soroban auth entry and retries. The facilitator verifies and settles on Stellar, sponsoring the network fee.
7. Leash reads the `PAYMENT-RESPONSE` header. Success appends a `settled` event with the transaction hash. Failure appends a `failed` event that refunds the budget.

Seller side:

1. `leashSeller()` mounts x402 payment middleware in front of the paid routes.
2. The facilitator verifies and settles each payment.
3. The `onAfterSettle` hook records a seller `settled` event: payer address as agent id, route, amount, transaction hash. Metering errors are swallowed so they can never break a paid response.
4. The dashboard merges the live and simulated ledgers, runs `computeMetrics`, and renders repeat rate, cohorts, routes, governance and a live feed.

## Spend accounting rule

Money spent, for policy purposes, is the sum of `allowed` events minus the `allowed` events that a `failed` event references via `refId`. `settled` events are informational and carry the transaction hash. `denied` events never count as spend.

This rule is what makes budgets safe under failure: an allowed payment reserves budget immediately (inside the mutex), and only a recorded failure gives it back.

## Why the SDK's built-in cap is not enough

The x402 client ships spend controls: a per-payment USD cap (default $1) and an asset allow-list. Those checks are stateless. They look at one payment at a time and know nothing about history.

Leash adds the stateful controls an operator actually needs:

- Rolling window budgets (minute, hour, day, week, month) per agent, per host, or per payee.
- A lifetime budget and a payments-per-minute rate limit.
- Host and payee allow-lists and deny-lists, and a network allow-list.
- An approval threshold with a callback.
- A kill switch that takes effect on the next payment, no restart.
- An audit log of every decision, including denials with human-readable reasons.

## Failure modes

| Failure | Behaviour |
|---|---|
| Ledger store throws during the policy check | Fail closed. The payment is denied with `STORE_ERROR`. Leash never pays when it cannot write the audit log. |
| Facilitator is down or settlement fails | The HTTP call fails or returns an error status. Leash appends a `failed` event, so the budget is refunded. |
| Settle header missing on a successful response | No `settled` event is written. The `allowed` event still counts against the budget, which is the safe direction. |
| Payment creation fails inside the SDK | The outer fetch wrapper appends `failed` and rethrows the original error. Denials are rethrown as `LeashDeniedError`. |
| Seller metering throws | Caught inside the settle hook. The paid response is unaffected; the event is lost, revenue is under-counted, never over-counted. |
| Malformed line in the JSONL ledger | Skipped silently and counted in `JsonlStore.skippedLines`. One bad line cannot take down the dashboard. |
| Unknown asset in payment requirements | Denied with `ASSET_NOT_PRICED`. Leash only prices USDC; it never guesses an exchange rate. |

## Concurrency

One `Leash` instance serializes its policy checks with a promise-chain mutex. Separate processes sharing one JSONL file are not coordinated; run one buyer process per ledger file, or give each agent its own file. The dashboard only reads.
