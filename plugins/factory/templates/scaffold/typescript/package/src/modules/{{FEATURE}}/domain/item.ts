import { ValidationError } from "./validation-error.ts";

const MAX_NAME_LENGTH = 100;

/** A registered item. Domain values are immutable. */
export type Item = Readonly<{
  itemId: string;
  name: string;
  createdAt: string;
}>;

/**
 * Builds an item from plain values. The caller passes the time: domain code
 * reads no clock and no environment.
 */
export function createItem(input: Item): Item {
  const name = input.name.trim();
  if (name.length === 0) {
    throw new ValidationError("The name is empty.");
  }
  if (name.length > MAX_NAME_LENGTH) {
    throw new ValidationError("The name is longer than 100 characters.");
  }
  return Object.freeze({ ...input, name });
}
