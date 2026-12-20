import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { LedgerEvent, LedgerFilter, LedgerStore } from "../types.js";
import { applyFilter } from "./store.js";

export class JsonlStore implements LedgerStore {
  /** Malformed lines skipped by the most recent list() call. */
  skippedLines = 0;

  constructor(private readonly path: string) {}

  async append(event: LedgerEvent): Promise<void> {
    const dir = dirname(this.path);
    if (dir !== ".") {
      await mkdir(dir, { recursive: true });
    }
    await appendFile(this.path, JSON.stringify(event) + "\n", "utf8");
  }

  async list(filter?: LedgerFilter): Promise<LedgerEvent[]> {
    this.skippedLines = 0;
    let raw: string;
    try {
      raw = await readFile(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return [];
      }
      throw error;
    }

    const events: LedgerEvent[] = [];
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (trimmed === "") {
        continue;
      }
      try {
        events.push(JSON.parse(trimmed) as LedgerEvent);
      } catch {
        this.skippedLines += 1;
      }
    }
    return applyFilter(events, filter);
  }
}
