# Policy reference

A policy is a plain object with `version: 1`. Every field is optional. An empty policy allows everything the SDK allows; each field you set adds one rule.

## Fields

| Field | Meaning | Example | Deny code |
|---|---|---|---|
| `killSwitch` | Block every payment immediately. | `killSwitch: true` | `KILL_SWITCH` |
| `allowNetworks` | CAIP-2 network ids the agent may pay on. | `allowNetworks: ["stellar:testnet"]` | `NETWORK_NOT_ALLOWED` |
| `denyHosts` | Hosts that are always blocked. Exact or `*.example.com`. | `denyHosts: ["*.shady.example"]` | `HOST_DENIED` |
| `allowHosts` | If set, only these hosts may be paid. Exact or `*.example.com` (subdomains only, not the bare domain). Host matching is case-insensitive and includes the port when present, e.g. `localhost:4021`. | `allowHosts: ["api.example.com"]` | `HOST_NOT_ALLOWED` |
| `denyPayTo` | Stellar `G...` addresses that are always blocked. | `denyPayTo: ["G..."]` | `PAYTO_DENIED` |
| `allowPayTo` | If set, only these payee addresses may be paid. | `allowPayTo: ["G..."]` | `PAYTO_NOT_ALLOWED` |
| `perPaymentMaxUsd` | Maximum USD for a single payment. | `perPaymentMaxUsd: 0.05` | `PER_PAYMENT_MAX` |
| `maxPaymentsPerMinute` | Maximum allowed payments in any rolling 60 seconds. Failed payments do not count. | `maxPaymentsPerMinute: 20` | `RATE_LIMIT` |
| `lifetimeBudgetUsd` | Maximum net spend over the whole ledger history. | `lifetimeBudgetUsd: 25` | `LIFETIME_BUDGET` |
| `limits` | Rolling window caps. Each entry: `window` (`minute`, `hour`, `day`, `week`, `month`), `maxUsd`, and `scope` (`agent`, `host`, `payTo`). | `limits: [{ window: "day", maxUsd: 0.5, scope: "agent" }]` | `WINDOW_LIMIT` |
| `approvalAboveUsd` | Payments above this need the `approve` callback to return `true`. Without a callback they are denied. | `approvalAboveUsd: 0.1` | `NEEDS_APPROVAL` |

Two more deny codes are not policy fields: `ASSET_NOT_PRICED` (the asset is not USDC, so Leash cannot price it in USD) and `STORE_ERROR` (the ledger could not be written, so Leash fails closed).

Money math: USDC on Stellar has 7 decimals. Amounts in the ledger are stored both as atomic strings and as USD numbers.

## Evaluation order

Rules run in this order and the first failure wins:

1. `killSwitch`
2. `allowNetworks`
3. Asset priced in USD
4. `denyHosts`, then `allowHosts`
5. `denyPayTo`, then `allowPayTo`
6. `perPaymentMaxUsd`
7. `maxPaymentsPerMinute`
8. `lifetimeBudgetUsd`
9. Each `limits` entry, in array order
10. `approvalAboveUsd`

Every deny carries a human-readable message with the numbers, for example: `day cap $0.0300 would be exceeded: spent $0.0290 + $0.0010`.

## Recipes

### Customer-support agent

Pays for a knowledge-base API and a translation API. Small, predictable spend.

```ts
const policy = {
  version: 1,
  allowHosts: ["kb.example.com", "translate.example.com"],
  perPaymentMaxUsd: 0.02,
  limits: [{ window: "day", maxUsd: 2, scope: "agent" }],
  maxPaymentsPerMinute: 30,
};
```

### Research agent

Buys quotes, summaries and reports. A bigger daily budget, approval for anything unusual.

```ts
const policy = {
  version: 1,
  allowHosts: ["*.data.example.com"],
  perPaymentMaxUsd: 0.25,
  limits: [
    { window: "day", maxUsd: 5, scope: "agent" },
    { window: "hour", maxUsd: 1, scope: "host" },
  ],
  approvalAboveUsd: 0.1,
};
```

### Trading-signal agent

Frequent small payments to one provider. Rate and burst caps matter more than the daily total.

```ts
const policy = {
  version: 1,
  allowHosts: ["signals.example.com"],
  perPaymentMaxUsd: 0.01,
  maxPaymentsPerMinute: 60,
  limits: [
    { window: "minute", maxUsd: 0.2, scope: "host" },
    { window: "day", maxUsd: 10, scope: "agent" },
  ],
};
```

### New untrusted agent

First week on the job. Tiny caps, one host, one payee, short leash.

```ts
const policy = {
  version: 1,
  allowHosts: ["api.example.com"],
  allowPayTo: ["G..."],
  perPaymentMaxUsd: 0.005,
  lifetimeBudgetUsd: 0.1,
  limits: [{ window: "day", maxUsd: 0.02, scope: "agent" }],
  maxPaymentsPerMinute: 5,
};
```

### Kill everything

Incident response. Takes effect on the next payment, no restart: call `leash.kill()`, or set this policy with `leash.setPolicy(...)`.

```ts
const policy = { version: 1, killSwitch: true };
```


## Solvency rule

```ts
solvency?: { seedFloatUsd: number; maxSpendRatio: number }
```

Lifetime net spend plus the new payment may not exceed `seedFloatUsd + maxSpendRatio x revenueUsd`. It is checked after the lifetime budget and before the window limits and fails with `INSOLVENT`. Revenue is supplied by the caller through `createLeash({ revenue })`; with no revenue source it counts as zero, so the rule fails closed. `leash.solvencyHeadroomUsd()` returns how much more the agent may spend, so a seller can decline work it cannot afford before quoting a price.
