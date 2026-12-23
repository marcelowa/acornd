// The Cloudflare half: the calls this package needs, and nothing else. Every call names the permission it
// needs, so a refusal says which one is missing rather than handing back "Authentication error".
package remote

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Client talks to the Cloudflare API with the token an admin pastes for one apply. The token is used for the
// call and dropped; only the tunnel's own token is stored (ADR 0033 §4).
type Client struct {
	// Token is the API token for this apply and the old-Access cleanup that follows it.
	Token string
	// Base is the API root; empty means the real one, which is what a test overrides.
	Base string
	// HTTP is the client; empty means one with a timeout, because an apply that hangs forever on a network
	// call is an install nobody can finish setting up.
	HTTP *http.Client
}

// Zone is one domain in the account.
type Zone struct {
	ID      string
	Name    string
	Account string
}

// response is the envelope every v4 endpoint answers with.
type response struct {
	Success bool `json:"success"`
	Result  json.RawMessage
	Errors  []struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"errors"`
}

// scope words one permission, in the words of the token screen, so a 403 can name it.
type scope string

const (
	scopeTunnel scope = "Account · Cloudflare Tunnel · Edit"
	scopeDNS    scope = "Zone · DNS · Edit"
)

// zonePayload is a zone as the API carries it: its id, its name, and the account it lives in. The account is why
// a zone is enough to place a tunnel, and why the token needs no Account · Read of its own.
type zonePayload struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Account struct {
		ID string `json:"id"`
	} `json:"account"`
}

func (z zonePayload) zone() Zone { return Zone{ID: z.ID, Name: z.Name, Account: z.Account.ID} }

// ZoneByName resolves the zone the hostname belongs to, and the account it lives in. It is how the admin names
// a domain instead of two ids, and it is why the token does not need Account · Read: a zone says which account
// it is in.
func (c *Client) ZoneByName(ctx context.Context, name string) (Zone, error) {
	var found []zonePayload
	query := url.Values{"name": {name}, "per_page": {"1"}}
	if err := c.call(ctx, scopeDNS, http.MethodGet, "/zones?"+query.Encode(), nil, &found); err != nil {
		return Zone{}, err
	}
	for _, zone := range found {
		if zone.Name == name {
			return zone.zone(), nil
		}
	}
	return Zone{}, fmt.Errorf("this token cannot see a zone called %q", name)
}

// Zones is what the setup screen asks first: every domain this token can see, with the account each lives in, so
// the person chooses one instead of typing a domain and two ids (ADR 0036 §6).
//
// It needs the DNS permission the zone lookup needs and nothing more: a token that can create the record can read
// the list it is created in, and the account id rides on the zone rather than on a second call.
func (c *Client) Zones(ctx context.Context) ([]Zone, error) {
	var zones []zonePayload
	// Fifty is the API's largest page: an account with more zones than that scrolls a list the screen draws, and this
	// call does not have to paginate it to be useful.
	if err := c.call(ctx, scopeDNS, http.MethodGet, "/zones?per_page=50", nil, &zones); err != nil {
		return nil, err
	}
	out := make([]Zone, 0, len(zones))
	for _, zone := range zones {
		out = append(out, zone.zone())
	}
	return out, nil
}

func (c *Client) Tunnels(ctx context.Context, account string) ([]Tunnel, error) {
	var tunnels []struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	if err := c.call(ctx, scopeTunnel, http.MethodGet, "/accounts/"+account+"/cfd_tunnel?is_deleted=false", nil, &tunnels); err != nil {
		return nil, err
	}
	out := make([]Tunnel, 0, len(tunnels))
	for _, tunnel := range tunnels {
		out = append(out, Tunnel{ID: tunnel.ID, Name: tunnel.Name})
	}
	return out, nil
}

func (c *Client) CreateTunnel(ctx context.Context, account, name string) (Tunnel, error) {
	var created struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	// A remotely-managed tunnel is one whose configuration lives in Cloudflare rather than in a file beside
	// it, which is what lets the ingress be written by this package.
	body := map[string]any{"name": name, "config_src": "cloudflare"}
	if err := c.call(ctx, scopeTunnel, http.MethodPost, "/accounts/"+account+"/cfd_tunnel", body, &created); err != nil {
		return Tunnel{}, err
	}
	return Tunnel{ID: created.ID, Name: created.Name}, nil
}

func (c *Client) TunnelToken(ctx context.Context, account, tunnel string) (string, error) {
	var token string
	if err := c.call(ctx, scopeTunnel, http.MethodGet, "/accounts/"+account+"/cfd_tunnel/"+tunnel+"/token", nil, &token); err != nil {
		return "", err
	}
	return token, nil
}

// TunnelRoute answers the first rule a remotely-managed tunnel holds, or an empty route when it has none: a
// tunnel that exists and goes nowhere is the state this package exists to find. The hostname is part of the
// answer, not decoration — a tunnel with the right port and the wrong name is a door into a 404.
func (c *Client) TunnelRoute(ctx context.Context, account, tunnel string) (Route, error) {
	var configuration struct {
		Config *struct {
			Ingress []struct {
				Hostname string `json:"hostname"`
				Service  string `json:"service"`
			} `json:"ingress"`
		} `json:"config"`
	}
	if err := c.call(ctx, scopeTunnel, http.MethodGet, "/accounts/"+account+"/cfd_tunnel/"+tunnel+"/configurations", nil, &configuration); err != nil {
		return Route{}, err
	}
	if configuration.Config == nil || len(configuration.Config.Ingress) == 0 {
		return Route{}, nil
	}
	first := configuration.Config.Ingress[0]
	return Route{Hostname: first.Hostname, Service: first.Service}, nil
}

// SetTunnelIngress writes the route: this console, and a 404 for anything else. The catch-all is required — a
// tunnel whose rules do not end in one is refused by Cloudflare — and it is also the honest answer for a path
// this install does not serve.
func (c *Client) SetTunnelIngress(ctx context.Context, account, tunnel, hostname, service string) error {
	body := map[string]any{"config": map[string]any{"ingress": []any{
		map[string]any{"hostname": hostname, "service": service},
		map[string]any{"service": "http_status:404"},
	}}}
	return c.call(ctx, scopeTunnel, http.MethodPut, "/accounts/"+account+"/cfd_tunnel/"+tunnel+"/configurations", body, nil)
}

// UpdateCNAME points a record at a tunnel, keeping its proxied flag: a record that stops being proxied skips
// the proxied edge the tunnel's hostname is served through.
func (c *Client) UpdateCNAME(ctx context.Context, zone string, record DNSRecord, target string) (DNSRecord, error) {
	body := map[string]any{"type": "CNAME", "name": record.Name, "content": target, "proxied": true}
	var out struct {
		ID      string `json:"id"`
		Name    string `json:"name"`
		Type    string `json:"type"`
		Content string `json:"content"`
	}
	if err := c.call(ctx, scopeDNS, http.MethodPut, "/zones/"+zone+"/dns_records/"+record.ID, body, &out); err != nil {
		return DNSRecord{}, err
	}
	return DNSRecord{ID: out.ID, Name: out.Name, Type: out.Type, Content: out.Content}, nil
}

func (c *Client) DNSRecords(ctx context.Context, zone, hostname string) ([]DNSRecord, error) {
	var records []struct {
		ID      string `json:"id"`
		Name    string `json:"name"`
		Type    string `json:"type"`
		Content string `json:"content"`
	}
	query := url.Values{"name": {hostname}}
	if err := c.call(ctx, scopeDNS, http.MethodGet, "/zones/"+zone+"/dns_records?"+query.Encode(), nil, &records); err != nil {
		return nil, err
	}
	out := make([]DNSRecord, 0, len(records))
	for _, record := range records {
		out = append(out, DNSRecord{ID: record.ID, Name: record.Name, Type: record.Type, Content: record.Content})
	}
	return out, nil
}

func (c *Client) CreateCNAME(ctx context.Context, zone, hostname, target string) (DNSRecord, error) {
	var created struct {
		ID      string `json:"id"`
		Name    string `json:"name"`
		Type    string `json:"type"`
		Content string `json:"content"`
	}
	// Proxied, always: a record that is not proxied points at the tunnel's address in public DNS and skips the
	// edge through which the tunnel hostname is served.
	body := map[string]any{"type": "CNAME", "name": hostname, "content": target, "proxied": true, "ttl": 1}
	if err := c.call(ctx, scopeDNS, http.MethodPost, "/zones/"+zone+"/dns_records", body, &created); err != nil {
		return DNSRecord{}, err
	}
	return DNSRecord{ID: created.ID, Name: created.Name, Type: created.Type, Content: created.Content}, nil
}

// DeleteAccessPolicy removes one old Access policy as part of the migration away from Access. It uses no
// provisioning scope: the apply token may lack Access permissions, in which case the apply reports the manual
// dashboard step instead of failing.
func (c *Client) DeleteAccessPolicy(ctx context.Context, account, app, policy string) error {
	return c.delete(ctx, "/accounts/"+account+"/access/apps/"+app+"/policies/"+policy)
}

// DeleteAccessApp removes one old Access application as part of the migration away from Access.
func (c *Client) DeleteAccessApp(ctx context.Context, account, app string) error {
	return c.delete(ctx, "/accounts/"+account+"/access/apps/"+app)
}

// DeleteAccessGroup removes one old Access group as part of the migration away from Access.
func (c *Client) DeleteAccessGroup(ctx context.Context, account, group string) error {
	return c.delete(ctx, "/accounts/"+account+"/access/groups/"+group)
}

// delete treats an already absent resource as removed, so a migration that is partly done can finish.
func (c *Client) delete(ctx context.Context, path string) error {
	raw, status, err := c.send(ctx, http.MethodDelete, path, nil)
	if err != nil {
		return err
	}
	if status == http.StatusNotFound {
		return nil
	}
	if status >= 200 && status < 300 && len(bytes.TrimSpace(raw)) == 0 {
		return nil
	}
	return answer(http.MethodDelete, path, status, "", raw, nil)
}

// call is every request: one envelope, one refusal, and the scope named when the token is what is wrong.
func (c *Client) call(ctx context.Context, needs scope, method, path string, body any, out any) error {
	raw, status, err := c.send(ctx, method, path, body)
	if err != nil {
		return err
	}
	return answer(method, path, status, needs, raw, out)
}

// send is the request and its bytes: anything that can go wrong before the answer is read.
func (c *Client) send(ctx context.Context, method, path string, body any) ([]byte, int, error) {
	base := c.Base
	if base == "" {
		base = "https://api.cloudflare.com/client/v4"
	}
	var payload io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return nil, 0, err
		}
		payload = bytes.NewReader(encoded)
	}
	request, err := http.NewRequestWithContext(ctx, method, base+path, payload)
	if err != nil {
		return nil, 0, err
	}
	request.Header.Set("Authorization", "Bearer "+c.Token)
	request.Header.Set("Content-Type", "application/json")
	client := c.HTTP
	if client == nil {
		client = &http.Client{Timeout: 30 * time.Second}
	}
	httpResponse, err := client.Do(request)
	if err != nil {
		return nil, 0, fmt.Errorf("%s %s: %w", method, path, err)
	}
	defer func() { _ = httpResponse.Body.Close() }()
	raw, err := io.ReadAll(io.LimitReader(httpResponse.Body, 1<<20))
	if err != nil {
		return nil, 0, fmt.Errorf("%s %s: %w", method, path, err)
	}
	return raw, httpResponse.StatusCode, nil
}

// answer is the envelope, the refusal, and the value inside it.
func answer(method, path string, status int, needs scope, raw []byte, out any) error {
	var envelope response
	decodeErr := json.Unmarshal(raw, &envelope)
	if status == http.StatusUnauthorized || status == http.StatusForbidden {
		return refusedCall(method, path, needs, envelope)
	}
	if status >= 300 || (decodeErr == nil && !envelope.Success) {
		return fmt.Errorf("%s %s answered %d%s", method, path, status, reason(envelope))
	}
	if decodeErr != nil {
		return fmt.Errorf("%s %s: %w", method, path, decodeErr)
	}
	if out == nil || len(envelope.Result) == 0 {
		return nil
	}
	if err := json.Unmarshal(envelope.Result, out); err != nil {
		return fmt.Errorf("%s %s: reading the answer: %w", method, path, err)
	}
	return nil
}

// refusedCall is the 401/403 sentence: name the permission the call needed when it has one, because
// "Authentication error" is what Cloudflare says whether a permission is missing or the token is dead.
func refusedCall(method, path string, needs scope, envelope response) error {
	if needs == "" {
		return fmt.Errorf("the call %s %s was refused%s", method, path, reason(envelope))
	}
	return fmt.Errorf("the call %s %s was refused: it needs a token with %q, and this one does not have it%s",
		method, path, needs, reason(envelope))
}

// reason is Cloudflare's own words, when it had any.
func reason(envelope response) string {
	if len(envelope.Errors) == 0 {
		return ""
	}
	parts := make([]string, 0, len(envelope.Errors))
	for _, e := range envelope.Errors {
		parts = append(parts, fmt.Sprintf("%s (%d)", e.Message, e.Code))
	}
	return ": " + join(parts, "; ")
}

func join(parts []string, sep string) string {
	// strings.Join, not a builder of our own: the standard library's version does the same thing with one
	// allocation, and a hand-written one here was only ever a slower spelling of it.
	return strings.Join(parts, sep)
}

// ErrNoToken is a run that has nowhere to get a token from.
var ErrNoToken = errors.New("remote access needs a Cloudflare API token: set ACORND_CLOUDFLARE_TOKEN or paste one in the console")
