// Package domain holds the pure types and rules of the module.
package domain

import (
	"errors"
	"strings"
	"time"
)

// ErrValidation marks a value that breaks a rule of the domain.
var ErrValidation = errors.New("validation")

const maxNameLength = 100

// Item is a registered item. Domain values are immutable: copy, never change.
type Item struct {
	ItemID    string
	Name      string
	CreatedAt time.Time
}

// NewItem builds an item from plain values. The caller passes the time: domain code reads no clock.
func NewItem(itemID, name string, createdAt time.Time) (Item, error) {
	clean := strings.TrimSpace(name)
	if clean == "" {
		return Item{}, errors.Join(ErrValidation, errors.New("the name is empty"))
	}
	if len([]rune(clean)) > maxNameLength {
		return Item{}, errors.Join(ErrValidation, errors.New("the name is longer than 100 characters"))
	}
	return Item{ItemID: itemID, Name: clean, CreatedAt: createdAt}, nil
}
