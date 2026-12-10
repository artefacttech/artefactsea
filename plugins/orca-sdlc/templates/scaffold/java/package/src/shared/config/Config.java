package shared.config;

import java.util.Map;

/** The configuration of one deployable. A missing value fails at start. */
public record Config(String env, String service, String version, String logLevel, String timeZone) {

    /** Reads the {{PROD_UPPER}}_ variables once at start. */
    public static Config load(Map<String, String> environment) {
        return new Config(
                required(environment, "{{PROD_UPPER}}_ENV"),
                required(environment, "{{PROD_UPPER}}_SERVICE"),
                required(environment, "{{PROD_UPPER}}_VERSION"),
                environment.getOrDefault("{{PROD_UPPER}}_LOG_LEVEL", "info"),
                environment.getOrDefault("{{PROD_UPPER}}_TIME_ZONE", "UTC"));
    }

    private static String required(Map<String, String> environment, String name) {
        String value = environment.get(name);
        if (value == null || value.isBlank()) {
            throw new IllegalStateException("Missing environment variable " + name);
        }
        return value;
    }
}
