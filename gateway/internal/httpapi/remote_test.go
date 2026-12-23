package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/identity"
	"github.com/marcelowa/acornd/gateway/internal/layout"
	"github.com/marcelowa/acornd/gateway/internal/people"
	"github.com/marcelowa/acornd/gateway/internal/remote"
	"github.com/marcelowa/acornd/gateway/internal/update"
)

// fakeCloudflare is the account the screen talks to: enough of it to see the order the handler works in.
type fakeCloudflare struct {
	zones      map[string]remote.Zone
	zoneErr    error
	tunnels    []remote.Tunnel
	records    []remote.DNSRecord
	nextID     int
	createdIn  []string
	deletedIn  []string
	ingress    remote.Route
	deleteErr  error
	deleteWait chan struct{}
}

func newCloudflare() *fakeCloudflare {
	return &fakeCloudflare{nextID: 0}
}

func (f *fakeCloudflare) id(prefix string) string {
	f.nextID++
	return prefix + string(rune('a'+f.nextID%26))
}

func (f *fakeCloudflare) ZoneByName(_ context.Context, name string) (remote.Zone, error) {
	if f.zoneErr != nil {
		return remote.Zone{}, f.zoneErr
	}
	if zone, ok := f.zones[name]; ok {
		return zone, nil
	}
	return remote.Zone{}, errors.New("no such zone")
}

// Zones is the setup screen's first question, answered from the zones this fake was told about. Sorted, because the
// real one answers in Cloudflare's order and nothing here may depend on it.
func (f *fakeCloudflare) Zones(context.Context) ([]remote.Zone, error) {
	out := make([]remote.Zone, 0, len(f.zones))
	for _, zone := range f.zones {
		out = append(out, zone)
	}
	slices.SortFunc(out, func(a, b remote.Zone) int { return strings.Compare(a.Name, b.Name) })
	return out, nil
}

func (f *fakeCloudflare) Tunnels(context.Context, string) ([]remote.Tunnel, error) {
	return f.tunnels, nil
}

func (f *fakeCloudflare) CreateTunnel(context.Context, string, string) (remote.Tunnel, error) {
	tunnel := remote.Tunnel{ID: f.id("t"), Name: "acornd"}
	f.tunnels = append(f.tunnels, tunnel)
	f.createdIn = append(f.createdIn, "tunnel")
	return tunnel, nil
}

func (f *fakeCloudflare) TunnelToken(context.Context, string, string) (string, error) {
	return "token", nil
}

func (f *fakeCloudflare) TunnelRoute(context.Context, string, string) (remote.Route, error) {
	return f.ingress, nil
}

func (f *fakeCloudflare) SetTunnelIngress(_ context.Context, _, _, hostname, service string) error {
	f.ingress = remote.Route{Hostname: hostname, Service: service}
	f.createdIn = append(f.createdIn, "ingress")
	return nil
}

func (f *fakeCloudflare) DNSRecords(context.Context, string, string) ([]remote.DNSRecord, error) {
	return f.records, nil
}

func (f *fakeCloudflare) CreateCNAME(_ context.Context, _, hostname, target string) (remote.DNSRecord, error) {
	record := remote.DNSRecord{ID: f.id("r"), Name: hostname, Type: "CNAME", Content: target}
	f.records = append(f.records, record)
	f.createdIn = append(f.createdIn, "dns")
	return record, nil
}

func (f *fakeCloudflare) UpdateCNAME(_ context.Context, _ string, record remote.DNSRecord, target string) (remote.DNSRecord, error) {
	record.Content = target
	return record, nil
}

func (f *fakeCloudflare) DeleteAccessPolicy(_ context.Context, _, app, policy string) error {
	if f.deleteWait != nil {
		<-f.deleteWait
	}
	f.deletedIn = append(f.deletedIn, "policy:"+app+":"+policy)
	return f.deleteErr
}

func (f *fakeCloudflare) DeleteAccessApp(_ context.Context, _, app string) error {
	f.deletedIn = append(f.deletedIn, "app:"+app)
	return f.deleteErr
}

func (f *fakeCloudflare) DeleteAccessGroup(_ context.Context, _, group string) error {
	f.deletedIn = append(f.deletedIn, "group:"+group)
	return f.deleteErr
}

type screenOptions struct {
	remoteActive   bool
	remoteTunnelID string
	runHost        string
	tokenSeen      *[]string
	tunnel         func() (string, string)
}

// screen builds the console's handler with a door that proves the admin, a book with one person, and a fake
// account behind the remote routes.
func screen(t *testing.T, api *fakeCloudflare) (http.Handler, *people.Book, string) {
	t.Helper()
	return screenWith(t, api, screenOptions{})
}

func screenWith(t *testing.T, api *fakeCloudflare, options screenOptions) (http.Handler, *people.Book, string) {
	t.Helper()
	dir := t.TempDir()
	opened, err := people.Open(layout.People(dir))
	if err != nil {
		t.Fatalf("open book: %v", err)
	}
	if _, err := opened.Claim("admin@example.com", "Admin"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	previous := remoteAPI
	remoteAPI = func(token string) remote.API {
		if options.tokenSeen != nil {
			*options.tokenSeen = append(*options.tokenSeen, token)
		}
		return api
	}
	t.Cleanup(func() { remoteAPI = previous })
	gate := Gate{
		Door:           stubDoor{caller: identity.Caller{Admin: true}},
		People:         opened,
		Dir:            dir,
		RemoteActive:   options.remoteActive,
		RemoteTunnelID: options.remoteTunnelID,
		RunHost:        options.runHost,
		Tunnel:         options.tunnel,
	}
	return admitted(t, gate), opened, dir
}

// cloudflareAt points the remote routes at a test server through a real client, so a test reads the sentence the
// client writes rather than a fake's imitation of it.
func cloudflareAt(t *testing.T, base string) {
	t.Helper()
	previous := remoteAPI
	remoteAPI = func(token string) remote.API { return &remote.Client{Token: token, Base: base} }
	t.Cleanup(func() { remoteAPI = previous })
}

func saveRemote(t *testing.T, dir string, setup remote.Setup) {
	t.Helper()
	if err := remote.Save(dir, setup, time.Now()); err != nil {
		t.Fatalf("save remote: %v", err)
	}
}

func saveTunnelFile(t *testing.T, dir string) {
	t.Helper()
	saveRemote(t, dir, remote.Setup{
		Desired: remote.Desired{Hostname: "console.example.com", ZoneID: "z", AccountID: "a"},
		State:   remote.State{TunnelID: "t", TunnelToken: "tunnel-token", DNSRecordID: "r"},
	})
}

// saveLegacyTunnelFile writes the old remote.json shape with Access ids, audience, team domain and a stored API
// token, which the next apply must load, clean and rewrite without those fields.
func saveLegacyTunnelFile(t *testing.T, dir string) {
	t.Helper()
	old := `{
  "desired": {"hostname": "console.example.com", "zone_id": "zone-1", "account_id": "acc-1"},
  "state": {
    "hostname": "console.example.com", "zone_id": "zone-1", "account_id": "acc-1",
    "tunnel_id": "t", "tunnel_token": "tunnel-secret", "dns_record_id": "r",
    "identity_provider_id": "idp-1", "group_id": "group-1", "app_id": "app-1",
    "audience": "aud-1", "policy_id": "policy-1", "team_domain": "team.cloudflareaccess.com"
  },
  "api_token": "old-stored-secret",
  "updated": "2026-10-30T12:00:00Z"
}`
	if err := os.WriteFile(layout.Remote(dir), []byte(old), 0o600); err != nil {
		t.Fatalf("write old remote.json: %v", err)
	}
}

func remoteStateOf(t *testing.T, recorder *httptest.ResponseRecorder) remoteState {
	t.Helper()
	var state remoteState
	if err := json.Unmarshal(recorder.Body.Bytes(), &state); err != nil {
		t.Fatalf("decode remote state: %v (%s)", err, recorder.Body.String())
	}
	return state
}

func TestRemoteStatusSaysNothingIsConfiguredYet(t *testing.T) {
	api := newCloudflare()
	handler, _, _ := screen(t, api)
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/remote", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", recorder.Code)
	}
	state := remoteStateOf(t, recorder)
	if state.Configured {
		t.Errorf("a fresh install is configured: %+v", state)
	}
	for _, gone := range []string{"tokenStored", "teamDomain", "audience"} {
		if strings.Contains(recorder.Body.String(), gone) {
			t.Errorf("the status still carries %q: %s", gone, recorder.Body.String())
		}
	}
}

// The remote status carries the tunnel the file records and never the tunnel token.
func TestTheRemoteStatusCarriesTheTunnelSetupAndNoSecret(t *testing.T) {
	api := newCloudflare()
	handler, _, dir := screen(t, api)
	saveRemote(t, dir, remote.Setup{
		Desired: remote.Desired{Hostname: "console.example.com", ZoneID: "z", AccountID: "a"},
		State:   remote.State{TunnelID: "t-1", TunnelToken: "tunnel-secret", DNSRecordID: "r-1"},
	})
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/remote", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", recorder.Code)
	}
	answer := remoteStateOf(t, recorder)
	if !answer.Configured || answer.Hostname != "console.example.com" || answer.ZoneID != "z" || answer.AccountID != "a" || answer.TunnelID != "t-1" {
		t.Errorf("the status says %+v", answer)
	}
	if strings.Contains(recorder.Body.String(), "tunnel-secret") {
		t.Error("the status returned the tunnel token")
	}
	for _, gone := range []string{"tokenStored", "teamDomain", "audience"} {
		if strings.Contains(recorder.Body.String(), gone) {
			t.Errorf("the status still carries %q", gone)
		}
	}
}

// The apply makes only what carries traffic: the tunnel, its ingress to this console and the proxied record. It
// uses the pasted token and drops it.
func TestRemoteApplyMakesOnlyTheTunnelRouteAndRecord(t *testing.T) {
	api := newCloudflare()
	api.zones = map[string]remote.Zone{"example.com": {ID: "zone-1", Account: "acc-1"}}
	var tokens []string
	handler, _, dir := screenWith(t, api, screenOptions{tokenSeen: &tokens})
	body := strings.NewReader(`{"hostname":"console.example.com","zone":"example.com","token":"api-token-secret"}`)
	request := httptest.NewRequest(http.MethodPost, "/api/remote/apply", body)
	request.Header.Set("content-type", "application/json")
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %s", recorder.Code, recorder.Body.String())
	}
	state := remoteStateOf(t, recorder)
	if !state.Configured || state.Hostname != "console.example.com" {
		t.Errorf("the answer says %+v", state)
	}
	if !slices.Equal(api.createdIn, []string{"tunnel", "ingress", "dns"}) {
		t.Errorf("created %v, want only tunnel, ingress and dns", api.createdIn)
	}
	if !slices.Equal(tokens, []string{"api-token-secret"}) {
		t.Errorf("the apply used tokens %v, want the pasted one once", tokens)
	}
	if strings.Contains(recorder.Body.String(), "api-token-secret") {
		t.Error("the apply answer returned the API token")
	}
	var names []string
	for _, step := range state.Steps {
		names = append(names, step.Name)
	}
	if !slices.Equal(names, []string{"tunnel", "ingress", "dns"}) {
		t.Errorf("steps = %v, want only tunnel, ingress and dns", names)
	}
	for _, gone := range []string{"tokenStored", "teamDomain", "audience", "application", "group"} {
		if strings.Contains(recorder.Body.String(), gone) {
			t.Errorf("the apply answer still carries %q: %s", gone, recorder.Body.String())
		}
	}
	// What it made is written down, because that is what a second press resumes from; the token is not.
	setup, err := remote.Load(dir)
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	if !setup.Configured() || setup.State.TunnelID == "" || setup.State.TunnelToken == "" {
		t.Errorf("the apply wrote %+v", setup)
	}
	payload, err := os.ReadFile(layout.Remote(dir))
	if err != nil {
		t.Fatalf("read remote.json: %v", err)
	}
	for _, forbidden := range []string{"api-token-secret", "api_token", "app_id", "policy_id", "group_id", "audience", "team_domain"} {
		if strings.Contains(string(payload), forbidden) {
			t.Errorf("remote.json holds %q: %s", forbidden, payload)
		}
	}
}

// A screen that cannot reach Cloudflare says so in the shape the page renders.
func TestRemoteApplyReportsAFailedApply(t *testing.T) {
	api := newCloudflare()
	api.zoneErr = errors.New("Cloudflare said no")
	handler, _, _ := screen(t, api)
	body := strings.NewReader(`{"hostname":"console.example.com","zone":"example.com","token":"api-token"}`)
	request := httptest.NewRequest(http.MethodPost, "/api/remote/apply", body)
	request.Header.Set("content-type", "application/json")
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusBadGateway {
		t.Fatalf("status = %d, want 502", recorder.Code)
	}
	if !strings.Contains(recorder.Body.String(), "Cloudflare said no") {
		t.Errorf("the refusal does not say what happened: %s", recorder.Body.String())
	}
}

// A form with no token to use is refused before anything is created, and the refusal names what to fix.
func TestRemoteApplyWithoutATokenCreatesNothing(t *testing.T) {
	t.Setenv("ACORND_CLOUDFLARE_TOKEN", "")
	api := newCloudflare()
	handler, _, dir := screen(t, api)
	body := strings.NewReader(`{"hostname":"console.example.com","zone":"example.com"}`)
	request := httptest.NewRequest(http.MethodPost, "/api/remote/apply", body)
	request.Header.Set("content-type", "application/json")
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", recorder.Code)
	}
	if len(api.createdIn) != 0 {
		t.Errorf("a refused apply created %v", api.createdIn)
	}
	if setup, err := remote.Load(dir); err != nil {
		t.Fatalf("load: %v", err)
	} else if setup.Configured() {
		t.Error("a refused apply was written down")
	}
}

// The API token is used for the call and dropped: no route stores it, status never returns it, and an old file's
// stored token is dropped on the next apply.
func TestRemoteApplyNeverStoresOrReturnsTheApiToken(t *testing.T) {
	api := newCloudflare()
	api.zones = map[string]remote.Zone{"example.com": {ID: "zone-1", Account: "acc-1"}}
	handler, _, dir := screen(t, api)
	body := strings.NewReader(`{"hostname":"console.example.com","zone":"example.com","token":"api-token-secret"}`)
	request := httptest.NewRequest(http.MethodPost, "/api/remote/apply", body)
	request.Header.Set("content-type", "application/json")
	apply := httptest.NewRecorder()
	handler.ServeHTTP(apply, request)
	if apply.Code != http.StatusOK {
		t.Fatalf("apply = %d %s", apply.Code, apply.Body.String())
	}
	if strings.Contains(apply.Body.String(), "api-token-secret") {
		t.Error("the apply answer returned the API token")
	}
	payload, err := os.ReadFile(layout.Remote(dir))
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if strings.Contains(string(payload), "api-token-secret") || strings.Contains(string(payload), `"api_token"`) {
		t.Errorf("the API token was stored in remote.json: %s", payload)
	}
	status := httptest.NewRecorder()
	handler.ServeHTTP(status, httptest.NewRequest(http.MethodGet, "/api/remote", nil))
	if strings.Contains(status.Body.String(), "api-token-secret") {
		t.Error("the status returned the API token")
	}
}

// An old install with Access ids and a stored token cleans the recorded application, policy and group when the
// apply token allows it, and the rewritten file keeps only the tunnel setup.
func TestRemoteApplyCleansOldAccessResources(t *testing.T) {
	api := newCloudflare()
	api.zones = map[string]remote.Zone{"example.com": {ID: "zone-1", Account: "acc-1"}}
	api.tunnels = []remote.Tunnel{{ID: "t", Name: "acornd-console"}}
	api.ingress = remote.Route{Hostname: "console.example.com", Service: remote.DefaultLocal}
	api.records = []remote.DNSRecord{{ID: "r", Name: "console.example.com", Type: "CNAME", Content: "t.cfargotunnel.com"}}
	var tokens []string
	handler, _, dir := screenWith(t, api, screenOptions{tokenSeen: &tokens})
	saveLegacyTunnelFile(t, dir)
	body := strings.NewReader(`{"hostname":"console.example.com","zone":"example.com","token":"new-apply-token"}`)
	request := httptest.NewRequest(http.MethodPost, "/api/remote/apply", body)
	request.Header.Set("content-type", "application/json")
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %s", recorder.Code, recorder.Body.String())
	}
	if !slices.Equal(tokens, []string{"new-apply-token"}) {
		t.Errorf("cleanup used tokens %v, want the apply token", tokens)
	}
	want := []string{"policy:app-1:policy-1", "app:app-1", "group:group-1"}
	if !slices.Equal(api.deletedIn, want) {
		t.Errorf("cleanup deleted %v, want %v", api.deletedIn, want)
	}
	if len(api.createdIn) != 0 {
		t.Errorf("the unchanged tunnel was recreated: %v", api.createdIn)
	}
	state := remoteStateOf(t, recorder)
	found := false
	for _, step := range state.Steps {
		if step.Name == "manual step" {
			t.Errorf("cleanup that worked still printed the manual step: %+v", step)
		}
		if step.Name == "access cleanup" {
			found = true
		}
	}
	if !found {
		t.Errorf("cleanup was not reported in steps: %+v", state.Steps)
	}
	payload, err := os.ReadFile(layout.Remote(dir))
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	for _, forbidden := range []string{"old-stored-secret", "api_token", "app_id", "policy_id", "group_id", "identity_provider_id", "audience", "team_domain", "new-apply-token"} {
		if strings.Contains(string(payload), forbidden) {
			t.Errorf("the rewritten remote.json still holds %q: %s", forbidden, payload)
		}
	}
}

// A token without Access permission still finishes the tunnel apply and carries the one manual sentence naming the
// Cloudflare dashboard path; the old fields do not survive the rewrite.
func TestRemoteApplyPrintsTheManualStepWhenCleanupIsRefused(t *testing.T) {
	api := newCloudflare()
	api.zones = map[string]remote.Zone{"example.com": {ID: "zone-1", Account: "acc-1"}}
	api.tunnels = []remote.Tunnel{{ID: "t", Name: "acornd-console"}}
	api.ingress = remote.Route{Hostname: "console.example.com", Service: remote.DefaultLocal}
	api.records = []remote.DNSRecord{{ID: "r", Name: "console.example.com", Type: "CNAME", Content: "t.cfargotunnel.com"}}
	api.deleteErr = errors.New("the call DELETE was refused")
	handler, _, dir := screen(t, api)
	saveLegacyTunnelFile(t, dir)
	body := strings.NewReader(`{"hostname":"console.example.com","zone":"example.com","token":"tunnel-dns-only-token"}`)
	request := httptest.NewRequest(http.MethodPost, "/api/remote/apply", body)
	request.Header.Set("content-type", "application/json")
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %s", recorder.Code, recorder.Body.String())
	}
	state := remoteStateOf(t, recorder)
	var detail string
	for _, step := range state.Steps {
		if step.Name == "manual step" {
			detail = step.Detail
		}
	}
	if detail != remote.ManualAccessCleanup {
		t.Errorf("manual step detail = %q, want %q", detail, remote.ManualAccessCleanup)
	}
	for _, want := range []string{"Cloudflare dashboard", "Zero Trust", "Access → Applications", "Access → Groups"} {
		if !strings.Contains(detail, want) {
			t.Errorf("the manual sentence does not name %q: %q", want, detail)
		}
	}
	if strings.Contains(recorder.Body.String(), "tunnel-dns-only-token") {
		t.Error("the apply answer returned the API token")
	}
	payload, err := os.ReadFile(layout.Remote(dir))
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	for _, forbidden := range []string{"old-stored-secret", "app_id", "policy_id", "group_id"} {
		if strings.Contains(string(payload), forbidden) {
			t.Errorf("the rewritten remote.json still holds %q: %s", forbidden, payload)
		}
	}
}

// The token-storing path is gone, so the route to forget it is gone too rather than answering a no-op.
func TestForgettingTheTokenRouteIsGone(t *testing.T) {
	handler, _, _ := screen(t, newCloudflare())
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, "/api/remote/forget-token", nil))
	if recorder.Code == http.StatusOK {
		t.Fatalf("forget-token still answered 200: %s", recorder.Body.String())
	}
}

// Adding, revoking and restoring people is acornd's business and never reaches Cloudflare: there is no Access
// group to reconcile and no boot or write-time reconciler.
func TestPeopleWritesDoNotCallCloudflare(t *testing.T) {
	api := newCloudflare()
	var tokens []string
	handler, _, dir := screenWith(t, api, screenOptions{tokenSeen: &tokens})
	saveLegacyTunnelFile(t, dir)
	for _, request := range []struct {
		path string
		body string
	}{
		{"/api/people", `{"email":"ana@example.com","name":"Ana"}`},
		{"/api/people/ana@example.com/revoke", `{}`},
		{"/api/people/ana@example.com/restore", `{}`},
	} {
		recorder := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, request.path, strings.NewReader(request.body))
		req.Header.Set("content-type", "application/json")
		handler.ServeHTTP(recorder, req)
		if recorder.Code != http.StatusOK {
			t.Fatalf("%s = %d %s", request.path, recorder.Code, recorder.Body.String())
		}
	}
	if len(tokens) != 0 || len(api.deletedIn) != 0 || len(api.createdIn) != 0 {
		t.Errorf("a people write called Cloudflare: tokens=%v deleted=%v created=%v", tokens, api.deletedIn, api.createdIn)
	}
}

// The check answers from what the install recorded, and it needs no API token: an install whose token was deleted
// can still ask whether the public hostname reaches this acornd.
func TestTheDoorCheckNeedsNoApiToken(t *testing.T) {
	t.Setenv("ACORND_CLOUDFLARE_TOKEN", "")
	api := newCloudflare()
	handler, _, dir := screen(t, api)
	saveRemote(t, dir, remote.Setup{Desired: remote.Desired{Hostname: "console.example.com", ZoneID: "z", AccountID: "a"}})
	asked := make(chan string, 1)
	previous := doorCheck
	doorCheck = func(_ context.Context, _ *http.Client, hostname string) remote.DoorReport {
		asked <- hostname
		return remote.DoorReport{OK: true, Status: http.StatusOK, Detail: "the hostname answers as this acornd"}
	}
	t.Cleanup(func() { doorCheck = previous })
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, "/api/remote/check", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %s", recorder.Code, recorder.Body.String())
	}
	var report remote.DoorReport
	if err := json.Unmarshal(recorder.Body.Bytes(), &report); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if !report.OK || report.Status != http.StatusOK || report.Detail == "" {
		t.Errorf("the report says %+v", report)
	}
	select {
	case got := <-asked:
		if got != "console.example.com" {
			t.Errorf("the check asked %q, want the recorded hostname", got)
		}
	default:
		t.Fatal("the check never ran")
	}
}

// An install with no tunnel has nothing to check, and says so rather than reporting a failure of a hostname it
// never configured.
func TestTheDoorCheckRefusesAnInstallWithNoTunnel(t *testing.T) {
	api := newCloudflare()
	handler, _, _ := screen(t, api)
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, "/api/remote/check", nil))
	if recorder.Code != http.StatusConflict {
		t.Fatalf("status = %d, want 409", recorder.Code)
	}
}

// The screen's first press is a question and not a write: the token is asked what zones it can see, neither the
// token nor the answer's team domain is stored, and it never asks Cloudflare for Access settings.
func TestThePreviewAnswersWhatTheTokenCanSee(t *testing.T) {
	api := newCloudflare()
	api.zones = map[string]remote.Zone{
		"acornd.app":  {ID: "z1", Name: "acornd.app", Account: "acc-1"},
		"example.com": {ID: "z2", Name: "example.com", Account: "acc-1"},
	}
	var tokens []string
	handler, _, dir := screenWith(t, api, screenOptions{tokenSeen: &tokens})
	request := httptest.NewRequest(http.MethodPost, "/api/remote/preview", strings.NewReader(`{"token":"pasted-token"}`))
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %s", recorder.Code, recorder.Body.String())
	}
	var answer previewAnswer
	if err := json.Unmarshal(recorder.Body.Bytes(), &answer); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(answer.Zones) != 2 {
		t.Fatalf("the preview answered %+v, want both zones the token can see", answer.Zones)
	}
	if answer.Zones[0].Name != "acornd.app" || answer.Zones[0].ID != "z1" || answer.Zones[0].AccountID != "acc-1" {
		t.Errorf("the first zone is %+v, want its name, its id and its account", answer.Zones[0])
	}
	if !slices.Equal(tokens, []string{"pasted-token"}) {
		t.Errorf("preview used tokens %v, want the pasted one", tokens)
	}
	if strings.Contains(recorder.Body.String(), "teamDomain") || strings.Contains(recorder.Body.String(), "pasted-token") {
		t.Errorf("the answer carries something it should not: %s", recorder.Body.String())
	}
	if _, err := os.Stat(layout.Remote(dir)); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the preview wrote remote.json (err=%v)", err)
	}
}

// A token missing a permission is the whole point of the screen: the refusal is the client's own sentence, naming the
// scope to add, rather than "could not validate" (ADR 0033 §2).
func TestThePreviewNamesTheScopeTheTokenIsMissing(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"success":false,"errors":[{"code":9109,"message":"Unauthorized to access requested resource"}]}`))
	}))
	defer server.Close()
	handler, _, _ := screen(t, newCloudflare())
	cloudflareAt(t, server.URL)
	request := httptest.NewRequest(http.MethodPost, "/api/remote/preview", strings.NewReader(`{"token":"pasted-token"}`))
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400: %s", recorder.Code, recorder.Body.String())
	}
	if !strings.Contains(recorder.Body.String(), "Zone · DNS · Edit") {
		t.Errorf("the refusal does not name the missing scope: %s", recorder.Body.String())
	}
	if strings.Contains(recorder.Body.String(), "Access") {
		t.Errorf("the refusal still names an Access scope: %s", recorder.Body.String())
	}
}

// A form with nothing to preview is refused in the words that name what to paste, before Cloudflare is asked.
func TestThePreviewNeedsAToken(t *testing.T) {
	t.Setenv("ACORND_CLOUDFLARE_TOKEN", "")
	handler, _, _ := screen(t, newCloudflare())
	request := httptest.NewRequest(http.MethodPost, "/api/remote/preview", strings.NewReader(`{}`))
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", recorder.Code)
	}
	if !strings.Contains(recorder.Body.String(), "Cloudflare API token") {
		t.Errorf("the refusal does not say what is missing: %s", recorder.Body.String())
	}
}

// The apply completes a label with the zone before anything is created, and refuses a name in another zone rather
// than writing a record into a zone this install does not manage (ADR 0036 §6).
func TestTheApplyCompletesALabelWithItsZone(t *testing.T) {
	cases := []struct {
		name, hostname, want string
		status               int
	}{
		{name: "a label", hostname: "console", want: "console.example.com", status: http.StatusOK},
		{name: "a whole name", hostname: "console.example.com", want: "console.example.com", status: http.StatusOK},
		{name: "another zone", hostname: "console.acornd.app", want: "", status: http.StatusBadRequest},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			api := newCloudflare()
			api.zones = map[string]remote.Zone{"example.com": {ID: "zone-1", Account: "acc-1"}}
			handler, _, dir := screen(t, api)
			body := strings.NewReader(`{"hostname":"` + test.hostname + `","zone":"example.com","token":"api-token"}`)
			request := httptest.NewRequest(http.MethodPost, "/api/remote/apply", body)
			recorder := httptest.NewRecorder()
			handler.ServeHTTP(recorder, request)
			if recorder.Code != test.status {
				t.Fatalf("status = %d, want %d: %s", recorder.Code, test.status, recorder.Body.String())
			}
			if test.status != http.StatusOK {
				if len(api.createdIn) != 0 {
					t.Errorf("a refused hostname created %v", api.createdIn)
				}
				if !strings.Contains(recorder.Body.String(), "example.com") {
					t.Errorf("the refusal does not name the zone: %s", recorder.Body.String())
				}
				return
			}
			var answer remoteState
			if err := json.Unmarshal(recorder.Body.Bytes(), &answer); err != nil {
				t.Fatalf("decode: %v", err)
			}
			if answer.Hostname != test.want {
				t.Errorf("the answer says %q, want %q", answer.Hostname, test.want)
			}
			setup, err := remote.Load(dir)
			if err != nil {
				t.Fatalf("load: %v", err)
			}
			if setup.Desired.Hostname != test.want {
				t.Errorf("the file records %q, want %q", setup.Desired.Hostname, test.want)
			}
		})
	}
}

// Whether a restart is needed follows the tunnel this boot started, not the old Access door: an apply after boot
// or a different tunnel says yes; a boot already serving the same tunnel says no.
func TestTheStatusSaysWhetherARestartIsNeeded(t *testing.T) {
	cases := []struct {
		name          string
		configured    bool
		remoteActive  bool
		bootTunnel    string
		fileTunnel    string
		restartNeeded bool
	}{
		{name: "no tunnel at all", configured: false, restartNeeded: false},
		{name: "a tunnel this boot did not start", configured: true, fileTunnel: "t", restartNeeded: true},
		{name: "the same tunnel this boot started", configured: true, remoteActive: true, bootTunnel: "t", fileTunnel: "t", restartNeeded: false},
		{name: "a different tunnel than this boot started", configured: true, remoteActive: true, bootTunnel: "old", fileTunnel: "t", restartNeeded: true},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			dir := t.TempDir()
			if test.configured {
				saveRemote(t, dir, remote.Setup{
					Desired: remote.Desired{Hostname: "console.example.com", ZoneID: "z", AccountID: "a"},
					State:   remote.State{TunnelID: test.fileTunnel, TunnelToken: "token"},
				})
			}
			gate := Gate{
				Dir:            dir,
				RemoteActive:   test.remoteActive,
				RemoteTunnelID: test.bootTunnel,
				Door:           stubDoor{caller: identity.Caller{Admin: true}},
				People:         claimed(t),
			}
			recorder := httptest.NewRecorder()
			admitted(t, gate).ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/remote", nil))
			if recorder.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200", recorder.Code)
			}
			answer := remoteStateOf(t, recorder)
			if answer.RestartRequired != test.restartNeeded {
				t.Errorf("restartRequired = %v, want %v", answer.RestartRequired, test.restartNeeded)
			}
		})
	}
}

// The apply's answer carries the same fact, so the screen can draw Turn on without asking the status again.
func TestTheApplyAnswerSaysWhetherARestartIsNeeded(t *testing.T) {
	cases := []struct {
		name          string
		remoteActive  bool
		bootTunnel    string
		priorFile     bool
		restartNeeded bool
	}{
		{name: "this boot started no tunnel", restartNeeded: true},
		{name: "this boot already runs the tunnel", remoteActive: true, bootTunnel: "t-existing", priorFile: true, restartNeeded: false},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			api := newCloudflare()
			api.zones = map[string]remote.Zone{"example.com": {ID: "zone-1", Account: "acc-1"}}
			if test.priorFile {
				api.tunnels = []remote.Tunnel{{ID: test.bootTunnel, Name: "acornd-console"}}
				api.ingress = remote.Route{Hostname: "console.example.com", Service: remote.DefaultLocal}
				api.records = []remote.DNSRecord{{ID: "r", Name: "console.example.com", Type: "CNAME", Content: test.bootTunnel + ".cfargotunnel.com"}}
			}
			handler, _, dir := screenWith(t, api, screenOptions{remoteActive: test.remoteActive, remoteTunnelID: test.bootTunnel})
			if test.priorFile {
				saveRemote(t, dir, remote.Setup{
					Desired: remote.Desired{Hostname: "console.example.com", ZoneID: "zone-1", AccountID: "acc-1"},
					State:   remote.State{TunnelID: test.bootTunnel, TunnelToken: "token", DNSRecordID: "r"},
				})
			}
			body := strings.NewReader(`{"hostname":"console","zone":"example.com","token":"api-token"}`)
			recorder := httptest.NewRecorder()
			handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, "/api/remote/apply", body))
			if recorder.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200: %s", recorder.Code, recorder.Body.String())
			}
			answer := remoteStateOf(t, recorder)
			if answer.RestartRequired != test.restartNeeded {
				t.Errorf("restartRequired = %v, want %v", answer.RestartRequired, test.restartNeeded)
			}
		})
	}
}

// enableScreen is the console itself, for the tests that press Turn on: a claimed book, the admin's proof, an update tier
// to restart through, and a restart that is a function — a test must not become the console.
func enableScreen(t *testing.T, options screenOptions) (*Server, string, chan struct{}) {
	t.Helper()
	dir := t.TempDir()
	gate := Gate{
		Dir:            dir,
		RemoteActive:   options.remoteActive,
		RemoteTunnelID: options.remoteTunnelID,
		RunHost:        options.runHost,
		Door:           stubDoor{caller: identity.Caller{Admin: true}},
		People:         claimed(t),
	}
	static := fstest.MapFS{"index.html": &fstest.MapFile{Data: []byte("<!doctype html>")}}
	server := New(nil, static, update.New(dir, ""), gate)
	restarts := make(chan struct{}, 4)
	server.restart = func() error {
		restarts <- struct{}{}
		return nil
	}
	return server, dir, restarts
}

// enabled presses the button and answers what the screen was told.
func enabled(t *testing.T, server *Server) (int, map[string]any, string) {
	t.Helper()
	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, "/api/remote/enable", nil))
	var answer map[string]any
	if recorder.Code == http.StatusOK {
		if err := json.Unmarshal(recorder.Body.Bytes(), &answer); err != nil {
			t.Fatalf("decode: %v", err)
		}
	}
	return recorder.Code, answer, recorder.Body.String()
}

// A file that does not record a tunnel is nothing to turn on, and the refusal names the piece an apply would write
// next: a restart here would look like the button did something.
func TestTheEnableRefusesAHalfFinishedTunnel(t *testing.T) {
	cases := []struct {
		name      string
		write     func(t *testing.T, dir string)
		refusalIs string
	}{
		{name: "no file", refusalIs: "nothing to turn on"},
		{name: "no tunnel token", write: func(t *testing.T, dir string) {
			saveRemote(t, dir, remote.Setup{
				Desired: remote.Desired{Hostname: "console.example.com", ZoneID: "z", AccountID: "a"},
				State:   remote.State{TunnelID: "t"},
			})
		}, refusalIs: "no tunnel token"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			server, dir, restarts := enableScreen(t, screenOptions{})
			if test.write != nil {
				test.write(t, dir)
			}
			code, _, body := enabled(t, server)
			if code != http.StatusConflict {
				t.Fatalf("status = %d, want 409: %s", code, body)
			}
			if !strings.Contains(body, test.refusalIs) {
				t.Errorf("the refusal does not say %q: %s", test.refusalIs, body)
			}
			select {
			case <-restarts:
				t.Error("a refused enable restarted the console")
			default:
			}
		})
	}
}

// A tunnel this boot already started is nothing to do, and saying so is the answer: a restart with no reason is a
// console that disappears for a moment for a button that did nothing.
func TestTheEnableSaysWhenThereIsNothingToDo(t *testing.T) {
	server, dir, restarts := enableScreen(t, screenOptions{remoteActive: true, remoteTunnelID: "t"})
	saveTunnelFile(t, dir)
	code, answer, body := enabled(t, server)
	if code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %s", code, body)
	}
	if answer["restarting"] != false {
		t.Errorf("the answer is %v, want restarting: false", answer)
	}
	select {
	case <-restarts:
		t.Error("a tunnel that is already on restarted the console")
	default:
	}
}

// One press turns it on: the answer leaves, and the process becomes one that starts the tunnel — the same exec
// the update screen finishes with, once and once only (ADR 0036 §6).
func TestTheEnableRestartsTheConsoleOnce(t *testing.T) {
	server, dir, restarts := enableScreen(t, screenOptions{runHost: "127.0.0.1"})
	saveTunnelFile(t, dir)
	code, answer, body := enabled(t, server)
	if code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %s", code, body)
	}
	if answer["restarting"] != true {
		t.Errorf("the answer is %v, want restarting: true", answer)
	}
	select {
	case <-restarts:
	case <-time.After(5 * time.Second):
		t.Fatal("the press answered restarting and nothing restarted")
	}
	select {
	case <-restarts:
		t.Error("the console restarted twice for one press")
	case <-time.After(100 * time.Millisecond):
	}
}

// A restart keeps the arguments the process already has, so a console started on every interface cannot become a
// loopback tunnel install by pressing the button: the sentence says to start it again without --host.
func TestTheEnableRefusesARunStartedOnEveryInterface(t *testing.T) {
	server, dir, restarts := enableScreen(t, screenOptions{runHost: "0.0.0.0"})
	saveTunnelFile(t, dir)
	code, _, body := enabled(t, server)
	if code != http.StatusConflict {
		t.Fatalf("status = %d, want 409: %s", code, body)
	}
	for _, want := range []string{"--host 0.0.0.0", "without --host"} {
		if !strings.Contains(body, want) {
			t.Errorf("the refusal does not say %q: %s", want, body)
		}
	}
	select {
	case <-restarts:
		t.Error("a run that cannot become a tunnel install restarted anyway")
	default:
	}
}

// A build with no update tier cannot replace itself, and names the command that does it instead of pretending.
func TestTheEnableNeedsAnUpdateTier(t *testing.T) {
	dir := t.TempDir()
	saveTunnelFile(t, dir)
	gate := Gate{Dir: dir, Door: stubDoor{caller: identity.Caller{Admin: true}}, People: claimed(t)}
	server := New(nil, fstest.MapFS{"index.html": &fstest.MapFile{Data: []byte("<!doctype html>")}}, nil, gate)
	code, _, body := enabled(t, server)
	if code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503: %s", code, body)
	}
	if !strings.Contains(body, "start it again") {
		t.Errorf("the refusal does not say what to do: %s", body)
	}
}

// Which listen addresses are this machine only, in the terms the run uses: a name, or an address the IP parser knows
// to be loopback.
func TestWhichAddressesAreThisMachineOnly(t *testing.T) {
	cases := map[string]bool{
		"127.0.0.1":   true,
		"::1":         true,
		"localhost":   true,
		"LOCALHOST":   true,
		"0.0.0.0":     false,
		"192.0.2.1":   false,
		"example.com": false,
		"":            false,
	}
	for host, want := range cases {
		if got := loopbackHost(host); got != want {
			t.Errorf("loopbackHost(%q) = %v, want %v", host, got, want)
		}
	}
}

// The connector's state travels with the remote status: the hostname cannot tell the screen whether the thing that
// carries traffic is running (ADR 0033 §5).
func TestTheRemoteStatusCarriesTheTunnelState(t *testing.T) {
	api := newCloudflare()
	_, opened, dir := screen(t, api)
	saveTunnelFile(t, dir)
	gate := Gate{People: opened, Dir: dir, Tunnel: func() (string, string) { return "connected", "" }}
	handler := New(nil, fstest.MapFS{"index.html": &fstest.MapFile{Data: []byte("<!doctype html>")}}, nil, gate).Handler()
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/remote", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", recorder.Code)
	}
	var answer remoteState
	if err := json.Unmarshal(recorder.Body.Bytes(), &answer); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if answer.Tunnel != "connected" {
		t.Errorf("tunnel = %q, want connected", answer.Tunnel)
	}
}
