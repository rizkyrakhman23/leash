# Allowance vault (tier 2)

A Soroban contract that caps what an agent key can draw from a treasury. The owner deposits one token (the USDC SAC), then configures a per-draw maximum and a UTC-daily cap per agent. Agents can only draw to themselves. The owner can revoke an agent instantly.

Status: written against `soroban-sdk = "30.1.0"`. Compile and test status is stated in the project report; do not assume it has been audited or deployed.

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
