package entrypoints.{{DEPLOYABLE_SNAKE}};

import modules.{{FEATURE}}.application.RegisterItem;
import modules.{{FEATURE}}.infrastructure.MemoryItemStore;
import shared.adapters.clock.SystemClock;
import shared.config.Config;

/** Wiring of the deployable: reads the config once and picks the adapters. */
public record Composition(Config config, RegisterItem registerItem) {

    public static Composition compose() {
        Config config = Config.load(System.getenv());
        SystemClock clock = new SystemClock();
        return new Composition(config, new RegisterItem(new MemoryItemStore(), clock::now));
    }
}
