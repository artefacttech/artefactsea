import { systemClock } from "../../shared/adapters/clock/system-clock.ts";
import { loadConfig, type Config } from "../../shared/config/config.ts";
import { createLogger, type Logger } from "../../shared/logging/logger.ts";
import * as feature from "../../modules/{{FEATURE}}/index.ts";

/** The wired deployable: its config, its logger and its use cases. */
export type App = Readonly<{
  config: Config;
  logger: Logger;
  registerItem(input: feature.RegisterItemInput): Promise<feature.Item>;
}>;

/** Reads the config once and picks the adapters. */
export function compose(): App {
  const config = loadConfig();
  const logger = createLogger(config);
  const deps = { store: new feature.MemoryItemStore(), clock: systemClock };
  return {
    config,
    logger,
    registerItem: (input) => feature.registerItem(deps, input),
  };
}
