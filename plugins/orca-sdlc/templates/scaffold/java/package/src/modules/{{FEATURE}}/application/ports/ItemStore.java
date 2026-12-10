package modules.{{FEATURE}}.application.ports;

import modules.{{FEATURE}}.domain.Item;

/** Stores items. One store per aggregate, with its queries inside it. */
public interface ItemStore {
    String nextId();

    void save(Item item);
}
