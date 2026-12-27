package store

import "testing"

func TestNextPaidSlotRespectsConcurrencyCap(t *testing.T) {
	slots := []string{"slot-1", "slot-2", "slot-3"}

	if got := nextPaidSlot(slots, map[string]bool{}, 0, 23); got != "slot-1" {
		t.Fatalf("first free slot = %q, want slot-1", got)
	}
	if got := nextPaidSlot(slots, map[string]bool{"slot-1": true}, 1, 23); got != "slot-2" {
		t.Fatalf("next free slot = %q, want slot-2", got)
	}

	used := map[string]bool{"slot-1": true}
	if got := nextPaidSlot(slots, used, 2, 2); got != "" {
		t.Fatalf("at concurrency cap got %q, want empty", got)
	}
	if got := nextPaidSlot(slots, used, 3, 2); got != "" {
		t.Fatalf("above concurrency cap got %q, want empty", got)
	}
	if got := nextPaidSlot(slots, used, 1, 2); got != "slot-2" {
		t.Fatalf("below concurrency cap got %q, want slot-2", got)
	}

	if got := nextPaidSlot(slots, map[string]bool{"slot-1": true, "slot-2": true, "slot-3": true}, 2, 23); got != "" {
		t.Fatalf("exhausted slots got %q, want empty", got)
	}
	if got := nextPaidSlot(nil, map[string]bool{}, 0, 23); got != "" {
		t.Fatalf("no slots got %q, want empty", got)
	}
}

func TestNextPaidSlotZeroCapMeansUnlimited(t *testing.T) {
	slots := []string{"slot-1", "slot-2"}
	if got := nextPaidSlot(slots, map[string]bool{"slot-1": true}, 100, 0); got != "slot-2" {
		t.Fatalf("zero cap slot = %q, want slot-2", got)
	}
}
