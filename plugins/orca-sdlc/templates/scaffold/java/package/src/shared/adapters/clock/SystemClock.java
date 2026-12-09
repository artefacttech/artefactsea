package shared.adapters.clock;

import java.time.Instant;

/** The clock of the host. Only entrypoints import adapters from shared/adapters/. */
public final class SystemClock {
    public Instant now() {
        return Instant.now();
    }
}
