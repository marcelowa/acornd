// The remote-access screen's calls: what this install recorded, what a pasted token can see, the apply that makes
// Cloudflare carry traffic to this console, and the one press that restarts it so the tunnel starts and the
// listener follows remote.json.
//
// They exist so the first contact with remote access does not need a terminal: the admin pastes the API token,
// chooses a zone the token can see, types a hostname, and the console does what `acornd remote apply` does.
// The token is used for the call and dropped — it is the most powerful credential in the install and
// ADR 0033 §4 says it is never stored. Cloudflare Access is not part of the install: this applies only the
// tunnel, its ingress and the DNS record.
package httpapi

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/remote"
)

// remoteAPI is how the handler reaches Cloudflare. A variable so a test can answer without an account.
var remoteAPI = func(token string) remote.API { return &remote.Client{Token: token} }

// doorCheck asks the public hostname whether it answers as this acornd. A variable so a test can answer without
// opening a socket, the same way remoteAPI lets one answer an apply.
var doorCheck = remote.CheckDoor

// remoteApplyBudget is how long one press waits on Cloudflare. Longer than a boot's patience, shorter than the
// point where somebody presses the button again.
const remoteApplyBudget = 120 * time.Second

// remotePreviewBudget is how long the screen waits to hear what a token can see: two reads and no create, so a
// token that needs longer than this is one nobody would want to paste.
const remotePreviewBudget = 30 * time.Second

// remoteRestartGrace is how long an enable's answer has to leave before this process becomes itself again. The
// same half second the update screen gives its own answer, for the same reason: a body written after the exec
// never arrives (ADR 0036 §6).
const remoteRestartGrace = 500 * time.Millisecond

type remoteStep struct {
	Name    string `json:"name"`
	Created bool   `json:"created"`
	Moved   bool   `json:"moved,omitempty"`
	Detail  string `json:"detail,omitempty"`
}

type remoteState struct {
	Configured bool   `json:"configured"`
	Hostname   string `json:"hostname,omitempty"`
	ZoneID     string `json:"zoneId,omitempty"`
	AccountID  string `json:"accountId,omitempty"`
	Updated    string `json:"updated,omitempty"`
	TunnelID   string `json:"tunnelId,omitempty"`
	// RestartRequired says remote.json records a tunnel this process did not start: the file was written or
	// changed after boot, so a restart is what starts the connector and (on a fresh install) binds loopback.
	RestartRequired bool `json:"restartRequired"`
	// Tunnel is the connector's own state (starting, connecting, connected, restarting, stopped), and
	// TunnelDetail the reason when it is not running. The public hostname cannot say this: it answers from
	// acornd only when the connector is dialling, so a dead connector looks like an ordinary outage.
	Tunnel       string       `json:"tunnel,omitempty"`
	TunnelDetail string       `json:"tunnelDetail,omitempty"`
	Steps        []remoteStep `json:"steps,omitempty"`
}

// tunnel is the connector's state as this run knows it, or two empty strings when the install has none.
func (s *Server) tunnel() (string, string) {
	if s.gate.Tunnel == nil {
		return "", ""
	}
	return s.gate.Tunnel()
}

// withTunnel adds what only the process holding the connector knows.
func (s *Server) withTunnel(state remoteState) remoteState {
	state.Tunnel, state.TunnelDetail = s.tunnel()
	return state
}

// remoteStatus answers what is recorded. Nothing secret: the tunnel's token never leaves the install folder.
func (s *Server) remoteStatus(w http.ResponseWriter, r *http.Request) {
	setup, err := remote.Load(s.gate.Dir)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, s.withTunnel(s.remoteStateFor(setup)))
}

// remoteStateFor is what the screen reads: ids and whether this boot is already serving the recorded tunnel.
func (s *Server) remoteStateFor(setup remote.Setup) remoteState {
	return remoteState{
		Configured:      setup.Configured(),
		Hostname:        setup.Desired.Hostname,
		ZoneID:          setup.Desired.ZoneID,
		AccountID:       setup.Desired.AccountID,
		Updated:         setup.Updated,
		TunnelID:        setup.State.TunnelID,
		RestartRequired: s.restartRequired(setup),
	}
}

// restartRequired is the fact the screen turns into the Turn on button: this boot did not start the connector
// and loopback listener remote.json names, or the file now records a different tunnel than the one this boot
// started. A restart with no such change would only drop the console for a moment.
func (s *Server) restartRequired(setup remote.Setup) bool {
	if !setup.Configured() {
		return false
	}
	if !s.gate.RemoteActive {
		return true
	}
	return s.gate.RemoteTunnelID != "" && setup.State.TunnelID != "" && setup.State.TunnelID != s.gate.RemoteTunnelID
}

// remoteApply makes Cloudflare match what the admin asks for, and answers the steps it took — the same list the
// command prints, in the same words, because it is the same apply.
func (s *Server) remoteApply(w http.ResponseWriter, r *http.Request) {
	request, ok := s.remoteRequest(w, r)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), remoteApplyBudget)
	defer cancel()
	api := remoteAPI(request.token)
	zone, err := zoneByName(ctx, api, request.zone)
	if err != nil {
		http.Error(w, err.Error(), remoteStatusFor(err))
		return
	}
	desire := remote.Desired{Hostname: request.hostname, ZoneID: zone.ID, AccountID: zone.Account}
	state, steps, applyErr := (&remote.Provisioner{API: api}).Apply(ctx, desire, request.setup.State, request.setup.Legacy)
	// Written whatever happened: what an apply made before it failed is what a resume reads instead of starting
	// over, and losing it is how a second tunnel appears. The API token is used for this call and never written;
	// old Access ids are dropped once this apply has tried to remove them.
	if saveErr := remote.Save(s.gate.Dir, remote.Setup{Desired: desire, State: state}, time.Now()); saveErr != nil {
		http.Error(w, "the apply ran but its ids could not be written: "+saveErr.Error(), http.StatusInternalServerError)
		return
	}
	answer := s.answerFor(desire, state, steps)
	// A new tunnel is a new connector: the running one holds the token of the tunnel it was started with, so the
	// screen has to ask for the restart that picks this one up rather than say the tunnel is ready.
	if request.setup.State.TunnelID != "" &&
		(state.TunnelID != request.setup.State.TunnelID || state.TunnelToken != request.setup.State.TunnelToken) {
		answer.RestartRequired = true
	}
	if applyErr != nil {
		// 502: Cloudflare, or the way to it, is what failed; the steps so far travel with the refusal so the
		// screen can show what did get made.
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": applyErr.Error(), "state": answer})
		return
	}
	writeJSON(w, http.StatusOK, answer)
}

// applyRequest is what the handler needs after the body has been read and checked; carrying it keeps the handler
// about order rather than about parsing.
type applyRequest struct {
	hostname string
	zone     string
	token    string
	setup    remote.Setup
}

// remoteRequest reads the body and the install, and writes the refusal itself when either cannot be used.
func (s *Server) remoteRequest(w http.ResponseWriter, r *http.Request) (applyRequest, bool) {
	var body struct {
		Hostname string `json:"hostname"`
		Zone     string `json:"zone"`
		Token    string `json:"token"`
	}
	if !decode(w, r, &body) {
		return applyRequest{}, false
	}
	request := applyRequest{
		hostname: strings.TrimSpace(body.Hostname),
		zone:     strings.TrimSpace(body.Zone),
		token:    strings.TrimSpace(body.Token),
	}
	if request.hostname == "" || request.zone == "" {
		http.Error(w, "a hostname and the zone it belongs to are both needed", http.StatusBadRequest)
		return applyRequest{}, false
	}
	// A label is completed with the zone before anything is created, and a name in another zone is refused here
	// rather than by the API halfway through an apply (ADR 0036 §6). Desired.Validate is still the last word.
	hostname, err := remote.Hostname(request.hostname, request.zone)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return applyRequest{}, false
	}
	request.hostname = hostname
	setup, err := remote.Load(s.gate.Dir)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return applyRequest{}, false
	}
	request.setup = setup
	request.token = cloudflareToken(request.token)
	if request.token == "" {
		http.Error(w, remote.ErrNoToken.Error(), http.StatusBadRequest)
		return applyRequest{}, false
	}
	return request, true
}

// remotePreview answers the screen's first question before anything is stored: what can this token see? The zones
// are the choice the form offers. The token is used for the call and written nowhere: storing it is not this
// route's job, and no route stores it now — an apply uses the token and drops it.
func (s *Server) remotePreview(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Token string `json:"token"`
	}
	if !decode(w, r, &body) {
		return
	}
	token := cloudflareToken(body.Token)
	if token == "" {
		http.Error(w, remote.ErrNoToken.Error(), http.StatusBadRequest)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), remotePreviewBudget)
	defer cancel()
	answer, err := preview(ctx, remoteAPI(token))
	if err != nil {
		// 400 rather than 502: the one thing this route was given is the token, so what it can fail at is a
		// sentence about that token — the client's own, naming the permission it is missing.
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	writeJSON(w, http.StatusOK, answer)
}

// remoteEnable is the button an apply ends with: the file now records a tunnel this process did not start, and a
// restart is what starts the connector and keeps the listener on loopback. The answer leaves before the exec, so
// the screen can say "restarting" instead of losing the connection mid-sentence (ADR 0036 §6).
func (s *Server) remoteEnable(w http.ResponseWriter, r *http.Request) {
	setup, err := remote.Load(s.gate.Dir)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	if missing := nothingToTurnOn(setup); missing != "" {
		http.Error(w, missing, http.StatusConflict)
		return
	}
	if !s.restartRequired(setup) {
		// Nothing to do, and saying so is the answer: this boot already started the recorded tunnel.
		writeJSON(w, http.StatusOK, map[string]any{"restarting": false})
		return
	}
	if host := strings.TrimSpace(s.gate.RunHost); host != "" && !loopbackHost(host) {
		// An exec keeps the argv the process already has, so a run started on every interface cannot become a
		// loopback tunnel install by restarting: the tunnel forwards to loopback, and the other interfaces would
		// still answer.
		http.Error(w, fmt.Sprintf("this console was started with --host %s, and a restart keeps the arguments it already has: stop it and start it again without --host, so it binds loopback and the tunnel carries the browser", host), http.StatusConflict)
		return
	}
	if s.update == nil || s.restart == nil {
		http.Error(w, "this build has no update tier, so it cannot restart itself: stop the console and start it again", http.StatusServiceUnavailable)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"restarting": true})
	go func() {
		time.Sleep(remoteRestartGrace)
		if err := s.restart(); err != nil {
			log.Printf("remote: restarting for the tunnel failed: %v", err)
		}
	}()
}

// answerFor is what the screen renders: the state it will show next time, and what this press changed.
func (s *Server) answerFor(desire remote.Desired, state remote.State, steps []remote.Step) remoteState {
	answer := s.withTunnel(s.remoteStateFor(remote.Setup{Desired: desire, State: state}))
	answer.Configured = true
	answer.Steps = make([]remoteStep, 0, len(steps))
	for _, step := range steps {
		answer.Steps = append(answer.Steps, remoteStep{Name: step.Name, Created: step.Created, Moved: step.Moved, Detail: step.Detail})
	}
	return answer
}

// remoteCheck answers whether the public hostname reaches this acornd from outside: the same request an
// unauthenticated browser makes. It talks to the hostname, never to the Cloudflare API, so it needs no token.
func (s *Server) remoteCheck(w http.ResponseWriter, r *http.Request) {
	setup, err := remote.Load(s.gate.Dir)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	if !setup.Configured() {
		http.Error(w, "there is no tunnel to check yet: make it first", http.StatusConflict)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
	defer cancel()
	writeJSON(w, http.StatusOK, doorCheck(ctx, nil, setup.Desired.Hostname))
}

// remoteStatusFor maps a Cloudflare refusal onto an HTTP one: a token that cannot do this is the person's to fix
// (400), and anything else is the far side failing (502).
func remoteStatusFor(err error) int {
	if errors.Is(err, remote.ErrNoToken) {
		return http.StatusBadRequest
	}
	return http.StatusBadGateway
}

// cloudflareToken is the token a remote route uses: what the body carried, then the environment's. The body wins
// because a person who just pasted a token means that one; nothing is stored between calls.
func cloudflareToken(fromBody string) string {
	for _, token := range []string{fromBody, os.Getenv("ACORND_CLOUDFLARE_TOKEN")} {
		if trimmed := strings.TrimSpace(token); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

// remoteZone is one zone as the form reads it: the name it shows, the id an apply needs, and the account the tunnel
// will live in.
type remoteZone struct {
	Name      string `json:"name"`
	ID        string `json:"id"`
	AccountID string `json:"accountId"`
}

// previewAnswer is what a token can see, in the shape the screen draws: the zones it may write a record in.
type previewAnswer struct {
	Zones []remoteZone `json:"zones"`
}

// preview is the answer itself: every zone the token can see (ADR 0036 §6).
func preview(ctx context.Context, api remote.API) (previewAnswer, error) {
	zones, err := api.Zones(ctx)
	if err != nil {
		return previewAnswer{}, err
	}
	answer := previewAnswer{Zones: make([]remoteZone, 0, len(zones))}
	for _, zone := range zones {
		answer.Zones = append(answer.Zones, remoteZone{Name: zone.Name, ID: zone.ID, AccountID: zone.Account})
	}
	return answer, nil
}

// nothingToTurnOn is what an enable is still waiting for, or "" when the file records a tunnel to start.
func nothingToTurnOn(setup remote.Setup) string {
	switch {
	case !setup.Configured():
		return "there is nothing to turn on yet: apply a hostname and a zone first, so the install has a tunnel"
	case setup.State.TunnelID == "" || strings.TrimSpace(setup.State.TunnelToken) == "":
		return "this install's tunnel is half-finished (no tunnel token): run the apply again, then turn it on"
	}
	return ""
}

// loopbackHost is whether a listen address is this machine only, in the same terms the run uses: the name, or an
// address the IP parser knows to be loopback. Anything else is somewhere on the network.
func loopbackHost(host string) bool {
	trimmed := strings.TrimSpace(host)
	if strings.EqualFold(trimmed, "localhost") {
		return true
	}
	address := net.ParseIP(trimmed)
	return address != nil && address.IsLoopback()
}

// zoneByName is the one lookup the apply does not do itself: the screen types a domain, Cloudflare wants an id.
func zoneByName(ctx context.Context, api remote.API, name string) (remote.Zone, error) {
	lookup, ok := api.(interface {
		ZoneByName(context.Context, string) (remote.Zone, error)
	})
	if !ok {
		return remote.Zone{}, errors.New("this build cannot look a zone up")
	}
	return lookup.ZoneByName(ctx, name)
}
