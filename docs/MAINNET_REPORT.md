# How much of x402 usage on Stellar mainnet comes back?

**Live version, updated every day: https://rizkyrakhman23.github.io/leash/live/**

This report reads every x402 settlement made through the **Built on Stellar (OpenZeppelin Channels)** facilitator on Stellar mainnet, straight from public Horizon, and scores every seller with the Leash Observatory. The figures below are from the run of 22 Dec 2026 (09:47 UTC). The live page and its data files ([`docs/live/`](live/)) move on from there.

## How the data is collected

- **Source:** every fee-bump transaction whose fee was paid by the facilitator's fee account `GA5SXMFJTUPTZRIEKM6XZLCYOZRMUEE6KGAHL3GXDBG64DYOUIWYIF3M`. That is the only mainnet facilitator account with public evidence in the tracker list we checked. A facilitator pays the fee of every settlement it submits, so its own history lists every payment it settled, for every seller. No seller list is needed and no seller is cut off at a scan limit.
- **What counts:** one successful contract call that moves one amount of Circle USDC (issuer `GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN`) from a payer to a seller. Tokens called "USDC" from other issuers are ignored.
- **Result:** 4,582 facilitator transactions read, 166 skipped because they did not move one Circle USDC amount. That leaves **4,416 settlements, $12.90, 45 sellers and 74 paying addresses, from 6 Mar to 22 Dec 2026.**
- **Repeat:** a payer counts as "returned" if it paid at least twice, on at least two different UTC days.
- **Independent buyers:** payers first funded by the same account are merged into one entity. Payers that are the seller, or were funded by the seller, are removed.

## Cross-check against an independent count

Another entry in this hackathon, [`stellar-x402-tracker`](https://github.com/charles98-deg/stellar-x402-tracker), publishes its own feed of the same facilitator, built with a different method. Its feed lists 4,415 USDC payments. **Every one of them is in our data, matched by transaction hash**, plus one payment newer than the feed. Its count of self-payments (1,658) is the same as ours. The 166 transactions we skip are the ones that feed labels as an unknown token.

## Findings

1. **Most sellers have one buyer or none.** Once seller-linked payers are removed, **29 of the 45 sellers have at most one independent buyer**: 20 have exactly one and 9 have none. Only **16 sellers have two or more** independent buyers, and 2 of those have five or more.
2. **Where there are several buyers, they tend to come back.** **12 of those 16 sellers** have at least one independent buyer that returned on another day.
3. **About 4 in 10 payments look self-generated.** **1,723 of the 4,416 payments (39.0%)** come from the seller itself or from accounts the seller funded. Most of these (1,658) are the seller paying its own address directly. Two sellers, with 1,357 and 292 payments, were paid only by themselves.
4. **Pooled repeat rate.** Of 71 independent buyer-seller pairs, **27 (38.0%)** returned on another day. A buyer is counted once for every seller it paid.

Activity is concentrated: the three busiest sellers account for 3,284 of the 4,416 payments (74%).

## Update, 23 Dec 2026: a stricter count of independent buyers

A review pointed out that a payer whose funding we could not trace was counted as independent. It no longer is. A payer now counts as independent only when its USDC is traced to an account other than the seller; untraced payers are reported apart (signal `FUNDING_UNKNOWN`), so the independent count is a lower bound. Rerun on the same settlements (4,420 payments, $12.92, to 23 Dec):

| | 22 Dec rule | 23 Dec rule |
|---|---:|---:|
| Sellers with at most one independent buyer | 29 of 45 | 33 of 45 |
| Sellers with several independent buyers that keep one | 12 of 16 | 9 of 12 |
| Independent buyer-seller pairs, of which returned | 71, 27 | 42, 22 |
| Payments from payers we could not trace | counted as independent | 207 (4.7%), from 26 payers |

The self-generated share is unchanged at 39%, and it hinges on one seller: 1,357 of the 1,723 self-generated payments went to a single seller, which only ever paid itself. At the other 44 sellers the share is 11.9%. The live page now shows both numbers.

## What this does not show

- **It is not all of x402 on Stellar.** One facilitator only. Other facilitators, and payments made without a facilitator, are missing.
- **The signals are heuristics.** "Funded by the seller" and "shared funder" suggest; they do not prove. A seller testing its own API from another wallet looks the same as fake traffic. Funders are looked up for the 30 biggest payers of each seller.
- **Returning is not the same as paying customers.** Many payers are probably developers testing endpoints. The average payment is about $0.003.
- **The sample is small.** 45 sellers and 71 independent buyer-seller pairs. Do not read precise rates into the percentages.

## Corrections we made along the way

We publish these because the point of the Observatory is that numbers can be checked.

1. **A loose rule over-counted.** Our first run counted "any USDC transfer shaped like x402" and reported $29,985 against about $13 in the public feed. The excess came from ordinary transfers whose fee the seller paid (one of about $29,800) and from fee accounts we could not identify. A seller-paid fee is no longer treated as a facilitator settlement, and there is a test for it.
2. **The first published version was incomplete.** Earlier on 22 Dec this report scanned each seller's newest 1,000 operations, using a seller list taken from the tracker feed. It found 3,438 payments, because six busy sellers were cut off. This version reads the facilitator's history directly, so it needs no outside seller list and has no scan limit. The direction of the findings did not change: self-generated share 39.3% then, 39.0% now; sellers with several independent buyers that keep one, 10 of 14 then, 12 of 16 now. The first version's data is kept in [`docs/mainnet-survey/`](mainnet-survey/).
3. **A filter of ours hid self-payments.** While building this version, one run dropped transfers where the payer is the seller, which would have hidden 1,658 self-payments and shown 2.4% self-generated traffic instead of 39%. The cross-check above caught it before publication. Those payments are now kept and flagged, and a test pins that.

## Reproduce

```bash
npm install
npx tsx scripts/live-report.mts docs/live
```

The first run reads the full facilitator history (a few thousand Horizon requests; Horizon refuses large pages for this account, so pages are small). Later runs read only what is new. A [GitHub Actions workflow](../.github/workflows/live-report.yml) runs it every day at 01:30 UTC and commits the result. Any single seller can also be checked in the [live Observatory](https://rizkyrakhman23.github.io/leash/observatory/), which reads any address on mainnet or testnet.
