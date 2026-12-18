package httpapi

import (
	"testing"

	"github.com/skelersecurity/skeler-labs/internal/config"
)

// net/http panics when two route patterns overlap without one being more
// specific, so building the mux is the only way to catch a bad pattern pair
// before the process starts.
func TestNewRegistersNonConflictingRoutes(t *testing.T) {
	if New(nil, config.Config{}) == nil {
		t.Fatal("New returned a nil handler")
	}
}
