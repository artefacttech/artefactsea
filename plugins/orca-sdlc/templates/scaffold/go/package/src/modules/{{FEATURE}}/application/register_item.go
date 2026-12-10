package application

import (
	"context"

	"{{PROD}}/{{PACKAGE}}/src/modules/{{FEATURE}}/domain"
)

// RegisterItem registers an item: it checks the name, stamps the time and saves it.
func RegisterItem(ctx context.Context, store ItemStore, clock Clock, name string) (domain.Item, error) {
	item, err := domain.NewItem(store.NextID(), name, clock.Now())
	if err != nil {
		return domain.Item{}, err
	}
	if err := store.Save(ctx, item); err != nil {
		return domain.Item{}, err
	}
	return item, nil
}
