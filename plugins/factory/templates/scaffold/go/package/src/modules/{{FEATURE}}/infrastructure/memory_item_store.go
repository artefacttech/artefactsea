// Package infrastructure holds the adapters of the module.
package infrastructure

import (
	"context"
	"crypto/rand"
	"sync"

	"{{PROD}}/{{PACKAGE}}/src/modules/{{FEATURE}}/domain"
)

// MemoryItemStore keeps items in memory. Replace it with a database adapter when the module needs one.
type MemoryItemStore struct {
	mu    sync.Mutex
	items map[string]domain.Item
}

// NewMemoryItemStore returns an empty store.
func NewMemoryItemStore() *MemoryItemStore {
	return &MemoryItemStore{items: map[string]domain.Item{}}
}

// NextID returns a new random id.
func (s *MemoryItemStore) NextID() string {
	return rand.Text()
}

// Save keeps the item.
func (s *MemoryItemStore) Save(_ context.Context, item domain.Item) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.items[item.ItemID] = item
	return nil
}
