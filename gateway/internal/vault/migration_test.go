package vault

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func oldVaultFixture(t *testing.T, path string) []byte {
	t.Helper()
	old := `{
  "version": 1,
  "secrets": [
    {
      "name": "TOKEN",
      "description": "old default",
      "scope": "global",
      "value": "value-must-not-leak",
      "hosts": ["api.example.com"],
      "substitution": {"headers": true},
      "allowEnv": true,
      "rotatedAt": "2026-01-01T00:00:00Z"
    },
    {
      "name": "FORM",
      "description": "custom stays",
      "scope": "global",
      "value": "other-value-must-not-leak",
      "hosts": ["api.example.com"],
      "substitution": {"headers": true},
      "placeholder": "123456789",
      "allowEnv": true,
      "rotatedAt": "2026-01-01T00:00:00Z"
    }
  ]
}
`
	if err := os.WriteFile(path, []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	return []byte(old)
}

func TestPlaceholderMigrationIsOneTimeAndLeavesCustomLiterals(t *testing.T) {
	store, path := openTemp(t)
	oldVaultFixture(t, path)
	needed, err := store.PlaceholderMigrationNeeded()
	if err != nil || !needed {
		t.Fatalf("old vault should need migration: needed=%v err=%v", needed, err)
	}
	changed, _, err := store.MigrateDefaultPlaceholders()
	if err != nil || changed != 1 {
		t.Fatalf("migration changed=%d err=%v, want one default entry", changed, err)
	}
	metas, err := store.List()
	if err != nil {
		t.Fatal(err)
	}
	byName := map[string]Meta{}
	for _, meta := range metas {
		byName[meta.Name] = meta
	}
	if byName["TOKEN"].Placeholder != "$ACORND_TOKEN" || byName["FORM"].Placeholder != "123456789" {
		t.Fatalf("placeholders after migration = %+v", metas)
	}
	after, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, value := range []string{"value-must-not-leak", "other-value-must-not-leak"} {
		if strings.Contains(string(after), value) == false {
			t.Errorf("migration must keep the stored value unchanged")
		}
	}
	if !strings.Contains(string(after), `"version": 1`) || !strings.Contains(string(after), `"placeholderPrefix": "ACORND"`) {
		t.Errorf("migration should keep version 1 and mark the prefix:\n%s", after)
	}
	needed, err = store.PlaceholderMigrationNeeded()
	if err != nil || needed {
		t.Fatalf("migration should be recorded: needed=%v err=%v", needed, err)
	}
	again, _, err := store.MigrateDefaultPlaceholders()
	if err != nil || again != 0 {
		t.Fatalf("second migration changed=%d err=%v, want 0", again, err)
	}
	second, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(second) != string(after) {
		t.Errorf("a second migration rewrote the file:\nbefore:\n%s\nafter:\n%s", after, second)
	}
	var raw document
	if err := json.Unmarshal(second, &raw); err != nil {
		t.Fatal(err)
	}
	if raw.Secrets[0].Value != "value-must-not-leak" || raw.Secrets[0].Placeholder != "$ACORND_TOKEN" {
		t.Errorf("stored entry after migration = %+v", raw.Secrets[0])
	}
}

func TestFreshInstallHasNothingToMigrateAndNoFile(t *testing.T) {
	store, path := openTemp(t)
	needed, err := store.PlaceholderMigrationNeeded()
	if err != nil || needed {
		t.Fatalf("fresh install needed=%v err=%v", needed, err)
	}
	changed, _, err := store.MigrateDefaultPlaceholders()
	if err != nil || changed != 0 {
		t.Fatalf("fresh migration changed=%d err=%v", changed, err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("fresh migration must not create the vault file: %v", err)
	}
	store2, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	mustUpsert(t, store2, Upsert{
		Name: "TOKEN", Description: "new", Scope: Global, Value: "fresh-value",
		Hosts: hostsPointer("api.example.com"), Substitution: headersOnly(),
	})
	payload, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var raw document
	if err := json.Unmarshal(payload, &raw); err != nil {
		t.Fatal(err)
	}
	if raw.PlaceholderPrefix != "ACORND" || raw.Secrets[0].Placeholder != "$ACORND_TOKEN" {
		t.Errorf("a new secret should store the new default: %+v", raw)
	}
	needed, err = store2.PlaceholderMigrationNeeded()
	if err != nil || needed {
		t.Fatalf("new vault should not need migration: needed=%v err=%v", needed, err)
	}
}

func TestFailedMigrationLeavesTheOldVaultUnchanged(t *testing.T) {
	_, path := openTemp(t)
	old := oldVaultFixture(t, path)
	broken := strings.Replace(string(old), `"version": 1`, `"version": 99`, 1)
	if err := os.WriteFile(path, []byte(broken), 0o600); err != nil {
		t.Fatal(err)
	}
	store, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := store.MigrateDefaultPlaceholders(); err == nil {
		t.Fatal("an unreadable version should refuse migration")
	}
	after, err := os.ReadFile(filepath.Clean(path))
	if err != nil {
		t.Fatal(err)
	}
	if string(after) != broken {
		t.Errorf("failed migration rewrote the file:\nbefore:\n%s\nafter:\n%s", broken, after)
	}
}
