# Allowance vault (tier 2)

A Soroban contract that caps what an agent key can draw from a treasury. The owner deposits one token (the USDC SAC), then configures a per-draw maximum and a UTC-daily cap per agent. Agents can only draw to themselves. The owner can revoke an agent instantly.

Status: written against `soroban-sdk = "30.1.0"`. Not audited. Testnet only.

## Verified on 22 Dec 2026

- `cargo test`: 12 of 12 tests pass.
- `stellar contract build` (stellar-cli 30.1.0): compiles to a 5,746 byte wasm, sha256 `d4b96a12a37d2aaaed9aa974dd394064b395dc4b3b355afbcdec71849a3ae657`. A copy is in `build/allowance_vault.wasm`.
- Deployed to Stellar testnet: contract `CCZHB7GT7FCVS7EX2IHLW5WVCJMZND6A3C4KOENGIPYQZOAV5K5CLDB2`, with the native XLM token contract `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` as the vault token (testnet XLM instead of USDC, to avoid needing a USDC trustline).
- Live run, owner `GC6QWTF3...GOS2RF`, agent `GBR2S5EO...WN6HBTQG`: deposit 5 XLM, set agent to 1 XLM per draw and 2 XLM per UTC day, two 1 XLM draws succeeded, a third 1 XLM draw failed with contract error #6 (daily cap), and a 5 XLM draw failed with error #5 (per-draw max). `spent_today` returned 2 XLM and the vault balance 3 XLM.
- Example transactions: init [7c12593f](https://stellar.expert/explorer/testnet/tx/7c12593f426ec4df30989e6bbe9190166f4f45f78d22693dc21eeb10f24adc83), set_agent [a6e61278](https://stellar.expert/explorer/testnet/tx/a6e612785ba1d68ce9cc2d0456ad8b686eb22ec407a52cea9f94a1cce4897b58).

Not claimed: the vault is not yet wired into the TypeScript policy engine, and it has had no external audit.

## Wired into Leash, with testnet USDC (22 Dec 2026)

A second instance holds testnet USDC and funds a real x402 agent: `CBFPTQWVSATOCVCZHOSG3LBUKX6PPKU4SHUBLX4EGCDU77LSKG4LP5SD` (owner/treasury `GBWHMMZCOBS2LSVBJDPKET4GBZYQUOOJUI44KGOR6ALXKHYCS3YJMFP6`, agent `GBEFFO2TMKWMJIPSV3JSAN4JTDTWU6YHKKPZ7QXSMYXINH3KSQWSIEJF`, $0.10 per draw, $0.12 per UTC day). Set up with `npm run setup:vault`: [code upload](https://stellar.expert/explorer/testnet/tx/9e69c752792334ac8fcfd0d314bbad84761b4684f9546a1c336b090715299ff9), [deploy](https://stellar.expert/explorer/testnet/tx/9e0990cf71792f70d367f2353fcff031ab6829d6ea0839f5020095a71f80e2eb), [init](https://stellar.expert/explorer/testnet/tx/dad61bd4e81d7fdd32de8d666b2260b10a6d8356af8cf4a188df8706ef8b2512), [set_agent](https://stellar.expert/explorer/testnet/tx/9ea6d2ab7ed517eaf593c615874a9f30bb5968d17a135033a8262abddac59821), [deposit $2](https://stellar.expert/explorer/testnet/tx/7d6156336abe0fb9820acc5b2d3410b57b4553cf0825ffa97f7abe8d5807f434).

`createLeash({ ..., vault })` draws each allowed payment from it before paying; `npm run demo:vault-pay` shows three paid buys, two buys refused by the contract (errors #5 and #6) and the same key failing to pay without Leash. The run and every transaction are in the [main README](../../README.md#on-chain-spend-limits-even-a-stolen-key-cannot-overspend).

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

The TypeScript client in `src/buyer/vault.ts` wraps these calls, and `demo/vault-demo.ts` runs the full prove-it sequence.

## Security model

- What it protects: if an agent key leaks, the loss is bounded by that agent's daily cap, not by the treasury balance.
- Agents can only draw to themselves; there is no function that lets an agent move funds anywhere else.
- Only the owner can set caps, revoke agents, and withdraw.
- All arithmetic is checked; every failure path returns a named error.
- What it does not protect: a leaked owner key, a compromised token contract, or an agent spending its full daily cap every day until revoked.
- One token per vault, fixed at `init`. Windows are UTC calendar days, not rolling windows.
- Unaudited. Testnet only.
