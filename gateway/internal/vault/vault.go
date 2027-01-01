// Package vault stores the secrets a command needs: values the agent may use but must
// never see in its context, in a transcript, or in a workspace. See
// docs/adr/0021-a-vault-for-tool-secrets.md.
//
// The store is install-wide and deliberately boring: one JSON file beside
// credentials.json, mode 0600, written atomically under a lock that the CLI and a running
// gateway share. It knows nothing about an engine. A sandbox driver asks for a workspace's
// effective entries and decides how to deliver them.
package vault

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/marcelowa/acornd/gateway/internal/layout"
)

// Scope says where a secret lives. A global secret is on every workspace; a workspace
// secret is on one, and wins when both define the same name.
type Scope string

const (
	// maxHostBytes is the longest name a DNS name may be, which is what a host entry can be.
	maxHostBytes = 253
	// maxLabelBytes is the longest one dot-separated label may be.
	maxLabelBytes       = 63
	Global        Scope = "global"
	Workspace     Scope = "workspace"
)

// Substitution says where in an HTTP request a placeholder may be replaced. Headers are
// on by default because that is where most API credentials travel.
type Substitution struct {
	Headers bool `json:"headers"`
	Query   bool `json:"query"`
	Body    bool `json:"body"`
}

func (s Substitution) empty() bool { return !s.Headers && !s.Query && !s.Body }

// Entry is one stored secret, value included. It is never marshaled to a client.
type Entry struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Scope       Scope  `json:"scope"`
	// Workspace is the absolute folder for a workspace secret; empty for a global one.
	Workspace    string       `json:"workspace,omitempty"`
	Value        string       `json:"value"`
	Hosts        []string     `json:"hosts,omitempty"`
	Substitution Substitution `json:"substitution"`
	Placeholder  string       `json:"placeholder,omitempty"`
	Format       string       `json:"format,omitempty"`
	AllowEnv     bool         `json:"allowEnv"`
	RotatedAt    time.Time    `json:"rotatedAt"`
}

// Meta is an entry without its value. The API and the interface only ever see this.
type Meta struct {
	Name         string       `json:"name"`
	Description  string       `json:"description"`
	Scope        Scope        `json:"scope"`
	Workspace    string       `json:"workspace,omitempty"`
	Hosts        []string     `json:"hosts,omitempty"`
	Substitution Substitution `json:"substitution"`
	Placeholder  string       `json:"placeholder,omitempty"`
	Format       string       `json:"format,omitempty"`
	AllowEnv     bool         `json:"allowEnv"`
	RotatedAt    time.Time    `json:"rotatedAt"`
	// Overrides is true on a workspace entry whose name also exists globally.
	Overrides bool `json:"overrides,omitempty"`
	// Overridden is true on a global entry that a workspace entry replaced.
	Overridden bool `json:"overridden,omitempty"`
	// Source names the scope that won in an effective list.
	Source Scope `json:"source,omitempty"`
}

// Meta is the redacted form.
func (e Entry) Meta() Meta {
	hosts := append([]string(nil), e.Hosts...)
	return Meta{
		Name:         e.Name,
		Description:  e.Description,
		Scope:        e.Scope,
		Workspace:    e.Workspace,
		Hosts:        hosts,
		Substitution: e.Substitution,
		Placeholder:  EffectivePlaceholder(e.Name, e.Placeholder),
		Format:       e.Format,
		AllowEnv:     e.AllowEnv,
		RotatedAt:    e.RotatedAt,
	}
}

// DefaultPlaceholderPrefix is the literal every substitute engine shows for a secret without a
// chosen placeholder. It is ours, not one engine's: see issue #198.
const DefaultPlaceholderPrefix = "$ACORND_"

// placeholderMigration marks a vault whose default placeholders belong to the $ACORND_ prefix.
// It is a field beside version rather than a version bump: an older gateway reads the explicit
// placeholders and ignores this field. ADR 0021 says where a rollback is not clean.
const placeholderMigration = "ACORND"

// EffectivePlaceholder is the literal a guest holds for a secret: the stored literal when one was
// chosen, otherwise the default literal built from the name.
func EffectivePlaceholder(name, stored string) string {
	if stored != "" {
		return stored
	}
	return DefaultPlaceholderPrefix + name
}

// Resolved is one workspace's view: the global entries, its own, and what the sandbox would
// receive. A global entry replaced by a workspace one carries Overridden; the workspace entry
// carries Overrides.
type Resolved struct {
	Global    []Meta `json:"global"`
	Workspace []Meta `json:"workspace"`
	Effective []Meta `json:"effective"`
}

// Upsert creates a secret or changes one. Empty Description or Value, and nil Hosts,
// Substitution, Placeholder, Format, or AllowEnv mean "keep what is there" on an update; on a
// create, Description and Value are required and the omitted fields take their defaults. A
// non-nil placeholder or format pointer replaces the stored value, including "" to clear it.
type Upsert struct {
	Name         string
	Description  string
	Scope        Scope
	Workspace    string
	Value        string
	Hosts        *[]string
	Substitution *Substitution
	Placeholder  *string
	Format       *string
	AllowEnv     *bool
}

// Store is one secrets file. Safe for concurrent use within the process; a lock file
// serializes it against the CLI and any other process.
type Store struct {
	path string
	mu   sync.Mutex
}

// document is the on-disk form. The version is what lets encryption wrap the values later
// without guessing what an old file means.
type document struct {
	Version int `json:"version"`
	// PlaceholderPrefix records the one-time default-placeholder migration. Empty on a vault from
	// before $ACORND_ and on one an older gateway last wrote.
	PlaceholderPrefix string  `json:"placeholderPrefix,omitempty"`
	Secrets           []Entry `json:"secrets"`
}

const fileVersion = 1

// ErrNotFound is a rotate or delete for a secret that is not there.
var ErrNotFound = errors.New("secret not found")

// InvalidError is a caller's mistake: a name, a scope, a host, or a missing field. The API
// answers 400 for it and the CLI prints it; it is never a file or a lock failure.
type InvalidError struct{ message string }

func (e InvalidError) Error() string { return e.message }

func invalid(message string) error { return InvalidError{message: message} }

func invalidf(format string, args ...any) error {
	return InvalidError{message: fmt.Sprintf(format, args...)}
}

// Open resolves the file and makes sure its folder is private. It creates no secret and
// does not require the file to exist.
func Open(path string) (*Store, error) {
	if strings.TrimSpace(path) == "" {
		return nil, errors.New("vault: a store needs a path")
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(abs), 0o700); err != nil {
		return nil, err
	}
	return &Store{path: abs}, nil
}

// PlaceholderMigrationNeeded reports whether this vault still carries the old default
// placeholder. A fresh install has no file and needs nothing.
func (s *Store) PlaceholderMigrationNeeded() (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	release, err := layout.LockShared(s.path)
	if err != nil {
		return false, err
	}
	defer release()
	doc, exists, err := s.loadExisting()
	if err != nil || !exists {
		return false, err
	}
	return doc.PlaceholderPrefix != placeholderMigration, nil
}

// PlanDefaultPlaceholders is the entry list MigrateDefaultPlaceholders would store, without
// writing it, so sandboxes can be updated to the same literals first.
func (s *Store) PlanDefaultPlaceholders() ([]Entry, error) {
	doc, err := s.read()
	if err != nil {
		return nil, err
	}
	planned, _ := planDefaultPlaceholders(doc.Secrets)
	return planned, nil
}

// MigrateDefaultPlaceholders pins every entry without a stored placeholder to $ACORND_<NAME>
// and marks the file migrated. An entry whose new default would make a valid set of secrets
// invalid is pinned to the literal it had before, $MSB_<NAME>, and named in kept. Custom
// placeholders stay untouched. It writes the whole file atomically under the vault lock, so a
// crash leaves the old file or the new one, and a second run changes nothing. Values never reach
// a log or an error.
func (s *Store) MigrateDefaultPlaceholders() (changed int, kept []string, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	release, err := layout.Lock(s.path)
	if err != nil {
		return 0, nil, err
	}
	defer release()
	doc, exists, err := s.loadExisting()
	if err != nil || !exists || doc.PlaceholderPrefix == placeholderMigration {
		return 0, nil, err
	}
	planned, kept := planDefaultPlaceholders(doc.Secrets)
	for i := range planned {
		if planned[i].Placeholder != doc.Secrets[i].Placeholder {
			changed++
		}
	}
	doc.Secrets = planned
	doc.PlaceholderPrefix = placeholderMigration
	if err := s.save(doc); err != nil {
		return 0, nil, err
	}
	return changed - len(kept), kept, nil
}

// previousDefaultPrefix is what a secret without a stored placeholder showed before $ACORND_.
const previousDefaultPrefix = "$MSB_"

// planDefaultPlaceholders starts from what every defaulted entry showed before and moves them to
// $ACORND_ one at a time, keeping each move only if it breaks no set of secrets that was valid.
func planDefaultPlaceholders(entries []Entry) (planned []Entry, kept []string) {
	planned = append([]Entry(nil), entries...)
	var defaulted []int
	for i := range planned {
		if planned[i].Placeholder == "" {
			defaulted = append(defaulted, i)
			planned[i].Placeholder = previousDefaultPrefix + planned[i].Name
		}
	}
	for _, i := range defaulted {
		candidate := append([]Entry(nil), planned...)
		candidate[i].Placeholder = DefaultPlaceholderPrefix + candidate[i].Name
		if breaksValidSet(planned, candidate) {
			kept = append(kept, planned[i].Name)
			continue
		}
		planned = candidate
	}
	return planned, kept
}

// breaksValidSet reports whether an effective set valid before the change is invalid after it.
// The empty path is the set a workspace with no secrets of its own receives.
func breaksValidSet(before, after []Entry) bool {
	_, workspaces := documentGlobalsAndWorkspaces(before)
	for _, path := range append(sortedWorkspacePaths(workspaces), "") {
		if validateEffectiveSet(EffectiveEntries(before, path)) == nil &&
			validateEffectiveSet(EffectiveEntries(after, path)) != nil {
			return true
		}
	}
	return false
}

// List returns every entry's metadata, global and workspace, sorted by name.
func (s *Store) List() ([]Meta, error) {
	doc, err := s.read()
	if err != nil {
		return nil, err
	}
	metas := make([]Meta, 0, len(doc.Secrets))
	for _, entry := range doc.Secrets {
		metas = append(metas, entry.Meta())
	}
	sort.Slice(metas, func(i, j int) bool {
		if metas[i].Name != metas[j].Name {
			return metas[i].Name < metas[j].Name
		}
		return metas[i].Scope < metas[j].Scope
	})
	return metas, nil
}

// Global returns the install-wide entries.
func (s *Store) Global() ([]Meta, error) {
	all, err := s.List()
	if err != nil {
		return nil, err
	}
	global := make([]Meta, 0, len(all))
	for _, meta := range all {
		if meta.Scope == Global {
			global = append(global, meta)
		}
	}
	return global, nil
}

// ForWorkspace resolves what one folder receives. The workspace entries are its own; the
// effective list is the global set with any same-named workspace entry replacing it.
func (s *Store) ForWorkspace(workspace string) (Resolved, error) {
	workspace, err := workspacePath(workspace)
	if err != nil {
		return Resolved{}, err
	}
	doc, err := s.read()
	if err != nil {
		return Resolved{}, err
	}
	global, own := splitScopes(doc.Secrets, workspace)
	markOverrides(global, own)
	return Resolved{
		Global:    sorted(global),
		Workspace: sorted(own),
		Effective: combine(global, own),
	}, nil
}

// splitScopes is the two lists ForWorkspace works with: every global entry, and this folder's own.
func splitScopes(entries []Entry, workspace string) (global, own []Meta) {
	for _, entry := range entries {
		switch entry.Scope {
		case Global:
			global = append(global, entry.Meta())
		case Workspace:
			if entry.Workspace == workspace {
				own = append(own, entry.Meta())
			}
		}
	}
	return global, own
}

// markOverrides says which of each list the other one hides: a workspace entry with a global name
// wins, and the global one is still listed so a person can see what it is being hidden by.
func markOverrides(global, own []Meta) {
	globalNames := map[string]bool{}
	for _, meta := range global {
		globalNames[meta.Name] = true
	}
	ownNames := map[string]bool{}
	for _, meta := range own {
		ownNames[meta.Name] = true
	}
	for i := range global {
		global[i].Overridden = ownNames[global[i].Name]
	}
	for i := range own {
		own[i].Overrides = globalNames[own[i].Name]
	}
}

// combine is the effective list: the globals nothing hides, then every workspace entry.
func combine(global, own []Meta) []Meta {
	effective := make([]Meta, 0, len(global)+len(own))
	for _, meta := range global {
		if meta.Overridden {
			continue
		}
		meta.Source = Global
		effective = append(effective, meta)
	}
	for _, meta := range own {
		meta.Source = Workspace
		effective = append(effective, meta)
	}
	return effective
}

func sorted(metas []Meta) []Meta {
	sortByName(metas)
	return metas
}

// EffectiveEntries selects the entries one workspace receives from a full entry list: every
// global entry, with a same-named workspace entry winning. It is the same rule Resolve uses,
// exposed so a caller holding a projected list can apply it before a save.
func EffectiveEntries(entries []Entry, workspace string) []Entry {
	resolved := map[string]Entry{}
	for _, entry := range entries {
		if entry.Scope == Global {
			resolved[entry.Name] = entry
		}
	}
	for _, entry := range entries {
		if entry.Scope == Workspace && entry.Workspace == workspace {
			resolved[entry.Name] = entry
		}
	}
	out := make([]Entry, 0, len(resolved))
	for _, entry := range resolved {
		out = append(out, entry)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// Resolve returns the entries a sandbox for this workspace receives, values included. It is
// the one method that hands a value to a caller; everything the API and the model see uses
// Meta.
func (s *Store) Resolve(workspace string) ([]Entry, error) {
	workspace, err := workspacePath(workspace)
	if err != nil {
		return nil, err
	}
	doc, err := s.read()
	if err != nil {
		return nil, err
	}
	return EffectiveEntries(doc.Secrets, workspace), nil
}

// ResolveWithout is Resolve as it would be after deleting one entry, without writing. It lets a
// caller say what a removal will do before it is confirmed.
func (s *Store) ResolveWithout(workspace string, scope Scope, name string) ([]Entry, error) {
	workspace, err := workspacePath(workspace)
	if err != nil {
		return nil, err
	}
	doc, err := s.read()
	if err != nil {
		return nil, err
	}
	owner := ""
	if scope == Workspace {
		owner = workspace
	}
	entries := slices.Clone(doc.Secrets)
	if index := find(entries, scope, owner, name); index >= 0 {
		entries = slices.Delete(entries, index, index+1)
	}
	return EffectiveEntries(entries, workspace), nil
}

// DeleteWorkspace removes every entry of one folder and says how many there were. Global
// entries stay.
func (s *Store) DeleteWorkspace(workspace string) (int, error) {
	workspace, err := workspacePath(workspace)
	if err != nil {
		return 0, err
	}
	// No file holds nothing to delete, and a forget must not create one.
	if _, err := os.Stat(s.path); errors.Is(err, os.ErrNotExist) {
		return 0, nil
	}
	removed := 0
	err = s.update(func(doc *document) error {
		before := len(doc.Secrets)
		doc.Secrets = slices.DeleteFunc(doc.Secrets, func(entry Entry) bool {
			return entry.Scope == Workspace && entry.Workspace == workspace
		})
		removed = before - len(doc.Secrets)
		return nil
	})
	return removed, err
}

// Upsert creates or changes an entry and returns its metadata.
func (s *Store) Upsert(in Upsert) (Meta, error) {
	in, hosts, err := normalizeUpsert(in)
	if err != nil {
		return Meta{}, err
	}
	var meta Meta
	err = s.update(func(doc *document) error {
		var err error
		meta, err = applyUpsert(doc, in, hosts)
		return err
	})
	if err != nil {
		return Meta{}, err
	}
	return meta, nil
}

// PreviewEntries validates and applies an Upsert to a copy of the store and returns every
// entry the file would hold, without writing. It lets the edge check an engine before a save
// changes the vault.
func (s *Store) PreviewEntries(in Upsert) ([]Entry, error) {
	in, hosts, err := normalizeUpsert(in)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	release, err := layout.LockShared(s.path)
	if err != nil {
		return nil, err
	}
	defer release()
	doc, err := s.load()
	if err != nil {
		return nil, err
	}
	if _, err := applyUpsert(&doc, in, hosts); err != nil {
		return nil, err
	}
	return append([]Entry(nil), doc.Secrets...), nil
}

// TransientEntry validates a value that is never stored, such as a one-time secret, and returns
// it in the shape of a workspace entry so it can join an effective set.
func TransientEntry(in Upsert) (Entry, error) {
	in, hosts, err := normalizeUpsert(in)
	if err != nil {
		return Entry{}, err
	}
	entry, err := newEntry(in, hosts)
	if err != nil {
		return Entry{}, err
	}
	return entry, validatePlaceholder(entry.Placeholder)
}

// applyUpsert changes one document in memory and refuses any placeholder conflict the change
// would create in an affected effective set.
func applyUpsert(doc *document, in Upsert, hosts []string) (Meta, error) {
	index := find(doc.Secrets, in.Scope, in.Workspace, in.Name)
	candidate := append([]Entry(nil), doc.Secrets...)
	if index < 0 {
		entry, err := newEntry(in, hosts)
		if err != nil {
			return Meta{}, err
		}
		candidate = append(candidate, entry)
		index = len(candidate) - 1
	} else {
		entry, err := patchedEntry(candidate[index], in, hosts)
		if err != nil {
			return Meta{}, err
		}
		candidate[index] = entry
	}
	if err := validateDocumentEffect(candidate, in.Scope, in.Workspace, in.Name); err != nil {
		return Meta{}, err
	}
	doc.Secrets = candidate
	meta := candidate[index].Meta()
	markOverride(doc.Secrets, &meta)
	return meta, nil
}

// normalizeUpsert trims and checks what can be checked before the file is opened: a request that
// cannot be stored should not take the lock, and a host that is not a host should not reach the
// document at all.
func normalizeUpsert(in Upsert) (Upsert, []string, error) {
	in.Name = strings.TrimSpace(in.Name)
	in.Description = strings.TrimSpace(in.Description)
	workspace, err := normalizeWorkspace(in.Scope, in.Workspace)
	if err != nil {
		return in, nil, err
	}
	in.Workspace = workspace
	if err := validateUpsertIdentity(in); err != nil {
		return in, nil, err
	}
	if err := validateUpsertText(&in); err != nil {
		return in, nil, err
	}
	return normalizeUpsertHosts(in)
}

func validateUpsertIdentity(in Upsert) error {
	if err := validateName(in.Name); err != nil {
		return err
	}
	return validateScope(in.Scope, in.Workspace)
}

func validateUpsertText(in *Upsert) error {
	if in.Description != "" && len(in.Description) > maxDescBytes {
		return invalidf("description is longer than %d bytes", maxDescBytes)
	}
	if len(in.Value) > maxValueBytes {
		return invalidf("value is longer than %d bytes", maxValueBytes)
	}
	if in.Format != nil {
		format, err := normalizeFormat(*in.Format)
		if err != nil {
			return err
		}
		in.Format = &format
	}
	return nil
}

func normalizeUpsertHosts(in Upsert) (Upsert, []string, error) {
	if in.Hosts == nil {
		return in, nil, nil
	}
	hosts, err := normalizeHosts(*in.Hosts)
	if err != nil {
		return in, nil, err
	}
	return in, hosts, nil
}

// newEntry is the entry a first save creates, and the two things it has to have that a later save
// may leave alone: what it is for, and a value.
func newEntry(in Upsert, hosts []string) (Entry, error) {
	if in.Description == "" {
		return Entry{}, invalid("a new secret needs a description")
	}
	if in.Value == "" {
		return Entry{}, invalid("a new secret needs a value")
	}
	entry := Entry{
		Name:        in.Name,
		Description: in.Description,
		Scope:       in.Scope,
		Workspace:   in.Workspace,
		Value:       in.Value,
		Hosts:       hosts,
		RotatedAt:   time.Now().UTC(),
		// A value that goes everywhere is the useful default for a new secret; refusing every
		// place is the one answer that cannot work.
		Substitution: Substitution{Headers: true},
		AllowEnv:     true,
	}
	if in.Substitution != nil {
		if in.Substitution.empty() {
			return Entry{}, invalid("a secret needs at least one substitution location")
		}
		entry.Substitution = *in.Substitution
	}
	if in.Placeholder != nil {
		entry.Placeholder = *in.Placeholder
	}
	// Stored, not implied: an older gateway would read an empty one as $MSB_<name>.
	entry.Placeholder = EffectivePlaceholder(entry.Name, entry.Placeholder)
	if in.Format != nil {
		entry.Format = *in.Format
	}
	if in.AllowEnv != nil {
		entry.AllowEnv = *in.AllowEnv
	}
	return entry, nil
}

// patchedEntry applies a change to an entry that is already there. A field the caller did not give
// is left as it is, which is what makes a rotate a rotate rather than a replace — and a value that
// does change is a rotation, so its timestamp moves with it.
func patchedEntry(entry Entry, in Upsert, hosts []string) (Entry, error) {
	if in.Description != "" {
		entry.Description = in.Description
	}
	if in.Value != "" {
		entry.Value = in.Value
		entry.RotatedAt = time.Now().UTC()
	}
	if in.Hosts != nil {
		entry.Hosts = hosts
	}
	if in.Substitution != nil {
		if in.Substitution.empty() {
			return entry, invalid("a secret needs at least one substitution location")
		}
		entry.Substitution = *in.Substitution
	}
	if in.Placeholder != nil {
		entry.Placeholder = EffectivePlaceholder(entry.Name, *in.Placeholder)
	}
	if in.Format != nil {
		entry.Format = *in.Format
	}
	if in.AllowEnv != nil {
		entry.AllowEnv = *in.AllowEnv
	}
	return entry, nil
}

// Rotate replaces a value and its timestamp.
func (s *Store) Rotate(scope Scope, workspace, name, value string) (Meta, error) {
	name = strings.TrimSpace(name)
	workspace, err := normalizeWorkspace(scope, workspace)
	if err != nil {
		return Meta{}, err
	}
	if err := validateName(name); err != nil {
		return Meta{}, err
	}
	if err := validateScope(scope, workspace); err != nil {
		return Meta{}, err
	}
	if value == "" {
		return Meta{}, invalid("a rotated secret needs a value")
	}
	if len(value) > maxValueBytes {
		return Meta{}, invalidf("value is longer than %d bytes", maxValueBytes)
	}
	var meta Meta
	err = s.update(func(doc *document) error {
		index := find(doc.Secrets, scope, workspace, name)
		if index < 0 {
			return ErrNotFound
		}
		candidate := append([]Entry(nil), doc.Secrets...)
		candidate[index].Value = value
		candidate[index].RotatedAt = time.Now().UTC()
		if err := validateDocumentEffect(candidate, scope, workspace, name); err != nil {
			return err
		}
		doc.Secrets = candidate
		meta = candidate[index].Meta()
		markOverride(doc.Secrets, &meta)
		return nil
	})
	if err != nil {
		return Meta{}, err
	}
	return meta, nil
}

// Delete removes one entry.
func (s *Store) Delete(scope Scope, workspace, name string) error {
	name = strings.TrimSpace(name)
	workspace, err := normalizeWorkspace(scope, workspace)
	if err != nil {
		return err
	}
	if err := validateName(name); err != nil {
		return err
	}
	if err := validateScope(scope, workspace); err != nil {
		return err
	}
	return s.update(func(doc *document) error {
		index := find(doc.Secrets, scope, workspace, name)
		if index < 0 {
			return ErrNotFound
		}
		doc.Secrets = append(doc.Secrets[:index], doc.Secrets[index+1:]...)
		return nil
	})
}

// read takes a shared lock, so a read never sees a file being renamed under it and a CLI
// write waits for a gateway read to finish.
func (s *Store) read() (document, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	release, err := layout.LockShared(s.path)
	if err != nil {
		return document{}, err
	}
	defer release()
	return s.load()
}

// update takes the exclusive lock, reads the current file, applies the change, and writes
// the whole document. Nothing holds a value after the call returns except the caller.
func (s *Store) update(change func(*document) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	release, err := layout.Lock(s.path)
	if err != nil {
		return err
	}
	defer release()
	doc, err := s.load()
	if err != nil {
		return err
	}
	if err := change(&doc); err != nil {
		return err
	}
	return s.save(doc)
}

func (s *Store) load() (document, error) {
	doc, _, err := s.loadExisting()
	if err != nil {
		return document{}, err
	}
	return doc, nil
}

// loadExisting reads the file and says whether it exists. A fresh install has no file, and its
// first save already knows the current placeholder prefix.
func (s *Store) loadExisting() (document, bool, error) {
	payload, err := os.ReadFile(s.path)
	if errors.Is(err, os.ErrNotExist) {
		return document{Version: fileVersion, PlaceholderPrefix: placeholderMigration}, false, nil
	}
	if err != nil {
		return document{}, false, err
	}
	if len(bytes.TrimSpace(payload)) == 0 {
		return document{Version: fileVersion}, true, nil
	}
	var doc document
	if err := json.Unmarshal(payload, &doc); err != nil {
		return document{}, false, fmt.Errorf("%s is not valid JSON: %w", s.path, err)
	}
	if doc.Version != fileVersion {
		return document{}, false, fmt.Errorf("%s has version %d; this build reads version %d", s.path, doc.Version, fileVersion)
	}
	for _, entry := range doc.Secrets {
		if err := validateName(entry.Name); err != nil {
			return document{}, false, fmt.Errorf("%s: %w", s.path, err)
		}
		if err := validateScope(entry.Scope, entry.Workspace); err != nil {
			return document{}, false, fmt.Errorf("%s: %w", s.path, err)
		}
	}
	return doc, true, nil
}

func (s *Store) save(doc document) error {
	doc.Version = fileVersion
	payload, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return err
	}
	return layout.WriteFile(s.path, append(payload, '\n'))
}

// markOverride says whether a workspace entry has a global entry of the same name to
// replace. A global entry's Overridden flag needs a workspace, so ForWorkspace sets it.
func markOverride(entries []Entry, meta *Meta) {
	if meta.Scope != Workspace {
		return
	}
	for _, entry := range entries {
		if entry.Scope == Global && entry.Name == meta.Name {
			meta.Overrides = true
			return
		}
	}
}

func find(entries []Entry, scope Scope, workspace, name string) int {
	for i, entry := range entries {
		if entry.Scope == scope && entry.Workspace == workspace && entry.Name == name {
			return i
		}
	}
	return -1
}

func sortByName(metas []Meta) {
	sort.Slice(metas, func(i, j int) bool { return metas[i].Name < metas[j].Name })
}

// normalizeFormat trims a free-form hint and refuses only what cannot be stored as text:
// NUL, CR, LF, invalid UTF-8, or more than 120 bytes. It never parses the hint.
func normalizeFormat(raw string) (string, error) {
	if !utf8.ValidString(raw) {
		return "", invalid("format hint must be valid UTF-8 text")
	}
	if strings.ContainsAny(raw, "\x00\r\n") {
		return "", invalid("format hint cannot contain NUL, CR, or LF")
	}
	format := strings.TrimSpace(raw)
	if len(format) > maxFormatBytes {
		return "", invalidf("format hint is longer than %d bytes", maxFormatBytes)
	}
	return format, nil
}

// validatePlaceholder applies the generic safety rules to one effective literal. Format hints
// are never used here: they do not decide what a valid placeholder is.
func validatePlaceholder(placeholder string) error {
	if placeholder == "" {
		return invalid("a placeholder cannot be empty")
	}
	if len(placeholder) > maxPlaceholderBytes {
		return invalidf("placeholder is longer than %d bytes", maxPlaceholderBytes)
	}
	hasAlnum := false
	for i := 0; i < len(placeholder); i++ {
		char := placeholder[i]
		if char < 0x21 || char > 0x7E {
			return invalid("placeholder must use printable ASCII characters without spaces")
		}
		if !placeholderChar(char) {
			return invalid("placeholder may use only letters, digits, and _ $ . - + @ : / =")
		}
		if isASCIIAlnum(char) {
			hasAlnum = true
		}
	}
	if !hasAlnum {
		return invalid("placeholder must contain at least one letter or digit")
	}
	return nil
}

func placeholderChar(char byte) bool {
	return isASCIIAlnum(char) || strings.IndexByte("_$.-+@:/=", char) >= 0
}

func isASCIIAlnum(char byte) bool {
	return (char >= 'A' && char <= 'Z') || (char >= 'a' && char <= 'z') || (char >= '0' && char <= '9')
}

// validateEffectiveSet checks one workspace's effective secrets: every placeholder is safe,
// no two placeholders equal or contain each other, and no placeholder appears in any effective
// value (its own included). The refusal names secret names and never a value.
func ValidateEffectiveSet(entries []Entry) error {
	return validateEffectiveSet(entries)
}

type effectiveSecret struct {
	name        string
	placeholder string
	value       string
}

func validateEffectiveSet(entries []Entry) error {
	items := make([]effectiveSecret, 0, len(entries))
	for _, entry := range entries {
		placeholder := EffectivePlaceholder(entry.Name, entry.Placeholder)
		if err := validatePlaceholder(placeholder); err != nil {
			return invalidf("secret %s: %s", entry.Name, err.Error())
		}
		items = append(items, effectiveSecret{name: entry.Name, placeholder: placeholder, value: entry.Value})
	}
	if err := uniqueEffectivePlaceholders(items); err != nil {
		return err
	}
	return placeholdersOutsideValues(items)
}

func uniqueEffectivePlaceholders(items []effectiveSecret) error {
	for i := range items {
		for j := i + 1; j < len(items); j++ {
			a, b := items[i].placeholder, items[j].placeholder
			if strings.Contains(a, b) || strings.Contains(b, a) {
				return invalidf("secrets %s and %s have conflicting placeholders: one contains the other", items[i].name, items[j].name)
			}
		}
	}
	return nil
}

func placeholdersOutsideValues(items []effectiveSecret) error {
	for _, item := range items {
		for _, other := range items {
			if other.value != "" && strings.Contains(other.value, item.placeholder) {
				return invalidf("placeholder for %s appears in the value of %s", item.name, other.name)
			}
		}
	}
	return nil
}

// validateDocumentEffect checks every effective set that a change to one entry can touch. A
// workspace change touches that workspace; a global change touches the global-only set and
// every stored workspace where that global entry is not overridden.
func validateDocumentEffect(entries []Entry, scope Scope, workspace, name string) error {
	if scope == Workspace {
		return validateEffectiveSet(EffectiveEntries(entries, workspace))
	}
	globals, workspaces := documentGlobalsAndWorkspaces(entries)
	sort.Slice(globals, func(i, j int) bool { return globals[i].Name < globals[j].Name })
	if err := validateEffectiveSet(globals); err != nil {
		return err
	}
	for _, path := range sortedWorkspacePaths(workspaces) {
		if workspaceOverrides(entries, path, name) {
			continue
		}
		if err := validateEffectiveSet(EffectiveEntries(entries, path)); err != nil {
			return err
		}
	}
	return nil
}

func documentGlobalsAndWorkspaces(entries []Entry) ([]Entry, map[string]bool) {
	globals := make([]Entry, 0, len(entries))
	workspaces := map[string]bool{}
	for _, entry := range entries {
		switch entry.Scope {
		case Global:
			globals = append(globals, entry)
		case Workspace:
			if entry.Workspace != "" {
				workspaces[entry.Workspace] = true
			}
		}
	}
	return globals, workspaces
}

func sortedWorkspacePaths(workspaces map[string]bool) []string {
	paths := make([]string, 0, len(workspaces))
	for path := range workspaces {
		paths = append(paths, path)
	}
	sort.Strings(paths)
	return paths
}

func workspaceOverrides(entries []Entry, path, name string) bool {
	for _, entry := range entries {
		if entry.Scope == Workspace && entry.Workspace == path && entry.Name == name {
			return true
		}
	}
	return false
}

const (
	maxNameBytes        = 128
	maxValueBytes       = 64 * 1024
	maxDescBytes        = 500
	maxPlaceholderBytes = 256
	maxFormatBytes      = 120
)

var namePattern = regexp.MustCompile(`^[A-Z][A-Z0-9_]*$`)

var reservedNames = map[string]bool{
	"PATH": true, "HOME": true, "SHELL": true, "TERM": true, "USER": true,
	"HOSTNAME": true, "PWD": true, "OLDPWD": true, "SHLVL": true, "TMPDIR": true,
	"LANG": true, "IFS": true, "_": true,
}

func validateName(name string) error {
	if name == "" {
		return invalid("a secret needs a name")
	}
	if len(name) > maxNameBytes {
		return invalidf("name is longer than %d bytes", maxNameBytes)
	}
	if !namePattern.MatchString(name) {
		return invalidf("name %q must be an uppercase environment variable: A-Z, 0-9, and _", name)
	}
	if reservedNames[name] || strings.HasPrefix(name, "MSB_") || strings.HasPrefix(name, "ACORND_") {
		return invalidf("name %q is reserved by the sandbox or the host", name)
	}
	return nil
}

func validateScope(scope Scope, workspace string) error {
	switch scope {
	case Global:
		if workspace != "" {
			return invalid("a global secret cannot name a workspace")
		}
	case Workspace:
		if workspace == "" {
			return invalid("a workspace secret needs a workspace folder")
		}
		if !filepath.IsAbs(workspace) {
			return invalid("a workspace folder must be an absolute path")
		}
	default:
		return invalidf("unknown secret scope %q", scope)
	}
	return nil
}

func normalizeWorkspace(scope Scope, workspace string) (string, error) {
	workspace = strings.TrimSpace(workspace)
	if scope == Global {
		if workspace != "" {
			return "", invalid("a global secret cannot name a workspace")
		}
		return "", nil
	}
	if scope != Workspace {
		return workspace, nil
	}
	if workspace == "" {
		return "", invalid("a workspace secret needs a workspace folder")
	}
	abs, err := filepath.Abs(workspace)
	if err != nil {
		return "", err
	}
	return filepath.Clean(abs), nil
}

func workspacePath(workspace string) (string, error) {
	if strings.TrimSpace(workspace) == "" {
		return "", invalid("a workspace folder is required")
	}
	abs, err := filepath.Abs(workspace)
	if err != nil {
		return "", err
	}
	return filepath.Clean(abs), nil
}

func normalizeHosts(hosts []string) ([]string, error) {
	seen := map[string]bool{}
	out := make([]string, 0, len(hosts))
	for _, raw := range hosts {
		host := strings.ToLower(strings.TrimSpace(raw))
		if host == "" {
			continue
		}
		if err := validateHost(host); err != nil {
			return nil, err
		}
		if !seen[host] {
			seen[host] = true
			out = append(out, host)
		}
	}
	sort.Strings(out)
	return out, nil
}

// validateHost is the shape a host may take. A secret's host list is what keeps a value from
// reaching anywhere else, so the check is strict about the form and generous about the wildcard:
// a leading "*." is the one wildcard allowed, because it is the one a person means.
func validateHost(host string) error {
	if host == "*" {
		return invalid("a secret cannot allow every host; name the hosts it may reach")
	}
	if len(host) > maxHostBytes {
		return invalidf("host %q is too long", host)
	}
	if strings.Contains(host, "..") {
		return invalidf("host %q has an empty label", host)
	}
	label, err := hostLabel(host)
	if err != nil {
		return err
	}
	for part := range strings.SplitSeq(label, ".") {
		if err := validateLabel(host, part); err != nil {
			return err
		}
	}
	return nil
}

// hostLabel drops the one allowed wildcard, and refuses every other use of one: "*" anywhere but
// the leading place is a pattern the engine would read as a different thing than the person meant.
func hostLabel(host string) (string, error) {
	if !strings.HasPrefix(host, "*.") {
		if strings.Contains(host, "*") {
			return "", invalidf("host %q may use a wildcard only as a leading *.", host)
		}
		return host, nil
	}
	label := strings.TrimPrefix(host, "*.")
	if label == "" {
		return "", invalid("a wildcard needs a domain after *.")
	}
	return label, nil
}

// validateLabel is one dot-separated part: what a hostname label may contain, and nothing else.
func validateLabel(host, part string) error {
	if part == "" || len(part) > maxLabelBytes {
		return invalidf("host %q has an invalid label", host)
	}
	if strings.HasPrefix(part, "-") || strings.HasSuffix(part, "-") {
		return invalidf("host %q has a label starting or ending with -", host)
	}
	if strings.IndexFunc(part, func(char rune) bool { return !hostChar(char) }) >= 0 {
		return invalidf("host %q has a character a hostname cannot have", host)
	}
	return nil
}

// hostChar is the alphabet a hostname label has: lower-case ASCII, digits and the hyphen. Anything
// else is either a homograph or a mistake, and both are refused.
func hostChar(char rune) bool {
	return (char >= 'a' && char <= 'z') || (char >= '0' && char <= '9') || char == '-'
}
