package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/control"
	"github.com/marcelowa/acornd/gateway/internal/vault"
)

// secretBody is one create or update. A pointer field means "not mentioned": an update
// keeps what is stored, and a create takes the vault's default. Value empty on an update
// keeps the stored value; rotate is the endpoint that changes only the value.
type secretBody struct {
	Name         string              `json:"name"`
	Description  string              `json:"description"`
	Value        string              `json:"value"`
	Hosts        *[]string           `json:"hosts"`
	Substitution *vault.Substitution `json:"substitution"`
	Placeholder  *string             `json:"placeholder"`
	Format       *string             `json:"format"`
}

func (s *Server) secretStore(w http.ResponseWriter) (*vault.Store, bool) {
	store := s.workspaces.Vault()
	if store == nil {
		http.Error(w, "secrets are not configured on this install", http.StatusServiceUnavailable)
		return nil, false
	}
	return store, true
}

// workspaceAt resolves the workspace a secret request names, without starting it: a caller who is
// not a member gets the same not-found as one that does not exist, so a status cannot enumerate
// rooms they cannot see (ADR 0032 §4).
func (s *Server) workspaceAt(r *http.Request) (control.Workspace, bool) {
	name := r.PathValue("ws")
	if name == "" {
		name = control.PersonalWorkspaceName
	}
	workspace, ok := s.workspaces.Get(name)
	if !ok || !workspace.Allows(callerOf(r)) {
		return control.Workspace{}, false
	}
	return workspace, true
}

func (s *Server) secretListGlobal(w http.ResponseWriter, r *http.Request) {
	store, ok := s.secretStore(w)
	if !ok {
		return
	}
	metas, err := store.Global()
	if err != nil {
		secretFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"secrets": metas})
}

func (s *Server) secretPutGlobal(w http.ResponseWriter, r *http.Request) {
	store, ok := s.secretStore(w)
	if !ok {
		return
	}
	s.secretPut(w, r, store, vault.Global, "")
}

func (s *Server) secretRotateGlobal(w http.ResponseWriter, r *http.Request) {
	store, ok := s.secretStore(w)
	if !ok {
		return
	}
	s.secretRotate(w, r, store, vault.Global, "")
}

func (s *Server) secretDeleteGlobal(w http.ResponseWriter, r *http.Request) {
	store, ok := s.secretStore(w)
	if !ok {
		return
	}
	s.secretDelete(w, r, store, vault.Global, "")
}

func (s *Server) secretListWorkspace(w http.ResponseWriter, r *http.Request) {
	workspace, ok := s.workspaceAt(r)
	if !ok {
		http.Error(w, "no such workspace", http.StatusNotFound)
		return
	}
	store, ok := s.secretStore(w)
	if !ok {
		return
	}
	view, err := store.ForWorkspace(workspace.Path)
	if err != nil {
		secretFailure(w, err)
		return
	}
	answer := map[string]any{
		"workspace": map[string]string{"name": workspace.Name, "path": workspace.Path},
		"global":    s.listed(workspace.Path, view.Global),
		"own":       s.listed(workspace.Path, view.Workspace),
		"effective": s.listed(workspace.Path, view.Effective),
	}
	// Present only when the gateway knows the engine has none, so a client cannot mistake a
	// missing engine list for it.
	if s.workspaces.NoSecrets(workspace) {
		answer["noSecrets"] = true
	}
	writeJSON(w, http.StatusOK, answer)
}

// listedSecret is one entry with what forgetting it would restart, so the confirmation can say
// so before it is pressed.
type listedSecret struct {
	vault.Meta
	control.SecretEffect
}

func (s *Server) listed(workspace string, metas []vault.Meta) []listedSecret {
	out := make([]listedSecret, 0, len(metas))
	for _, meta := range metas {
		out = append(out, listedSecret{Meta: meta, SecretEffect: s.workspaces.RemovalEffect(meta.Scope, workspace, meta.Name)})
	}
	return out
}

func (s *Server) secretPutWorkspace(w http.ResponseWriter, r *http.Request) {
	workspace, ok := s.workspaceAt(r)
	if !ok {
		http.Error(w, "no such workspace", http.StatusNotFound)
		return
	}
	if s.workspaces.NoSecrets(workspace) {
		http.Error(w, control.SecretsNeedSandbox, http.StatusBadRequest)
		return
	}
	store, ok := s.secretStore(w)
	if !ok {
		return
	}
	s.secretPut(w, r, store, vault.Workspace, workspace.Path)
}

func (s *Server) secretRotateWorkspace(w http.ResponseWriter, r *http.Request) {
	workspace, ok := s.workspaceAt(r)
	if !ok {
		http.Error(w, "no such workspace", http.StatusNotFound)
		return
	}
	if s.workspaces.NoSecrets(workspace) {
		http.Error(w, control.SecretsNeedSandbox, http.StatusBadRequest)
		return
	}
	store, ok := s.secretStore(w)
	if !ok {
		return
	}
	s.secretRotate(w, r, store, vault.Workspace, workspace.Path)
}

func (s *Server) secretDeleteWorkspace(w http.ResponseWriter, r *http.Request) {
	workspace, ok := s.workspaceAt(r)
	if !ok {
		http.Error(w, "no such workspace", http.StatusNotFound)
		return
	}
	store, ok := s.secretStore(w)
	if !ok {
		return
	}
	s.secretDelete(w, r, store, vault.Workspace, workspace.Path)
}

func (s *Server) secretPut(w http.ResponseWriter, r *http.Request, store *vault.Store, scope vault.Scope, workspace string) {
	var body secretBody
	if !decode(w, r, &body) {
		return
	}
	in := vault.Upsert{
		Name:         body.Name,
		Description:  body.Description,
		Scope:        scope,
		Workspace:    workspace,
		Value:        body.Value,
		Hosts:        body.Hosts,
		Substitution: body.Substitution,
		Placeholder:  body.Placeholder,
		Format:       body.Format,
	}
	entries, err := store.PreviewEntries(in)
	if err != nil {
		secretFailure(w, err)
		return
	}
	if err := s.preflightSecrets(r, scope, workspace, entries); err != nil {
		secretFailure(w, err)
		return
	}
	meta, err := store.Upsert(in)
	if err != nil {
		secretFailure(w, err)
		return
	}
	s.applySecrets(r, scope, workspace)
	writeJSON(w, http.StatusOK, map[string]any{"secret": meta})
}

func (s *Server) secretRotate(w http.ResponseWriter, r *http.Request, store *vault.Store, scope vault.Scope, workspace string) {
	var body struct {
		Value string `json:"value"`
	}
	if !decode(w, r, &body) {
		return
	}
	meta, err := store.Rotate(scope, workspace, r.PathValue("name"), body.Value)
	if err != nil {
		secretFailure(w, err)
		return
	}
	s.applySecrets(r, scope, workspace)
	writeJSON(w, http.StatusOK, map[string]any{"secret": meta})
}

func (s *Server) secretDelete(w http.ResponseWriter, r *http.Request, store *vault.Store, scope vault.Scope, workspace string) {
	name := r.PathValue("name")
	effect := s.workspaces.RemovalEffect(scope, workspace, name)
	if err := store.Delete(scope, workspace, name); err != nil {
		secretFailure(w, err)
		return
	}
	s.applySecrets(r, scope, workspace)
	writeJSON(w, http.StatusOK, struct {
		Deleted string      `json:"deleted"`
		Scope   vault.Scope `json:"scope"`
		control.SecretEffect
	}{name, scope, effect})
}

// secretAnswerBody is the card's answer. A pointer is "not mentioned": an answer that names no
// description keeps the one the tool asked with.
type secretAnswerBody struct {
	Action       string              `json:"action"`
	Value        string              `json:"value"`
	Description  *string             `json:"description"`
	Hosts        *[]string           `json:"hosts"`
	Substitution *vault.Substitution `json:"substitution"`
	Placeholder  *string             `json:"placeholder"`
	Format       *string             `json:"format"`
	Scope        string              `json:"scope"`
	Cancelled    bool                `json:"cancelled"`
}

// secretRequestAnswer is the card's endpoint: the value comes from the interface, goes
// straight into the vault, and never through the worker. The request is queued and the run that
// asked has ended, so the control starts a new turn once the answer is recorded.
//
// The request is claimed before anything is written, so two answers cannot both store a value;
// every refusal gives the claim back and leaves the request pending.
func (s *Server) secretRequestAnswer(w http.ResponseWriter, r *http.Request) {
	store, ok := s.secretStore(w)
	if !ok {
		return
	}
	ctl, waiting, ok := s.waitingSecret(w, r)
	if !ok {
		return
	}
	var body secretAnswerBody
	if !decode(w, r, &body) {
		return
	}
	prompt, claimed := ctl.ClaimSecretRequest(waiting.RequestID)
	if !claimed {
		http.Error(w, "no secret request is waiting", http.StatusNotFound)
		return
	}
	if body.Cancelled {
		s.cancelSecret(w, ctl, prompt)
		return
	}
	// A card left over from before the engine lost secrets can only be cancelled.
	if ctl.NoSecrets() {
		ctl.ReleaseSecretRequest(prompt.RequestID)
		http.Error(w, control.SecretsNeedSandbox, http.StatusBadRequest)
		return
	}
	if status, refusal := answerRefusal(callerOf(r), prompt, body); refusal != "" {
		ctl.ReleaseSecretRequest(prompt.RequestID)
		http.Error(w, refusal, status)
		return
	}
	if prompt.Action == "remove" {
		s.answerRemoval(w, r, store, ctl, prompt)
		return
	}
	if prompt.OneTime {
		s.answerOneTime(w, ctl, prompt, body)
		return
	}
	s.answerStored(w, r, store, ctl, prompt, body)
}

// answerStored writes the value to the vault and records the answer.
func (s *Server) answerStored(w http.ResponseWriter, r *http.Request, store *vault.Store, ctl *control.Control, prompt control.SecretPrompt, body secretAnswerBody) {
	scope, meta, ok := s.acceptSecretAnswer(w, r, store, ctl, prompt, body)
	if !ok {
		ctl.ReleaseSecretRequest(prompt.RequestID)
		return
	}
	restart := ctl.SecretsRestart()
	kind := ctl.SecretsRestartKind()
	if !ctl.ResolveSecretClaim(prompt, control.SecretResolution{
		Scope:           string(scope),
		RestartRequired: restart,
		RestartKind:     kind,
		Meta:            &meta,
	}) {
		unrecorded(w, ctl, prompt, "the secret was saved, but the request is still waiting: answer it again",
			"the secret was saved, but the request was already stopped")
		return
	}
	response := map[string]any{
		"action":          "request",
		"secret":          meta,
		"restartRequired": restart,
	}
	if restart {
		response["restartKind"] = kind
	}
	writeJSON(w, http.StatusOK, response)
}

// answerRefusal is why this caller may not give this answer to this request, with the status
// that says so. Cancelling is never refused: any member may drop a request.
func answerRefusal(caller control.Caller, prompt control.SecretPrompt, body secretAnswerBody) (int, string) {
	if refusal := actionRefusal(prompt, body.Action); refusal != "" {
		return http.StatusBadRequest, refusal
	}
	if prompt.Action == "remove" {
		return removalRefusal(caller, prompt, body.Scope)
	}
	// A one-time value has no scope: it is never stored.
	if !prompt.OneTime && body.Scope == string(vault.Global) && !caller.Admin {
		return http.StatusForbidden, "only the admin can add or change global secrets"
	}
	return 0, ""
}

// actionRefusal is why this answer does not fit the request. A removal may not fall through to
// the vault: it carries no value to store.
func actionRefusal(prompt control.SecretPrompt, action string) string {
	switch {
	case action != "" && action != "request" && action != "remove":
		return `action is "request" or "remove"`
	case prompt.Action == "remove" && action != "remove":
		return "this request is a removal"
	case prompt.Action != "remove" && action == "remove":
		return "this request is not a removal"
	}
	return ""
}

// removalRefusal guards the entry the card showed: its scope is not the answer's to change.
func removalRefusal(caller control.Caller, prompt control.SecretPrompt, scope string) (int, string) {
	if scope != "" && scope != prompt.Scope {
		return http.StatusBadRequest, "this request removes the " + prompt.Scope + " value"
	}
	if prompt.Scope == string(vault.Global) && !caller.Admin {
		return http.StatusForbidden, "only the admin can remove a global secret"
	}
	return 0, ""
}

// answerRemoval deletes exactly the entry the card showed, after a person confirmed it. An
// entry that is already gone deletes nothing else, and the request is closed as removed.
func (s *Server) answerRemoval(w http.ResponseWriter, r *http.Request, store *vault.Store, ctl *control.Control, prompt control.SecretPrompt) {
	scope := vault.Scope(prompt.Scope)
	workspace := ""
	if scope == vault.Workspace {
		workspace = ctl.WorkspacePath()
	}
	effect := s.workspaces.RemovalEffect(scope, workspace, prompt.Name)
	// Gone already means another card or a save that failed half way removed it. What was
	// confirmed is true, and refusing would leave a card that can only say Kept.
	err := store.Delete(scope, workspace, prompt.Name)
	if err != nil && !errors.Is(err, vault.ErrNotFound) {
		ctl.ReleaseSecretRequest(prompt.RequestID)
		secretFailure(w, err)
		return
	}
	// Asked after the delete: what is left under the name is what shows through now.
	reveals := scope == vault.Workspace && ctl.GlobalSecretExists(prompt.Name)
	s.applySecrets(r, scope, workspace)
	if err != nil {
		// Whatever restart the earlier delete still owes.
		effect = control.SecretEffect{RestartRequired: ctl.SecretsRestart(), RestartKind: ctl.SecretsRestartKind()}
	}
	if !ctl.ResolveSecretClaim(prompt, control.SecretResolution{
		Action:          "remove",
		Removed:         true,
		Scope:           prompt.Scope,
		RevealsGlobal:   reveals,
		RestartRequired: effect.RestartRequired,
		RestartKind:     effect.RestartKind,
	}) {
		unrecorded(w, ctl, prompt, "the secret was removed, but the request is still waiting: answer it again",
			"the secret was removed, but the request was already stopped")
		return
	}
	writeJSON(w, http.StatusOK, struct {
		Action        string `json:"action"`
		Name          string `json:"name"`
		Removed       bool   `json:"removed"`
		Scope         string `json:"scope"`
		RevealsGlobal bool   `json:"revealsGlobal,omitempty"`
		control.SecretEffect
	}{"remove", prompt.Name, true, prompt.Scope, reveals, effect})
}

// answerOneTime gives a one-time value to the proxy. The vault is never written and nothing
// restarts.
func (s *Server) answerOneTime(w http.ResponseWriter, ctl *control.Control, prompt control.SecretPrompt, body secretAnswerBody) {
	body.Scope = ""
	_, hosts, refusal := answerTarget(ctl, prompt, body)
	if refusal != "" {
		ctl.ReleaseSecretRequest(prompt.RequestID)
		http.Error(w, refusal, http.StatusBadRequest)
		return
	}
	result, recorded, err := ctl.AnswerOneTime(prompt, control.OneTimeAnswer{
		Value:        body.Value,
		Description:  answerDescription(prompt, body),
		Hosts:        hosts,
		Substitution: answerSubstitution(prompt, body),
		Placeholder:  answerPlaceholder(prompt, body),
		Format:       answerFormat(prompt, body),
	})
	if err != nil {
		ctl.ReleaseSecretRequest(prompt.RequestID)
		secretFailure(w, err)
		return
	}
	if !recorded {
		unrecorded(w, ctl, prompt, "the request could not be answered: try again", "the request was already stopped")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"action":       "request",
		"oneTime":      true,
		"active":       true,
		"placeholder":  result.Placeholder,
		"hosts":        result.Hosts,
		"substitution": result.Substitution,
	})
}

// acceptSecretAnswer validates, preflights, stores and applies one card answer, writing any
// refusal itself. It returns the stored scope and metadata; the caller reports the outcome.
func (s *Server) acceptSecretAnswer(w http.ResponseWriter, r *http.Request, store *vault.Store, ctl *control.Control, prompt control.SecretPrompt, body secretAnswerBody) (vault.Scope, vault.Meta, bool) {
	scope, hosts, refusal := answerTarget(ctl, prompt, body)
	if refusal != "" {
		http.Error(w, refusal, http.StatusBadRequest)
		return "", vault.Meta{}, false
	}
	workspace := ""
	if scope == vault.Workspace {
		workspace = ctl.WorkspacePath()
	}
	in := vault.Upsert{
		Name:         prompt.Name,
		Description:  answerDescription(prompt, body),
		Scope:        scope,
		Workspace:    workspace,
		Value:        body.Value,
		Hosts:        &hosts,
		Substitution: answerSubstitution(prompt, body),
		Placeholder:  answerPlaceholder(prompt, body),
		Format:       answerFormat(prompt, body),
	}
	entries, err := store.PreviewEntries(in)
	if err != nil {
		secretFailure(w, err)
		return "", vault.Meta{}, false
	}
	if err := s.preflightSecrets(r, scope, workspace, entries); err != nil {
		secretFailure(w, err)
		return "", vault.Meta{}, false
	}
	meta, err := store.Upsert(in)
	if err != nil {
		secretFailure(w, err)
		return "", vault.Meta{}, false
	}
	s.applySecrets(r, scope, workspace)
	return scope, meta, true
}

// waitingSecret is the request the path names, refused when it is not waiting or not this
// conversation's. Only the control's own id names a request: the worker's ids repeat from one
// process to the next.
func (s *Server) waitingSecret(w http.ResponseWriter, r *http.Request) (*control.Control, control.SecretPrompt, bool) {
	ctl, ok := s.withControl(w, r)
	if !ok {
		return nil, control.SecretPrompt{}, false
	}
	prompt, waiting := ctl.SecretPrompt(r.PathValue("request"))
	if !waiting || prompt.RequestID != r.PathValue("request") {
		http.Error(w, "no secret request is waiting", http.StatusNotFound)
		return nil, control.SecretPrompt{}, false
	}
	if prompt.ConversationID != r.PathValue("id") {
		http.Error(w, "no secret request is waiting for this conversation", http.StatusNotFound)
		return nil, control.SecretPrompt{}, false
	}
	return ctl, prompt, true
}

func (s *Server) cancelSecret(w http.ResponseWriter, ctl *control.Control, prompt control.SecretPrompt) {
	if !ctl.ResolveSecretClaim(prompt, control.SecretResolution{Cancelled: true, Reason: "the user cancelled"}) {
		unrecorded(w, ctl, prompt, "the request could not be cancelled: try again", "no secret request is waiting")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"cancelled": true})
}

// unrecorded reports an outcome the control did not record: a request still on file can be
// answered again, and one a Stop or hide removed meanwhile cannot.
func unrecorded(w http.ResponseWriter, ctl *control.Control, prompt control.SecretPrompt, waiting, gone string) {
	if _, ok := ctl.SecretPrompt(prompt.RequestID); !ok {
		http.Error(w, gone, http.StatusNotFound)
		return
	}
	http.Error(w, waiting, http.StatusInternalServerError)
}

// answerTarget is where the value goes and what it may reach, or the sentence saying why the
// card cannot be answered as written.
func answerTarget(ctl *control.Control, prompt control.SecretPrompt, body secretAnswerBody) (vault.Scope, []string, string) {
	scope, err := answerScope(body.Scope)
	if err != nil {
		return "", nil, err.Error()
	}
	if body.Substitution != nil && !body.Substitution.Headers && !body.Substitution.Query && !body.Substitution.Body {
		return "", nil, "a secret needs at least one substitution location"
	}
	hosts, refusal := answerHosts(ctl, prompt, body)
	return scope, hosts, refusal
}

// answerScope is the one word on the wire that says where the value belongs.
func answerScope(value string) (vault.Scope, error) {
	switch value {
	case "", "workspace":
		return vault.Workspace, nil
	case "global":
		return vault.Global, nil
	}
	return "", errors.New(`scope is "workspace" or "global"`)
}

// answerDescription is what the card said, or what the tool asked with.
func answerDescription(prompt control.SecretPrompt, body secretAnswerBody) string {
	if body.Description == nil {
		return prompt.Description
	}
	return strings.TrimSpace(*body.Description)
}

func answerSubstitution(prompt control.SecretPrompt, body secretAnswerBody) *vault.Substitution {
	if body.Substitution != nil {
		value := *body.Substitution
		return &value
	}
	if prompt.Substitution != nil {
		return &vault.Substitution{
			Headers: prompt.Substitution.Headers,
			Query:   prompt.Substitution.Query,
			Body:    prompt.Substitution.Body,
		}
	}
	return nil
}

func answerPlaceholder(prompt control.SecretPrompt, body secretAnswerBody) *string {
	if body.Placeholder != nil {
		value := *body.Placeholder
		return &value
	}
	if prompt.Placeholder != "" {
		value := prompt.Placeholder
		return &value
	}
	return nil
}

func answerFormat(prompt control.SecretPrompt, body secretAnswerBody) *string {
	if body.Format != nil {
		value := *body.Format
		return &value
	}
	if prompt.Format != "" {
		value := prompt.Format
		return &value
	}
	return nil
}

// answerHosts is the set the value may reach: what the card names, or what the tool asked with.
// An engine that substitutes the value needs one, because it has nowhere else to send it.
func answerHosts(ctl *control.Control, prompt control.SecretPrompt, body secretAnswerBody) ([]string, string) {
	hosts := prompt.Hosts
	if body.Hosts != nil {
		hosts = *body.Hosts
	}
	if ctl.SecretNeedsHost() && len(hosts) == 0 {
		return hosts, "this engine needs at least one allowed host for a secret: name the host the value may reach"
	}
	return hosts, ""
}

// preflightSecrets refuses a change an existing sandbox cannot apply before the vault is
// written. The work is bounded like applySecrets.
func (s *Server) preflightSecrets(r *http.Request, scope vault.Scope, workspace string, entries []vault.Entry) error {
	if s.workspaces == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 30*time.Second)
	defer cancel()
	return s.workspaces.PreflightSecrets(ctx, scope, workspace, entries)
}

// applySecrets asks the running workspaces a change affects to pick it up: now when nothing is
// running there, after the runs settle otherwise. The store already holds the value, so a sandbox
// that cannot take it now reports that in its state rather than making the save look failed. The
// work is bounded: an engine call per affected workspace.
func (s *Server) applySecrets(r *http.Request, scope vault.Scope, workspace string) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 30*time.Second)
	defer cancel()
	s.workspaces.ApplySecrets(ctx, scope, workspace, false)
}

// secretFailure maps the vault's two caller mistakes to their status. Anything else is the
// install's own file or lock, which is a server problem, not the caller's. No error path
// ever carries a value.
func secretFailure(w http.ResponseWriter, err error) {
	var invalid vault.InvalidError
	var refused control.SecretRefusedError
	switch {
	case errors.As(err, &invalid):
		http.Error(w, err.Error(), http.StatusBadRequest)
	case errors.As(err, &refused):
		http.Error(w, err.Error(), http.StatusBadRequest)
	case errors.Is(err, vault.ErrNotFound):
		http.Error(w, err.Error(), http.StatusNotFound)
	default:
		http.Error(w, err.Error(), http.StatusInternalServerError)
	}
}
