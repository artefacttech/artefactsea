package modules.{{FEATURE}}.application.ports;

import java.time.Instant;

/** Tells the time. Use cases read it and pass the time to the domain. */
public interface Clock {
    Instant now();
}
