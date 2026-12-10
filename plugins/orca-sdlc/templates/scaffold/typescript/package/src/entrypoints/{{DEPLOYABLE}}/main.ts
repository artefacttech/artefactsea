import { exceptionFields } from "../../shared/logging/logger.ts";
import { compose } from "./composition.ts";

/** Starts the deployable. Add the HTTP server, consumer or job loop here. */
function main(): void {
  const app = compose();
  app.logger.log("info", "service.started", `${app.config.service} started`);
}

// Catch once, log with the standard fields, and exit non-zero so the host restarts or retries.
try {
  main();
} catch (error: unknown) {
  const line = {
    ts: new Date().toISOString(),
    level: "error",
    msg: "{{DEPLOYABLE}} failed to start",
    event: "service.failed",
    service: "{{DEPLOYABLE}}",
    ...exceptionFields(error),
  };
  process.stdout.write(`${JSON.stringify(line)}\n`);
  process.exitCode = 1;
}
