import { z } from "zod";

const environments = ["local", "test", "staging", "production"] as const;
const logLevels = ["debug", "info", "warn", "error"] as const;

const schema = z.object({
  {{PROD_UPPER}}_ENV: z.enum(environments),
  {{PROD_UPPER}}_SERVICE: z.string().min(1),
  {{PROD_UPPER}}_VERSION: z.string().min(1),
  {{PROD_UPPER}}_LOG_LEVEL: z.enum(logLevels).default("info"),
  {{PROD_UPPER}}_TIME_ZONE: z.string().min(1).default("UTC"),
});

/** The configuration of one deployable. */
export type Config = Readonly<{
  env: (typeof environments)[number];
  service: string;
  version: string;
  logLevel: (typeof logLevels)[number];
  timeZone: string;
}>;

/**
 * Reads and checks the environment variables of the deployable. The entrypoint
 * calls it once at start. A missing or bad value throws, so the process fails fast.
 */
export function loadConfig(): Config {
  const result = schema.safeParse({
    {{PROD_UPPER}}_ENV: process.env.{{PROD_UPPER}}_ENV,
    {{PROD_UPPER}}_SERVICE: process.env.{{PROD_UPPER}}_SERVICE,
    {{PROD_UPPER}}_VERSION: process.env.{{PROD_UPPER}}_VERSION,
    {{PROD_UPPER}}_LOG_LEVEL: process.env.{{PROD_UPPER}}_LOG_LEVEL,
    {{PROD_UPPER}}_TIME_ZONE: process.env.{{PROD_UPPER}}_TIME_ZONE,
  });
  if (!result.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(result.error)}`);
  }
  const values = result.data;
  return Object.freeze({
    env: values.{{PROD_UPPER}}_ENV,
    service: values.{{PROD_UPPER}}_SERVICE,
    version: values.{{PROD_UPPER}}_VERSION,
    logLevel: values.{{PROD_UPPER}}_LOG_LEVEL,
    timeZone: values.{{PROD_UPPER}}_TIME_ZONE,
  });
}
