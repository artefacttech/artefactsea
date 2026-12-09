// Package config reads the configuration of a deployable once at start.
package config

import (
	"fmt"
	"os"
)

// Config is the configuration of one deployable.
type Config struct {
	Env      string
	Service  string
	Version  string
	LogLevel string
	TimeZone string
}

// Load reads the {{PROD_UPPER}}_ variables. A missing value returns an error, so the process fails fast.
func Load() (Config, error) {
	cfg := Config{
		Env:      os.Getenv("{{PROD_UPPER}}_ENV"),
		Service:  os.Getenv("{{PROD_UPPER}}_SERVICE"),
		Version:  os.Getenv("{{PROD_UPPER}}_VERSION"),
		LogLevel: withDefault(os.Getenv("{{PROD_UPPER}}_LOG_LEVEL"), "info"),
		TimeZone: withDefault(os.Getenv("{{PROD_UPPER}}_TIME_ZONE"), "UTC"),
	}
	required := map[string]string{
		"{{PROD_UPPER}}_ENV":     cfg.Env,
		"{{PROD_UPPER}}_SERVICE": cfg.Service,
		"{{PROD_UPPER}}_VERSION": cfg.Version,
	}
	for name, value := range required {
		if value == "" {
			return Config{}, fmt.Errorf("missing environment variable %s", name)
		}
	}
	return cfg, nil
}

func withDefault(value, fallback string) string {
	if value == "" {
		return fallback
	}
	return value
}
