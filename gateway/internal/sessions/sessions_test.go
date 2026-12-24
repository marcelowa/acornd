package sessions

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/layout"
)

func freshStore(t *testing.T) (*Store, *time.Time, string) {
	t.Helper()
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	path := layout.Sessions(t.TempDir())
	store, err := Open(path)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	store.Now = func() time.Time { return now }
	return store, &now, path
}

func hashOf(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func readRecords(t *testing.T, path string) []Record {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	var doc document
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("decode: %v", err)
	}
	return doc.Sessions
}

func recordByID(records []Record, id string) (Record, bool) {
	for _, record := range records {
		if record.ID == id {
			return record, true
		}
	}
	return Record{}, false
}

func TestCreateStoresHashedTokenAndRecordFields(t *testing.T) {
	store, now, path := freshStore(t)
	createdAt := *now
	record, token, err := store.Create("ana@example.com", ClientWeb, "Firefox on Linux")
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	decoded, err := base64.RawURLEncoding.DecodeString(token)
	if err != nil || len(decoded) != 32 || len(token) != 43 {
		t.Errorf("token = %q (decodes to %d bytes): want 32 random bytes in raw base64url", token, len(decoded))
	}
	if record.ID == "" {
		t.Error("the record has no public id")
	}
	if record.Email != "ana@example.com" || record.Client != ClientWeb || record.Label != "Firefox on Linux" {
		t.Errorf("record identity = %+v", record)
	}
	if record.TokenHash != hashOf(token) || record.TokenHash == token {
		t.Errorf("token hash = %q, want SHA-256 of the token", record.TokenHash)
	}
	if !record.Created.Equal(createdAt) || !record.LastSeen.Equal(createdAt) ||
		!record.ExpiresAt.Equal(createdAt.Add(Lifetime)) || !record.VerifiedAt.Equal(createdAt) {
		t.Errorf("record times = %+v, want created/last-seen/verified now and expiry in 180 days", record)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read file: %v", err)
	}
	if strings.Contains(string(raw), token) {
		t.Errorf("the file holds the raw token:\n%s", raw)
	}
	if !strings.Contains(string(raw), record.TokenHash) {
		t.Errorf("the file does not hold the token hash:\n%s", raw)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat: %v", err)
	}
	if mode := info.Mode().Perm(); mode != 0o600 {
		t.Errorf("mode = %o, want 600", mode)
	}
	entries, err := os.ReadDir(filepath.Dir(path))
	if err != nil {
		t.Fatalf("readdir: %v", err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".") && strings.Contains(entry.Name(), "sessions.json") {
			t.Errorf("a temp file was left behind: %s", entry.Name())
		}
	}

	// The record survives a restart through a new store on the same file.
	reopened, err := Open(path)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	reopened.Now = store.Now
	loaded, found, err := reopened.Lookup(record.TokenHash)
	if err != nil || !found {
		t.Fatalf("lookup after restart: found=%v err=%v", found, err)
	}
	if loaded.ID != record.ID || loaded.Email != record.Email || loaded.Client != record.Client ||
		loaded.Label != record.Label || !loaded.Created.Equal(createdAt) || !loaded.ExpiresAt.Equal(record.ExpiresAt) {
		t.Errorf("reloaded record = %+v, want %+v", loaded, record)
	}

	if _, _, err := store.Create("", ClientWeb, ""); err == nil {
		t.Error("an empty email was accepted")
	}
	if _, _, err := store.Create("ana@example.com", Client("television"), ""); err == nil {
		t.Error("an unknown client was accepted")
	}
	if _, err := Open("   "); err == nil {
		t.Error("a store with no path was opened")
	}
	base := t.TempDir()
	file := filepath.Join(base, "acornd")
	if err := os.WriteFile(file, []byte("not a folder"), 0o600); err != nil {
		t.Fatalf("write: %v", err)
	}
	if _, err := Open(filepath.Join(file, "sessions.json")); err == nil {
		t.Error("a store was opened under a file")
	}
}

func TestLookupByTokenHashAndUnknown(t *testing.T) {
	store, _, _ := freshStore(t)
	first, token, err := store.Create("ana@example.com", ClientWeb, "Browser")
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	second, _, err := store.Create("bo@example.com", ClientDesktop, "Desktop")
	if err != nil {
		t.Fatalf("create second: %v", err)
	}
	if got, found, err := store.Lookup(first.TokenHash); err != nil || !found || got.ID != first.ID {
		t.Errorf("lookup first = %+v, %v, %v", got, found, err)
	}
	if got, found, err := store.Lookup(second.TokenHash); err != nil || !found || got.ID != second.ID {
		t.Errorf("lookup second = %+v, %v, %v", got, found, err)
	}
	if _, found, err := store.Lookup(hashOf("not-a-real-token")); err != nil || found {
		t.Errorf("unknown hash found=%v err=%v, want not found", found, err)
	}
	if _, found, err := store.Lookup(token); err != nil || found {
		t.Errorf("the raw token matched as a hash: found=%v err=%v", found, err)
	}
	if got := HashToken(token); got != first.TokenHash {
		t.Errorf("HashToken = %q, want %q", got, first.TokenHash)
	}
}

func TestTwoDevicesIndependentAndListPerUser(t *testing.T) {
	store, now, _ := freshStore(t)
	start := *now
	web, _, err := store.Create("ana@example.com", ClientWeb, "Browser")
	if err != nil {
		t.Fatalf("create web: %v", err)
	}
	*now = now.Add(time.Minute)
	desktop, _, err := store.Create("ana@example.com", ClientDesktop, "Laptop")
	if err != nil {
		t.Fatalf("create desktop: %v", err)
	}
	*now = now.Add(time.Minute)
	mobile, _, err := store.Create("bo@example.com", ClientMobile, "Phone")
	if err != nil {
		t.Fatalf("create mobile: %v", err)
	}
	listed, err := store.List("ana@example.com")
	if err != nil {
		t.Fatalf("list ana: %v", err)
	}
	if len(listed) != 2 {
		t.Fatalf("ana has %d sessions, want 2: %+v", len(listed), listed)
	}
	if listed[0].ID != desktop.ID || listed[1].ID != web.ID {
		t.Errorf("list order = %s, %s; want newest visit first", listed[0].ID, listed[1].ID)
	}
	if listed[0].Client != ClientDesktop || listed[1].Client != ClientWeb {
		t.Errorf("clients = %q, %q", listed[0].Client, listed[1].Client)
	}
	other, err := store.List("bo@example.com")
	if err != nil || len(other) != 1 || other[0].ID != mobile.ID {
		t.Errorf("bo list = %+v, %v", other, err)
	}
	if none, err := store.List("nobody@example.com"); err != nil || len(none) != 0 {
		t.Errorf("unknown user list = %+v, %v", none, err)
	}
	if _, found, err := store.Lookup(web.TokenHash); err != nil || !found || !web.Created.Equal(start) {
		t.Errorf("web device lookup = found %v, err %v", found, err)
	}
}

func TestLookupSlidesExpiryAndThrottlesToOnceAnHour(t *testing.T) {
	store, now, path := freshStore(t)
	createdAt := *now
	record, err := createForTest(store, "ana@example.com")
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read initial: %v", err)
	}

	*now = createdAt.Add(30 * time.Minute)
	got, found, err := store.Lookup(record.TokenHash)
	if err != nil || !found || got.ID != record.ID {
		t.Fatalf("lookup inside the hour: found=%v err=%v got=%+v", found, err, got)
	}
	if !got.LastSeen.Equal(createdAt) || !got.ExpiresAt.Equal(createdAt.Add(Lifetime)) {
		t.Errorf("lookup inside the hour moved the clock: %+v", got)
	}
	unchanged, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read unchanged: %v", err)
	}
	if string(unchanged) != string(before) {
		t.Error("lookup inside the hour rewrote the file")
	}

	*now = createdAt.Add(time.Hour)
	got, found, err = store.Lookup(record.TokenHash)
	if err != nil || !found {
		t.Fatalf("lookup at the hour: found=%v err=%v", found, err)
	}
	if !got.LastSeen.Equal(*now) || !got.ExpiresAt.Equal(now.Add(Lifetime)) {
		t.Errorf("lookup at the hour did not slide: %+v", got)
	}
	afterTouch, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read touched: %v", err)
	}
	if string(afterTouch) == string(before) {
		t.Error("the slide was not written to the file")
	}

	*now = createdAt.Add(time.Hour + 30*time.Minute)
	got, found, err = store.Lookup(record.TokenHash)
	if err != nil || !found {
		t.Fatalf("lookup half an hour later: found=%v err=%v", found, err)
	}
	if !got.LastSeen.Equal(createdAt.Add(time.Hour)) || !got.ExpiresAt.Equal(createdAt.Add(time.Hour).Add(180*24*time.Hour)) {
		t.Errorf("a second lookup inside the hour moved the clock: %+v", got)
	}
	still, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read still: %v", err)
	}
	if string(still) != string(afterTouch) {
		t.Error("lookup inside the second hour rewrote the file")
	}

	*now = createdAt.Add(2 * time.Hour)
	got, found, err = store.Lookup(record.TokenHash)
	if err != nil || !found {
		t.Fatalf("lookup two hours later: found=%v err=%v", found, err)
	}
	if !got.LastSeen.Equal(*now) || !got.ExpiresAt.Equal(now.Add(Lifetime)) {
		t.Errorf("lookup after another hour did not slide: %+v", got)
	}
}

func createForTest(store *Store, email string) (Record, error) {
	record, _, err := store.Create(email, ClientWeb, "Test")
	if err != nil {
		return Record{}, err
	}
	return record, nil
}

func TestSessionExpiresAfterInactivityAndHasNoAbsoluteMaximum(t *testing.T) {
	store, now, path := freshStore(t)
	createdAt := *now
	record, err := createForTest(store, "ana@example.com")
	if err != nil {
		t.Fatalf("create: %v", err)
	}

	// Activity every hundred days keeps a session alive past the 180-day lifetime: there is no
	// absolute maximum, only inactivity.
	*now = createdAt.Add(100 * 24 * time.Hour)
	if _, found, err := store.Lookup(record.TokenHash); err != nil || !found {
		t.Fatalf("lookup at 100 days: found=%v err=%v", found, err)
	}
	*now = createdAt.Add(200 * 24 * time.Hour)
	got, found, err := store.Lookup(record.TokenHash)
	if err != nil || !found {
		t.Fatalf("lookup at 200 days: found=%v err=%v", found, err)
	}
	if !got.ExpiresAt.Equal(now.Add(180 * 24 * time.Hour)) {
		t.Errorf("expiry = %s, want 180 days from the last visit", got.ExpiresAt)
	}

	// A session untouched for the full 180 days is gone at the boundary, and cleaned from the file.
	*now = createdAt.Add(200*24*time.Hour + Lifetime)
	if _, found, err := store.Lookup(record.TokenHash); err != nil || found {
		t.Errorf("expired lookup found=%v err=%v, want gone", found, err)
	}
	if records := readRecords(t, path); len(records) != 0 {
		t.Errorf("expired record survived in the file: %+v", records)
	}
}

func TestSessionIsAliveOneSecondBeforeExpiry(t *testing.T) {
	store, now, _ := freshStore(t)
	createdAt := *now
	record, err := createForTest(store, "ana@example.com")
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	*now = createdAt.Add(Lifetime - time.Second)
	if _, found, err := store.Lookup(record.TokenHash); err != nil || !found {
		t.Errorf("a session one second before expiry found=%v err=%v", found, err)
	}
}

func TestExpiredSessionsAreCleanedOnLoadAndWrite(t *testing.T) {
	store, now, path := freshStore(t)
	if _, _, err := store.Create("ana@example.com", ClientWeb, "Old"); err != nil {
		t.Fatalf("create old: %v", err)
	}
	*now = now.Add(100 * 24 * time.Hour)
	young, _, err := store.Create("ana@example.com", ClientMobile, "Young")
	if err != nil {
		t.Fatalf("create young: %v", err)
	}
	*now = now.Add(81 * 24 * time.Hour) // old expired, young alive

	reopened, err := Open(path)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	reopened.Now = store.Now
	listed, err := reopened.List("ana@example.com")
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(listed) != 1 || listed[0].ID != young.ID {
		t.Errorf("loaded records = %+v, want only the young one", listed)
	}
	if records := readRecords(t, path); len(records) != 1 || records[0].ID != young.ID {
		t.Errorf("cleanup on load was not written: %+v", records)
	}

	// A write also cleans records that expired since the last load.
	*now = now.Add(180 * 24 * time.Hour)
	expiredYoung := young
	if _, _, err := store.Create("bo@example.com", ClientDesktop, "New"); err != nil {
		t.Fatalf("create after expiry: %v", err)
	}
	records := readRecords(t, path)
	if len(records) != 1 || records[0].Email != "bo@example.com" {
		t.Errorf("cleanup on write left %+v", records)
	}
	if _, found, err := store.Lookup(expiredYoung.TokenHash); err != nil || found {
		t.Errorf("expired young record found=%v err=%v", found, err)
	}
}

func TestNeedsRenewalBelowNinetyDays(t *testing.T) {
	store, now, _ := freshStore(t)
	record, err := createForTest(store, "ana@example.com")
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	cases := []struct {
		name string
		at   time.Time
		want bool
	}{
		{"far from expiry", record.Created.Add(RenewalWindow - 24*time.Hour), false},
		{"exactly ninety days left", record.Created.Add(RenewalWindow), false},
		{"one second past ninety days", record.Created.Add(RenewalWindow + time.Second), true},
		{"past expiry", record.ExpiresAt.Add(time.Second), true},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			*now = test.at
			if got := store.NeedsRenewal(record); got != test.want {
				t.Errorf("NeedsRenewal(%s) = %v, want %v", test.at, got, test.want)
			}
		})
	}
}

func TestSetVerified(t *testing.T) {
	store, now, path := freshStore(t)
	record, err := createForTest(store, "ana@example.com")
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	*now = now.Add(2 * time.Hour)
	verified, err := store.SetVerified(record.ID)
	if err != nil {
		t.Fatalf("set verified: %v", err)
	}
	if !verified.VerifiedAt.Equal(*now) || !verified.LastSeen.Equal(record.LastSeen) {
		t.Errorf("verified record = %+v, want verified_at now and last_seen untouched", verified)
	}
	if records := readRecords(t, path); len(records) != 1 || !records[0].VerifiedAt.Equal(*now) {
		t.Errorf("verified_at was not written: %+v", records)
	}
	if _, err := store.SetVerified("missing-id"); !errors.Is(err, ErrNotFound) {
		t.Errorf("missing set verified err = %v, want ErrNotFound", err)
	}
}

func TestRevokeOneAndRevokeAll(t *testing.T) {
	store, _, path := freshStore(t)
	a1, _, err := store.Create("ana@example.com", ClientWeb, "Browser")
	if err != nil {
		t.Fatalf("create a1: %v", err)
	}
	a2, _, err := store.Create("ana@example.com", ClientDesktop, "Laptop")
	if err != nil {
		t.Fatalf("create a2: %v", err)
	}
	b1, _, err := store.Create("bo@example.com", ClientMobile, "Phone")
	if err != nil {
		t.Fatalf("create b1: %v", err)
	}
	revoked, err := store.Revoke("ana@example.com", a1.ID)
	if err != nil || !revoked {
		t.Fatalf("revoke one = %v, %v; want true", revoked, err)
	}
	if records := readRecords(t, path); len(records) != 2 {
		t.Fatalf("file has %d sessions after revoke one, want 2", len(records))
	}
	if _, found, _ := store.Lookup(a1.TokenHash); found {
		t.Error("the revoked session still resolves")
	}
	if _, found, _ := store.Lookup(a2.TokenHash); !found {
		t.Error("revoking one device removed the other")
	}
	if revoked, err := store.Revoke("bo@example.com", a2.ID); err != nil || revoked {
		t.Errorf("another user revoked ana's session = %v, %v; want false", revoked, err)
	}
	if revoked, err := store.Revoke("ana@example.com", a1.ID); err != nil || revoked {
		t.Errorf("revoking twice = %v, %v; want false", revoked, err)
	}
	if err := store.RevokeAll("ana@example.com"); err != nil {
		t.Fatalf("revoke all: %v", err)
	}
	ana, err := store.List("ana@example.com")
	if err != nil || len(ana) != 0 {
		t.Errorf("ana after revoke all = %+v, %v", ana, err)
	}
	bo, err := store.List("bo@example.com")
	if err != nil || len(bo) != 1 || bo[0].ID != b1.ID {
		t.Errorf("bo after ana revoke all = %+v, %v", bo, err)
	}
	if err := store.RevokeAll("nobody@example.com"); err != nil {
		t.Errorf("revoke all for unknown user: %v", err)
	}
	reopened, err := Open(path)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	reopened.Now = store.Now
	if bo, err := reopened.List("bo@example.com"); err != nil || len(bo) != 1 {
		t.Errorf("bo's session did not survive restart: %+v, %v", bo, err)
	}
}

func TestCapTwentyPerUserDropsLeastRecentlyUsedOnly(t *testing.T) {
	store, now, _ := freshStore(t)
	start := *now
	boRecords := make([]Record, 0, 3)
	for index := range 3 {
		*now = start.Add(time.Duration(index) * time.Minute)
		record, _, err := store.Create("bo@example.com", ClientMobile, "Phone")
		if err != nil {
			t.Fatalf("create bo %d: %v", index, err)
		}
		boRecords = append(boRecords, record)
	}
	start = *now
	ana := make([]Record, 0, 22)
	for index := range 20 {
		*now = start.Add(time.Duration(index+1) * time.Minute)
		record, _, err := store.Create("ana@example.com", ClientWeb, "Browser")
		if err != nil {
			t.Fatalf("create ana %d: %v", index, err)
		}
		ana = append(ana, record)
	}
	*now = start.Add(21 * time.Minute)
	newest, _, err := store.Create("ana@example.com", ClientDesktop, "Laptop")
	if err != nil {
		t.Fatalf("create 21st: %v", err)
	}
	ana = append(ana, newest)
	listed, err := store.List("ana@example.com")
	if err != nil {
		t.Fatalf("list ana: %v", err)
	}
	if len(listed) != 20 {
		t.Fatalf("ana has %d sessions, want the cap of 20", len(listed))
	}
	if _, found := recordByID(listed, ana[0].ID); found {
		t.Errorf("the least recently used session %s survived", ana[0].ID)
	}
	for _, kept := range ana[1:] {
		if _, found := recordByID(listed, kept.ID); !found {
			t.Errorf("session %s was dropped instead of the oldest", kept.ID)
		}
	}
	bo, err := store.List("bo@example.com")
	if err != nil || len(bo) != 3 {
		t.Fatalf("bo's sessions were touched by ana's cap: %+v, %v", bo, err)
	}
	for _, kept := range boRecords {
		if _, found := recordByID(bo, kept.ID); !found {
			t.Errorf("bo's session %s was dropped", kept.ID)
		}
	}

	// Touching a session changes which one is least recently used: the second oldest is now the
	// next to drop, not the one just used.
	*now = now.Add(2 * time.Hour)
	if _, found, err := store.Lookup(ana[1].TokenHash); err != nil || !found {
		t.Fatalf("touch ana[1]: found=%v err=%v", found, err)
	}
	*now = now.Add(time.Minute)
	extra, _, err := store.Create("ana@example.com", ClientWeb, "Another browser")
	if err != nil {
		t.Fatalf("create at cap: %v", err)
	}
	listed, err = store.List("ana@example.com")
	if err != nil || len(listed) != 20 {
		t.Fatalf("ana after touching = %d sessions, %v", len(listed), err)
	}
	if _, found := recordByID(listed, ana[1].ID); !found {
		t.Error("the touched session was dropped as least recently used")
	}
	if _, found := recordByID(listed, ana[2].ID); found {
		t.Error("the second-oldest session survived the next cap drop")
	}
	if _, found := recordByID(listed, extra.ID); !found {
		t.Error("the new session itself was dropped")
	}
}

func TestViewHidesTokenHash(t *testing.T) {
	store, _, _ := freshStore(t)
	record, token, err := store.Create("ana@example.com", ClientDesktop, "Laptop")
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	raw, err := json.Marshal(record.View())
	if err != nil {
		t.Fatalf("marshal view: %v", err)
	}
	text := string(raw)
	for _, secret := range []string{record.TokenHash, token, "token_hash"} {
		if strings.Contains(text, secret) {
			t.Errorf("the view carries %q: %s", secret, text)
		}
	}
	for _, present := range []string{record.ID, "ana@example.com", `"client":"desktop"`, `"label":"Laptop"`} {
		if !strings.Contains(text, present) {
			t.Errorf("the view lacks %q: %s", present, text)
		}
	}
}

func TestBrokenFileAndWriteFailuresAreReported(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "sessions.json")
	if err := os.WriteFile(path, []byte("{not json"), 0o600); err != nil {
		t.Fatalf("write broken: %v", err)
	}
	store, err := Open(path)
	if err != nil {
		t.Fatalf("open broken: %v", err)
	}
	if _, err := store.List("ana@example.com"); err == nil || !strings.Contains(err.Error(), "not a sessions file") {
		t.Fatalf("broken list err = %v, want it to name the file", err)
	}
	if _, _, err := store.Create("ana@example.com", ClientWeb, "Browser"); err == nil {
		t.Fatal("a create replaced a broken sessions file")
	}
	raw, err := os.ReadFile(path)
	if err != nil || string(raw) != "{not json" {
		t.Errorf("the broken file was rewritten: %q, %v", raw, err)
	}

	// A lock that cannot be taken is an error, not a silent success.
	missingDir := filepath.Join(t.TempDir(), "gone", "sessions.json")
	gone, err := Open(missingDir)
	if err != nil {
		t.Fatalf("open missing-dir path: %v", err)
	}
	if err := os.RemoveAll(filepath.Dir(missingDir)); err != nil {
		t.Fatalf("remove dir: %v", err)
	}
	if _, _, err := gone.Create("ana@example.com", ClientWeb, "Browser"); err == nil {
		t.Fatal("a session was created in a folder that went away")
	}
	if _, err := gone.List("ana@example.com"); err == nil {
		t.Fatal("a list from a folder that went away reported empty")
	}
	if _, _, err := gone.Lookup("hash"); err == nil {
		t.Fatal("a lookup in a folder that went away reported not found")
	}
	if _, err := gone.SetVerified("id"); err == nil {
		t.Fatal("a verify in a folder that went away reported success")
	}
	if _, err := gone.Revoke("ana@example.com", "id"); err == nil {
		t.Fatal("a revoke in a folder that went away reported success")
	}
	if err := gone.RevokeAll("ana@example.com"); err == nil {
		t.Fatal("a revoke all in a folder that went away reported success")
	}

	// A path that is a folder cannot be read as a sessions file.
	dirPath := filepath.Join(t.TempDir(), "sessions.json")
	if err := os.Mkdir(dirPath, 0o700); err != nil {
		t.Fatalf("mkdir file path: %v", err)
	}
	asFolder, err := Open(dirPath)
	if err != nil {
		t.Fatalf("open folder path: %v", err)
	}
	if _, err := asFolder.List("ana@example.com"); err == nil {
		t.Fatal("a folder read as a sessions file")
	}
}

func TestConcurrentCreatesStayWithinTheCap(t *testing.T) {
	store, _, path := freshStore(t)
	const workers = 25
	var wait sync.WaitGroup
	start := make(chan struct{})
	errs := make(chan error, workers)
	for range workers {
		wait.Add(1)
		go func() {
			defer wait.Done()
			<-start
			_, _, err := store.Create("ana@example.com", ClientWeb, "Browser")
			errs <- err
		}()
	}
	close(start)
	wait.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Errorf("concurrent create: %v", err)
		}
	}
	records := readRecords(t, path)
	if len(records) != 20 {
		t.Fatalf("concurrent creates left %d sessions, want 20", len(records))
	}
}

func TestSessionsCreatedAtTheSameInstantSortByID(t *testing.T) {
	store, _, _ := freshStore(t)
	first, _, err := store.Create("ana@example.com", ClientWeb, "First")
	if err != nil {
		t.Fatalf("create first: %v", err)
	}
	second, _, err := store.Create("ana@example.com", ClientWeb, "Second")
	if err != nil {
		t.Fatalf("create second: %v", err)
	}
	listed, err := store.List("ana@example.com")
	if err != nil || len(listed) != 2 {
		t.Fatalf("list = %+v, %v", listed, err)
	}
	wantFirst, wantSecond := first.ID, second.ID
	if wantFirst > wantSecond {
		wantFirst, wantSecond = wantSecond, wantFirst
	}
	if listed[0].ID != wantFirst || listed[1].ID != wantSecond {
		t.Errorf("equal-time order = %s, %s; want ID ascending %s, %s", listed[0].ID, listed[1].ID, wantFirst, wantSecond)
	}
}

func TestDefaultClockAndEmptyStoreDoNotCreateAFile(t *testing.T) {
	path := layout.Sessions(t.TempDir())
	store, err := Open(path)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	if err := store.RevokeAll("ana@example.com"); err != nil {
		t.Fatalf("empty revoke all: %v", err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Errorf("an empty store created a file: %v", err)
	}
	before := time.Now().Add(-time.Minute)
	record, _, err := store.Create("ana@example.com", ClientWeb, "Browser")
	if err != nil {
		t.Fatalf("create with real clock: %v", err)
	}
	if record.Created.Before(before) || record.Created.After(time.Now().Add(time.Minute)) {
		t.Errorf("created = %s, want the real clock when none is injected", record.Created)
	}
}

func TestExpiredRecordsAreCleanedByMissingRevokesAndVerify(t *testing.T) {
	store, now, path := freshStore(t)
	record, _, err := store.Create("ana@example.com", ClientWeb, "Old")
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	*now = now.Add(181 * 24 * time.Hour)
	// A missing set-verified still persists the expired cleanup.
	if _, err := store.SetVerified("missing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing set verified = %v, want ErrNotFound", err)
	}
	if records := readRecords(t, path); len(records) != 0 {
		t.Errorf("set verified left expired records: %+v", records)
	}
	// Put an expired record back without touching the clock, then let a missing revoke clean it.
	if err := writeDocument(path, []Record{record}); err != nil {
		t.Fatalf("seed expired: %v", err)
	}
	if revoked, err := store.Revoke("ana@example.com", "missing"); err != nil || revoked {
		t.Errorf("missing revoke = %v, %v; want false, nil", revoked, err)
	}
	if records := readRecords(t, path); len(records) != 0 {
		t.Errorf("revoke left expired records: %+v", records)
	}
	// RevokeAll for another email cleans expired records without removing somebody else.
	if err := writeDocument(path, []Record{record}); err != nil {
		t.Fatalf("seed expired again: %v", err)
	}
	if err := store.RevokeAll("nobody@example.com"); err != nil {
		t.Fatalf("revoke all with expired cleanup: %v", err)
	}
	if records := readRecords(t, path); len(records) != 0 {
		t.Errorf("revoke all left expired records: %+v", records)
	}
}

func TestWriteFailuresAreReportedByEveryChange(t *testing.T) {
	store, now, path := freshStore(t)
	expired := Record{
		ID: "expired", Email: "ana@example.com", TokenHash: HashToken("expired-token"),
		Client: ClientWeb, Created: now.Add(-200 * 24 * time.Hour), LastSeen: now.Add(-200 * 24 * time.Hour),
		ExpiresAt: now.Add(-time.Hour), VerifiedAt: now.Add(-200 * 24 * time.Hour),
	}
	active := Record{
		ID: "active", Email: "ana@example.com", TokenHash: HashToken("active-token"),
		Client: ClientWeb, Created: now.Add(-48 * time.Hour), LastSeen: now.Add(-2 * time.Hour),
		ExpiresAt: now.Add(100 * 24 * time.Hour), VerifiedAt: now.Add(-48 * time.Hour),
	}
	if err := writeDocument(path, []Record{expired, active}); err != nil {
		t.Fatalf("seed: %v", err)
	}
	lock, err := os.OpenFile(path+".lock", os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		t.Fatalf("seed lock: %v", err)
	}
	_ = lock.Close()
	dir := filepath.Dir(path)
	if err := os.Chmod(dir, 0o500); err != nil {
		t.Fatalf("chmod: %v", err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0o700) })

	changes := []struct {
		name string
		do   func() error
	}{
		{"create", func() error { _, _, err := store.Create("ana@example.com", ClientWeb, "New"); return err }},
		{"list", func() error { _, err := store.List("ana@example.com"); return err }},
		{"lookup missing", func() error { _, _, err := store.Lookup(HashToken("missing")); return err }},
		{"lookup active", func() error { _, _, err := store.Lookup(active.TokenHash); return err }},
		{"set verified", func() error { _, err := store.SetVerified(active.ID); return err }},
		{"set verified missing", func() error { _, err := store.SetVerified("missing"); return err }},
		{"revoke", func() error { _, err := store.Revoke("ana@example.com", active.ID); return err }},
		{"revoke missing", func() error { _, err := store.Revoke("ana@example.com", "missing"); return err }},
		{"revoke all", func() error { return store.RevokeAll("nobody@example.com") }},
	}
	for _, change := range changes {
		t.Run(change.name, func(t *testing.T) {
			if err := change.do(); err == nil {
				t.Errorf("%s reported success in a read-only folder", change.name)
			}
		})
	}
}

func writeDocument(path string, records []Record) error {
	payload, err := json.Marshal(document{Sessions: records})
	if err != nil {
		return err
	}
	return os.WriteFile(path, payload, 0o600)
}

func TestListSortsCreatedWhenLastSeenMatches(t *testing.T) {
	store, now, _ := freshStore(t)
	start := *now
	first, _, err := store.Create("ana@example.com", ClientWeb, "First")
	if err != nil {
		t.Fatalf("create first: %v", err)
	}
	*now = start.Add(24 * time.Hour)
	second, _, err := store.Create("ana@example.com", ClientWeb, "Second")
	if err != nil {
		t.Fatalf("create second: %v", err)
	}
	*now = start.Add(48 * time.Hour)
	if _, found, err := store.Lookup(first.TokenHash); err != nil || !found {
		t.Fatalf("touch first: found=%v err=%v", found, err)
	}
	if _, found, err := store.Lookup(second.TokenHash); err != nil || !found {
		t.Fatalf("touch second: found=%v err=%v", found, err)
	}
	listed, err := store.List("ana@example.com")
	if err != nil || len(listed) != 2 {
		t.Fatalf("list = %+v, %v", listed, err)
	}
	if !listed[0].LastSeen.Equal(listed[1].LastSeen) {
		t.Fatalf("the test did not make last seen equal: %+v", listed)
	}
	if listed[0].ID != second.ID || listed[1].ID != first.ID {
		t.Errorf("equal last-seen order = %s, %s; want the newer created one first", listed[0].ID, listed[1].ID)
	}
}

func TestWriteDropsExpiredRecordsEvenWhenCalledDirectly(t *testing.T) {
	store, now, path := freshStore(t)
	expired := Record{
		ID: "expired", Email: "ana@example.com", TokenHash: HashToken("token"),
		Client: ClientWeb, Created: now.Add(-200 * 24 * time.Hour), LastSeen: now.Add(-200 * 24 * time.Hour),
		ExpiresAt: now.Add(-time.Second), VerifiedAt: now.Add(-200 * 24 * time.Hour),
	}
	if err := store.write([]Record{expired}, *now); err != nil {
		t.Fatalf("write: %v", err)
	}
	if records := readRecords(t, path); len(records) != 0 {
		t.Errorf("write kept an expired record: %+v", records)
	}
}

// LookupForRequest reports renewal from the remaining lifetime before its touch slides the expiry
// back to a full lifetime, including the exact boundary (< RenewalWindow, not <=).
func TestLookupForRequestReportsRenewalBeforeSliding(t *testing.T) {
	store, now, _ := freshStore(t)
	created := *now
	record, err := createForTest(store, "ana@example.com")
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	*now = created.Add(RenewalWindow)
	got, found, renew, err := store.LookupForRequest(record.TokenHash)
	if err != nil || !found {
		t.Fatalf("lookup at ninety days: found=%v err=%v", found, err)
	}
	if renew {
		t.Error("exactly ninety days remaining reported renewal")
	}
	if !got.ExpiresAt.Equal(now.Add(Lifetime)) {
		t.Errorf("expiry after lookup = %s, want %s", got.ExpiresAt, now.Add(Lifetime))
	}

	second, err := createForTest(store, "bo@example.com")
	if err != nil {
		t.Fatalf("second: %v", err)
	}
	*now = now.Add(RenewalWindow + time.Second)
	got, found, renew, err = store.LookupForRequest(second.TokenHash)
	if err != nil || !found {
		t.Fatalf("lookup past ninety days: found=%v err=%v", found, err)
	}
	if !renew {
		t.Error("past ninety days reported no renewal")
	}
	if !got.ExpiresAt.Equal(now.Add(Lifetime)) {
		t.Errorf("renewed expiry = %s, want %s", got.ExpiresAt, now.Add(Lifetime))
	}
}
