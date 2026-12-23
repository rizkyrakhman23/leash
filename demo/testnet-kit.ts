import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import { fileURLToPath } from "node:url";

import {
  Address,
  BASE_FEE,
  Contract,
  Horizon,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import type express from "express";

/**
 * Shared by the zero-config testnet scripts (demo:vault, bench): Friendbot, classic and Soroban
 * transactions, and a local HTTP listener. Testnet only.
 */

export const NETWORK = "stellar:testnet";
export const PASSPHRASE = Networks.TESTNET;
export const RPC_URL = "https://soroban-testnet.stellar.org";
export const HORIZON_URL = "https://horizon-testnet.stellar.org";
export const TOKEN_CODE = "DEMOUSD";
export const WASM = fileURLToPath(new URL("../contracts/allowance-vault/build/allowance_vault.wasm", import.meta.url));

export const horizon = new Horizon.Server(HORIZON_URL);
export const server = new rpc.Server(RPC_URL);
export const txUrl = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const contractUrl = (id: string) => `https://stellar.expert/explorer/testnet/contract/${id}`;
export const accountUrl = (id: string) => `https://stellar.expert/explorer/testnet/account/${id}`;
export const dollars = (usd: number) => `$${usd.toFixed(2)}`;
export const fromAtomic = (atomic: string | bigint) => Number(atomic) / 1e7;
export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function describe(error: unknown): string {
  const codes = (error as { response?: { data?: { extras?: { result_codes?: unknown } } } }).response?.data?.extras?.result_codes;
  if (codes) {
    return `Horizon refused the transaction: ${JSON.stringify(codes)}`;
  }
  return (error instanceof Error ? error.message : String(error)).replace(/[\s:.]+$/, "");
}

export async function retry<T>(what: string, fn: () => Promise<T>, attempts = 5, delayMs = 3000): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      if (attempt >= attempts) {
        throw new Error(`${what}: ${describe(error)}`);
      }
      await sleep(delayMs);
    }
  }
}

export async function friendbot(address: string): Promise<void> {
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const res = await fetch(`https://friendbot.stellar.org/?addr=${address}`).catch(() => undefined);
    // A lost answer can still mean the account was funded, so look before asking again.
    if (res?.ok || (await horizon.loadAccount(address).then(() => true, () => false))) {
      return;
    }
    await sleep(4000 * attempt);
  }
  throw new Error("Friendbot, the testnet faucet, did not fund the first account. Run the demo again in a minute.");
}

/** One classic transaction, signed by its source and by the source of any operation in it. */
export async function classic(source: Keypair, ops: xdr.Operation[], cosigners: Keypair[] = []): Promise<string> {
  const account = await retry("loading the funding account", () => horizon.loadAccount(source.publicKey()));
  const builder = new TransactionBuilder(account, { fee: "10000", networkPassphrase: PASSPHRASE });
  for (const op of ops) {
    builder.addOperation(op);
  }
  const transaction = builder.setTimeout(120).build();
  transaction.sign(source, ...cosigners);
  try {
    return (await horizon.submitTransaction(transaction)).hash;
  } catch (error) {
    throw new Error(`The setup transaction failed. ${describe(error)}`);
  }
}

export async function confirmed(hash: string): Promise<rpc.Api.GetTransactionResponse> {
  for (let second = 0; second < 60; second += 1) {
    const result = await server.getTransaction(hash).catch(() => undefined);
    if (result && result.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) {
      return result;
    }
    await sleep(1000);
  }
  throw new Error(`Not confirmed after 60 seconds: ${txUrl(hash)}`);
}

/** One Soroban call, simulated, signed and confirmed. Returns its hash and return value. */
export async function soroban(source: Keypair, op: xdr.Operation): Promise<{ hash: string; value: unknown }> {
  const raw = new TransactionBuilder(await server.getAccount(source.publicKey()), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(op)
    .setTimeout(60)
    .build();
  // Right after a deploy, RPC can briefly fail to simulate a call to the new contract: retry.
  const prepared = await retry("simulating a Soroban call", () => server.prepareTransaction(raw));
  prepared.sign(source);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new Error(`The network refused a Soroban call: ${JSON.stringify(sent.errorResult)}`);
  }
  const result = await confirmed(sent.hash);
  if (result.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`A Soroban call failed: ${txUrl(sent.hash)}`);
  }
  return { hash: sent.hash, value: result.returnValue ? scValToNative(result.returnValue) : null };
}

export async function listen(app: express.Express): Promise<{ server: Server; url: string }> {
  const s = await new Promise<Server>((resolve, reject) => {
    const started = app.listen(0, (error?: Error) => (error ? reject(error) : resolve(started)));
    started.on("error", reject);
  });
  const address = s.address();
  return { server: s, url: `http://localhost:${typeof address === "object" && address ? address.port : 0}` };
}


/** Uploads the allowance vault's wasm, deploys a vault owned by `owner` and initialises it with `tokenId`. */
export async function deployVault(
  owner: Keypair,
  tokenId: string,
): Promise<{ vaultId: string; uploadHash: string; createHash: string; initHash: string }> {
  const upload = await soroban(owner, Operation.uploadContractWasm({ wasm: readFileSync(WASM) }));
  const created = await soroban(
    owner,
    Operation.createCustomContract({ address: new Address(owner.publicKey()), wasmHash: upload.value as Buffer, salt: randomBytes(32) }),
  );
  const vaultId = String(created.value);
  const init = await soroban(owner, new Contract(vaultId).call("init", new Address(owner.publicKey()).toScVal(), new Address(tokenId).toScVal()));
  return { vaultId, uploadHash: upload.hash, createHash: created.hash, initHash: init.hash };
}
