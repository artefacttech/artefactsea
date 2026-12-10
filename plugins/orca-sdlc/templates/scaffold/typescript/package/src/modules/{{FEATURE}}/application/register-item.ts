import { createItem, type Item } from "../domain/item.ts";
import type { Clock, ItemStore } from "./ports.ts";

export type RegisterItemInput = Readonly<{ name: string }>;

export type RegisterItemDeps = Readonly<{ store: ItemStore; clock: Clock }>;

/** Registers an item: checks the name, stamps the time and saves it. */
export async function registerItem(
  deps: RegisterItemDeps,
  input: RegisterItemInput,
): Promise<Item> {
  const item = createItem({
    itemId: deps.store.nextId(),
    name: input.name,
    createdAt: deps.clock.now().toISOString(),
  });
  await deps.store.save(item);
  return item;
}
