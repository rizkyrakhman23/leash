# Allowance vault (tier 2)

A Soroban contract that caps what an agent key can draw from a treasury. The owner deposits one token (the USDC SAC), then configures a per-draw maximum and a UTC-daily cap per agent. Agents can only draw to themselves. The owner can revoke an agent instantly.

Status: written against `soroban-sdk = "30.1.0"`. Not audited. Testnet only.

## Current version (deployed 22 Dec 2026, 19:18 UTC)

Storage: the instance (owner, token) and one persistent record per agent, holding its caps, whether it is active, and what it drew on the current UTC day. A draw rewrites that record; it never creates a new entry.

- `cargo test`: 14 of 14 tests pass, including `a_new_day_adds_no_storage_entry` (counts the vault's ledger entries before and after a draw on a new UTC day) and `changing_caps_keeps_todays_spend`.
- `stellar contract build` (stellar-cli 30.1.0): compiles to a 6,695 byte wasm, sha256 `114c5fb2f283a71d8c9546db3940d761d2ac65ba4e784c370d7226b86a53a429`. A copy is in `build/allowance_vault.wasm`.
- Deployed to testnet with `npm run setup:vault` as `CARTTX2PFE4GIX2DSFDKPZIF5QKEYU5E6VZOLMLX24US4GSYTKZYETB3`, holding testnet USDC (owner/treasury `GBWHMMZCOBS2LSVBJDPKET4GBZYQUOOJUI44KGOR6ALXKHYCS3YJMFP6`; agent `GBEFFO2TMKWMJIPSV3JSAN4JTDTWU6YHKKPZ7QXSMYXINH3KSQWSIEJF` at $0.10 per draw and $0.12 per UTC day; agent `GBJXP4NYNYDVNBGNFHF74AYPSKCJABH6HZV4CCNFUYN4KPBSHFSHKEMV` at $0.02 and $0.02): [code upload](https://stellar.expert/explorer/testnet/tx/92a0160f42e0725cf482eda01012a66c1e6b055a84d52f07122dbe3c7dbc2db8), [deploy](https://stellar.expert/explorer/testnet/tx/ff39976f8bb6f6751814d77f1a7f0bcdc10eb061294704e69499a819c86c2f92), [init](https://stellar.expert/explorer/testnet/tx/1b260afe565f9732fdbe6174b5d240b9d4a11ae95428374aad167b23d7eaf40b), [set_agent](https://stellar.expert/explorer/testnet/tx/1295fff798cd751eec5fc1e7bdd9402872ae09f2147721ebb35916f0091d6cb4), [set_agent, second agent](https://stellar.expert/explorer/testnet/tx/d3d1fd3c2a83c61056da5431459e6f787b5f031254f50c5533e43f92f21c6088), [deposit $2](https://stellar.expert/explorer/testnet/tx/d0b547788b8bce85966db74d7b2513b9f7b50256799c3dd39298c48f5ce298f8).
- `createLeash({ ..., vault })` draws each allowed payment from it before paying. `npm run demo:vault-pay` shows three paid buys, two buys refused by the contract (errors #5 and #6) and the same key failing to pay without Leash; the run and every transaction are in the [main README](../../README.md#on-chain-spend-limits-a-stolen-key-takes-at-most-the-daily-cap).
- Rent, read from each transaction's metadata (`rent_fee_charged`): each of the three draws in that run charged 0.

## Why the first version was replaced

The first version stored each agent's daily total under a new persistent key, `Spent(agent, day)`. So every UTC day each agent created one more entry, and a new Soroban entry pays rent up front for its whole lifetime (30 days here). On testnet the first draw of the day paid 5.69 XLM of rent at 11:18 UTC on 22 Dec 2026 ([draw](https://stellar.expert/explorer/testnet/tx/4f40ddecef3df55f9f7c5a200792a3e75e4f89b59a6c3eab0313885ef99944c7)). Testnet rent moves a lot: a comparable new entry, the `set_agent` above, cost 0.06 XLM at 19:18 UTC the same day. The daily total now lives in the agent's record (`day`, `spent`), and `set_agent` keeps it when the owner changes caps. Rent is still paid when an existing entry's lifetime is topped up, which for the vault's own entries happens when fewer than about 15 days remain.

The first USDC instance was emptied with `withdraw` ([tx](https://stellar.expert/explorer/testnet/tx/76cb6e08b9e9d656206a7103960b90d658618a9eee111605a6cdbd29a880d7ef)) and left on chain, so its links keep working.

## First version (22 Dec 2026)

- `cargo test`: 12 of 12 tests pass.
- `stellar contract build` (stellar-cli 30.1.0): compiled to a 5,746 byte wasm, sha256 `d4b96a12a37d2aaaed9aa974dd394064b395dc4b3b355afbcdec71849a3ae657` (in git history; `build/` now holds the current version).
- Deployed to Stellar testnet: contract `CCZHB7GT7FCVS7EX2IHLW5WVCJMZND6A3C4KOENGIPYQZOAV5K5CLDB2`, with the native XLM token contract `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` as the vault token (testnet XLM instead of USDC, to avoid needing a USDC trustline).
- Live run, owner `GC6QWTF3...GOS2RF`, agent `GBR2S5EO...WN6HBTQG`: deposit 5 XLM, set agent to 1 XLM per draw and 2 XLM per UTC day, two 1 XLM draws succeeded, a third 1 XLM draw failed with contract error #6 (daily cap), and a 5 XLM draw failed with error #5 (per-draw max). `spent_today` returned 2 XLM and the vault balance 3 XLM.
- Example transactions: init [7c12593f](https://stellar.expert/explorer/testnet/tx/7c12593f426ec4df30989e6bbe9190166f4f45f78d22693dc21eeb10f24adc83), set_agent [a6e61278](https://stellar.expert/explorer/testnet/tx/a6e612785ba1d68ce9cc2d0456ad8b686eb22ec407a52cea9f94a1cce4897b58).

At that point the vault was not yet wired into the TypeScript policy engine. It has had no external audit.

### First USDC instance, wired into Leash (22 Dec 2026, now emptied)

An instance holding testnet USDC funded a real x402 agent: `CBFPTQWVSATOCVCZHOSG3LBUKX6PPKU4SHUBLX4EGCDU77LSKG4LP5SD` (owner/treasury `GBWHMMZCOBS2LSVBJDPKET4GBZYQUOOJUI44KGOR6ALXKHYCS3YJMFP6`, agent `GBEFFO2TMKWMJIPSV3JSAN4JTDTWU6YHKKPZ7QXSMYXINH3KSQWSIEJF`, $0.10 per draw, $0.12 per UTC day). Set up with `npm run setup:vault`: [code upload](https://stellar.expert/explorer/testnet/tx/9e69c752792334ac8fcfd0d314bbad84761b4684f9546a1c336b090715299ff9), [deploy](https://stellar.expert/explorer/testnet/tx/9e0990cf71792f70d367f2353fcff031ab6829d6ea0839f5020095a71f80e2eb), [init](https://stellar.expert/explorer/testnet/tx/dad61bd4e81d7fdd32de8d666b2260b10a6d8356af8cf4a188df8706ef8b2512), [set_agent](https://stellar.expert/explorer/testnet/tx/9ea6d2ab7ed517eaf593c615874a9f30bb5968d17a135033a8262abddac59821), [deposit $2](https://stellar.expert/explorer/testnet/tx/7d6156336abe0fb9820acc5b2d3410b57b4553cf0825ffa97f7abe8d5807f434).

It ran the same `npm run demo:vault-pay` at 11:18 UTC, with the same result: three paid buys, two refused by the contract, and the same key failing to pay without Leash.

## Build and test

```bash
cd contracts/allowance-vault
cargo test
stellar contract build
```

## Deploy to testnet

```bash
stellar contract deploy \
  --wasm target/wasm32v1-none/release/allowance_vault.wasm \
  --source-account <OWNER_KEY> \
  --network testnet
```

Then initialize with the owner address and the testnet USDC SAC
(`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`):

```bash
stellar contract invoke \
  --id <VAULT_CONTRACT_ID> \
  --source-account <OWNER_KEY> \
  --network testnet \
  -- init --owner <OWNER_ADDRESS> --token CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA
```

## Example calls

Amounts are atomic USDC units (7 decimals), so 0.5 USDC is `5000000`.

```bash
# Owner: cap an agent at 0.5 USDC per draw, 1 USDC per UTC day
stellar contract invoke --id <VAULT_CONTRACT_ID> --source-account <OWNER_KEY> --network testnet \
  -- set_agent --agent <AGENT_ADDRESS> --per_draw_max 5000000 --daily_cap 10000000

# Owner: deposit 3 USDC
stellar contract invoke --id <VAULT_CONTRACT_ID> --source-account <OWNER_KEY> --network testnet \
  -- deposit --from <OWNER_ADDRESS> --amount 30000000

# Agent: draw 0.4 USDC (signs with its own key)
stellar contract invoke --id <VAULT_CONTRACT_ID> --source-account <AGENT_KEY> --network testnet \
  -- draw --agent <AGENT_ADDRESS> --amount 4000000

# Owner: revoke an agent instantly
stellar contract invoke --id <VAULT_CONTRACT_ID> --source-account <OWNER_KEY> --network testnet \
  -- revoke --agent <AGENT_ADDRESS>
```

The TypeScript client in `src/buyer/vault.ts` wraps these calls. `npm run demo:vault` (`demo/vault-demo.ts`) runs the full sequence with nothing set up: it deploys this wasm with a self-issued test token, pays through Leash, and submits an over-cap draw straight to the network to show the contract refusing it inside a ledger.

## Security model

- What it protects: if an agent key leaks, the loss is bounded by that agent's daily cap, not by the treasury balance.
- Agents can only draw to themselves; there is no function that lets an agent move funds anywhere else.
- Only the owner can set caps, revoke agents, and withdraw.
- All arithmetic is checked; every failure path returns a named error.
- What it does not protect: a leaked owner key, a compromised token contract, or an agent spending its full daily cap every day until revoked.
- One token per vault, fixed at `init`. Windows are UTC calendar days, not rolling windows.
- Storage is the instance plus one record per agent; a draw never creates an entry.
- Unaudited. Testnet only.
