import {
  Account,
  BASE_FEE,
  Contract,
  Keypair,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from "@stellar/stellar-sdk";

/**
 * TypeScript client for the allowance vault contract
 * (contracts/allowance-vault). This is the only file outside scripts/
 * allowed to import @stellar/stellar-sdk.
 */

export interface VaultConfig {
  rpcUrl: string;
  networkPassphrase: string;
  contractId: string;
}

export interface VaultAgentConfig {
  active: boolean;
  perDrawMaxAtomic: string;
  dailyCapAtomic: string;
}

function addressArg(address: string) {
  return nativeToScVal(address, { type: "address" });
}

function i128Arg(amountAtomic: string) {
  return nativeToScVal(BigInt(amountAtomic), { type: "i128" });
}

async function simulateRead(
  cfg: VaultConfig,
  method: string,
  args: ReturnType<typeof addressArg>[],
): Promise<unknown> {
  const server = new rpc.Server(cfg.rpcUrl);
  const contract = new Contract(cfg.contractId);
  // A throwaway source account is enough for simulation of read-only calls.
  const source = new Account(Keypair.random().publicKey(), "0");
  const tx = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: cfg.networkPassphrase,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();

  const simulation = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(simulation)) {
    throw new Error(`Vault ${method} simulation failed: ${simulation.error}`);
  }
  const retval = simulation.result?.retval;
  return retval ? scValToNative(retval) : null;
}

async function invoke(
  cfg: VaultConfig,
  secret: string,
  method: string,
  args: ReturnType<typeof addressArg>[],
): Promise<{ txHash: string }> {
  const server = new rpc.Server(cfg.rpcUrl);
  const keypair = Keypair.fromSecret(secret);
  const contract = new Contract(cfg.contractId);
  const account = await server.getAccount(keypair.publicKey());

  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: cfg.networkPassphrase,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(60)
    .build();

  const prepared = await server.prepareTransaction(tx);
  prepared.sign(keypair);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new Error(
      `Vault ${method} submission failed: ${JSON.stringify(sent.errorResult ?? sent.status)}`,
    );
  }

  const hash = sent.hash;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const result = await server.getTransaction(hash);
    if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return { txHash: hash };
    }
    if (result.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`Vault ${method} transaction failed on-chain: ${hash}`);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Vault ${method} transaction not confirmed after 30s: ${hash}`);
}

export async function vaultStatus(
  cfg: VaultConfig,
  agentAddress: string,
): Promise<{
  balanceAtomic: string;
  spentTodayAtomic: string;
  config: VaultAgentConfig | null;
}> {
  const balance = await simulateRead(cfg, "balance", []);
  const spent = await simulateRead(cfg, "spent_today", [
    addressArg(agentAddress),
  ]);
  const rawConfig = (await simulateRead(cfg, "get_agent", [
    addressArg(agentAddress),
  ])) as
    | { active: boolean; per_draw_max: bigint; daily_cap: bigint }
    | null
    | undefined;

  return {
    balanceAtomic: String(balance ?? 0),
    spentTodayAtomic: String(spent ?? 0),
    config: rawConfig
      ? {
          active: rawConfig.active,
          perDrawMaxAtomic: String(rawConfig.per_draw_max),
          dailyCapAtomic: String(rawConfig.daily_cap),
        }
      : null,
  };
}

export async function vaultDraw(
  cfg: VaultConfig,
  agentSecret: string,
  amountAtomic: string,
): Promise<{ txHash: string }> {
  const agent = Keypair.fromSecret(agentSecret).publicKey();
  return invoke(cfg, agentSecret, "draw", [
    addressArg(agent),
    i128Arg(amountAtomic),
  ]);
}

export async function vaultDeposit(
  cfg: VaultConfig,
  fromSecret: string,
  amountAtomic: string,
): Promise<{ txHash: string }> {
  const from = Keypair.fromSecret(fromSecret).publicKey();
  return invoke(cfg, fromSecret, "deposit", [
    addressArg(from),
    i128Arg(amountAtomic),
  ]);
}

export async function vaultSetAgent(
  cfg: VaultConfig,
  ownerSecret: string,
  agentAddress: string,
  perDrawMaxAtomic: string,
  dailyCapAtomic: string,
): Promise<{ txHash: string }> {
  return invoke(cfg, ownerSecret, "set_agent", [
    addressArg(agentAddress),
    i128Arg(perDrawMaxAtomic),
    i128Arg(dailyCapAtomic),
  ]);
}

/** Balance of a token contract (for example the USDC SAC) held by an address, in atomic units. */
export async function tokenBalance(cfg: VaultConfig, tokenContractId: string, holder: string): Promise<string> {
  const value = await simulateRead({ ...cfg, contractId: tokenContractId }, "balance", [addressArg(holder)]);
  return String(value ?? 0);
}

export function vaultAgentAddress(secret: string): string {
  return Keypair.fromSecret(secret).publicKey();
}

export function vaultNetworkPassphrase(network: string): string {
  return network === "stellar:pubnet"
    ? "Public Global Stellar Network ; September 2015"
    : "Test SDF Network ; September 2015";
}
