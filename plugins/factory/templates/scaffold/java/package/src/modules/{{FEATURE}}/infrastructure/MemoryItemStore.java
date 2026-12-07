package modules.{{FEATURE}}.infrastructure;

import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import modules.{{FEATURE}}.application.ports.ItemStore;
import modules.{{FEATURE}}.domain.Item;

/** Keeps items in memory. Replace it with a database adapter when the module needs one. */
public final class MemoryItemStore implements ItemStore {
    private final Map<String, Item> items = new ConcurrentHashMap<>();

    @Override
    public String nextId() {
        return UUID.randomUUID().toString();
    }

    @Override
    public void save(Item item) {
        items.put(item.itemId(), item);
    }
}
