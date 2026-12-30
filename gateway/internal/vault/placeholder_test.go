package vault

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func textPointer(value string) *string { return &value }

func TestOldVersionOneFileLoadsWithDefaultPlaceholder(t *testing.T) {
	path := filepath.Join(t.TempDir(), "secrets.json")
	old := `{
  "version": 1,
  "secrets": [
    {
      "name": "TOKEN",
      "description": "old entry",
      "scope": "global",
      "value": "old-value",
      "substitution": {"headers": true},
      "allowEnv": true,
      "rotatedAt": "2026-01-01T00:00:00Z"
    }
  ]
}
`
	if err := os.WriteFile(path, []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	store, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	metas, err := store.List()
	if err != nil {
		t.Fatal(err)
	}
	if len(metas) != 1 || metas[0].Placeholder != "$MSB_TOKEN" || metas[0].Format != "" {
		t.Fatalf("old entry metadata = %+v, want default placeholder and empty format", metas)
	}
	entries, err := store.Resolve(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Placeholder != "" || entries[0].Value != "old-value" {
		t.Fatalf("old entry stored fields = %+v", entries)
	}

	// Updating metadata keeps the file version at 1 and leaves the old value alone.
	updated, err := store.Upsert(Upsert{
		Name: "TOKEN", Description: "new description", Scope: Global,
	})
	if err != nil {
		t.Fatal(err)
	}
	if updated.Placeholder != "$MSB_TOKEN" || updated.Format != "" {
		t.Errorf("updated metadata = %+v", updated)
	}
	payload, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(payload), `"version": 1`) {
		t.Errorf("file should stay version 1:\n%s", payload)
	}
	var raw document
	if err := json.Unmarshal(payload, &raw); err != nil {
		t.Fatal(err)
	}
	if len(raw.Secrets) != 1 || raw.Secrets[0].Value != "old-value" || raw.Secrets[0].Placeholder != "" {
		t.Errorf("update changed the stored entry: %+v", raw.Secrets)
	}
}

func TestPlaceholderAndFormatRoundTripAndPointerSemantics(t *testing.T) {
	store, _ := openTemp(t)
	created := mustUpsert(t, store, Upsert{
		Name: "ACCOUNT", Description: "d", Scope: Global, Value: "real-value",
		Placeholder: textPointer("123456789"),
		Format:      textPointer("  9-digit ID number  "),
	})
	if created.Placeholder != "123456789" || created.Format != "9-digit ID number" {
		t.Fatalf("created metadata = %+v", created)
	}
	resolved, err := store.Resolve(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if len(resolved) != 1 || resolved[0].Placeholder != "123456789" || resolved[0].Format != "9-digit ID number" {
		t.Errorf("stored fields = %+v", resolved)
	}

	// nil placeholders/formats keep what was stored on update.
	updated := mustUpsert(t, store, Upsert{
		Name: "ACCOUNT", Description: "changed", Scope: Global,
	})
	if updated.Placeholder != "123456789" || updated.Format != "9-digit ID number" {
		t.Errorf("nil pointers should keep metadata: %+v", updated)
	}
	// An explicit empty format clears only the hint.
	clearedFormat := mustUpsert(t, store, Upsert{
		Name: "ACCOUNT", Scope: Global, Format: textPointer(""),
	})
	if clearedFormat.Placeholder != "123456789" || clearedFormat.Format != "" {
		t.Errorf("format clear = %+v", clearedFormat)
	}
	// An explicit empty placeholder clears to the default literal.
	clearedPlaceholder := mustUpsert(t, store, Upsert{
		Name: "ACCOUNT", Scope: Global, Placeholder: textPointer(""),
	})
	if clearedPlaceholder.Placeholder != "$MSB_ACCOUNT" || clearedPlaceholder.Format != "" {
		t.Errorf("placeholder clear = %+v", clearedPlaceholder)
	}
	resolved, err = store.Resolve(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if resolved[0].Value != "real-value" || resolved[0].Placeholder != "" {
		t.Errorf("clearing placeholder should keep value and store empty default: %+v", resolved[0])
	}
}

func TestCreateDefaultsPlaceholderAndFormat(t *testing.T) {
	store, _ := openTemp(t)
	meta := mustUpsert(t, store, Upsert{Name: "TOKEN", Description: "d", Scope: Global, Value: "v"})
	if meta.Placeholder != "$MSB_TOKEN" || meta.Format != "" {
		t.Errorf("defaults = %+v", meta)
	}
	resolved, err := store.Resolve(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if resolved[0].Placeholder != "" || resolved[0].Format != "" {
		t.Errorf("default stored fields should stay empty: %+v", resolved[0])
	}
}

func TestPlaceholderValidation(t *testing.T) {
	valid := []string{
		"1", "123456789", "+1-555-0100", "AB-123_foo", "user@example.com",
		"a/b:c=d$e.f+g_h", strings.Repeat("1", maxPlaceholderBytes),
	}
	for _, placeholder := range valid {
		t.Run("valid-"+placeholder[:min(len(placeholder), 12)], func(t *testing.T) {
			name := "TOKEN_" + strings.Repeat("X", len(valid))
			// Use unique names per case through a fresh store.
			local, _ := openTemp(t)
			_, err := local.Upsert(Upsert{
				Name: "TOKEN", Description: "d", Scope: Global, Value: "v",
				Placeholder: textPointer(placeholder),
			})
			if err != nil {
				t.Errorf("placeholder %q should be accepted: %v", placeholder, err)
			}
			_ = name
		})
	}
	invalid := []string{
		" ", " 123", "123 ", "bad place", "bad\ttab", "bad\x00nul", "bad\nline", "bad\rline",
		"héllo", "....", "---", "!!!", strings.Repeat("1", maxPlaceholderBytes+1),
	}
	for _, placeholder := range invalid {
		t.Run("invalid-"+strings.ReplaceAll(placeholder[:min(len(placeholder), 12)], "\x00", "_"), func(t *testing.T) {
			local, _ := openTemp(t)
			_, err := local.Upsert(Upsert{
				Name: "TOKEN", Description: "d", Scope: Global, Value: "v",
				Placeholder: textPointer(placeholder),
			})
			if err == nil {
				t.Fatalf("placeholder %q should be refused", placeholder)
			}
			if !strings.Contains(strings.ToLower(err.Error()), "placeholder") {
				t.Errorf("refusal should say placeholder: %v", err)
			}
		})
	}
}

func TestFormatHintValidationAndNonEnforcement(t *testing.T) {
	store, _ := openTemp(t)
	atLimit := strings.Repeat("f", maxFormatBytes)
	meta := mustUpsert(t, store, Upsert{
		Name: "TOKEN", Description: "d", Scope: Global, Value: "v",
		Placeholder: textPointer("1"), // format says nine digits; hints are never enforced
		Format:      textPointer(atLimit),
	})
	if meta.Placeholder != "1" || meta.Format != atLimit {
		t.Errorf("format at limit = %+v", meta)
	}
	cases := []*string{
		textPointer(strings.Repeat("f", maxFormatBytes+1)),
		textPointer("a\x00b"), textPointer("a\nb"), textPointer("a\rb"),
		textPointer(string([]byte{0xff})),
	}
	for _, format := range cases {
		if _, err := store.Upsert(Upsert{
			Name: "TOKEN", Description: "d", Scope: Global, Value: "v", Format: format,
		}); err == nil {
			t.Errorf("format %q should be refused", *format)
		}
	}
	// Format-only update changes metadata, never the value or placeholder.
	updated := mustUpsert(t, store, Upsert{
		Name: "TOKEN", Scope: Global, Format: textPointer("  another hint  "),
	})
	if updated.Format != "another hint" || updated.Placeholder != "1" {
		t.Errorf("format update = %+v", updated)
	}
	resolved, err := store.Resolve(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if resolved[0].Value != "v" || resolved[0].Placeholder != "1" {
		t.Errorf("format update touched values: %+v", resolved[0])
	}
}

func TestPlaceholderConflictsAreRefusedInAnEffectiveSet(t *testing.T) {
	t.Run("duplicate", func(t *testing.T) {
		store, _ := openTemp(t)
		mustUpsert(t, store, Upsert{Name: "FIRST", Description: "d", Scope: Global, Value: "v1",
			Placeholder: textPointer("123456789")})
		_, err := store.Upsert(Upsert{Name: "SECOND", Description: "d", Scope: Global, Value: "v2",
			Placeholder: textPointer("123456789")})
		if err == nil || !strings.Contains(err.Error(), "FIRST") || !strings.Contains(err.Error(), "SECOND") {
			t.Fatalf("duplicate should name both secrets, got %v", err)
		}
	})
	t.Run("containment either direction", func(t *testing.T) {
		for _, pair := range [][2]string{{"12345", "234"}, {"234", "12345"}} {
			store, _ := openTemp(t)
			mustUpsert(t, store, Upsert{Name: "FIRST", Description: "d", Scope: Global, Value: "v1",
				Placeholder: textPointer(pair[0])})
			_, err := store.Upsert(Upsert{Name: "SECOND", Description: "d", Scope: Global, Value: "v2",
				Placeholder: textPointer(pair[1])})
			if err == nil || !strings.Contains(err.Error(), "FIRST") || !strings.Contains(err.Error(), "SECOND") {
				t.Errorf("%v should conflict and name both, got %v", pair, err)
			}
		}
	})
	t.Run("same placeholder in different workspaces", func(t *testing.T) {
		store, _ := openTemp(t)
		one, two := t.TempDir(), t.TempDir()
		mustUpsert(t, store, Upsert{Name: "FIRST", Description: "d", Scope: Workspace, Workspace: one, Value: "v1",
			Placeholder: textPointer("123456789")})
		if _, err := store.Upsert(Upsert{Name: "SECOND", Description: "d", Scope: Workspace, Workspace: two, Value: "v2",
			Placeholder: textPointer("123456789")}); err != nil {
			t.Fatalf("different workspaces may share a placeholder: %v", err)
		}
	})
	t.Run("same workspace conflicts", func(t *testing.T) {
		store, _ := openTemp(t)
		workspace := t.TempDir()
		mustUpsert(t, store, Upsert{Name: "FIRST", Description: "d", Scope: Workspace, Workspace: workspace, Value: "v1",
			Placeholder: textPointer("123456789")})
		if _, err := store.Upsert(Upsert{Name: "SECOND", Description: "d", Scope: Workspace, Workspace: workspace, Value: "v2",
			Placeholder: textPointer("123456789")}); err == nil {
			t.Fatal("same workspace duplicate should be refused")
		}
	})
	t.Run("default placeholder containment refuses legacy pair", func(t *testing.T) {
		store, _ := openTemp(t)
		mustUpsert(t, store, Upsert{Name: "TOKEN", Description: "d", Scope: Global, Value: "v1"})
		if _, err := store.Upsert(Upsert{Name: "TOKEN_X", Description: "d", Scope: Global, Value: "v2"}); err == nil {
			t.Fatal("$MSB_TOKEN is contained in $MSB_TOKEN_X and must be refused")
		}
	})
	t.Run("global conflicts with stored workspace effective set", func(t *testing.T) {
		store, _ := openTemp(t)
		workspace := t.TempDir()
		mustUpsert(t, store, Upsert{Name: "OWN", Description: "d", Scope: Workspace, Workspace: workspace, Value: "v1",
			Placeholder: textPointer("123456789")})
		if _, err := store.Upsert(Upsert{Name: "GLOBAL", Description: "d", Scope: Global, Value: "v2",
			Placeholder: textPointer("123456789")}); err == nil {
			t.Fatal("global secret conflicting in a workspace should be refused")
		}
		// Updating the global secret to conflict is refused too, and leaves the old file value.
		mustUpsert(t, store, Upsert{Name: "GLOBAL", Description: "d", Scope: Global, Value: "v3",
			Placeholder: textPointer("999999999")})
		if _, err := store.Upsert(Upsert{Name: "GLOBAL", Description: "d", Scope: Global,
			Placeholder: textPointer("123456789")}); err == nil {
			t.Fatal("global update conflicting in a workspace should be refused")
		}
		resolved, err := store.Resolve(workspace)
		if err != nil {
			t.Fatal(err)
		}
		found := false
		for _, entry := range resolved {
			if entry.Name == "GLOBAL" && entry.Placeholder == "999999999" {
				found = true
			}
		}
		if !found {
			t.Errorf("refused update changed the stored placeholder: %+v", resolved)
		}
	})
	t.Run("workspace override removes global from effective set", func(t *testing.T) {
		store, _ := openTemp(t)
		workspace := t.TempDir()
		mustUpsert(t, store, Upsert{Name: "TOKEN", Description: "d", Scope: Global, Value: "v1",
			Placeholder: textPointer("123456789")})
		if _, err := store.Upsert(Upsert{Name: "TOKEN", Description: "d", Scope: Workspace, Workspace: workspace,
			Value: "v2", Placeholder: textPointer("987654321")}); err != nil {
			t.Fatalf("overriding workspace entry should be valid: %v", err)
		}
		resolved, err := store.Resolve(workspace)
		if err != nil {
			t.Fatal(err)
		}
		if len(resolved) != 1 || resolved[0].Placeholder != "987654321" {
			t.Errorf("effective set should hold only the override: %+v", resolved)
		}
	})
}

func TestPlaceholderCannotAppearInAnyEffectiveValue(t *testing.T) {
	store, _ := openTemp(t)
	if _, err := store.Upsert(Upsert{
		Name: "TOKEN", Description: "d", Scope: Global, Value: "my-secret-123456789-value",
		Placeholder: textPointer("123456789"),
	}); err == nil {
		t.Fatal("placeholder contained in its own value should be refused")
	} else if strings.Contains(err.Error(), "my-secret-123456789-value") {
		t.Fatalf("refusal leaked the value: %v", err)
	}

	store, _ = openTemp(t)
	mustUpsert(t, store, Upsert{Name: "TOKEN", Description: "d", Scope: Global, Value: "clean",
		Placeholder: textPointer("123456789")})
	if _, err := store.Upsert(Upsert{
		Name: "OTHER", Description: "d", Scope: Global, Value: "contains-123456789-here",
		Placeholder: textPointer("444444444"),
	}); err == nil {
		t.Fatal("placeholder contained in another secret's value should be refused")
	} else if strings.Contains(err.Error(), "contains-123456789-here") {
		t.Fatalf("refusal leaked the value: %v", err)
	}
}

func TestRotateRefusesAValueContainingAnyEffectivePlaceholder(t *testing.T) {
	store, _ := openTemp(t)
	mustUpsert(t, store, Upsert{Name: "TOKEN", Description: "d", Scope: Global, Value: "old",
		Placeholder: textPointer("123456789")})
	if _, err := store.Rotate(Global, "", "TOKEN", "prefix-123456789-suffix"); err == nil {
		t.Fatal("rotate introducing its own placeholder should be refused")
	} else if strings.Contains(err.Error(), "prefix-123456789-suffix") {
		t.Fatalf("rotate refusal leaked the value: %v", err)
	}
	resolved, err := store.Resolve(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if resolved[0].Value != "old" {
		t.Errorf("refused rotate changed the stored value: %q", resolved[0].Value)
	}

	// A rotation into a workspace value that contains the workspace's placeholder is refused.
	workspace := t.TempDir()
	mustUpsert(t, store, Upsert{Name: "OWN", Description: "d", Scope: Workspace, Workspace: workspace,
		Value: "clean", Placeholder: textPointer("777777777")})
	if _, err := store.Rotate(Workspace, workspace, "OWN", "xx777777777yy"); err == nil {
		t.Fatal("workspace rotate introducing placeholder should be refused")
	}
}

func TestErrorsNeverContainSecretValues(t *testing.T) {
	store, _ := openTemp(t)
	mustUpsert(t, store, Upsert{Name: "TOKEN", Description: "d", Scope: Global, Value: "value-one-secret",
		Placeholder: textPointer("111111111")})
	cases := []Upsert{
		{Name: "OTHER", Description: "d", Scope: Global, Value: "value-two-secret", Placeholder: textPointer("111111111")},
		{Name: "OTHER", Description: "d", Scope: Global, Value: "xx111111111yy", Placeholder: textPointer("222222222")},
		{Name: "OTHER", Description: "d", Scope: Global, Value: "value-three-secret", Placeholder: textPointer("bad place")},
	}
	for _, in := range cases {
		_, err := store.Upsert(in)
		if err == nil {
			t.Fatalf("case %+v should be refused", in)
		}
		for _, value := range []string{"value-one-secret", "value-two-secret", "value-three-secret", "xx111111111yy"} {
			if strings.Contains(err.Error(), value) {
				t.Errorf("error %q leaked value %q", err, value)
			}
		}
	}
}

func TestPreviewEntriesValidatesWithoutWriting(t *testing.T) {
	store, path := openTemp(t)
	mustUpsert(t, store, Upsert{Name: "TOKEN", Description: "d", Scope: Global, Value: "v",
		Placeholder: textPointer("123456789")})
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.PreviewEntries(Upsert{
		Name: "OTHER", Description: "d", Scope: Global, Value: "v2", Placeholder: textPointer("987654321"),
	}); err != nil {
		t.Fatalf("valid preview: %v", err)
	}
	after, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(before) != string(after) {
		t.Error("preview wrote the store")
	}
	if _, err := store.PreviewEntries(Upsert{
		Name: "OTHER", Description: "d", Scope: Global, Value: "v2", Placeholder: textPointer("123456789"),
	}); err == nil {
		t.Error("invalid preview should be refused")
	}
}

func TestPlaceholderAlphabetBoundaries(t *testing.T) {
	for _, placeholder := range []string{"A", "Z", "a", "z", "0", "9"} {
		if err := validatePlaceholder(placeholder); err != nil {
			t.Errorf("placeholder %q should be accepted: %v", placeholder, err)
		}
	}
}

func TestPlaceholderRangeBoundariesUseTheRightRefusal(t *testing.T) {
	cases := []struct {
		placeholder string
		want        string
	}{
		{"a ", "printable ASCII"},
		{"a!", "may use only"},
		{"a~", "may use only"},
	}
	for _, test := range cases {
		err := validatePlaceholder(test.placeholder)
		if err == nil {
			t.Errorf("placeholder %q should be refused", test.placeholder)
			continue
		}
		if !strings.Contains(err.Error(), test.want) {
			t.Errorf("placeholder %q refusal = %v, want %q", test.placeholder, err, test.want)
		}
	}
}

func TestWorkspaceListsAreSortedAndResolveIsSortedByName(t *testing.T) {
	store, _ := openTemp(t)
	workspace := t.TempDir()
	for _, in := range []Upsert{
		{Name: "ZETA", Description: "d", Scope: Global, Value: "v1"},
		{Name: "ALPHA", Description: "d", Scope: Global, Value: "v2"},
		{Name: "DELTA", Description: "d", Scope: Workspace, Workspace: workspace, Value: "v3"},
		{Name: "BETA", Description: "d", Scope: Workspace, Workspace: workspace, Value: "v4"},
	} {
		mustUpsert(t, store, in)
	}
	view, err := store.ForWorkspace(workspace)
	if err != nil {
		t.Fatal(err)
	}
	wantGlobal := []string{"ALPHA", "ZETA"}
	if len(view.Global) != len(wantGlobal) {
		t.Fatalf("global list = %+v", view.Global)
	}
	for i, name := range wantGlobal {
		if view.Global[i].Name != name {
			t.Errorf("global[%d] = %q, want %q", i, view.Global[i].Name, name)
		}
	}
	wantWorkspace := []string{"BETA", "DELTA"}
	if len(view.Workspace) != len(wantWorkspace) {
		t.Fatalf("workspace list = %+v", view.Workspace)
	}
	for i, name := range wantWorkspace {
		if view.Workspace[i].Name != name {
			t.Errorf("workspace[%d] = %q, want %q", i, view.Workspace[i].Name, name)
		}
	}
	resolved, err := store.Resolve(workspace)
	if err != nil {
		t.Fatal(err)
	}
	wantResolved := []string{"ALPHA", "BETA", "DELTA", "ZETA"}
	if len(resolved) != len(wantResolved) {
		t.Fatalf("resolved = %+v", resolved)
	}
	for i, name := range wantResolved {
		if resolved[i].Name != name {
			t.Errorf("resolved[%d] = %q, want %q", i, resolved[i].Name, name)
		}
	}
}

func TestConflictingGlobalPlaceholdersAreReportedInNameOrder(t *testing.T) {
	store, _ := openTemp(t)
	mustUpsert(t, store, Upsert{Name: "ALPHA", Description: "d", Scope: Global, Value: "clean",
		Placeholder: textPointer("111")})
	mustUpsert(t, store, Upsert{Name: "BETA", Description: "d", Scope: Global, Value: "clean",
		Placeholder: textPointer("222")})
	_, err := store.Upsert(Upsert{Name: "ZETA", Description: "d", Scope: Global, Value: "clean",
		Placeholder: textPointer("111222")})
	if err == nil || !strings.Contains(err.Error(), "ALPHA and ZETA") {
		t.Fatalf("conflict should name ALPHA and ZETA in sorted order, got %v", err)
	}
}

func TestGlobalConflictIsCheckedInEveryWorkspaceItReaches(t *testing.T) {
	store, _ := openTemp(t)
	reached, override := t.TempDir(), t.TempDir()
	mustUpsert(t, store, Upsert{Name: "OWN", Description: "d", Scope: Workspace, Workspace: reached,
		Value: "clean", Placeholder: textPointer("123456789")})
	mustUpsert(t, store, Upsert{Name: "GLOBAL", Description: "d", Scope: Workspace, Workspace: override,
		Value: "clean", Placeholder: textPointer("987654321")})
	_, err := store.Upsert(Upsert{Name: "GLOBAL", Description: "d", Scope: Global,
		Value: "clean", Placeholder: textPointer("123456789")})
	if err == nil || !strings.Contains(err.Error(), "OWN") || !strings.Contains(err.Error(), "GLOBAL") {
		t.Fatalf("a global conflict in a workspace that does not override it should be refused, got %v", err)
	}
}

func TestGlobalUpdateSkipsTheWorkspaceThatOverridesIt(t *testing.T) {
	store, path := openTemp(t)
	workspace := t.TempDir()
	doc := document{Version: fileVersion, Secrets: []Entry{
		{Name: "TOKEN", Description: "global", Scope: Global, Value: "global-value",
			Substitution: Substitution{Headers: true}, AllowEnv: true},
		{Name: "TOKEN", Description: "workspace override", Scope: Workspace, Workspace: workspace,
			Value: "workspace-value", Substitution: Substitution{Headers: true}, AllowEnv: true},
		{Name: "TOKEN_X", Description: "legacy colliding name", Scope: Workspace, Workspace: workspace,
			Value: "other-value", Substitution: Substitution{Headers: true}, AllowEnv: true},
	}}
	payload, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, append(payload, '\n'), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Upsert(Upsert{
		Name: "TOKEN", Scope: Global, Description: "new global description",
	}); err != nil {
		t.Fatalf("updating an overridden global should not validate that workspace: %v", err)
	}
}
