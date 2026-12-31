package vault

import (
	"encoding/json"
	"os"
	"testing"
)

// Issue #155 (one-time values, a durable pending queue, approved removal) deliberately leaves
// expiry and a third scope out: both were considered and deferred, not missed. Neither needs a
// vault shape change, so the file on disk stays version 1. A later version bump is a real
// decision about every reader of this file, not a side effect of an unrelated feature.
func TestStoreStaysVersionOne(t *testing.T) {
	store, path := openTemp(t)
	mustUpsert(t, store, Upsert{Name: "OPENAI_API_KEY", Description: "a key", Value: "sk-x", Scope: Global})

	payload, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var onDisk struct {
		Version int `json:"version"`
	}
	if err := json.Unmarshal(payload, &onDisk); err != nil {
		t.Fatal(err)
	}
	if onDisk.Version != 1 {
		t.Fatalf("got version %d, want 1", onDisk.Version)
	}
	if fileVersion != 1 {
		t.Fatalf("fileVersion constant moved to %d, want 1", fileVersion)
	}
}
