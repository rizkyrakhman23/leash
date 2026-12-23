#!/usr/bin/env node
import { readFileSync } from "node:fs";

import "dotenv/config";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { LeashDeniedError, createLeash } from "../index.js";
import type { Leash, LeashPolicy } from "../index.js";
import { JsonlStore } from "../store/jsonl-store.js";
import { buildReport } from "../observatory/report.js";
import { tokenBalance, vaultAgentAddress, vaultDraw, vaultNetworkPassphrase } from "../buyer/vault.js";
import { STELLAR_PUBNET, USDC_PUBNET_SAC, USDC_TESTNET_SAC } from "../constants.js";

/**
 * MCP server: lets any MCP-capable agent (Claude, Cursor, ...) pay x402 APIs on
 * Stellar under a Leash policy, and check any seller with the Observatory.
 *
 * Environment:
 *   LEASH_AGENT_SECRET  Stellar secret key of the agent wallet (never sent to the model)
 *   LEASH_POLICY_PATH   optional JSON file with a LeashPolicy; default is deliberately tight
 *   LEASH_LEDGER_PATH   optional ledger file, default data/ledger.mcp.jsonl
 *   LEASH_VAULT_CONTRACT_ID  optional allowance vault: each payment is drawn from it first, so its
 *                       on-chain caps apply even if this process or its policy is bypassed
 *   STELLAR_NETWORK     default stellar:testnet
 */

const network = process.env.STELLAR_NETWORK ?? "stellar:testnet";

const defaultPolicy: LeashPolicy = {
  version: 1,
  perPaymentMaxUsd: 0.05,
  limits: [{ window: "day", maxUsd: 0.5, scope: "agent" }],
  maxPaymentsPerMinute: 10,
};

function loadPolicy(): LeashPolicy {
  const path = process.env.LEASH_POLICY_PATH;
  if (!path) {
    return defaultPolicy;
  }
  return JSON.parse(readFileSync(path, "utf8")) as LeashPolicy;
}

const store = new JsonlStore(process.env.LEASH_LEDGER_PATH ?? "data/ledger.mcp.jsonl");
let leash: Leash | null = null;

function getLeash(): Leash {
  if (leash) {
    return leash;
  }
  const secretKey = process.env.LEASH_AGENT_SECRET;
  if (!secretKey) {
    throw new Error("LEASH_AGENT_SECRET is not set for this MCP server, so it cannot pay. Read-only tools still work.");
  }
  // Optional on-chain enforcement: every payment must first be funded by the allowance vault.
  const vaultId = process.env.LEASH_VAULT_CONTRACT_ID;
  const asset = network === STELLAR_PUBNET ? USDC_PUBNET_SAC : USDC_TESTNET_SAC;
  const vaultCfg = vaultId
    ? {
        rpcUrl: process.env.STELLAR_RPC_URL ?? (network === STELLAR_PUBNET ? "https://mainnet.sorobanrpc.com" : "https://soroban-testnet.stellar.org"),
        networkPassphrase: vaultNetworkPassphrase(network),
        contractId: vaultId,
      }
    : undefined;
  const vault = vaultCfg
    ? {
        asset,
        draw: (amountAtomic: string) => vaultDraw(vaultCfg, secretKey, amountAtomic),
        walletBalance: () => tokenBalance(vaultCfg, asset, vaultAgentAddress(secretKey)),
      }
    : undefined;
  leash = createLeash({ agentId: "mcp-agent", secretKey, network, policy: loadPolicy(), store, vault });
  return leash;
}

function text(value: unknown, isError = false) {
  return {
    content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
    isError,
  };
}

const server = new McpServer({ name: "leash-x402-stellar", version: "0.2.0" });

server.registerTool(
  "leash_fetch",
  {
    description:
      "Fetch a URL. If the server asks for x402 payment, pay it in USDC on Stellar, but only if the Leash spending policy allows it. Returns the response, or the exact policy rule that blocked the payment.",
    inputSchema: { url: z.string().url(), method: z.enum(["GET", "POST"]).default("GET") },
  },
  async ({ url, method }) => {
    try {
      const res = await getLeash().fetch(url, { method });
      const body = (await res.text()).slice(0, 4000);
      const paid = res.headers.get("PAYMENT-RESPONSE");
      let tx: string | undefined;
      if (paid) {
        try {
          tx = (JSON.parse(Buffer.from(paid, "base64").toString("utf8")) as { transaction?: string }).transaction;
        } catch {
          tx = undefined;
        }
      }
      // The vault draw that funded this payment, when on-chain enforcement is on.
      let fundingTxHash: string | undefined;
      if (tx && process.env.LEASH_VAULT_CONTRACT_ID) {
        const events = await store.list({ role: "buyer", agentId: "mcp-agent" });
        const settled = events.find((e) => e.type === "settled" && e.txHash === tx);
        fundingTxHash = events.find((e) => e.id === settled?.refId)?.fundingTxHash;
      }
      return text({ status: res.status, paid: Boolean(tx), txHash: tx, fundingTxHash, body }, !res.ok);
    } catch (error) {
      if (error instanceof LeashDeniedError) {
        return text({ blocked: true, code: error.code, rule: error.rule, message: error.message }, true);
      }
      return text(error instanceof Error ? error.message : String(error), true);
    }
  },
);

server.registerTool(
  "leash_status",
  {
    description: "Show how much this agent has spent under its Leash policy and the most recent payment decisions.",
    inputSchema: {},
  },
  async () => {
    try {
      const l = getLeash();
      const events = (await store.list({ role: "buyer" })).slice(-10).map((e) => ({
        type: e.type,
        usd: e.amountUsd,
        host: e.host,
        code: e.denyCode,
        tx: e.txHash,
      }));
      return text({ policy: l.getPolicy(), summary: await l.summary(), recent: events });
    } catch (error) {
      return text(error instanceof Error ? error.message : String(error), true);
    }
  },
);

server.registerTool(
  "observatory_report",
  {
    description:
      "Check the real repeat usage of an x402 seller address on Stellar from public chain data, with signals for self-funded or single-operator traffic. Use it before paying an unfamiliar API.",
    inputSchema: {
      address: z.string().regex(/^G[A-Z2-7]{55}$/),
      network: z.enum(["testnet", "pubnet"]).default("testnet"),
    },
  },
  async ({ address, network: net }) => {
    try {
      const r = await buildReport(address, net);
      return text({
        verdict: r.verdict,
        views: r.views,
        scan: r.scan,
        topPayers: r.payers.slice(0, 5).map((p) => ({ payer: p.payer, payments: p.payments, usd: p.usd, signals: p.flags.map((f) => f.code) })),
        caveats: r.caveats,
      });
    } catch (error) {
      return text(error instanceof Error ? error.message : String(error), true);
    }
  },
);

await server.connect(new StdioServerTransport());
