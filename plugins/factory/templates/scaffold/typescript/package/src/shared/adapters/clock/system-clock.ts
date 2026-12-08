/** The clock of the host. Only entrypoints import adapters from shared/adapters/. */
export const systemClock = Object.freeze({
  now: (): Date => new Date(),
});
