import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as feature from "../../src/modules/{{FEATURE}}/index.ts";

type Case = Readonly<{
  name: string;
  input: { name: string };
  expected: { name?: string; error?: string };
}>;

const file = new URL(
  "../../../contracts/test-vectors/example.json",
  import.meta.url,
);
const vector = JSON.parse(readFileSync(file, "utf8")) as { cases: Case[] };

const store: feature.ItemStore = {
  nextId: () => "item-1",
  save: () => Promise.resolve(),
};
const clock: feature.Clock = {
  now: () => new Date("2026-01-15T09:30:00.000Z"),
};

describe("the item name rule of contracts/test-vectors/example.json", () => {
  it.each(vector.cases)("$name", async ({ input, expected }) => {
    const result = feature.registerItem({ store, clock }, input);

    if (expected.error === "validation") {
      await expect(result).rejects.toBeInstanceOf(feature.ValidationError);
    } else {
      await expect(result).resolves.toMatchObject({ name: expected.name });
    }
  });
});
