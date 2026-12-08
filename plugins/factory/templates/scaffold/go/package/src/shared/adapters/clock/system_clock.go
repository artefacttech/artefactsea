// Package clock is the clock of the host. Only entrypoints import adapters from shared/adapters/.
package clock

import "time"

// System tells the time of the host, in UTC.
type System struct{}

// Now returns the current time in UTC.
func (System) Now() time.Time { return time.Now().UTC() }
