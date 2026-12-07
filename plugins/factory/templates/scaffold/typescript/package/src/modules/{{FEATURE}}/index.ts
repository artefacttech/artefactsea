// The public entry of this module. Other modules and entrypoints import only from here.
export type { Clock, ItemStore } from "./application/ports.ts";
export {
  registerItem,
  type RegisterItemDeps,
  type RegisterItemInput,
} from "./application/register-item.ts";
export type { Item } from "./domain/item.ts";
export { ValidationError } from "./domain/validation-error.ts";
export { MemoryItemStore } from "./infrastructure/memory-item-store.ts";
