package application_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"{{PROD}}/{{PACKAGE}}/src/modules/{{FEATURE}}/application"
	"{{PROD}}/{{PACKAGE}}/src/modules/{{FEATURE}}/domain"
)

var now = time.Date(2026, 1, 15, 9, 30, 0, 0, time.UTC)

// fakeItemStore is a fake of the ItemStore port: numbered ids, saved items kept in a slice.
type fakeItemStore struct {
	count int
	saved []domain.Item
}

func (s *fakeItemStore) NextID() string {
	s.count++
	return fmt.Sprintf("item-%d", s.count)
}

func (s *fakeItemStore) Save(_ context.Context, item domain.Item) error {
	s.saved = append(s.saved, item)
	return nil
}

type fixedClock struct{}

func (fixedClock) Now() time.Time { return now }

func TestSavesTheItemWithANewIDAndTheCurrentTime(t *testing.T) {
	store := &fakeItemStore{}

	item, err := application.RegisterItem(context.Background(), store, fixedClock{}, "Blue chair")

	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	want := domain.Item{ItemID: "item-1", Name: "Blue chair", CreatedAt: now}
	if item != want || len(store.saved) != 1 {
		t.Fatalf("got %+v and %d saved, want %+v and 1 saved", item, len(store.saved), want)
	}
}

func TestRejectsAnEmptyNameAndSavesNothing(t *testing.T) {
	store := &fakeItemStore{}

	_, err := application.RegisterItem(context.Background(), store, fixedClock{}, "  ")

	if !errors.Is(err, domain.ErrValidation) || len(store.saved) != 0 {
		t.Fatalf("got error %v and %d saved, want a validation error and none saved", err, len(store.saved))
	}
}
