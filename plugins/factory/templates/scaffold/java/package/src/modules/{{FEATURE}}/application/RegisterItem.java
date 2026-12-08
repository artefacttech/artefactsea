package modules.{{FEATURE}}.application;

import modules.{{FEATURE}}.application.ports.Clock;
import modules.{{FEATURE}}.application.ports.ItemStore;
import modules.{{FEATURE}}.domain.Item;

/** Use case: registers an item. It checks the name, stamps the time and saves it. */
public final class RegisterItem {
    private final ItemStore store;
    private final Clock clock;

    public RegisterItem(ItemStore store, Clock clock) {
        this.store = store;
        this.clock = clock;
    }

    public Item execute(String name) {
        Item item = Item.create(store.nextId(), name, clock.now());
        store.save(item);
        return item;
    }
}
