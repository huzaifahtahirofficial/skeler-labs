package store

import "testing"

func TestFirstFreeSlot(t *testing.T) {
	slots := []string{"slot-1", "slot-2", "slot-3"}

	if got := firstFreeSlot(slots, map[string]bool{}); got != "slot-1" {
		t.Fatalf("first free slot = %q, want slot-1", got)
	}
	if got := firstFreeSlot(slots, map[string]bool{"slot-1": true}); got != "slot-2" {
		t.Fatalf("next free slot = %q, want slot-2", got)
	}
	if got := firstFreeSlot(slots, map[string]bool{"slot-1": true, "slot-2": true, "slot-3": true}); got != "" {
		t.Fatalf("exhausted slots got %q, want empty", got)
	}
	if got := firstFreeSlot(nil, map[string]bool{}); got != "" {
		t.Fatalf("no slots got %q, want empty", got)
	}
}
