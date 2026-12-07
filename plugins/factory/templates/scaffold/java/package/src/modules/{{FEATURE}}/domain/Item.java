package modules.{{FEATURE}}.domain;

import java.time.Instant;

/** A registered item. Domain values are immutable. */
public record Item(String itemId, String name, Instant createdAt) {
    private static final int MAX_NAME_LENGTH = 100;

    /** Builds an item from plain values. The caller passes the time: domain code reads no clock. */
    public static Item create(String itemId, String name, Instant createdAt) {
        String clean = name.strip();
        if (clean.isEmpty()) {
            throw new ValidationException("The name is empty.");
        }
        if (clean.length() > MAX_NAME_LENGTH) {
            throw new ValidationException("The name is longer than 100 characters.");
        }
        return new Item(itemId, clean, createdAt);
    }
}
