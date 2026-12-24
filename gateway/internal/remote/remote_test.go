package remote

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

// fake is a Cloudflare account in memory. Every call is recorded, so a test can assert not only what was
// created but that a second run created nothing at all.
type fake struct {
	calls     []string
	tunnels   []Tunnel
	records   []DNSRecord
	failOn    string
	deleteErr error
	nextID    int
	ingress   string
	hostname  string
	// visible is what the token can see, which is the question the setup screen asks before an apply.
	visible []Zone
}

func newFake() *fake { return &fake{} }

func (f *fake) id() string {
	f.nextID++
	return fmt.Sprintf("id-%d", f.nextID)
}

func (f *fake) record(call string) error {
	f.calls = append(f.calls, call)
	if f.failOn != "" && strings.HasPrefix(call, f.failOn) {
		return fmt.Errorf("%s is unavailable", call)
	}
	return nil
}

func (f *fake) created() []string {
	out := make([]string, 0, len(f.calls))
	for _, call := range f.calls {
		// Anything that changes the account, whatever its verb: a route written is as much a write as a
		// tunnel created, and a helper that only knew about "create" would have missed it.
		if strings.HasPrefix(call, "create") || strings.HasPrefix(call, "update") || strings.HasPrefix(call, "set") {
			out = append(out, call)
		}
	}
	return out
}

func (f *fake) deleted() []string {
	out := make([]string, 0, len(f.calls))
	for _, call := range f.calls {
		if strings.HasPrefix(call, "delete") {
			out = append(out, call)
		}
	}
	return out
}

// Zones is the setup screen's first question: what can this token see. It records the call like the rest, so a test
// can assert the preview asked without creating anything.
func (f *fake) Zones(context.Context) ([]Zone, error) {
	if err := f.record("zones"); err != nil {
		return nil, err
	}
	return f.visible, nil
}

func (f *fake) Tunnels(context.Context, string) ([]Tunnel, error) {
	if err := f.record("tunnels"); err != nil {
		return nil, err
	}
	return f.tunnels, nil
}

func (f *fake) CreateTunnel(_ context.Context, _, name string) (Tunnel, error) {
	if err := f.record("createTunnel"); err != nil {
		return Tunnel{}, err
	}
	tunnel := Tunnel{ID: f.id(), Name: name}
	f.tunnels = append(f.tunnels, tunnel)
	return tunnel, nil
}

func (f *fake) TunnelToken(_ context.Context, _, id string) (string, error) {
	if err := f.record("tunnelToken"); err != nil {
		return "", err
	}
	return "token-for-" + id, nil
}

func (f *fake) TunnelRoute(context.Context, string, string) (Route, error) {
	if err := f.record("tunnelRoute"); err != nil {
		return Route{}, err
	}
	return Route{Hostname: f.hostname, Service: f.ingress}, nil
}

func (f *fake) SetTunnelIngress(_ context.Context, _, _, hostname, service string) error {
	if err := f.record("setTunnelIngress"); err != nil {
		return err
	}
	f.ingress, f.hostname = service, hostname
	f.calls = append(f.calls, "hostname="+hostname)
	return nil
}

func (f *fake) UpdateCNAME(_ context.Context, _ string, record DNSRecord, target string) (DNSRecord, error) {
	if err := f.record("updateCNAME"); err != nil {
		return DNSRecord{}, err
	}
	record.Content = target
	for index, existing := range f.records {
		if existing.ID == record.ID {
			f.records[index] = record
		}
	}
	return record, nil
}

func (f *fake) DNSRecords(context.Context, string, string) ([]DNSRecord, error) {
	if err := f.record("dnsRecords"); err != nil {
		return nil, err
	}
	return f.records, nil
}

func (f *fake) CreateCNAME(_ context.Context, _, hostname, target string) (DNSRecord, error) {
	if err := f.record("createCNAME"); err != nil {
		return DNSRecord{}, err
	}
	record := DNSRecord{ID: f.id(), Name: hostname, Type: "CNAME", Content: target}
	f.records = append(f.records, record)
	return record, nil
}

func (f *fake) DeleteAccessPolicy(_ context.Context, _, app, policy string) error {
	if err := f.record("deleteAccessPolicy:" + app + ":" + policy); err != nil {
		return err
	}
	return f.deleteErr
}

func (f *fake) DeleteAccessApp(_ context.Context, _, app string) error {
	if err := f.record("deleteAccessApp:" + app); err != nil {
		return err
	}
	return f.deleteErr
}

func (f *fake) DeleteAccessGroup(_ context.Context, _, group string) error {
	if err := f.record("deleteAccessGroup:" + group); err != nil {
		return err
	}
	return f.deleteErr
}

func desired() Desired {
	return Desired{Hostname: "testing.acornd.app", ZoneID: "zone", AccountID: "acc"}
}

// The first apply creates only what carries traffic to this machine: the tunnel, its ingress to this console,
// and the proxied CNAME. No Cloudflare Access application, policy, group or identity provider is made.
func TestTheFirstApplyCreatesOnlyTheTunnelRouteAndRecord(t *testing.T) {
	api := newFake()
	state, steps, err := (&Provisioner{API: api}).Apply(context.Background(), desired(), State{}, LegacyAccess{})
	if err != nil {
		t.Fatalf("apply: %v", err)
	}
	want := []string{"createTunnel", "setTunnelIngress", "createCNAME"}
	if got := api.created(); !reflect.DeepEqual(got, want) {
		t.Errorf("created %v, want %v", got, want)
	}
	for _, call := range api.calls {
		if strings.Contains(strings.ToLower(call), "access") && !strings.HasPrefix(call, "delete") {
			t.Errorf("the apply made an Access call: %v", api.calls)
		}
	}
	if !state.Ready() {
		t.Errorf("state = %+v, want the tunnel and its record", state)
	}
	if state.TunnelToken != "token-for-"+state.TunnelID {
		t.Errorf("the token was not kept: %q", state.TunnelToken)
	}
	if len(steps) != 3 {
		t.Fatalf("%d steps, want one per piece", len(steps))
	}
	for _, step := range steps {
		if !step.Created {
			t.Errorf("%s was not reported as created", step.Name)
		}
	}
}

// The second apply is a no-op: it finds what the first one made and creates nothing. This is the property that
// makes a screen's Apply again safe.
func TestASecondApplyCreatesNothing(t *testing.T) {
	api := newFake()
	provisioner := &Provisioner{API: api}
	first, _, err := provisioner.Apply(context.Background(), desired(), State{}, LegacyAccess{})
	if err != nil {
		t.Fatalf("first: %v", err)
	}
	api.calls = nil

	second, steps, err := provisioner.Apply(context.Background(), desired(), first, LegacyAccess{})
	if err != nil {
		t.Fatalf("second: %v", err)
	}
	if got := api.created(); len(got) != 0 {
		t.Errorf("the second apply created %v, want nothing", got)
	}
	for _, step := range steps {
		if step.Created {
			t.Errorf("%s was created twice", step.Name)
		}
	}
	if second.TunnelID != first.TunnelID || second.DNSRecordID != first.DNSRecordID {
		t.Error("the second apply replaced what the first made")
	}
	if second.TunnelToken != first.TunnelToken {
		t.Error("the second apply threw away the tunnel token")
	}
}

// A run that died halfway left its ids behind, and the next one picks up from the first thing it does not have.
func TestAnApplyResumesFromTheIdsItWrote(t *testing.T) {
	api := newFake()
	prior := State{TunnelID: "t-existing", TunnelToken: "kept"}
	api.tunnels = []Tunnel{{ID: "t-existing", Name: TunnelName}}
	api.ingress, api.hostname = DefaultLocal, "testing.acornd.app"

	state, steps, err := (&Provisioner{API: api}).Apply(context.Background(), desired(), prior, LegacyAccess{})
	if err != nil {
		t.Fatalf("apply: %v", err)
	}
	if got := api.created(); !reflect.DeepEqual(got, []string{"createCNAME"}) {
		t.Errorf("created %v, want only the missing record", got)
	}
	if state.TunnelToken != "kept" {
		t.Errorf("the token was re-read when the record already had one: %q", state.TunnelToken)
	}
	if steps[0].Created || steps[0].Name != "tunnel" {
		t.Errorf("the first step was %+v", steps[0])
	}
}

// A second install in the same Cloudflare account must not join the first install's tunnel: one tunnel carries
// one hostname, so the second hostname would fall through to the catch-all — the 404 this fixes.
func TestASecondInstallMakesItsOwnTunnel(t *testing.T) {
	api := newFake()
	api.tunnels = []Tunnel{{ID: "shared", Name: TunnelName}}
	api.hostname, api.ingress = "tests.acornd.app", DefaultLocal
	state, _, err := (&Provisioner{API: api}).Apply(context.Background(), desired(), State{TunnelID: "shared", Hostname: "testing.acornd.app", TunnelToken: "old"}, LegacyAccess{})
	if err != nil {
		t.Fatal(err)
	}
	if state.TunnelID == "shared" {
		t.Fatal("the second install joined the first install's tunnel")
	}
	for _, tunnel := range api.tunnels {
		if tunnel.Name == "acornd-testing" {
			return
		}
	}
	t.Errorf("no tunnel named for this install: %+v", api.tunnels)
}

// The hostname is half the rule. A tunnel whose service matches but whose name belongs to another host is a 404
// for the name that was asked for, so it is rewritten rather than reported as already right.
func TestIngressIsRewrittenWhenTheHostnameDiffers(t *testing.T) {
	api := newFake()
	api.tunnels = []Tunnel{{ID: "t", Name: "acornd-testing"}}
	api.hostname, api.ingress = "old.acornd.app", DefaultLocal
	_, steps, err := (&Provisioner{API: api}).Apply(context.Background(), desired(), State{TunnelID: "t", Hostname: "testing.acornd.app", TunnelToken: "x"}, LegacyAccess{})
	if err != nil {
		t.Fatal(err)
	}
	if api.hostname != "testing.acornd.app" {
		t.Errorf("the route names %q", api.hostname)
	}
	if len(steps) < 2 || !steps[1].Created || steps[1].Name != "ingress" {
		t.Errorf("the ingress was not written: %+v", steps)
	}
}

// An account somebody configured by hand is adopted, not duplicated: a tunnel, route and record with our names
// are ours, whatever made them.
func TestWhatAlreadyExistsIsAdopted(t *testing.T) {
	api := newFake()
	api.tunnels = []Tunnel{{ID: "made-by-hand", Name: "acornd-testing"}}
	api.ingress, api.hostname = DefaultLocal, "testing.acornd.app"
	api.records = []DNSRecord{{ID: "r-hand", Name: "testing.acornd.app", Type: "CNAME", Content: "made-by-hand.cfargotunnel.com"}}

	state, steps, err := (&Provisioner{API: api}).Apply(context.Background(), desired(), State{}, LegacyAccess{})
	if err != nil {
		t.Fatalf("apply: %v", err)
	}
	if got := api.created(); len(got) != 0 {
		t.Errorf("created %v, want nothing: everything already existed", got)
	}
	if state.TunnelID != "made-by-hand" || state.DNSRecordID != "r-hand" {
		t.Errorf("state = %+v, want the ids that were already there", state)
	}
	for _, step := range steps {
		if step.Created {
			t.Errorf("%s was created although it existed", step.Name)
		}
	}
}

// A tunnel belonging to something else is never adopted, even if nothing else matches: it is not ours to use.
func TestATunnelThatIsNotOursIsLeftAlone(t *testing.T) {
	api := newFake()
	api.tunnels = []Tunnel{{ID: "someone-elses", Name: "waisman-server"}}
	if _, _, err := (&Provisioner{API: api}).Apply(context.Background(), desired(), State{}, LegacyAccess{}); err != nil {
		t.Fatalf("apply: %v", err)
	}
	if len(api.tunnels) != 2 {
		t.Fatalf("tunnels = %+v, want ours created beside theirs", api.tunnels)
	}
}

// A failure halfway keeps what it wrote, so the next run resumes rather than starting over — and the error says
// which step it was on.
func TestAFailureKeepsWhatItHadAlreadyWritten(t *testing.T) {
	api := newFake()
	api.failOn = "createCNAME"
	state, steps, err := (&Provisioner{API: api}).Apply(context.Background(), desired(), State{}, LegacyAccess{})
	if err == nil {
		t.Fatal("a failing apply reported success")
	}
	if !strings.Contains(err.Error(), "dns record") {
		t.Errorf("err = %q, want the step named", err)
	}
	if state.TunnelID == "" || state.TunnelToken == "" {
		t.Errorf("state = %+v, want everything written before the failure", state)
	}
	if state.DNSRecordID != "" {
		t.Errorf("the failed step recorded an id: %+v", state)
	}
	if len(steps) != 2 {
		t.Errorf("%d steps reported, want the two that finished", len(steps))
	}
}

// A setup screen cannot create anything from a hostname that is not one, and the refusal says what is missing.
func TestADesireThatIsNotOneIsRefused(t *testing.T) {
	api := newFake()
	cases := []Desired{
		{Hostname: "", ZoneID: "z", AccountID: "a"},
		{Hostname: "not-a-hostname", ZoneID: "z", AccountID: "a"},
		{Hostname: "testing.acornd.app", ZoneID: "", AccountID: "a"},
		{Hostname: "testing.acornd.app", ZoneID: "z", AccountID: ""},
	}
	for _, desire := range cases {
		if _, _, err := (&Provisioner{API: api}).Apply(context.Background(), desire, State{}, LegacyAccess{}); err == nil {
			t.Errorf("%+v was accepted", desire)
		}
	}
	if len(api.calls) != 0 {
		t.Errorf("a refused desire still called the API: %v", api.calls)
	}
}

// The token is the thing most likely to be wrong, and "Authentication error" is what Cloudflare says whether a
// permission is missing or the token is dead. The refusal names the permission the call needed, in the words of
// the screen the admin creates tokens on (ADR 0033 §2).
func TestARefusedCallNamesThePermissionItNeeded(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer good" {
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"success":false,"errors":[{"code":10000,"message":"Authentication error"}]}`))
			return
		}
		_, _ = w.Write([]byte(`{"success":true,"result":[]}`))
	}))
	defer server.Close()

	client := &Client{Token: "bad", Base: server.URL}
	_, err := client.Tunnels(context.Background(), "acc")
	if err == nil {
		t.Fatal("a refused call reported success")
	}
	for _, want := range []string{"Cloudflare Tunnel", "Authentication error"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("the refusal does not mention %q: %v", want, err)
		}
	}

	good := &Client{Token: "good", Base: server.URL}
	if _, err := good.Tunnels(context.Background(), "acc"); err != nil {
		t.Errorf("a permitted call failed: %v", err)
	}
}

// An answer that is not the envelope is reported as that rather than as an empty success: a truncated response
// would otherwise look like an account with nothing in it.
func TestAnAnswerThatIsNotTheEnvelopeIsReported(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`<html>maintenance</html>`))
	}))
	defer server.Close()
	client := &Client{Token: "t", Base: server.URL}
	if _, err := client.Tunnels(context.Background(), "acc"); err == nil {
		t.Fatal("an unreadable answer reported success")
	}
}

// The zone is how the admin names a domain instead of memorising two ids, and it answers the account too, so a
// token without Account · Read is enough.
func TestAZoneNamesItsAccount(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/zones" || r.URL.Query().Get("name") != "acornd.app" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(`{"success":true,"result":[{"id":"z1","name":"acornd.app","account":{"id":"a1"}}]}`))
	}))
	defer server.Close()
	zone, err := (&Client{Token: "t", Base: server.URL}).ZoneByName(context.Background(), "acornd.app")
	if err != nil {
		t.Fatalf("zone: %v", err)
	}
	if zone.ID != "z1" || zone.Account != "a1" {
		t.Errorf("zone = %+v, want its id and its account", zone)
	}
	if _, err := (&Client{Token: "t", Base: server.URL}).ZoneByName(context.Background(), "nope.example"); err == nil {
		t.Error("a zone the token cannot see was accepted")
	}
}

// The setup screen's first question, answered by the account: every zone this token can see, each with the account
// it lives in, because that is where the tunnel will be made (ADR 0036 §6).
func TestTheZonesAreWhatTheTokenCanSee(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/zones" || r.URL.Query().Get("per_page") != "50" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(`{"success":true,"result":[` +
			`{"id":"z1","name":"acornd.app","account":{"id":"a1"}},` +
			`{"id":"z2","name":"example.com","account":{"id":"a2"}}]}`))
	}))
	defer server.Close()
	zones, err := (&Client{Token: "t", Base: server.URL}).Zones(context.Background())
	if err != nil {
		t.Fatalf("zones: %v", err)
	}
	want := []Zone{{ID: "z1", Name: "acornd.app", Account: "a1"}, {ID: "z2", Name: "example.com", Account: "a2"}}
	if !slices.Equal(zones, want) {
		t.Errorf("zones = %+v, want %+v", zones, want)
	}
}

// A token that cannot list zones is refused in the client's own words, naming the permission the screen has to tell
// the person to add (ADR 0033 §2).
func TestTheZonesCallNamesThePermissionItNeeded(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"success":false,"errors":[{"code":9109,"message":"Unauthorized to access requested resource"}]}`))
	}))
	defer server.Close()
	_, err := (&Client{Token: "t", Base: server.URL}).Zones(context.Background())
	if err == nil {
		t.Fatal("a refused call reported success")
	}
	if !strings.Contains(err.Error(), string(scopeDNS)) {
		t.Errorf("the refusal does not name the scope: %v", err)
	}
}

// The cleanup uses the apply token to delete only the recorded Access pieces, in order, and never logs the token
// in its refusal. A resource already gone is already cleaned.
func TestTheClientDeletesRecordedAccessResources(t *testing.T) {
	var requests []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer apply-token" {
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"success":false,"errors":[{"code":10000,"message":"Authentication error"}]}`))
			return
		}
		requests = append(requests, r.Method+" "+r.URL.Path)
		if strings.HasSuffix(r.URL.Path, "/missing") {
			http.NotFound(w, r)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()
	client := &Client{Token: "apply-token", Base: server.URL}
	if err := client.DeleteAccessPolicy(context.Background(), "acc", "app-1", "policy-1"); err != nil {
		t.Fatalf("delete policy: %v", err)
	}
	if err := client.DeleteAccessApp(context.Background(), "acc", "app-1"); err != nil {
		t.Fatalf("delete app: %v", err)
	}
	if err := client.DeleteAccessGroup(context.Background(), "acc", "group-1"); err != nil {
		t.Fatalf("delete group: %v", err)
	}
	if err := client.DeleteAccessGroup(context.Background(), "acc", "missing"); err != nil {
		t.Fatalf("an already absent group is already clean: %v", err)
	}
	want := []string{
		"DELETE /accounts/acc/access/apps/app-1/policies/policy-1",
		"DELETE /accounts/acc/access/apps/app-1",
		"DELETE /accounts/acc/access/groups/group-1",
		"DELETE /accounts/acc/access/groups/missing",
	}
	if !reflect.DeepEqual(requests, want) {
		t.Errorf("requests = %v, want %v", requests, want)
	}

	denied := &Client{Token: "pasted-secret", Base: server.URL}
	err := denied.DeleteAccessApp(context.Background(), "acc", "app-1")
	if err == nil {
		t.Fatal("a refused cleanup reported success")
	}
	if strings.Contains(err.Error(), "pasted-secret") {
		t.Errorf("the refusal leaked the token: %v", err)
	}
}

// The setup file is the record: it holds the tunnel's token, so it is 0600, and it is written whole so a crash
// leaves either the old state or the new one. The Cloudflare API token is never written to it.
func TestTheSetupIsAFileWithItsToken(t *testing.T) {
	dir := t.TempDir()
	setup := Setup{
		Desired: Desired{Hostname: "testing.acornd.app", ZoneID: "z", AccountID: "a"},
		State:   State{TunnelID: "t", TunnelToken: "secret", DNSRecordID: "dns"},
	}
	if err := Save(dir, setup, time.Date(2026, 10, 30, 12, 0, 0, 0, time.UTC)); err != nil {
		t.Fatalf("save: %v", err)
	}
	info, err := os.Stat(filepath.Join(dir, "remote.json"))
	if err != nil {
		t.Fatalf("stat: %v", err)
	}
	if mode := info.Mode().Perm(); mode != 0o600 {
		t.Errorf("mode = %o, want 600: the file holds a credential", mode)
	}
	loaded, err := Load(dir)
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	if loaded.State.TunnelToken != "secret" || loaded.Desired.Hostname != "testing.acornd.app" {
		t.Errorf("loaded = %+v", loaded)
	}
	if loaded.Updated != "2026-10-30T12:00:00Z" {
		t.Errorf("updated = %q", loaded.Updated)
	}
	if !loaded.State.Ready() {
		t.Error("a setup with a tunnel, its token and its record is not ready")
	}
	payload, err := os.ReadFile(filepath.Join(dir, "remote.json"))
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	for _, forbidden := range []string{"api_token", "app_id", "policy_id", "group_id", "identity_provider_id", "audience", "team_domain"} {
		if strings.Contains(string(payload), forbidden) {
			t.Errorf("remote.json still writes %q: %s", forbidden, payload)
		}
	}
}

// An old remote.json written before Access was removed loads without error. Its Access ids are kept only in
// memory for the next apply to remove, and the next save drops them, the audience, the team domain and the
// stored API token.
func TestAnOldRemoteFileWithAccessFieldsLoadsAndIsCleaned(t *testing.T) {
	dir := t.TempDir()
	old := `{
  "desired": {"hostname": "testing.acornd.app", "zone_id": "zone", "account_id": "acc"},
  "state": {
    "hostname": "testing.acornd.app", "zone_id": "zone", "account_id": "acc",
    "tunnel_id": "tunnel-1", "tunnel_token": "tunnel-secret", "dns_record_id": "record-1",
    "identity_provider_id": "idp-1", "group_id": "group-1", "app_id": "app-1",
    "audience": "aud-1", "policy_id": "policy-1", "team_domain": "team.cloudflareaccess.com"
  },
  "api_token": "old-api-token",
  "updated": "2026-10-30T12:00:00Z"
}`
	if err := os.WriteFile(filepath.Join(dir, "remote.json"), []byte(old), 0o600); err != nil {
		t.Fatalf("write old file: %v", err)
	}
	loaded, err := Load(dir)
	if err != nil {
		t.Fatalf("an old file with Access fields did not load: %v", err)
	}
	if loaded.Desired.Hostname != "testing.acornd.app" || loaded.State.TunnelID != "tunnel-1" || loaded.State.TunnelToken != "tunnel-secret" {
		t.Errorf("the tunnel setup was lost: %+v", loaded)
	}
	want := LegacyAccess{AppID: "app-1", PolicyID: "policy-1", GroupID: "group-1"}
	if loaded.Legacy != want {
		t.Errorf("legacy ids = %+v, want %+v", loaded.Legacy, want)
	}
	if err := Save(dir, loaded, time.Date(2026, 10, 31, 12, 0, 0, 0, time.UTC)); err != nil {
		t.Fatalf("save: %v", err)
	}
	payload, err := os.ReadFile(filepath.Join(dir, "remote.json"))
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	for _, forbidden := range []string{"api_token", "old-api-token", "app_id", "policy_id", "group_id", "identity_provider_id", "audience", "team_domain"} {
		if strings.Contains(string(payload), forbidden) {
			t.Errorf("the rewritten remote.json still holds %q: %s", forbidden, payload)
		}
	}
}

// An install nobody configured has no file, and that is not an error: it is the state before the first apply.
func TestAnUnconfiguredInstallHasNoSetup(t *testing.T) {
	setup, err := Load(t.TempDir())
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	if setup.Configured() {
		t.Error("an install with no file reports a configuration")
	}
}

// A file that cannot be read is reported rather than treated as empty: an install whose record vanished would
// otherwise make a second tunnel.
func TestASetupThatCannotBeReadIsReported(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "remote.json"), []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(dir); err == nil {
		t.Fatal("an unreadable setup read as empty")
	}
}

// A tunnel that exists and goes nowhere is a door into a wall: the route is written on the first apply, left
// alone when it already points at this console, and rewritten when the console moves.
func TestTheTunnelIsPointedAtThisConsole(t *testing.T) {
	api := newFake()
	provisioner := &Provisioner{API: api}
	state, steps, err := provisioner.Apply(context.Background(), desired(), State{}, LegacyAccess{})
	if err != nil {
		t.Fatalf("apply: %v", err)
	}
	if api.ingress != DefaultLocal {
		t.Errorf("the tunnel points at %q, want %q", api.ingress, DefaultLocal)
	}
	found := false
	for _, step := range steps {
		if step.Name == "ingress" {
			found = step.Created && step.Detail == DefaultLocal
		}
	}
	if !found {
		t.Errorf("the route was not reported: %+v", steps)
	}

	// Pointed somewhere else, the next apply moves it.
	desire := desired()
	desire.Local = "http://127.0.0.1:9000"
	if _, steps, err := provisioner.Apply(context.Background(), desire, state, LegacyAccess{}); err != nil {
		t.Fatalf("second apply: %v", err)
	} else if steps[1].Name != "ingress" || !steps[1].Created {
		t.Errorf("the route was not rewritten: %+v", steps)
	}
	if api.ingress != "http://127.0.0.1:9000" {
		t.Errorf("the tunnel points at %q", api.ingress)
	}
}

// A record whose name is right and whose target is not is the state a deleted or recreated tunnel leaves: the
// tunnel a token cannot be rotated on is replaced by a new one, and the door then points at nothing. The apply
// re-points it rather than reporting the name as done.
func TestARecordPointingAtAnotherTunnelIsRepointed(t *testing.T) {
	api := newFake()
	api.tunnels = []Tunnel{{ID: "t-existing", Name: TunnelName}}
	api.ingress, api.hostname = DefaultLocal, "testing.acornd.app"
	api.records = []DNSRecord{{ID: "r-existing", Name: "console.example.com", Type: "CNAME", Content: "t-gone.cfargotunnel.com"}}
	prior := State{TunnelID: "t-existing", TunnelToken: "kept", DNSRecordID: "r-existing"}

	state, steps, err := (&Provisioner{API: api}).Apply(context.Background(), desired(), prior, LegacyAccess{})
	if err != nil {
		t.Fatalf("apply: %v", err)
	}
	if state.DNSRecordID != "r-existing" {
		t.Errorf("the record was replaced rather than re-pointed: %q", state.DNSRecordID)
	}
	if got := api.records[0].Content; got != "t-existing.cfargotunnel.com" {
		t.Errorf("the record points at %q", got)
	}
	for _, step := range steps {
		if step.Name == "dns" && (!step.Moved || step.Created) {
			t.Errorf("the re-point was reported as %+v, want a move", step)
		}
	}
	calls := strings.Join(api.created(), " ")
	if !strings.Contains(calls, "updateCNAME") {
		t.Errorf("the apply did %v, want the record re-pointed", api.created())
	}
	if strings.Contains(calls, "createCNAME") {
		t.Errorf("the apply made a second record: %v", api.created())
	}
}

// An apply on an old file removes the recorded Access application, policy and group with the token it was
// given, in dependency order, and makes nothing new for Access.
func TestAnApplyCleansTheOldAccessResources(t *testing.T) {
	api := newFake()
	api.tunnels = []Tunnel{{ID: "t-1", Name: "acornd-testing"}}
	api.ingress, api.hostname = DefaultLocal, "testing.acornd.app"
	api.records = []DNSRecord{{ID: "r-1", Name: "testing.acornd.app", Type: "CNAME", Content: "t-1.cfargotunnel.com"}}
	prior := State{TunnelID: "t-1", TunnelToken: "kept", DNSRecordID: "r-1"}
	legacy := LegacyAccess{AppID: "app-1", PolicyID: "policy-1", GroupID: "group-1"}

	_, steps, err := (&Provisioner{API: api}).Apply(context.Background(), desired(), prior, legacy)
	if err != nil {
		t.Fatalf("apply: %v", err)
	}
	wantDeletes := []string{
		"deleteAccessPolicy:app-1:policy-1",
		"deleteAccessApp:app-1",
		"deleteAccessGroup:group-1",
	}
	if got := api.deleted(); !reflect.DeepEqual(got, wantDeletes) {
		t.Errorf("deleted %v, want %v", got, wantDeletes)
	}
	if got := api.created(); len(got) != 0 {
		t.Errorf("the apply created %v while migrating an unchanged tunnel", got)
	}
	var cleanup *Step
	for index := range steps {
		if steps[index].Name == "access cleanup" {
			cleanup = &steps[index]
		}
		if steps[index].Name == "manual step" {
			t.Errorf("cleanup that worked reported a manual step: %+v", steps[index])
		}
	}
	if cleanup == nil {
		t.Errorf("the cleanup was not reported: %+v", steps)
	}
}

// When the token cannot remove the old Access resources, the tunnel apply still succeeds and carries the one
// clear manual sentence with the Cloudflare dashboard path.
func TestCleanupRefusalKeepsTheApplyAndPrintsTheManualStep(t *testing.T) {
	api := newFake()
	api.deleteErr = errors.New("the call DELETE was refused: it needs Access permissions")
	api.tunnels = []Tunnel{{ID: "t-1", Name: "acornd-testing"}}
	api.ingress, api.hostname = DefaultLocal, "testing.acornd.app"
	api.records = []DNSRecord{{ID: "r-1", Name: "testing.acornd.app", Type: "CNAME", Content: "t-1.cfargotunnel.com"}}
	prior := State{TunnelID: "t-1", TunnelToken: "kept", DNSRecordID: "r-1"}
	legacy := LegacyAccess{AppID: "app-1", PolicyID: "policy-1", GroupID: "group-1"}

	state, steps, err := (&Provisioner{API: api}).Apply(context.Background(), desired(), prior, legacy)
	if err != nil {
		t.Fatalf("a token without Access permission failed the tunnel apply: %v", err)
	}
	if state.TunnelID != "t-1" || state.DNSRecordID != "r-1" {
		t.Errorf("state = %+v", state)
	}
	if got := api.deleted(); !reflect.DeepEqual(got, []string{"deleteAccessPolicy:app-1:policy-1"}) {
		t.Errorf("cleanup kept going after the first refusal: %v", got)
	}
	manual := 0
	for _, step := range steps {
		if step.Name == "manual step" {
			manual++
			if step.Detail != ManualAccessCleanup {
				t.Errorf("manual step detail = %q, want the one sentence", step.Detail)
			}
			for _, want := range []string{"Cloudflare dashboard", "Zero Trust", "Access → Applications", "Access → Groups"} {
				if !strings.Contains(step.Detail, want) {
					t.Errorf("the manual sentence does not name %q: %q", want, step.Detail)
				}
			}
		}
	}
	if manual != 1 {
		t.Errorf("manual steps = %d, want one: %+v", manual, steps)
	}
}

// A different token for the cleanup is the one from the current apply; the cleanup never touches an account
// that has no recorded Access ids.
func TestAnApplyWithoutLegacyIdsMakesNoCleanupCall(t *testing.T) {
	api := newFake()
	if _, _, err := (&Provisioner{API: api}).Apply(context.Background(), desired(), State{}, LegacyAccess{}); err != nil {
		t.Fatalf("apply: %v", err)
	}
	if got := api.deleted(); len(got) != 0 {
		t.Errorf("a fresh apply called cleanup: %v", got)
	}
}

// The Cloudflare client makes exactly the tunnel and DNS calls an apply needs, with the token in the
// Authorization header, and every failure is returned rather than swallowed.
func TestTheClientMakesTheTunnelAndDNSRequests(t *testing.T) {
	var requests []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer api-token" {
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"success":false,"errors":[{"code":10000,"message":"Authentication error"}]}`))
			return
		}
		requests = append(requests, r.Method+" "+r.URL.Path)
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/accounts/acc/cfd_tunnel":
			_, _ = w.Write([]byte(`{"success":true,"result":[{"id":"t1","name":"acornd-console"}]}`))
		case r.Method == http.MethodPost && r.URL.Path == "/accounts/acc/cfd_tunnel":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["name"] != "acornd-console" || body["config_src"] != "cloudflare" {
				t.Errorf("create tunnel body = %v", body)
			}
			_, _ = w.Write([]byte(`{"success":true,"result":{"id":"t1","name":"acornd-console"}}`))
		case r.Method == http.MethodGet && r.URL.Path == "/accounts/acc/cfd_tunnel/t1/token":
			_, _ = w.Write([]byte(`{"success":true,"result":"tunnel-token"}`))
		case r.Method == http.MethodGet && r.URL.Path == "/accounts/acc/cfd_tunnel/t1/configurations":
			_, _ = w.Write([]byte(`{"success":true,"result":{"config":{"ingress":[{"hostname":"console.example.com","service":"http://127.0.0.1:7777"}]}}}`))
		case r.Method == http.MethodPut && r.URL.Path == "/accounts/acc/cfd_tunnel/t1/configurations":
			var body struct {
				Config struct {
					Ingress []map[string]string `json:"ingress"`
				} `json:"config"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			if len(body.Config.Ingress) != 2 || body.Config.Ingress[0]["hostname"] != "console.example.com" || body.Config.Ingress[1]["service"] != "http_status:404" {
				t.Errorf("ingress body = %+v", body)
			}
			_, _ = w.Write([]byte(`{"success":true,"result":{}}`))
		case r.Method == http.MethodGet && r.URL.Path == "/zones/zone/dns_records":
			_, _ = w.Write([]byte(`{"success":true,"result":[{"id":"r1","name":"console.example.com","type":"CNAME","content":"t1.cfargotunnel.com"}]}`))
		case r.Method == http.MethodPost && r.URL.Path == "/zones/zone/dns_records":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["type"] != "CNAME" || body["proxied"] != true {
				t.Errorf("create record body = %v", body)
			}
			_, _ = w.Write([]byte(`{"success":true,"result":{"id":"r1","name":"console.example.com","type":"CNAME","content":"t1.cfargotunnel.com"}}`))
		case r.Method == http.MethodPut && r.URL.Path == "/zones/zone/dns_records/r1":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["proxied"] != true || body["content"] != "t1.cfargotunnel.com" {
				t.Errorf("update record body = %v", body)
			}
			_, _ = w.Write([]byte(`{"success":true,"result":{"id":"r1","name":"console.example.com","type":"CNAME","content":"t1.cfargotunnel.com"}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	client := &Client{Token: "api-token", Base: server.URL}
	ctx := context.Background()
	tunnels, err := client.Tunnels(ctx, "acc")
	if err != nil || len(tunnels) != 1 || tunnels[0].ID != "t1" {
		t.Fatalf("tunnels = %+v, err = %v", tunnels, err)
	}
	if created, err := client.CreateTunnel(ctx, "acc", "acornd-console"); err != nil || created.ID != "t1" {
		t.Fatalf("create tunnel = %+v, err = %v", created, err)
	}
	if token, err := client.TunnelToken(ctx, "acc", "t1"); err != nil || token != "tunnel-token" {
		t.Fatalf("token = %q, err = %v", token, err)
	}
	if route, err := client.TunnelRoute(ctx, "acc", "t1"); err != nil || route.Hostname != "console.example.com" {
		t.Fatalf("route = %+v, err = %v", route, err)
	}
	if err := client.SetTunnelIngress(ctx, "acc", "t1", "console.example.com", DefaultLocal); err != nil {
		t.Fatalf("ingress: %v", err)
	}
	records, err := client.DNSRecords(ctx, "zone", "console.example.com")
	if err != nil || len(records) != 1 || records[0].ID != "r1" {
		t.Fatalf("records = %+v, err = %v", records, err)
	}
	if created, err := client.CreateCNAME(ctx, "zone", "console.example.com", "t1.cfargotunnel.com"); err != nil || created.ID != "r1" {
		t.Fatalf("create cname = %+v, err = %v", created, err)
	}
	if updated, err := client.UpdateCNAME(ctx, "zone", records[0], "t1.cfargotunnel.com"); err != nil || updated.Content != "t1.cfargotunnel.com" {
		t.Fatalf("update cname = %+v, err = %v", updated, err)
	}
	if len(requests) != 8 {
		t.Errorf("requests = %v, want 8", requests)
	}
}

// A failing Cloudflare call is returned by every client method, so an apply stops and names the step instead of
// treating a failed response as an empty account.
func TestEveryClientCallReturnsAFailure(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"success":false,"errors":[{"code":1,"message":"boom"}]}`))
	}))
	defer server.Close()
	client := &Client{Token: "t", Base: server.URL}
	ctx := context.Background()
	calls := map[string]func() error{
		"zones":   func() error { _, err := client.Zones(ctx); return err },
		"tunnels": func() error { _, err := client.Tunnels(ctx, "acc"); return err },
		"create tunnel": func() error {
			_, err := client.CreateTunnel(ctx, "acc", "name")
			return err
		},
		"token": func() error { _, err := client.TunnelToken(ctx, "acc", "t"); return err },
		"route": func() error { _, err := client.TunnelRoute(ctx, "acc", "t"); return err },
		"ingress": func() error {
			return client.SetTunnelIngress(ctx, "acc", "t", "h", "s")
		},
		"records": func() error { _, err := client.DNSRecords(ctx, "z", "h"); return err },
		"create cname": func() error {
			_, err := client.CreateCNAME(ctx, "z", "h", "target")
			return err
		},
		"update cname": func() error {
			_, err := client.UpdateCNAME(ctx, "z", DNSRecord{ID: "r", Name: "h"}, "target")
			return err
		},
		"zone by name": func() error { _, err := client.ZoneByName(ctx, "a.app"); return err },
		"delete policy": func() error {
			return client.DeleteAccessPolicy(ctx, "acc", "app", "policy")
		},
		"delete app":   func() error { return client.DeleteAccessApp(ctx, "acc", "app") },
		"delete group": func() error { return client.DeleteAccessGroup(ctx, "acc", "group") },
	}
	for name, call := range calls {
		if err := call(); err == nil {
			t.Errorf("%s reported success on a 500", name)
		}
	}
}

// send carries transport and reading failures back to the caller; answer reports a malformed result.
func TestTheClientReportsTransportAndDecodeFailures(t *testing.T) {
	client := &Client{Token: "t", Base: "://bad"}
	if _, err := client.Tunnels(context.Background(), "acc"); err == nil {
		t.Error("an invalid base URL reported success")
	}
	client = &Client{Token: "t", Base: "http://example.invalid", HTTP: &http.Client{Transport: failingTransport{status: http.StatusOK, body: failingReader{}}}}
	if _, err := client.Tunnels(context.Background(), "acc"); err == nil {
		t.Error("an unreadable response body reported success")
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"success":true,"result":"not a list"}`))
	}))
	defer server.Close()
	if _, err := (&Client{Token: "t", Base: server.URL}).Tunnels(context.Background(), "acc"); err == nil {
		t.Error("a malformed result reported success")
	}
}

type failingTransport struct {
	status int
	body   io.Reader
	err    error
}

func (f failingTransport) RoundTrip(*http.Request) (*http.Response, error) {
	if f.err != nil {
		return nil, f.err
	}
	return &http.Response{StatusCode: f.status, Body: io.NopCloser(f.body)}, nil
}

type failingReader struct{}

func (failingReader) Read([]byte) (int, error) { return 0, errors.New("read failed") }

// A server that never answers is a transport error from send, not an empty account.
func TestATransportErrorIsReturned(t *testing.T) {
	client := &Client{Token: "t", Base: "http://example.invalid", HTTP: &http.Client{Transport: failingTransport{err: errors.New("connection refused")}}}
	if _, err := client.Tunnels(context.Background(), "acc"); err == nil {
		t.Fatal("a transport error reported success")
	}
}

// An account with an old remote.json whose Access field has the wrong JSON type still loads; the bad id is
// ignored rather than making the tunnel record unusable.
func TestAnOldFileWithAnUnreadableLegacyFieldStillLoads(t *testing.T) {
	dir := t.TempDir()
	old := `{"desired":{"hostname":"console.example.com","zone_id":"z","account_id":"a"},"state":{"tunnel_id":"t","tunnel_token":"tok","app_id":42}}`
	if err := os.WriteFile(filepath.Join(dir, "remote.json"), []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	setup, err := Load(dir)
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	if setup.Desired.Hostname != "console.example.com" || !setup.Legacy.Empty() {
		t.Errorf("setup = %+v", setup)
	}
}

// Saving needs an install folder, and a cleanup with an orphan policy is a manual step rather than a false success.
func TestSaveNeedsAFolderAndAnOrphanPolicyIsManual(t *testing.T) {
	if err := Save("", Setup{}, time.Now()); err == nil {
		t.Fatal("Save with no folder reported success")
	}
	api := newFake()
	if _, steps, err := (&Provisioner{API: api}).Apply(context.Background(), desired(), State{}, LegacyAccess{PolicyID: "orphan"}); err != nil {
		t.Fatalf("apply: %v", err)
	} else if len(steps) == 0 || steps[0].Name != "manual step" {
		t.Errorf("steps = %+v, want the manual step first", steps)
	}
	// An API that does not offer access cleanup still cleans nothing and asks for the manual step.
	wrapped := struct{ API }{newFake()}
	if _, steps, err := (&Provisioner{API: wrapped}).Apply(context.Background(), desired(), State{}, LegacyAccess{AppID: "a", PolicyID: "p", GroupID: "g"}); err != nil {
		t.Fatalf("apply: %v", err)
	} else if len(steps) == 0 || steps[0].Name != "manual step" {
		t.Errorf("steps = %+v, want the manual step first", steps)
	}
}

// Every step's Cloudflare failure is named and stops the apply before the next piece.
func TestEveryApplyStepReportsItsFailure(t *testing.T) {
	cases := []struct {
		name   string
		failOn string
		setup  func(*fake)
		desire Desired
		want   string
	}{
		{name: "listing tunnels", failOn: "tunnels", want: "listing tunnels"},
		{name: "creating tunnel", failOn: "createTunnel", want: "creating the tunnel"},
		{name: "reading token", failOn: "tunnelToken", want: "reading the tunnel's token"},
		{name: "reading route", failOn: "tunnelRoute", want: "reading the tunnel's route"},
		{name: "listing records", failOn: "dnsRecords", want: "listing dns records"},
		{name: "updating record", failOn: "updateCNAME", want: "pointing the dns record", setup: func(f *fake) {
			f.tunnels = []Tunnel{{ID: "t", Name: "acornd-console"}}
			f.hostname, f.ingress = "console.example.com", DefaultLocal
			f.records = []DNSRecord{{ID: "r", Name: "console.example.com", Type: "CNAME", Content: "gone.cfargotunnel.com"}}
		}},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			api := newFake()
			if test.setup != nil {
				test.setup(api)
			}
			api.failOn = test.failOn
			desire := desired()
			if test.name == "reading token" || test.name == "listing records" || test.name == "updating record" {
				desire.Hostname = "console.example.com"
			}
			_, _, err := (&Provisioner{API: api}).Apply(context.Background(), desire, State{}, LegacyAccess{})
			if err == nil || !strings.Contains(err.Error(), test.want) {
				t.Fatalf("err = %v, want it to name %q", err, test.want)
			}
		})
	}
}

// Cleanup stops on the first refused delete, leaving the manual step, and a failure to save remote.json is
// returned rather than hidden.
func TestCleanupStopsAtEachRefusedDeleteAndSaveReportsFailure(t *testing.T) {
	for _, failOn := range []string{"deleteAccessPolicy", "deleteAccessApp", "deleteAccessGroup"} {
		t.Run(failOn, func(t *testing.T) {
			api := newFake()
			api.failOn = failOn
			_, steps, err := (&Provisioner{API: api}).Apply(context.Background(), desired(), State{}, LegacyAccess{AppID: "a", PolicyID: "p", GroupID: "g"})
			if err != nil {
				t.Fatalf("apply: %v", err)
			}
			if len(steps) == 0 || steps[0].Name != "manual step" || steps[0].Detail != ManualAccessCleanup {
				t.Errorf("steps = %+v, want the manual step", steps)
			}
		})
	}
	file := filepath.Join(t.TempDir(), "not-a-folder")
	if err := os.WriteFile(file, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := Save(file, Setup{Desired: desired()}, time.Now()); err == nil {
		t.Error("Save into a path that is not a folder reported success")
	}
}

// An old remote.json that is a directory is an error; a hostname with characters outside a tunnel name, or a
// long transport error, still produce a clear answer.
func TestOddRecordsAndNamesAreHandled(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "remote.json"), 0o700); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(dir); err == nil {
		t.Error("remote.json that is a folder loaded")
	}
	if got := tunnelNameFor("bad_name.example.com"); got != "acornd-bad-name" {
		t.Errorf("tunnelNameFor = %q", got)
	}
	if got := tunnelNameFor("_"); got != TunnelName {
		t.Errorf("tunnelNameFor(_) = %q, want the fallback", got)
	}
	if shortError(errors.New(strings.Repeat("x", 140))) == strings.Repeat("x", 140) {
		t.Error("shortError did not shorten a long error")
	}
	// A tunnel with no configuration has no route yet.
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"success":true,"result":{"config":null}}`))
	}))
	defer server.Close()
	route, err := (&Client{Token: "t", Base: server.URL}).TunnelRoute(context.Background(), "acc", "t")
	if err != nil || route != (Route{}) {
		t.Errorf("empty route = %+v, err = %v", route, err)
	}
	// A hostname with a hyphen is a valid label.
	if _, err := Hostname("my-console.acornd.app", "acornd.app"); err != nil {
		t.Errorf("a hyphenated hostname was refused: %v", err)
	}
}
