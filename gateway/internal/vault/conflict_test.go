package vault

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// A custom literal that equals, or is contained in, a new default was valid before the upgrade
// and must stay so: the defaulted secret keeps $MSB_<NAME>.
func TestMigrationKeepsTheOldDefaultWhenTheNewOneConflicts(t *testing.T) {
	for _, custom := range []string{"$ACORND_TOK", "$ACORND_T"} {
		t.Run(custom, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "secrets.json")
			old := `{"version":1,"secrets":[
				{"name":"TOK","description":"d","scope":"global","value":"v1"},
				{"name":"OTHER","description":"d","scope":"global","value":"v2"},
				{"name":"FORM","description":"d","scope":"workspace","workspace":"/w","value":"v3","placeholder":"` + custom + `"}]}`
			if err := os.WriteFile(path, []byte(old), 0o600); err != nil {
				t.Fatal(err)
			}
			store, err := Open(path)
			if err != nil {
				t.Fatal(err)
			}
			changed, kept, err := store.MigrateDefaultPlaceholders()
			if err != nil || changed != 1 || !slices.Equal(kept, []string{"TOK"}) {
				t.Fatalf("changed=%d kept=%v err=%v", changed, kept, err)
			}
			entries, err := store.Resolve("/w")
			if err != nil {
				t.Fatal(err)
			}
			if err := ValidateEffectiveSet(entries); err != nil {
				t.Fatalf("migrated set is invalid: %v", err)
			}
			got := map[string]string{}
			for _, entry := range entries {
				got[entry.Name] = entry.Placeholder
			}
			if got["TOK"] != "$MSB_TOK" || got["OTHER"] != "$ACORND_OTHER" || got["FORM"] != custom {
				t.Fatalf("placeholders = %v", got)
			}
			if _, err := store.Upsert(Upsert{Name: "UNRELATED", Description: "d", Scope: Global, Value: "v4"}); err != nil {
				t.Fatalf("adding an unrelated secret: %v", err)
			}
		})
	}
}

// An older gateway reads an empty placeholder as $MSB_<name>, so the default is stored.
func TestNewAndClearedPlaceholdersAreStoredExplicitly(t *testing.T) {
	path := filepath.Join(t.TempDir(), "secrets.json")
	store, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	stored := func() string {
		t.Helper()
		doc, err := store.read()
		if err != nil || len(doc.Secrets) != 1 {
			t.Fatalf("read: %v", err)
		}
		return doc.Secrets[0].Placeholder
	}
	upsert := Upsert{Name: "TOK", Description: "d", Scope: Global, Value: "v"}
	if _, err := store.Upsert(upsert); err != nil {
		t.Fatal(err)
	}
	if stored() != "$ACORND_TOK" {
		t.Fatalf("new secret stored %q", stored())
	}
	for _, placeholder := range []string{"123456789", ""} {
		upsert.Placeholder = &placeholder
		if _, err := store.Upsert(upsert); err != nil {
			t.Fatal(err)
		}
	}
	if stored() != "$ACORND_TOK" {
		t.Fatalf("cleared placeholder stored %q", stored())
	}
	if payload, _ := os.ReadFile(path); !strings.Contains(string(payload), `"placeholder": "$ACORND_TOK"`) {
		t.Fatalf("not on disk:\n%s", payload)
	}
}
