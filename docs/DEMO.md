# Demo script (3 minutes)

Three agents, three stories:

- **research-bot** (thrifty): pays for quotes, research and the occasional report, inside a $0.50 daily budget.
- **scraper-bot** (greedy): hammers the quote endpoint and exhausts its $0.03 daily cap. Leash blocks it with `WINDOW_LIMIT`.
- **rogue-bot** (rogue): tries the $0.75 premium route (`PER_PAYMENT_MAX`) and a shady seller on another port (`HOST_NOT_ALLOWED`), then makes one normal payment.

## Before recording

```bash
npm install
npm run demo:setup
npm run demo:fund
npm run demo:seed
```

`demo:setup` needs one manual step: fund agent A at the Circle faucet. The script prints the address. `demo:seed` writes labelled simulated history so the dashboard has 14 days of repeat-usage data to show.

## The script

**0:00 - The problem (dashboard open, "Live only")**

Say: "x402 lets AI agents pay for APIs in USDC on Stellar. The missing piece is control. If an agent key leaks, or a prompt goes wrong, what stops it spending everything? This is Leash."

Point at: the empty live state. Nothing here is faked; live rows only appear with real testnet transaction links.

**0:30 - Start the seller**

```bash
npm run demo:seller
```

Say: "One paid API with four routes, from a tenth of a cent to 75 cents, plus a shady second seller the rogue agent will try later. The dashboard is served from the same process."

**0:50 - Run the agents**

```bash
npm run demo:agents -- --rounds 3 --delay 1000
```

Say, as lines scroll: "The research bot pays normally. Watch the scraper: six quote calls a round against a three-cent daily cap. There - blocked, `WINDOW_LIMIT`, with the numbers in the message. And the rogue bot: premium route blocked by its per-payment cap, shady host blocked by the allow-list, then one honest payment goes through."

Point at: a `tx` link in the output. Click it if time allows; it opens the real testnet transaction on the explorer.

**1:50 - The dashboard, live**

Refresh `http://localhost:4021/leash`.

Say: "Every decision is in the ledger: allowed, settled with a transaction hash, denied with a reason. Blocked by Leash is the money that never left."

Point at: the Blocked KPI, the governance panel with denials by code, the live feed.

**2:20 - Repeat usage, with simulated history**

Click "Live + simulated". The amber banner appears.

Say: "Fourteen days of history is simulated, and the dashboard says so, in the banner and on every row. This is the metric the Stellar Development Foundation says it cares about: repeat usage, not volume alone. Repeat rate up top, cohort retention below it, revenue per route, top agents."

Point at: repeat rate KPI and its definition, the cohort heatmap, routes table.

**2:50 - Close**

Say: "Leash is open source, TypeScript, testnet-proven, and honest about what is simulated. Budgets and allow-lists on the buyer side, repeat-usage analytics on the seller side. That is the control layer agent payments need before real money shows up."

## If something breaks live

- No payments settle: check the facilitator URL in `.env` and that agent A still has testnet USDC.
- Dashboard empty in "Live only": the agents have not run yet, or `LEDGER_PATH` differs between seller and agents.
- Everything blocked: a previous run already spent the daily caps. The ledger is append-only; delete `data/ledger.jsonl` to reset the demo day.
