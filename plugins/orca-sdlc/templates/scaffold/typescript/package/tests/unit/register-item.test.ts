import { describe, expect, it } from "vitest";
import * as feature from "../../src/modules/{{FEATURE}}/index.ts";

/** A fake of the ItemStore port: numbered ids, saved items kept in a list. */
class FakeItemStore implements feature.ItemStore {
  readonly saved: feature.Item[] = [];
  #count = 0;

  nextId(): string {
    this.#count += 1;
    return `item-${String(this.#count)}`;
  }

  save(item: feature.Item): Promise<void> {
    this.saved.push(item);
    return Promise.resolve();
  }
}

const clock: feature.Clock = {
  now: () => new Date("2026-01-15T09:30:00.000Z"),
};

describe("registerItem", () => {
  it("saves the item with a new id and the current time", async () => {
    const store = new FakeItemStore();

    const item = await feature.registerItem(
      { store, clock },
      { name: "Blue chair" },
    );

    expect(item).toEqual({
      itemId: "item-1",
      name: "Blue chair",
      createdAt: "2026-01-15T09:30:00.000Z",
    });
    expect(store.saved).toEqual([item]);
  });

  it("rejects an empty name and saves nothing", async () => {
    const store = new FakeItemStore();

    const result = feature.registerItem({ store, clock }, { name: "  " });

    await expect(result).rejects.toBeInstanceOf(feature.ValidationError);
    expect(store.saved).toEqual([]);
  });
});
