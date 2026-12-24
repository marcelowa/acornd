// Device sessions: one record per signed-in device, stored as a token hash in sessions.json in
// the install folder (plan D5). The token itself lives only in the browser cookie or the
// desktop keychain; every request looks up its hash, so revoking a record takes effect on the
// next request.
package sessions

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/layout"
)

const (
	// Lifetime is 180 days of inactivity: activity slides it and there is no absolute maximum.
	// It is exported so the cookie layer sets Max-Age from the same number rather than repeating it.
	Lifetime = 180 * 24 * time.Hour
	// RenewalWindow is when a browser's cookie should be refreshed: remaining lifetime below 90
	// days, so a browser that caps cookies near 400 days does not drop a live session.
	RenewalWindow = 90 * 24 * time.Hour
	// touchInterval throttles last_seen and expiry writes to at most once per hour per session.
	touchInterval = time.Hour
	// maxPerUser is the device cap. A new login over the cap drops only that user's least recently
	// used session.
	maxPerUser = 20
	tokenBytes = 32
	idBytes    = 16
)

// Client is the kind of device a session belongs to. It is display metadata, never a proof.
type Client string

const (
	// ClientWeb is the browser or mobile webview.
	ClientWeb Client = "web"
	// ClientDesktop is the desktop shell storing the token in the OS keychain.
	ClientDesktop Client = "desktop"
	// ClientMobile is the mobile webview.
	ClientMobile Client = "mobile"
)

// Record is one stored session. TokenHash is the SHA-256 of the raw token, never the token.
type Record struct {
	ID         string    `json:"id"`
	Email      string    `json:"email"`
	TokenHash  string    `json:"token_hash"`
	Client     Client    `json:"client"`
	Label      string    `json:"label,omitempty"`
	Created    time.Time `json:"created"`
	LastSeen   time.Time `json:"last_seen"`
	ExpiresAt  time.Time `json:"expires_at"`
	VerifiedAt time.Time `json:"verified_at"`
}

// View is the shape an API-facing device list may serialize: the session metadata without the
// token hash.
type View struct {
	ID         string    `json:"id"`
	Email      string    `json:"email"`
	Client     Client    `json:"client"`
	Label      string    `json:"label,omitempty"`
	Created    time.Time `json:"created"`
	LastSeen   time.Time `json:"last_seen"`
	ExpiresAt  time.Time `json:"expires_at"`
	VerifiedAt time.Time `json:"verified_at"`
}

// ErrNotFound is set verified_at for a session id that is no longer there.
var ErrNotFound = errors.New("that session is not here")

// Store is one sessions file. The zero value is not usable: Open sets the path.
type Store struct {
	path string
	// mu serialises this process's writers; layout.Lock serialises two processes.
	mu sync.Mutex
	// Now is the clock, so tests can expire and slide a session without waiting. Nil means time.Now.
	Now func() time.Time
}

type document struct {
	Sessions []Record `json:"sessions"`
}

// Open reads a sessions store, or starts an empty one when the file is not there. The folder is
// created 0700 when missing; the file itself is only written by the first change.
func Open(path string) (*Store, error) {
	if strings.TrimSpace(path) == "" {
		return nil, errors.New("sessions: a store needs a path")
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

// HashToken is the at-rest form of a session token: hex SHA-256. The raw token is 32 bytes in
// base64url and is shown once to the device.
func HashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// View strips the token hash from a record for an API response.
func (r Record) View() View {
	return View{
		ID: r.ID, Email: r.Email, Client: r.Client, Label: r.Label,
		Created: r.Created, LastSeen: r.LastSeen, ExpiresAt: r.ExpiresAt, VerifiedAt: r.VerifiedAt,
	}
}

// Create mints a device session: a random 32-byte token returned once, a public id, and a record
// holding only the token hash. It cleans expired records, enforces the 20-session cap for that
// user by dropping that user's least recently used session, and returns the record and raw token.
func (s *Store) Create(email string, client Client, label string) (Record, string, error) {
	if strings.TrimSpace(email) == "" {
		return Record{}, "", errors.New("a session needs an email address")
	}
	return s.create(email, client, label)
}

// CreateInstallAdmin mints the break-glass session for an install that has no admin record yet:
// the install token proved the admin, so the record carries no email until someone claims one.
func (s *Store) CreateInstallAdmin(client Client, label string) (Record, string, error) {
	return s.create("", client, label)
}

func (s *Store) create(email string, client Client, label string) (Record, string, error) {
	if !validClient(client) {
		return Record{}, "", fmt.Errorf("%q is not a session client: use web, desktop or mobile", client)
	}
	rawToken := make([]byte, tokenBytes)
	if _, err := rand.Read(rawToken); err != nil {
		return Record{}, "", fmt.Errorf("creating a session token: %w", err)
	}
	token := base64.RawURLEncoding.EncodeToString(rawToken)
	rawID := make([]byte, idBytes)
	if _, err := rand.Read(rawID); err != nil {
		return Record{}, "", fmt.Errorf("creating a session id: %w", err)
	}
	id := base64.RawURLEncoding.EncodeToString(rawID)

	s.mu.Lock()
	defer s.mu.Unlock()
	release, records, _, now, err := s.lockLoad()
	if err != nil {
		return Record{}, "", err
	}
	defer release()
	record := Record{
		ID:         id,
		Email:      email,
		TokenHash:  HashToken(token),
		Client:     client,
		Label:      label,
		Created:    now,
		LastSeen:   now,
		ExpiresAt:  now.Add(Lifetime),
		VerifiedAt: now,
	}
	records = append(records, record)
	records = enforceCap(records, email)
	if err := s.write(records, now); err != nil {
		return Record{}, "", err
	}
	return record, token, nil
}

// Lookup finds a session by token hash. A found session's last_seen and expiry slide at most
// once per hour: inside the hour it neither changes the record nor rewrites the file, so a
// stream or polling client does not cause a write storm. Expired records are cleaned on load.
func (s *Store) Lookup(tokenHash string) (Record, bool, error) {
	record, found, _, err := s.LookupForRequest(tokenHash)
	return record, found, err
}

// LookupForRequest is Lookup plus whether the browser cookie should be renewed: the record's
// remaining lifetime was below RenewalWindow before this request's touch slid it back to a full
// lifetime. Checking before the slide is what makes a session returning after ninety idle days
// refresh its cookie instead of losing it (plan D5).
func (s *Store) LookupForRequest(tokenHash string) (Record, bool, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	release, records, dirty, now, err := s.lockLoad()
	if err != nil {
		return Record{}, false, false, err
	}
	defer release()
	index := findByTokenHash(records, tokenHash)
	if index < 0 {
		if dirty {
			if err := s.write(records, now); err != nil {
				return Record{}, false, false, err
			}
		}
		return Record{}, false, false, nil
	}
	record := &records[index]
	renew := record.ExpiresAt.Sub(now) < RenewalWindow
	touched := false
	if now.Sub(record.LastSeen) >= touchInterval {
		record.LastSeen = now
		record.ExpiresAt = now.Add(Lifetime)
		touched = true
	}
	if dirty || touched {
		if err := s.write(records, now); err != nil {
			return Record{}, false, false, err
		}
	}
	return *record, true, renew, nil
}

// NeedsRenewal reports whether a session's remaining lifetime is below 90 days, which is the
// point to send the browser a fresh cookie.
func (s *Store) NeedsRenewal(record Record) bool {
	return record.ExpiresAt.Sub(s.now()) < RenewalWindow
}

// SetVerified records that the device re-authenticated for a sensitive action at the store's
// clock. It is separate from activity so a step-up does not slide last_seen on its own.
func (s *Store) SetVerified(id string) (Record, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	release, records, dirty, now, err := s.lockLoad()
	if err != nil {
		return Record{}, err
	}
	defer release()
	for index := range records {
		if records[index].ID != id {
			continue
		}
		records[index].VerifiedAt = now
		if err := s.write(records, now); err != nil {
			return Record{}, err
		}
		return records[index], nil
	}
	if dirty {
		if err := s.write(records, now); err != nil {
			return Record{}, err
		}
	}
	return Record{}, ErrNotFound
}

// List answers one user's sessions, newest activity first, after cleaning expired records.
func (s *Store) List(email string) ([]Record, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	release, records, dirty, now, err := s.lockLoad()
	if err != nil {
		return nil, err
	}
	defer release()
	if dirty {
		if err := s.write(records, now); err != nil {
			return nil, err
		}
	}
	out := make([]Record, 0)
	for _, record := range records {
		if record.Email == email {
			out = append(out, record)
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if !out[i].LastSeen.Equal(out[j].LastSeen) {
			return out[i].LastSeen.After(out[j].LastSeen)
		}
		if !out[i].Created.Equal(out[j].Created) {
			return out[i].Created.After(out[j].Created)
		}
		return out[i].ID < out[j].ID
	})
	return out, nil
}

// Revoke ends one session for that user. The email check keeps a caller from ending another
// user's device by guessing an id.
func (s *Store) Revoke(email, id string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	release, records, dirty, now, err := s.lockLoad()
	if err != nil {
		return false, err
	}
	defer release()
	for index := range records {
		if records[index].ID != id || records[index].Email != email {
			continue
		}
		records = append(records[:index], records[index+1:]...)
		if err := s.write(records, now); err != nil {
			return false, err
		}
		return true, nil
	}
	if dirty {
		if err := s.write(records, now); err != nil {
			return false, err
		}
	}
	return false, nil
}

// RevokeAll ends every session for one user, leaving every other user's sessions untouched.
func (s *Store) RevokeAll(email string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	release, records, dirty, now, err := s.lockLoad()
	if err != nil {
		return err
	}
	defer release()
	kept := make([]Record, 0, len(records))
	removed := false
	for _, record := range records {
		if record.Email == email {
			removed = true
			continue
		}
		kept = append(kept, record)
	}
	if removed || dirty {
		if err := s.write(kept, now); err != nil {
			return err
		}
	}
	return nil
}

func validClient(client Client) bool {
	return client == ClientWeb || client == ClientDesktop || client == ClientMobile
}

func (s *Store) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// lockLoad takes the file lock and loads records with expired ones removed. dirty reports that
// the file held expired records, so a read-only caller can persist the cleanup.
func (s *Store) lockLoad() (func(), []Record, bool, time.Time, error) {
	now := s.now()
	release, err := layout.Lock(s.path)
	if err != nil {
		return nil, nil, false, time.Time{}, err
	}
	records, dirty, err := s.load(now)
	if err != nil {
		release()
		return nil, nil, false, time.Time{}, err
	}
	return release, records, dirty, now, nil
}

// load reads and parses the file, dropping expired records in memory. The caller holds the lock.
func (s *Store) load(now time.Time) ([]Record, bool, error) {
	payload, err := os.ReadFile(s.path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, false, nil
		}
		return nil, false, err
	}
	var parsed document
	if err := json.Unmarshal(payload, &parsed); err != nil {
		return nil, false, fmt.Errorf("%s is not a sessions file: %w", s.path, err)
	}
	kept := make([]Record, 0, len(parsed.Sessions))
	for _, record := range parsed.Sessions {
		if expired(record, now) {
			continue
		}
		kept = append(kept, record)
	}
	return kept, len(kept) != len(parsed.Sessions), nil
}

// write replaces the file atomically with 0600 after dropping any expired record, so a record
// that expired between load and write does not survive either path.
func (s *Store) write(records []Record, now time.Time) error {
	kept := make([]Record, 0, len(records))
	for _, record := range records {
		if expired(record, now) {
			continue
		}
		kept = append(kept, record)
	}
	payload, err := json.MarshalIndent(document{Sessions: kept}, "", "  ")
	if err != nil {
		return err
	}
	return layout.WriteFile(s.path, append(payload, '\n'))
}

func expired(record Record, now time.Time) bool {
	return !now.Before(record.ExpiresAt)
}

// enforceCap keeps at most maxPerUser sessions for email, dropping the least recently used one
// and leaving every other user's sessions alone. Ties fall back to the older creation time and
// then the earlier record, which keeps the newly appended session on a frozen test clock.
func enforceCap(records []Record, email string) []Record {
	for {
		count := 0
		oldest := -1
		for index, record := range records {
			if record.Email != email {
				continue
			}
			count++
			if oldest == -1 || older(record, records[oldest]) {
				oldest = index
			}
		}
		if count <= maxPerUser {
			return records
		}
		records = append(records[:oldest], records[oldest+1:]...)
	}
}

func older(a, b Record) bool {
	if !a.LastSeen.Equal(b.LastSeen) {
		return a.LastSeen.Before(b.LastSeen)
	}
	return a.Created.Before(b.Created)
}

func findByTokenHash(records []Record, tokenHash string) int {
	for index := range records {
		if records[index].TokenHash == tokenHash {
			return index
		}
	}
	return -1
}
