package main

import (
	"{{PROD}}/{{PACKAGE}}/src/modules/{{FEATURE}}/application"
	"{{PROD}}/{{PACKAGE}}/src/modules/{{FEATURE}}/infrastructure"
	"{{PROD}}/{{PACKAGE}}/src/shared/adapters/clock"
	"{{PROD}}/{{PACKAGE}}/src/shared/config"
)

// app is the wired deployable: its config and the adapters of its use cases.
type app struct {
	config config.Config
	store  application.ItemStore
	clock  application.Clock
}

// compose reads the config once and picks the adapters.
func compose() (app, error) {
	cfg, err := config.Load()
	if err != nil {
		return app{}, err
	}
	return app{config: cfg, store: infrastructure.NewMemoryItemStore(), clock: clock.System{}}, nil
}
