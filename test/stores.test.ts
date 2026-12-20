import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { STELLAR_TESTNET, USDC_TESTNET_SAC } from "../src/constants.js";
import { JsonlStore } from "../src/store/jsonl-store.js";
import { MemoryStore } from "../src/store/memory-store.js";
import { newEventId } from "../src/store/store.js";
import type { LedgerEvent } from "../src/types.js";

let seq = 0;
function event(overrides: Partial<LedgerEvent> = {}): LedgerEvent {
  seq += 1;
  return {
    id: `event-${seq}`,
    ts: 1_000 + seq,
    type: "allowed",
    role: "buyer",
    agentId: "agent-a",
    url: "https://api.example.com/report",
    host: "api.example.com",
    method: "GET",
    network: STELLAR_TESTNET,
    asset: USDC_TESTNET_SAC,
    amountAtomic: "10000",
    amountUsd: 0.001,
    payTo: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    source: "live",
    ...overrides,
  };
}

describe("newEventId", () => {
  it("produces unique ids for the same timestamp", () => {
    const ids = new Set(Array.from({ length: 100 }, () => newEventId(1234)));
    expect(ids.size).toBe(100);
    expect([...ids][0]).toMatch(/^1234-/);
  });
});

describe("MemoryStore", () => {
  it("roundtrips append and list, sorted by ts", async () => {
    const store = new MemoryStore();
    const later = event({ ts: 2000 });
    const earlier = event({ ts: 1000 });
    await store.append(later);
    await store.append(earlier);
    const listed = await store.list();
    expect(listed.map((e) => e.id)).toEqual([earlier.id, later.id]);
  });

  it("applies filter combinations", async () => {
    const store = new MemoryStore();
    await store.append(event({ ts: 1000, agentId: "agent-a", type: "allowed" }));
    await store.append(event({ ts: 2000, agentId: "agent-b", type: "allowed" }));
    await store.append(event({ ts: 3000, agentId: "agent-a", type: "denied" }));
    await store.append(
      event({ ts: 4000, agentId: "agent-a", type: "settled", role: "seller", source: "simulated" }),
    );

    expect(await store.list({ agentId: "agent-a" })).toHaveLength(3);
    expect(await store.list({ agentId: "agent-a", type: "allowed" })).toHaveLength(1);
    expect(await store.list({ sinceMs: 2000, untilMs: 3000 })).toHaveLength(2);
    expect(await store.list({ role: "seller", source: "simulated" })).toHaveLength(1);
    expect(await store.list({ agentId: "nobody" })).toHaveLength(0);
  });
});

describe("JsonlStore", () => {
  let dir: string;
  let path: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "leash-store-"));
    path = join(dir, "nested", "ledger.jsonl");
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("returns an empty list when the file does not exist", async () => {
    const store = new JsonlStore(path);
    expect(await store.list()).toEqual([]);
    expect(store.skippedLines).toBe(0);
  });

  it("creates parent directories and roundtrips events", async () => {
    const store = new JsonlStore(path);
    const first = event({ ts: 1000 });
    const second = event({ ts: 2000, type: "settled", txHash: "abc123" });
    await store.append(first);
    await store.append(second);

    const reopened = new JsonlStore(path);
    const listed = await reopened.list();
    expect(listed).toEqual([first, second]);
  });

  it("tolerates blank and corrupted lines and counts them", async () => {
    const store = new JsonlStore(path);
    const good = event({ ts: 1000 });
    await store.append(good);
    await appendFile(path, "\nthis is not json\n{\"broken\":\n", "utf8");
    const alsoGood = event({ ts: 2000 });
    await store.append(alsoGood);

    const listed = await store.list();
    expect(listed.map((e) => e.id)).toEqual([good.id, alsoGood.id]);
    expect(store.skippedLines).toBe(2);
  });
});

describe("store parity", () => {
  it("both stores return identical results for the same input", async () => {
    const dir = await mkdtemp(join(tmpdir(), "leash-parity-"));
    try {
      const events = [
        event({ ts: 3000, agentId: "agent-b", type: "denied" }),
        event({ ts: 1000, agentId: "agent-a", type: "allowed" }),
        event({ ts: 2000, agentId: "agent-a", type: "settled", role: "seller" }),
        event({ ts: 4000, agentId: "agent-a", type: "allowed", source: "simulated" }),
      ];
      const memory = new MemoryStore();
      const jsonl = new JsonlStore(join(dir, "ledger.jsonl"));
      for (const e of events) {
        await memory.append(e);
        await jsonl.append(e);
      }

      const filters = [
        undefined,
        { agentId: "agent-a" },
        { type: "allowed" as const },
        { sinceMs: 2000, untilMs: 3000 },
        { role: "seller" as const, source: "live" as const },
      ];
      for (const filter of filters) {
        expect(await jsonl.list(filter)).toEqual(await memory.list(filter));
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
