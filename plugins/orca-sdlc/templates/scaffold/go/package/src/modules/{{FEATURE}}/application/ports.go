// Package application holds the use cases of the module, one per file, and its ports.
package application

import (
	"context"
	"time"

	"{{PROD}}/{{PACKAGE}}/src/modules/{{FEATURE}}/domain"
)

// ItemStore stores items. One store per aggregate, with its queries inside it.
type ItemStore interface {
	NextID() string
	Save(ctx context.Context, item domain.Item) error
}

// Clock tells the time. Use cases read it and pass the time to the domain.
type Clock interface {
	Now() time.Time
}
