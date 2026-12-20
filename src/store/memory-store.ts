import type { LedgerEvent, LedgerFilter, LedgerStore } from "../types.js";
import { applyFilter } from "./store.js";

export class MemoryStore implements LedgerStore {
  private events: LedgerEvent[] = [];

  async append(event: LedgerEvent): Promise<void> {
    this.events.push({ ...event });
  }

  async list(filter?: LedgerFilter): Promise<LedgerEvent[]> {
    return applyFilter(
      this.events.map((event) => ({ ...event })),
      filter,
    );
  }
}
