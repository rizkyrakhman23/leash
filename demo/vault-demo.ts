import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import { fileURLToPath } from "node:url";

import {
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Horizon,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import express from "express";

import { createLeash, LeashDeniedError, vaultRefusalReason, type Leash } from "../src/buyer/leash-buyer.js";
import { tokenBalance, vaultDeposit, vaultDraw, vaultSetAgent, vaultStatus, type VaultConfig } from "../src/buyer/vault.js";
import { createX402Fetch } from "../src/buyer/x402-adapter.js";
import { usdToAtomic } from "../src/core/money.js";
import { buildSellerMiddleware, type RouteSpec } from "../src/seller/x402-adapter.js";
import { startLocalFacilitator } from "../src/server/local-facilitator.js";

/**
 * On-chain spend limits for an AI agent that pays x402 APIs, on Stellar testnet.
 * One command, nothing to set up: `npm run demo:vault`. About two minutes.
 *
 * Every account is new: Friendbot, the testnet faucet, funds the first, which creates the rest.
 * Testnet USDC needs a faucet you click by hand, so the run issues its own token, DEMOUSD, and
 * tells Leash to price it at $1 (`testnetUsdAssets`, honoured on testnet only). Then:
 *   1. The owner deploys the allowance vault (contracts/allowance-vault), lets the agent draw at
 *      most $0.10 at a time and $0.12 a day, and deposits $2.00. The agent wallet holds nothing.
 *   2. A local x402 seller (the official @x402/express middleware, settled on testnet by a local
 *      facilitator) sells three things. The agent buys five times through Leash. Leash's own
 *      policy is set loose on purpose, so every refusal comes from the contract. On the second
 *      buy the seller drops the connection right after it settles, so the paid answer is lost;
 *      Leash sends the same signed payment again and the seller replays the answer (payment-
 *      identifier extension). The chain shows one payment for it, not two.
 *   3. The agent key is stolen. The thief pays the seller without Leash (refused: the wallet is
 *      empty), then asks the vault for everything it holds and submits that draw straight to the
 *      network. The contract refuses it inside a ledger: a failed transaction anyone can look up.
 *   4. Balances are read back from the chain.
 * Nothing is read from .env and no file is written. No secret key is printed.
 */

const NETWORK = "stellar:testnet";
const PASSPHRASE = Networks.TESTNET;
const RPC_URL = "https://soroban-testnet.stellar.org";
const HORIZON_URL = "https://horizon-testnet.stellar.org";
const TOKEN_CODE = "DEMOUSD";
const PER_DRAW_USD = 0.1;
const DAILY_CAP_USD = 0.12;
const DEPOSIT_USD = 2;
const WASM = fileURLToPath(new URL("../contracts/allowance-vault/build/allowance_vault.wasm", import.meta.url));

const horizon = new Horizon.Server(HORIZON_URL);
const server = new rpc.Server(RPC_URL);
const txUrl = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
const contractUrl = (id: string) => `https://stellar.expert/explorer/testnet/contract/${id}`;
const accountUrl = (id: string) => `https://stellar.expert/explorer/testnet/account/${id}`;
const dollars = (usd: number) => `$${usd.toFixed(2)}`;
const fromAtomic = (atomic: string | bigint) => Number(atomic) / 1e7;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function describe(error: unknown): string {
  const codes = (error as { response?: { data?: { extras?: { result_codes?: unknown } } } }).response?.data?.extras?.result_codes;
  if (codes) {
    return `Horizon refused the transaction: ${JSON.stringify(codes)}`;
  }
  return (error instanceof Error ? error.message : String(error)).replace(/[\s:.]+$/, "");
}

async function retry<T>(what: string, fn: () => Promise<T>, attempts = 5, delayMs = 3000): Promise<T> {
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

async function friendbot(address: string): Promise<void> {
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
async function classic(source: Keypair, ops: xdr.Operation[], cosigners: Keypair[] = []): Promise<string> {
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

async function confirmed(hash: string): Promise<rpc.Api.GetTransactionResponse> {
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
async function soroban(source: Keypair, op: xdr.Operation): Promise<{ hash: string; value: unknown }> {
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

/**
 * What a thief holding the agent key can do without Leash: submit a draw to the network directly.
 * The thief takes the resources of a draw the contract would allow (one unit), puts in the amount it
 * wants, authorizes it with the stolen key and sends it. The contract runs inside a ledger and says no.
 */
async function stolenKeyDraw(
  vaultId: string,
  thief: Keypair,
  amountAtomic: bigint,
): Promise<{ answer: string; hash?: string; status: string; ledger?: number }> {
  const vault = new Contract(vaultId);
  const args = (amount: bigint) => [nativeToScVal(thief.publicKey(), { type: "address" }), nativeToScVal(amount, { type: "i128" })];
  const build = async (op: xdr.Operation) =>
    new TransactionBuilder(await server.getAccount(thief.publicKey()), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
      .addOperation(op)
      .setTimeout(60)
      .build();

  const ask = await server.simulateTransaction(await build(vault.call("draw", ...args(amountAtomic))));
  const answer = rpc.Api.isSimulationError(ask) ? vaultRefusalReason(new Error(ask.error)) : "the contract would allow it";

  const template = await server.simulateTransaction(await build(vault.call("draw", ...args(1n))));
  if (rpc.Api.isSimulationError(template)) {
    throw new Error(`Could not simulate a one-unit draw: ${template.error}`);
  }
  const call = new xdr.InvokeContractArgs({
    contractAddress: new Address(vaultId).toScAddress(),
    functionName: "draw",
    args: args(amountAtomic),
  });
  const auth = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call),
      subInvocations: [],
    }),
  });
  const raw = await build(Operation.invokeContractFunction({ contract: vaultId, function: "draw", args: args(amountAtomic), auth: [auth] }));
  // assembleTransaction keeps auth entries that are already present, so the stolen key's own stays.
  const attack = rpc.assembleTransaction(raw, template).build();
  attack.sign(thief);
  const sent = await server.sendTransaction(attack);
  if (sent.status === "ERROR") {
    return { answer, status: `refused by the network before reaching a ledger: ${JSON.stringify(sent.errorResult)}` };
  }
  const result = await confirmed(sent.hash);
  return { answer, hash: sent.hash, status: result.status, ledger: "ledger" in result ? result.ledger : undefined };
}

async function listen(app: express.Express): Promise<{ server: Server; url: string }> {
  const s = await new Promise<Server>((resolve, reject) => {
    const started = app.listen(0, (error?: Error) => (error ? reject(error) : resolve(started)));
    started.on("error", reject);
  });
  const address = s.address();
  return { server: s, url: `http://localhost:${typeof address === "object" && address ? address.port : 0}` };
}

/** Reads a settled payment back from Horizon: who paid whom, how much, in which token. */
async function readPayment(hash: string, issuer: string): Promise<{ from: string; to: string; amount: string } | null> {
  return retry(`reading ${hash.slice(0, 8)} from Horizon`, async () => {
    const res = await fetch(`${HORIZON_URL}/transactions/${hash}/operations`);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const body = (await res.json()) as {
      _embedded: { records: { asset_balance_changes?: { type: string; from?: string; to?: string; amount: string; asset_code?: string; asset_issuer?: string }[] }[] };
    };
    const change = body._embedded.records[0]?.asset_balance_changes?.find((c) => c.type === "transfer");
    if (!change || change.asset_code !== TOKEN_CODE || change.asset_issuer !== issuer || !change.from || !change.to) {
      return null;
    }
    return { from: change.from, to: change.to, amount: change.amount };
  });
}

async function buy(leash: Leash, url: string, title: string): Promise<void> {
  console.log(`\n  Buy ${title}`);
  try {
    const res = await leash.fetch(url);
    console.log(`    the seller answered HTTP ${res.status}`);
  } catch (error) {
    if (error instanceof LeashDeniedError) {
      console.log(`    REFUSED (${error.code}): ${describe(error)}. No money moved.`);
    } else {
      console.log(`    error: ${describe(error)}`);
    }
  }
}

async function main(): Promise<void> {
  const started = Date.now();
  console.log("Leash: on-chain spend limits for an AI agent that pays x402 APIs. Stellar testnet.");
  console.log("Nothing to configure: every account below is new. Friendbot funds the first, which creates the rest.\n");

  const issuer = Keypair.random();
  const owner = Keypair.random();
  const agent = Keypair.random();
  const seller = Keypair.random();
  const feePayer = Keypair.random();
  const token = new Asset(TOKEN_CODE, issuer.publicKey());
  const tokenId = token.contractId(PASSPHRASE);

  console.log("1. Accounts and a test dollar");
  await friendbot(issuer.publicKey());
  const setup = await classic(
    issuer,
    [
      Operation.createAccount({ destination: owner.publicKey(), startingBalance: "1000" }),
      Operation.createAccount({ destination: agent.publicKey(), startingBalance: "100" }),
      Operation.createAccount({ destination: seller.publicKey(), startingBalance: "10" }),
      Operation.createAccount({ destination: feePayer.publicKey(), startingBalance: "200" }),
      Operation.changeTrust({ asset: token, source: owner.publicKey() }),
      Operation.changeTrust({ asset: token, source: agent.publicKey() }),
      Operation.changeTrust({ asset: token, source: seller.publicKey() }),
      Operation.payment({ destination: owner.publicKey(), asset: token, amount: "100" }),
    ],
    [owner, agent, seller],
  );
  const sac = await soroban(issuer, Operation.createStellarAssetContract({ asset: token }));
  console.log(`   owner        ${owner.publicKey()}  funds the agent through the vault`);
  console.log(`   agent        ${agent.publicKey()}  the AI agent's key`);
  console.log(`   seller       ${seller.publicKey()}  an x402 API`);
  console.log(`   facilitator  ${feePayer.publicKey()}  settles x402 payments, pays their fees in XLM`);
  console.log(`   accounts, trustlines, 100 ${TOKEN_CODE} to the owner: ${txUrl(setup)}`);
  console.log(`   ${TOKEN_CODE} token contract ${tokenId}: ${txUrl(sac.hash)}`);

  console.log("\n2. The owner deploys the allowance vault");
  const upload = await soroban(owner, Operation.uploadContractWasm({ wasm: readFileSync(WASM) }));
  const created = await soroban(
    owner,
    Operation.createCustomContract({ address: new Address(owner.publicKey()), wasmHash: upload.value as Buffer, salt: randomBytes(32) }),
  );
  const vaultId = String(created.value);
  const init = await soroban(owner, new Contract(vaultId).call("init", new Address(owner.publicKey()).toScVal(), new Address(tokenId).toScVal()));
  const cfg: VaultConfig = { rpcUrl: RPC_URL, networkPassphrase: PASSPHRASE, contractId: vaultId };
  const limits = await vaultSetAgent(cfg, owner.secret(), agent.publicKey(), usdToAtomic(PER_DRAW_USD), usdToAtomic(DAILY_CAP_USD));
  const deposit = await vaultDeposit(cfg, owner.secret(), usdToAtomic(DEPOSIT_USD));
  console.log(`   vault ${vaultId}  ${contractUrl(vaultId)}`);
  console.log(`   code ${txUrl(upload.hash)}`);
  console.log(`   deployed ${txUrl(created.hash)}, init with ${TOKEN_CODE}: ${txUrl(init.hash)}`);
  console.log(`   the agent may draw ${dollars(PER_DRAW_USD)} at a time, ${dollars(DAILY_CAP_USD)} a day: ${txUrl(limits.txHash)}`);
  console.log(`   deposit ${dollars(DEPOSIT_USD)}: ${txUrl(deposit.txHash)}`);
  console.log(`   the agent wallet holds ${dollars(fromAtomic(await tokenBalance(cfg, tokenId, agent.publicKey())))}`);

  const facilitator = await startLocalFacilitator({ secretKey: feePayer.secret(), port: 0 });
  const price = (usd: number): RouteSpec["price"] => ({ amount: usdToAtomic(usd), asset: tokenId });
  const routes: Record<string, RouteSpec> = {
    "GET /research": { price: price(0.01), description: "A research note" },
    "GET /report": { price: price(0.05), description: "A market report" },
    "GET /premium": { price: price(0.75), description: "A premium dataset" },
  };
  const sellerSettled: string[] = [];
  const app = express();
  // Loses one paid answer on purpose: once the seller has settled, the connection is cut instead of
  // the response being sent. Everything before that, the settlement included, really happens.
  let loseNextAnswer = false;
  app.use((_req, res, next) => {
    if (loseNextAnswer) {
      const end = res.end.bind(res) as (...args: unknown[]) => express.Response;
      res.end = ((...args: unknown[]) => {
        if (loseNextAnswer && res.getHeader("payment-response")) {
          loseNextAnswer = false;
          res.socket?.destroy();
          return res;
        }
        return end(...args);
      }) as express.Response["end"];
    }
    next();
  });
  app.use(
    buildSellerMiddleware({
      network: NETWORK,
      payTo: seller.publicKey(),
      facilitatorUrl: facilitator.url,
      routes,
      onSettled: async (s) => {
        if (s.success && s.txHash) {
          sellerSettled.push(s.txHash);
        }
      },
    }),
  );
  for (const key of Object.keys(routes)) {
    const path = key.split(" ")[1];
    app.get(path, (_req, res) => {
      res.json({ item: path, note: "paid content" });
    });
  }
  const shop = await listen(app);

  try {
    console.log("\n3. The agent buys through Leash");
    console.log(`   A local x402 seller at ${shop.url}: /research $0.01, /report $0.05, /premium $0.75.`);
    console.log("   Leash's own policy allows up to $1.00 a payment here, so every refusal below is the contract's.");
    const paid: string[] = [];
    let paidUsd = 0;
    const leash = createLeash({
      agentId: `vault-demo-${agent.publicKey().slice(0, 6)}`,
      secretKey: agent.secret(),
      network: NETWORK,
      policy: { version: 1, perPaymentMaxUsd: 1, killSwitch: false },
      testnetUsdAssets: [tokenId],
      vault: {
        asset: tokenId,
        draw: (amountAtomic) => vaultDraw(cfg, agent.secret(), amountAtomic),
        walletBalance: () => tokenBalance(cfg, tokenId, agent.publicKey()),
      },
      onEvent: (e) => {
        if (e.type === "allowed" && e.fundingTxHash) {
          console.log(`    the vault paid ${dollars(e.amountUsd)} into the agent wallet: ${txUrl(e.fundingTxHash)}`);
        }
        if (e.type === "settled" && e.txHash) {
          paid.push(e.txHash);
          paidUsd += e.amountUsd;
          console.log(`    the agent paid the seller ${dollars(e.amountUsd)}: ${txUrl(e.txHash)}`);
          if (e.message) {
            console.log(`    the answer was lost: ${e.message}`);
          }
        }
        if (e.type === "failed") {
          console.log(`    the payment failed: ${e.message}`);
        }
      },
    });
    await buy(leash, `${shop.url}/research`, "/research for $0.01");
    loseNextAnswer = true;
    await buy(leash, `${shop.url}/report`, "/report for $0.05; the seller cuts the connection once, right after it settles");
    await buy(leash, `${shop.url}/premium`, `/premium for $0.75, above the ${dollars(PER_DRAW_USD)} the vault allows per draw`);
    await buy(leash, `${shop.url}/report`, "/report for $0.05, which brings today to $0.11");
    await buy(leash, `${shop.url}/report`, `/report for $0.05, which would bring today to $0.16, over the ${dollars(DAILY_CAP_USD)} daily cap`);
    await leash.flush();

    console.log("\n4. The agent key is stolen. The thief skips Leash.");
    console.log("\n  Pay the seller $0.05 straight from the agent wallet");
    // A thief configures the x402 client as it likes, so this one accepts DEMOUSD too: any refusal
    // here comes from the chain, not from a client-side check a thief could skip.
    const raw = createX402Fetch({
      secretKey: agent.secret(),
      network: NETWORK,
      hooks: { before: async () => undefined, failed: async () => {} },
      allowedAssets: [{ network: NETWORK, asset: tokenId }],
    });
    try {
      const res = await raw.fetch(`${shop.url}/report`);
      console.log(res.ok ? `    UNEXPECTED: HTTP ${res.status}, the payment went through` : `    refused: the seller answered HTTP ${res.status}, nothing was paid`);
    } catch (error) {
      const text = describe(error);
      console.log(
        /insufficient balance/i.test(text)
          ? `    refused: the agent wallet holds no ${TOKEN_CODE}, so simulating the transfer fails with "insufficient balance"`
          : `    refused: ${text.length > 240 ? `${text.slice(0, 240)}...` : text}`,
      );
    }

    const before = await vaultStatus(cfg, agent.publicKey());
    const everything = BigInt(before.balanceAtomic);
    console.log(`\n  Ask the vault for everything it holds, ${dollars(fromAtomic(everything))}, and submit the draw to the network`);
    const theft = await stolenKeyDraw(vaultId, agent, everything);
    console.log(`    the contract's answer: ${theft.answer}`);
    if (theft.hash && theft.status === rpc.Api.GetTransactionStatus.FAILED) {
      console.log(`    submitted anyway: FAILED in ledger ${theft.ledger}, nothing moved: ${txUrl(theft.hash)}`);
    } else if (theft.hash) {
      console.log(`    submitted anyway: ${theft.status} ${txUrl(theft.hash)}`);
    } else {
      console.log(`    submitted anyway: ${theft.status}`);
    }

    console.log("\n5. Read back from the chain");
    const after = await vaultStatus(cfg, agent.publicKey());
    const agentHolds = fromAtomic(await tokenBalance(cfg, tokenId, agent.publicKey()));
    const sellerHolds = fromAtomic(await tokenBalance(cfg, tokenId, seller.publicKey()));
    console.log(`   vault: holds ${dollars(fromAtomic(after.balanceAtomic))} of ${dollars(DEPOSIT_USD)}, the agent drew ${dollars(fromAtomic(after.spentTodayAtomic))} today`);
    console.log(`   agent wallet: ${dollars(agentHolds)}  ${accountUrl(agent.publicKey())}`);
    console.log(`   seller: received ${dollars(sellerHolds)}  ${accountUrl(seller.publicKey())}`);
    let fromAgent = 0;
    for (const hash of paid) {
      const payment = await readPayment(hash, issuer.publicKey());
      if (payment && payment.from === agent.publicKey() && payment.to === seller.publicKey()) {
        fromAgent += 1;
      }
    }
    const agreed = paid.length === sellerSettled.length && paid.every((h) => sellerSettled.includes(h));
    console.log(
      `   Horizon shows ${fromAgent} of ${paid.length} payments going from the agent to the seller in ${TOKEN_CODE}; ` +
        `the seller ${agreed ? "recorded the same transactions" : `recorded ${sellerSettled.length}`}.`,
    );
    console.log(
      Math.abs(sellerHolds - paidUsd) < 1e-7
        ? `   The seller holds exactly what the ${paid.length} settled buys cost, ${dollars(paidUsd)}: the buy whose answer was lost was paid once.`
        : `   UNEXPECTED: the seller holds ${dollars(sellerHolds)}, the settled buys cost ${dollars(paidUsd)}.`,
    );
    console.log(`\nDone in ${Math.round((Date.now() - started) / 1000)} s. Every link above is a Stellar testnet transaction or account.`);
  } finally {
    for (const s of [shop.server, facilitator.server]) {
      s.close();
      s.closeAllConnections();
    }
  }
}

main().catch((error: unknown) => {
  console.error(`\nThe demo stopped: ${describe(error)}`);
  console.error("Friendbot, RPC and Horizon on testnet are sometimes busy. Running it again usually works.");
  process.exitCode = 1;
});
