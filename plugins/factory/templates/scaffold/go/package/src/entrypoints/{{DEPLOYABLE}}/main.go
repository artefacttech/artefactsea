// Command {{DEPLOYABLE}} starts the deployable. Add the HTTP server, consumer or job loop here.
package main

import (
	"log/slog"
	"os"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	a, err := compose()
	if err != nil {
		logger.Error("{{DEPLOYABLE}} failed to start", "event", "service.failed",
			"service", "{{DEPLOYABLE}}", "exception.message", err.Error())
		os.Exit(1)
	}
	logger.Info(a.config.Service+" started", "event", "service.started", "service", a.config.Service,
		"env", a.config.Env, "version", a.config.Version)
}
