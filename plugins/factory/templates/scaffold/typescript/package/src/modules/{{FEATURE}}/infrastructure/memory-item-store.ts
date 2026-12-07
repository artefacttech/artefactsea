import { randomUUID } from "node:crypto";
import type { ItemStore } from "../application/ports.ts";
import type { Item } from "../domain/item.ts";

/** Keeps items in memory. Replace it with a database adapter when the module needs one. */
export class MemoryItemStore implements ItemStore {
  readonly #items = new Map<string, Item>();

  nextId(): string {
    return randomUUID();
  }

  save(item: Item): Promise<void> {
    this.#items.set(item.itemId, item);
    return Promise.resolve();
  }
}
