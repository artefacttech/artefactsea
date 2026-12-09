package unit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import modules.{{FEATURE}}.application.RegisterItem;
import modules.{{FEATURE}}.application.ports.ItemStore;
import modules.{{FEATURE}}.domain.Item;
import modules.{{FEATURE}}.domain.ValidationException;
import org.junit.jupiter.api.Test;

class RegisterItemTest {
    private static final Instant NOW = Instant.parse("2026-01-15T09:30:00Z");

    /** A fake of the ItemStore port: numbered ids, saved items kept in a list. */
    private static final class FakeItemStore implements ItemStore {
        final List<Item> saved = new ArrayList<>();
        private int count;

        @Override
        public String nextId() {
            count += 1;
            return "item-" + count;
        }

        @Override
        public void save(Item item) {
            saved.add(item);
        }
    }

    @Test
    void savesTheItemWithANewIdAndTheCurrentTime() {
        FakeItemStore store = new FakeItemStore();

        Item item = new RegisterItem(store, () -> NOW).execute("Blue chair");

        assertEquals(new Item("item-1", "Blue chair", NOW), item);
        assertEquals(List.of(item), store.saved);
    }

    @Test
    void rejectsAnEmptyNameAndSavesNothing() {
        FakeItemStore store = new FakeItemStore();

        assertThrows(ValidationException.class, () -> new RegisterItem(store, () -> NOW).execute("  "));
        assertTrue(store.saved.isEmpty());
    }
}
