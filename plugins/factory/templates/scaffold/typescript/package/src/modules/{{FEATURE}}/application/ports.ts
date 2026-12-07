import type { Item } from "../domain/item.ts";

/** Stores items. One store per aggregate, with its queries inside it. */
export interface ItemStore {
  nextId(): string;
  save(item: Item): Promise<void>;
}

/** Tells the time. Use cases read it and pass the time to the domain. */
export interface Clock {
  now(): Date;
}
