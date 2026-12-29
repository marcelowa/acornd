//go:build !linux

package supervise

import "context"

// becomeSubreaper has no equivalent on platforms without Linux's child-subreaper attribute;
// their orphaned children are reaped by the system's own init.
func becomeSubreaper() error { return nil }

// reapLoop has nothing to reap here: there is no subreaper attribute to keep the children here.
func (s *Server) reapLoop(ctx context.Context) {
	<-ctx.Done()
}
