import type { Config } from "../config/config.ts";

export type LogLevel = Config["logLevel"];

export type LogFields = Readonly<Record<string, unknown>>;

export type Logger = Readonly<{
  log(level: LogLevel, event: string, msg: string, fields?: LogFields): void;
}>;

const rank: Readonly<Record<LogLevel, number>> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

/**
 * Writes one JSON object per line to stdout with the standard fields. The
 * OpenTelemetry SDK adds trace_id, span_id and trace_flags once an entrypoint
 * installs it.
 */
export function createLogger(config: Config): Logger {
  return {
    log(level, event, msg, fields = {}) {
      if (rank[level] < rank[config.logLevel]) {
        return;
      }
      const line = {
        ts: new Date().toISOString(),
        level,
        msg,
        event,
        service: config.service,
        env: config.env,
        version: config.version,
        ...fields,
      };
      process.stdout.write(`${JSON.stringify(line)}\n`);
    },
  };
}

/** The exception fields of the OpenTelemetry semantic conventions. */
export function exceptionFields(error: unknown): LogFields {
  if (error instanceof Error) {
    return {
      "exception.type": error.name,
      "exception.message": error.message,
      "exception.stacktrace": error.stack ?? "",
    };
  }
  return {
    "exception.type": typeof error,
    "exception.message": JSON.stringify(error),
  };
}
