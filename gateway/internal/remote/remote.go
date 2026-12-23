// Package remote provisions what carries a browser to this console: a Cloudflare Tunnel, its ingress to the
// local gateway, and the DNS record in front of it. It exposes the machine; acornd itself is the only login.
// See docs/adr/0033-remote-access.md.
//
// The shape is declared state and an apply, not a wizard. The admin says which hostname the console answers
// on; everything else is derived from that and from what the Cloudflare account already has. Every id the
// apply writes down is kept, so a second run is a no-op and a run that died halfway resumes instead of
// starting over.
package remote

import (
	"context"
	"errors"
	"fmt"
	"strings"
)

// TunnelName is the fallback name for a tunnel whose hostname has no usable first label.
const TunnelName = "acornd"

// Desired is what the admin asked for: the hostname the console answers on, the zone it belongs to, and the
// account all of it lives in.
type Desired struct {
	Hostname  string `json:"hostname"`
	ZoneID    string `json:"zone_id"`
	AccountID string `json:"account_id"`
	// Local is the service the tunnel forwards to: this console, on the loopback port it listens on. Empty
	// means the default, because a tunnel with no route to anything is a door into a wall.
	Local string `json:"local,omitempty"`
}

// DefaultLocal is where the console listens: loopback only, which is what a run with remote access enforces.
const DefaultLocal = "http://127.0.0.1:7777"

// local is the service the ingress points at.
func (d Desired) local() string {
	if strings.TrimSpace(d.Local) == "" {
		return DefaultLocal
	}
	return strings.TrimSpace(d.Local)
}

// Validate is the refusal a setup screen shows before anything is created.
func (d Desired) Validate() error {
	host := strings.TrimSpace(d.Hostname)
	switch {
	case host == "":
		return errors.New("remote access needs a hostname, such as acornd.example.com")
	case !strings.Contains(host, "."):
		return fmt.Errorf("%q is not a hostname", d.Hostname)
	case d.ZoneID == "":
		return errors.New("remote access needs the zone the hostname belongs to")
	case d.AccountID == "":
		return errors.New("remote access needs the account the tunnel lives in")
	}
	return nil
}

// State is what exists, as the apply left it. Every field is an id or a value the next run needs, so that a
// second apply finds instead of creating.
//
// TunnelToken is a credential and the file it lives in is 0600: it can run one tunnel and nothing else, which
// is why it is the one the supervised process holds.
type State struct {
	Hostname    string `json:"hostname,omitempty"`
	ZoneID      string `json:"zone_id,omitempty"`
	AccountID   string `json:"account_id,omitempty"`
	TunnelID    string `json:"tunnel_id,omitempty"`
	TunnelToken string `json:"tunnel_token,omitempty"`
	DNSRecordID string `json:"dns_record_id,omitempty"`
}

// Ready reports whether the tunnel and its DNS record are all recorded.
func (s State) Ready() bool {
	return s.TunnelID != "" && s.TunnelToken != "" && s.DNSRecordID != ""
}

// Step is one thing an apply did, in the order it did it, so the console can show a line per step rather
// than a spinner and a hope.
type Step struct {
	Name    string `json:"name"`
	Created bool   `json:"created"`
	// Moved is a piece that was already there and now says something else — a record re-pointed at a new
	// tunnel is not created, and reporting it as kept would hide the one change a replacement makes.
	Moved  bool   `json:"moved,omitempty"`
	Detail string `json:"detail,omitempty"`
}

// ManualAccessCleanup is the one sentence an apply prints when the old Cloudflare Access resources an
// earlier release made cannot be removed with the token being used. It names the dashboard path because
// the person reading it has to finish the removal by hand.
const ManualAccessCleanup = "Old Cloudflare Access resources remain: delete the application, its policy and the group by hand in the Cloudflare dashboard under Zero Trust → Access → Applications and Access → Groups."

// API is the part of Cloudflare an apply provisions through, and nothing else: the tunnel, its route and the
// DNS record. It is an interface so the plan can be tested without an account: every rule in here is a
// decision about order and identity, and none of it needs the network to be wrong.
type API interface {
	// Zones is the one call that is not part of an apply: it is what the setup screen shows before anything is
	// created, so the person picks a zone from what the token can see (ADR 0036 §6).
	Zones(ctx context.Context) ([]Zone, error)
	Tunnels(ctx context.Context, account string) ([]Tunnel, error)
	CreateTunnel(ctx context.Context, account, name string) (Tunnel, error)
	TunnelToken(ctx context.Context, account, tunnel string) (string, error)
	TunnelRoute(ctx context.Context, account, tunnel string) (Route, error)
	SetTunnelIngress(ctx context.Context, account, tunnel, hostname, service string) error
	UpdateCNAME(ctx context.Context, zone string, record DNSRecord, target string) (DNSRecord, error)
	DNSRecords(ctx context.Context, zone, hostname string) ([]DNSRecord, error)
	CreateCNAME(ctx context.Context, zone, hostname, target string) (DNSRecord, error)
}

// legacyCleaner is the optional part of a Cloudflare client an old install's migration needs: deleting the
// Access application, policy and group a previous apply recorded. It is separate from API so a token that
// only carries Tunnel and DNS permissions can still apply the tunnel and report the one manual step.
type legacyCleaner interface {
	DeleteAccessPolicy(ctx context.Context, account, app, policy string) error
	DeleteAccessApp(ctx context.Context, account, app string) error
	DeleteAccessGroup(ctx context.Context, account, group string) error
}

// Tunnel is one Cloudflare Tunnel.
type Tunnel struct {
	ID   string
	Name string
}

// Route is the one rule a tunnel holds: the hostname it answers for, and the service behind it. Both matter:
// two installs can point their tunnels at the same loopback port on two different machines.
type Route struct {
	Hostname string
	Service  string
}

// DNSRecord is one record in the zone.
type DNSRecord struct {
	ID      string
	Name    string
	Type    string
	Content string
}

// Provisioner applies a Desired on top of a State.
type Provisioner struct {
	API API
}

// Apply makes Cloudflare match the desire, starting from what a previous run recorded, and answers the state
// to write down plus one line per step.
//
// Every step finds before it creates. That is what makes the second run a no-op, and it is also what makes
// adopting an account somebody already configured by hand safe: a tunnel with a matching name or id is used
// rather than duplicated. Legacy Access ids from an older remote.json are removed when the token allows it;
// a refusal becomes the one manual step rather than failing the tunnel apply.
func (p *Provisioner) Apply(ctx context.Context, desired Desired, prior State, legacy LegacyAccess) (State, []Step, error) {
	if err := desired.Validate(); err != nil {
		return prior, nil, err
	}
	state := prior
	state.Hostname, state.ZoneID, state.AccountID = desired.Hostname, desired.ZoneID, desired.AccountID
	steps := make([]Step, 0, 4)

	// Old Access resources are cleaned before the tunnel work so a later Cloudflare failure does not drop the
	// recorded ids before the one attempt to remove them.
	if step, ok := p.cleanupLegacy(ctx, desired, legacy); ok {
		steps = append(steps, step)
	}

	tunnel, tunnelToken, step, err := p.connect(ctx, desired, prior)
	if err != nil {
		return state, steps, err
	}
	steps = append(steps, step)
	state.TunnelID, state.TunnelToken = tunnel.ID, tunnelToken

	step, err = p.ingress(ctx, desired, tunnel.ID)
	if err != nil {
		return state, steps, err
	}
	steps = append(steps, step)

	record, step, err := p.record(ctx, desired, prior, tunnel.ID)
	if err != nil {
		return state, steps, err
	}
	steps = append(steps, step)
	state.DNSRecordID = record.ID
	return state, steps, nil
}

// cleanupLegacy removes the Access application, policy and group an old remote.json recorded. It needs the
// Access API permission the old install had; when this token cannot use it, the tunnel apply still succeeds
// and the answer carries one clear manual sentence instead of failing a setup that is otherwise done.
func (p *Provisioner) cleanupLegacy(ctx context.Context, desired Desired, legacy LegacyAccess) (Step, bool) {
	if legacy.Empty() {
		return Step{}, false
	}
	cleaner, ok := p.API.(legacyCleaner)
	if !ok {
		return Step{Name: "manual step", Detail: ManualAccessCleanup}, true
	}
	if err := removeLegacyAccess(ctx, cleaner, desired.AccountID, legacy); err != nil {
		return Step{Name: "manual step", Detail: ManualAccessCleanup}, true
	}
	return Step{Name: "access cleanup", Detail: "removed the old Access application, policy and group"}, true
}

// removeLegacyAccess deletes the recorded Access pieces in dependency order: the policy inside its
// application first, then the application, then the group the policy named.
func removeLegacyAccess(ctx context.Context, cleaner legacyCleaner, account string, legacy LegacyAccess) error {
	if legacy.PolicyID != "" && legacy.AppID == "" {
		return errors.New("an old Access policy was recorded without its application")
	}
	if legacy.AppID != "" && legacy.PolicyID != "" {
		if err := cleaner.DeleteAccessPolicy(ctx, account, legacy.AppID, legacy.PolicyID); err != nil {
			return err
		}
	}
	if legacy.AppID != "" {
		if err := cleaner.DeleteAccessApp(ctx, account, legacy.AppID); err != nil {
			return err
		}
	}
	if legacy.GroupID != "" {
		if err := cleaner.DeleteAccessGroup(ctx, account, legacy.GroupID); err != nil {
			return err
		}
	}
	return nil
}

// connect is the tunnel and its own credential, which are one thing an apply produces: a token cannot be read
// before the tunnel exists, and a tunnel nobody holds a token for is a door with nothing dialling out of it.
func (p *Provisioner) connect(ctx context.Context, desired Desired, prior State) (Tunnel, string, Step, error) {
	tunnel, step, err := p.tunnel(ctx, desired, prior)
	if err != nil {
		return Tunnel{}, "", Step{}, err
	}
	token, err := p.token(ctx, desired, prior, tunnel, step.Created)
	if err != nil {
		return Tunnel{}, "", Step{}, err
	}
	return tunnel, token, step, nil
}

func (p *Provisioner) tunnel(ctx context.Context, desired Desired, prior State) (Tunnel, Step, error) {
	tunnels, err := p.API.Tunnels(ctx, desired.AccountID)
	if err != nil {
		return Tunnel{}, Step{}, fmt.Errorf("listing tunnels: %w", err)
	}
	name := tunnelNameFor(desired.Hostname)
	if found, ok := pickTunnel(tunnels, prior.TunnelID, ""); ok {
		ours, err := p.owns(ctx, desired, prior, found.ID)
		if err != nil {
			return Tunnel{}, Step{}, err
		}
		if ours {
			return found, Step{Name: "tunnel", Detail: found.Name}, nil
		}
	}
	if found, ok := pickTunnel(tunnels, "", name); ok {
		return found, Step{Name: "tunnel", Detail: found.Name}, nil
	}
	created, err := p.API.CreateTunnel(ctx, desired.AccountID, name)
	if err != nil {
		return Tunnel{}, Step{}, fmt.Errorf("creating the tunnel: %w", err)
	}
	return created, Step{Name: "tunnel", Created: true, Detail: created.Name}, nil
}

// owns reports whether a tunnel is this install's. A tunnel whose one rule names another hostname belongs to
// another install in the same Cloudflare account — the account is shared, and adopting it would leave this door
// pointing at that host, which is a 404 for the hostname the person just asked for. A rename of this install's
// own hostname is still ours, which is why the state's previous hostname counts too.
func (p *Provisioner) owns(ctx context.Context, desired Desired, prior State, tunnel string) (bool, error) {
	route, err := p.API.TunnelRoute(ctx, desired.AccountID, tunnel)
	if err != nil {
		return false, fmt.Errorf("reading the tunnel's route: %w", err)
	}
	if route.Hostname == "" || strings.EqualFold(route.Hostname, desired.Hostname) {
		return true, nil
	}
	return prior.Hostname != "" && strings.EqualFold(route.Hostname, prior.Hostname), nil
}

// token is the tunnel's own credential: read when this apply made the tunnel, and otherwise carried over from
// the state the last run wrote. It can run one tunnel and nothing else, which is why it is what the supervised
// process holds.
func (p *Provisioner) token(ctx context.Context, desired Desired, prior State, tunnel Tunnel, created bool) (string, error) {
	if prior.TunnelToken != "" && !created && prior.TunnelID == tunnel.ID {
		return prior.TunnelToken, nil
	}
	token, err := p.API.TunnelToken(ctx, desired.AccountID, tunnel.ID)
	if err != nil {
		return "", fmt.Errorf("reading the tunnel's token: %w", err)
	}
	return token, nil
}

// ingress points the tunnel at this console. A remotely-managed tunnel keeps its route in Cloudflare, so this is
// the step that turns a tunnel into a way in: without it the edge has a hostname and nowhere to send it, and the
// browser gets a 404.
//
// It is read before it is written, so a second apply leaves it alone and the apply stays a no-op.
func (p *Provisioner) ingress(ctx context.Context, desired Desired, tunnel string) (Step, error) {
	want := desired.local()
	current, err := p.API.TunnelRoute(ctx, desired.AccountID, tunnel)
	if err != nil {
		return Step{}, fmt.Errorf("reading the tunnel's route: %w", err)
	}
	// The hostname is half the rule. Comparing only the service is what let a second install keep a route that
	// names the first install's hostname: the port matched, the door did not, and the browser got the catch-all.
	if strings.EqualFold(current.Hostname, desired.Hostname) && strings.TrimSpace(current.Service) == want {
		return Step{Name: "ingress", Detail: want}, nil
	}
	// The rule names the hostname rather than matching everything: Cloudflare refuses a catch-all first rule,
	// and a tunnel that answered to any name would be a door this install does not know it has.
	if err := p.API.SetTunnelIngress(ctx, desired.AccountID, tunnel, desired.Hostname, want); err != nil {
		return Step{}, fmt.Errorf("pointing the tunnel at this console: %w", err)
	}
	return Step{Name: "ingress", Created: true, Detail: want}, nil
}

func (p *Provisioner) record(ctx context.Context, desired Desired, prior State, tunnelID string) (DNSRecord, Step, error) {
	records, err := p.API.DNSRecords(ctx, desired.ZoneID, desired.Hostname)
	if err != nil {
		return DNSRecord{}, Step{}, fmt.Errorf("listing dns records: %w", err)
	}
	target := tunnelID + ".cfargotunnel.com"
	for _, record := range records {
		if record.ID != prior.DNSRecordID && !strings.EqualFold(record.Name, desired.Hostname) {
			continue
		}
		// A record that exists is not a record that points here: the tunnel it names can be gone, which is what
		// deleting one in the dashboard leaves behind, and what recreating one means — a tunnel's token cannot
		// be rotated, so a new tunnel is how a leaked one is replaced. Found before it was fixed, by doing it.
		if strings.EqualFold(record.Content, target) {
			return record, Step{Name: "dns", Detail: record.Name}, nil
		}
		updated, err := p.API.UpdateCNAME(ctx, desired.ZoneID, record, target)
		if err != nil {
			return DNSRecord{}, Step{}, fmt.Errorf("pointing the dns record at the tunnel: %w", err)
		}
		return updated, Step{Name: "dns", Moved: true, Detail: record.Name + " → " + target}, nil
	}
	created, err := p.API.CreateCNAME(ctx, desired.ZoneID, desired.Hostname, target)
	if err != nil {
		return DNSRecord{}, Step{}, fmt.Errorf("creating the dns record: %w", err)
	}
	return created, Step{Name: "dns", Created: true, Detail: created.Name}, nil
}

// pickTunnel is the one place that decides which tunnel is ours: the id a previous run wrote, and otherwise
// the one named acornd. A tunnel somebody made for something else is never adopted, whatever its name.
func pickTunnel(tunnels []Tunnel, id, name string) (Tunnel, bool) {
	for _, tunnel := range tunnels {
		if id != "" && tunnel.ID == id {
			return tunnel, true
		}
	}
	for _, tunnel := range tunnels {
		if tunnel.Name == name {
			return tunnel, true
		}
	}
	return Tunnel{}, false
}

// tunnelNameFor is the tunnel this install makes its own. One per hostname, because a Cloudflare account is
// shared and a tunnel holds one route: two installs that both called theirs "acornd" joined one tunnel, and the
// second hostname fell through to the catch-all. The state's tunnel id keeps an install on the tunnel it made.
func tunnelNameFor(hostname string) string {
	label, _, _ := strings.Cut(strings.ToLower(strings.TrimSpace(hostname)), ".")
	var kept strings.Builder
	for _, r := range label {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9', r == '-':
			kept.WriteRune(r)
		default:
			kept.WriteRune('-')
		}
	}
	clean := strings.Trim(kept.String(), "-")
	if len(clean) > 40 {
		clean = strings.Trim(clean[:40], "-")
	}
	if clean == "" {
		return TunnelName
	}
	return "acornd-" + clean
}
