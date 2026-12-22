# How much of x402 usage on Stellar mainnet comes back? A first measurement

Survey run on 22 Dec 2026 (08:26 UTC) with the Leash Observatory. Everything below is recomputed from the public Horizon API. The data files are in [`docs/mainnet-survey/`](mainnet-survey/) and the command to reproduce it is at the end.

## What we measured

- **Sellers:** 45 mainnet addresses that received x402-style USDC payments. We enumerated them from the open feed of another entry in this hackathon, [`stellar-x402-tracker`](https://github.com/charles98-deg/stellar-x402-tracker). Sellers that no one has paid through a known facilitator are not in the list.
- **Which payments count ("verified"):** a successful USDC transfer to the seller through one Soroban contract call, with the transaction fee paid by the documented **Built on Stellar (OpenZeppelin Channels)** facilitator account. That is the only mainnet facilitator account with public evidence in the tracker's list. Payments through any other facilitator are not counted here.
- **Result of the scan:** 3,438 payments, $12.10, between 6 Mar and 22 Dec 2026.
- **Repeat:** a payer counts as "repeat" if it paid at least twice on at least two different UTC days.
- **Independent entities:** payers that were first funded by the same account are merged into one entity, and payers that are the seller or were funded by the seller are removed.

## Findings

1. **Most sellers have one buyer.** 43 of the 45 sellers received at least one verified payment. Of those 43, **20 have exactly one independent paying entity** and **9 have none** once payers that are the seller or were funded by the seller are removed. Only **14 sellers have two or more independent entities** (2 of them have five or more).
2. **Where there are several buyers, many come back.** Of those 14 sellers, **10 have at least one independent entity that returned on another day.**
3. **About 4 in 10 payments look self-generated.** **1,352 of 3,438 payments (39.3%)** came from payers that are the seller itself or were funded by the seller (17 of 92 payer-seller pairs, 18.5%). The tracker measured self-payments separately, with a different method, over its own facilitator list and found 1,658 of 4,415 (37.6%). The two numbers are not the same thing, but they point the same way.
4. **Pooled repeat rate.** Across all 92 payer-seller pairs, 36 (39.1%) came back on another day. After merging shared funders and dropping seller-linked payers, 25 of 67 entity-seller pairs (37.3%) came back. Both figures count an entity once for every seller it paid.

The concentration is high: the three busiest sellers account for 2,330 of the 3,438 payments (68%), and two of them are paid by a single address.

## What this does not show

- **It is not all of x402 on Stellar.** Only one facilitator is verified. Other facilitators, and the sellers they serve, are missing.
- **Six sellers were scanned only up to their newest 1,000 operations.** Their counts are lower bounds (four of them differ from the tracker feed for that reason). Total volume is $12.10 against $12.90 in the tracker feed.
- **Signals are heuristics.** "Funded by the seller" and "shared funder" suggest, they do not prove. A seller testing its own API from another wallet looks the same as fake traffic.
- **Repeat is not retention of paying customers.** Many of these payers may be developers testing endpoints. Amounts are tiny (about $0.0035 per payment on average).
- **A small sample.** 45 sellers, 92 payer-seller pairs. Do not read a precise rate into the percentages.

## A correction we made along the way

The first run of this survey used a looser rule, "any USDC transfer shaped like x402". It reported $29,985 in revenue against about $13 in the public feed. The excess came from ordinary transfers (one of about $29,800) whose fee was paid by the seller itself, and from transactions of facilitators we could not identify. We tightened the rule (a seller-paid fee is not a facilitator settlement; there is a test for it) and added the verified-facilitator tier, which is the one used above. For comparison, the looser rule still gives a similar pooled repeat rate (41.0% over independent entities) but overstates payments and revenue, so we do not use it for volume.

## Reproduce

```bash
npm install
# sellers: docs/mainnet-survey/sellers.json (addresses), fee account of the Built on Stellar facilitator:
npx tsx scripts/mainnet-survey.mts verified docs/mainnet-survey/sellers.json out.json GA5SXMFJTUPTZRIEKM6XZLCYOZRMUEE6KGAHL3GXDBG64DYOUIWYIF3M
```

The per-seller table of this run is [`mainnet-survey/sellers-verified.csv`](mainnet-survey/sellers-verified.csv). Results move as new payments arrive, so a re-run will not match to the digit. You can also paste any seller into the [live Observatory](https://rizkyrakhman23.github.io/leash/observatory/), which uses the looser shape rule and says so in its notes.
