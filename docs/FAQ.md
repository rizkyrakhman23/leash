# Questions a judge may ask

Short answers, with the evidence behind each. Where the answer is "not done" or "not measured", it says so. Numbers are as of 23 Dec 2026.

## Users and market

**1. Who is the first independent user?**
There is none yet. Our demo customers share one funder, and the Observatory counts them as one operator, as we do. We are a paying customer of two other teams' APIs (Encore402 and Pledge, on testnet; [docs/THIRD_PARTY.md](THIRD_PARTY.md)), but nobody outside this project runs Leash.

**2. The mainnet x402 market on Stellar is $12.92. Why does it need this?**
It does not need it at today's size, and the [live report](https://rizkyrakhman23.github.io/leash/live/) says so: 4,420 payments worth $12.92 through the Built on Stellar facilitator since 6 Mar 2026. We built for two reasons. Controls are cheapest before agent keys hold real money, because a leaked key costs whatever is behind it. And in a small market the useful question is whether usage is real, which the Observatory answers from the chain for every seller.

**16. Why would a company pay for this?**
We have not tested that. Leash is MIT-licensed, with no customer and no price. These are the guesses we would test first:

- A team running agents with real budgets pays for a hosted vault, ledger and alerts.
- A facilitator or marketplace pays for independent-usage reports on its sellers.

**15. What is the measurable gain for Stellar?**
From Leash itself, nothing yet, since nobody uses it. The live report is a measurement anyone can use today: every settlement of the Built on Stellar facilitator, re-scored daily for independent and returning buyers, with a badge per seller. Running Leash against real services also turned up two problems for other builders, both written up in [THIRD_PARTY.md](THIRD_PARTY.md):

- The x402.org testnet facilitator's fee ceiling refused standard payments for part of 22 Dec.
- A seller took a payment and then answered 409.

We have not filed these upstream ourselves.

**17. Why Stellar?**
Three things Leash relies on are how Stellar works:

- An x402 payment on Stellar is a Soroban authorization the agent signs, and the facilitator submits it unchanged. That lets Leash find the exact payment on chain before it refunds a failed call ([README](../README.md#when-the-seller-keeps-the-money-and-answers-with-an-error)).
- Soroban accepts an authorization's nonce once, so resending a signed payment after a lost answer can never pay twice.
- The cap is a Soroban contract that holds native USDC.

Fees are small: 0.0011653 XLM per x402 payment in our [benchmark](bench/2026-12-23.txt).

## Money and safety

**6. Does the contract limit spending, or withdrawal?**
Withdrawal by the agent's key. `draw` enforces a per-draw maximum and a per-UTC-day cap for each agent ([contract](../contracts/allowance-vault/src/lib.rs)). It does not choose who gets paid: the host and payee lists are Leash checks, off-chain. A thief who skips Leash can take up to one day's cap and send it anywhere. The owner can `withdraw` or `revoke` an agent at any time. The cap holds only while the vault is the agent wallet's only source of the token.

**3. OpenZeppelin already has spending limits. What can it not do?**
OpenZeppelin's smart accounts have a `spending_limit` policy. It caps the total a smart account transfers of one token in a rolling window ([docs](https://docs.openzeppelin.com/stellar-contracts/accounts/policies#spending-limit)). That is the same idea as our vault's daily cap, and OpenZeppelin publishes [audits](https://github.com/OpenZeppelin/stellar-contracts/tree/main/audits) of the library releases that include it; our vault is not audited. The policy does not have:

- a per-transaction maximum;
- limits on who gets paid;
- any x402 or HTTP layer.

Their [Agent Wallet](https://docs.openzeppelin.com/stellar-contracts/accounts/agent-wallet) walkthrough builds such an account on testnet and pays with a direct token transfer; it calls its signer "a minimal demo for testnet, not a reviewed wallet". Its next steps point to paying APIs through OpenZeppelin's x402 facilitator on Channels, and warn that smart-account payers need far more resource fee than classic accounts. So OpenZeppelin is heading the same way, and the overlap is real. Leash is the x402 side: it decides per request (host, payee, per-payment and rolling caps, rate, solvency), keeps a ledger, checks the chain before a refund, and recovers lost paid answers. We see the two as complements. The production path we would take is Leash's policy in front of an OpenZeppelin smart account. The x402 Stellar scheme allows smart-account payers, but the TypeScript client ships only a signer for plain accounts; that signer is the missing piece.

**4. A payment succeeds but the response fails. How does the customer get value back?**
It depends on where it fails.

- **The seller's route fails.** Leash sellers use the official `@x402/express` middleware, which settles only after the route answered below 400. A failing route cancels the settlement, so nobody pays.
- **The answer is lost after settlement.** Leash resends the same signed payment with its x402 payment id, and the seller replays the stored answer. The chain settles a signed authorization once, so this is paid once. A run from a fresh clone shows it on testnet ([payment d72e5f60](https://stellar.expert/explorer/testnet/tx/d72e5f60c50198a82fcb45a3a2b940271574b24ed05ff2d92cc275f0d85d86c6), seller credited three times for three buys; [README](../README.md#when-the-paid-answer-is-lost)).
- **A third-party seller keeps the money and answers with an error.** Leash records the payment as settled from the chain, so the budget is right, but it cannot make that seller hand over the data. Encore402's own recovery protocol is not supported.

**10. What real losses has it prevented?**
None. Everything that moves money runs on testnet, and no one has run Leash with real funds. What we can show is refusals: the vault refusing draws over its caps (errors #5 and #6), and a theft attempt failing inside a ledger ([tx da0e7e29](https://stellar.expert/explorer/testnet/tx/da0e7e29193735f033cd6351a5603ec3c9b390a241f7ed3e9ea0addd17164efc)).

**7. The solvency rule ignores some costs. Which?**
The rule caps what an agent has spent through Leash, all time, at a seed float plus a share of its revenue ([src/core/policy.ts](../src/core/policy.ts)). Orbit Analyst uses a $0.10 float and half of the sales its ledger shows as settled. It leaves out:

- XLM network fees: the facilitator pays the x402 fee, and the agent pays 0.00087 XLM per vault draw ([benchmark](../README.md#what-it-costs-per-payment));
- hosting, model API bills, and people.

It is a cash rule for what passes through Leash, not a profit and loss statement.

## Cost, speed, operations

**11 and 12. What does Leash add to each payment, in cost and time?**
From `npm run bench` on testnet, five buys per row after a warm-up ([output](bench/2026-12-23.txt)):

| Agent | Median time per buy | Fee per buy |
|---|---|---|
| x402 only | 9.36 s | 0.0011653 XLM, paid by the facilitator |
| Leash | 10.11 s | the same |
| Leash with the vault | 14.92 s | the same, plus 0.0008733 XLM for the draw, paid by the agent (about $0.0001) |

- **Policy:** Leash's own decision takes 0.18 ms, and the gap between the first two rows is network noise (an earlier run had them reversed).
- **Vault:** it costs one more transaction per payment, so one more ledger, about 5.5 s.

These are testnet prices and a small sample.

**13. Can the SDK be installed from an empty project?**
Yes. In an empty folder, `npm install github:rizkyrakhman23/leash @stellar/stellar-sdk` took 320 s from a git URL, and 225 s from the packed tarball, on a 4-thread laptop. [`examples/first-decision.mjs`](../examples/first-decision.mjs) then ran: Leash refused a $0.50 call before signing. The part an agent builder writes is 16 lines of that example. CI packs the library, installs it in an empty project and runs that example on every push. It is not on npm.

**14. What about many workers?**
It depends on what they share.

- **Spend history:** the ledger is a JSONL file with one writer per process. Separate processes do not share their policy's rolling windows.
- **The vault cap:** it lives on chain, per agent key, so it holds whichever process draws.
- **What we recommend:** give each worker its own agent key with its own cap in the same vault. A vault already serves two agents with separate caps on testnet. The total deposit bounds them all.

What is not tested or built yet:

- concurrent draws from one key, which would compete for the account's sequence number;
- an organisation-wide cap across agents, other than the deposit itself;
- multi-process ledger locking, which is on the roadmap.

**18. What happens when the chain's data source is down?**
Leash fails closed on money:

- Without Soroban RPC there is no vault draw, so no payment.
- Without the facilitator there is no settlement, so no charge.
- When a paid call fails and Horizon cannot be read, the payment stays counted as spent; it is not refunded on a guess. If Horizon still has no answer after 10 minutes, the check stops and the payment stays spent.
- Orbit Analyst's data sources answer 502 when they fail, so x402 does not settle and nobody is charged.
- The daily mainnet report retries Horizon on 429 and 5xx. If it still fails, the job stops before committing, and the page keeps the last report with its date.

## Data and claims

**5. Why did Orbit Analyst sell reports built from random prices?**
Because the first version was a demo of the money flow, and the report was a stub: a random XLM price and a fixed paragraph. That was a fair criticism. Since 23 Dec the upstream seller serves real public data:

- the XLM/USDC order book and 24 h trades of the Stellar mainnet DEX;
- x402 settlements on mainnet.

A source that fails answers 502, so nobody is charged ([src/orbit/market.ts](../src/orbit/market.ts)). Reports sold before then carried the old content. Its customers are still our own scripts, so Orbit shows the mechanics, not demand.

**8. Why did payers with unknown funding count as independent?**
They should not have, and since 23 Dec they do not. A payer counts as independent only when its USDC is traced to an account other than the seller. Untraced payers are flagged `FUNDING_UNKNOWN` and reported apart, so the independent count is a lower bound. With this rule, 9 of the 12 sellers with two or more independent buyers have at least one who came back on another day, against 12 of 16 under the old rule. 207 payments (4.7%) come from 26 untraced payers ([update in the mainnet report](MAINNET_REPORT.md#update-23-dec-2026-a-stricter-count-of-independent-buyers)).

**9. Why does "self-generated" fall to about 12% without one seller?**
Because one seller dominates it. Across all 45 sellers, 39% of payments come from the seller itself or wallets it funded. 1,357 of those 1,723 payments went to a single seller, which only ever paid itself. At the other 44 sellers the share is 11.9%. The live report now shows both figures, because the single headline number hid this.

**19. What is the Observatory's false-positive rate?**
Not measured. There is no labelled set of honest and self-generated sellers to measure against. The signals are heuristics from public data, and the pages say so:

- Exchanges and wallets fund many users from one account, so merging payers by funder can undercount independent buyers.
- A seller testing its own API looks like self-generated traffic.

## If only one feature counted

**20. Which one feature deserves the prize?**
The allowance vault in front of x402 payments:

- **The setup:** the agent's wallet holds nothing, and each payment is drawn under a per-draw and daily cap that a contract enforces.
- **The proof:** `npm run demo:vault` runs from a fresh clone in about two minutes on testnet. It shows paid buys, refusals at the caps, a lost answer recovered and paid once, and a stolen key's draw failing inside a ledger.

OpenZeppelin's audited policy covers the on-chain cap for direct transfers. What Leash adds is the x402 path around it, and accounting that the chain backs. The vault is not audited.

## The gaps a review raised, and where each stands

| Gap | Status |
|---|---|
| The market is $12.92 | True; stated on the live report and in the README. |
| Similar spending policy exists | Answered above (3); OpenZeppelin is audited, Leash adds the x402 layer. |
| Protection claim too broad | Fixed 23 Dec: "a stolen key loses at most one day's cap", not "cannot overspend". |
| Customer paid but got no data | Fixed for lost answers (replay, paid once); a seller that keeps the money and errors is recorded truthfully, but no data comes back. |
| No independent adopter | Open. |
| Solvency leaves out costs | Scope stated above (7). |
| Demo does not prove every control | Live on testnet: the vault's two caps, the failed theft, the lost-answer replay, two `INSOLVENT` refusals, and a paid and a blocked call through MCP. Refusals by host, payee, rate limit, kill switch and approval threshold are unit-tested, not shown live. |
| Orbit does not prove demand | True. Its inputs are now real data; its customers are our scripts. |
| Observatory does not measure service quality | True: it measures who pays and who returns, not latency or correctness. |
| No cost/benefit benchmark | Cost measured (`npm run bench`); benefit (losses prevented) not measurable yet. |
| Positioning fragmented | README now opens on one user, the agent builder; the Observatory, Orbit and MCP are supporting pieces. |
| Stellar impact unmeasured | Open; the live report is the measurement tool we offer. |
| SDK not distribution-ready | Fixed: installs from git or a tarball into an empty project, checked in CI. Not on npm. |
| Ledger storage limited | Open: JSONL, one writer per process. |
| Main demo not easy in a browser | Partly: the Observatory and live report run in a browser; the vault demo needs Node, and a fresh-clone run is in the README step by step, with every transaction linked. |
| Seller reputation is heuristic | True; rate not measured (19). |
| No multi-agent organisation proof | Partly: one vault with two agents and separate caps on testnet; no organisation-wide cap. |
| Business-novelty claims too broad | Fixed 23 Dec: "proves agents can run as businesses" and "not seen elsewhere" removed. |
| External infrastructure dependency | Partly: a local facilitator removes the x402.org dependency; Soroban RPC and Horizon are still needed, and Leash fails closed without them (18). |
| No integration-time measurement | Partly: install times and 16 lines to a first decision; no study with outside developers. |
