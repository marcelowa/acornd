// one-time secrets: values that are never stored, held in memory for one use
//
// Part of the control package. A grant is created by the answer to a queued one-time request
// and handed to the workspace's proxy. It ends at its first substitution, or unused when the
// run that was given its placeholder ends, is stopped, or the workspace closes.
package control

import (
	"slices"
	"sync"

	"github.com/marcelowa/acornd/gateway/internal/protocol"
	"github.com/marcelowa/acornd/gateway/internal/sandbox"
	"github.com/marcelowa/acornd/gateway/internal/secretsproxy"
	"github.com/marcelowa/acornd/gateway/internal/vault"
	"github.com/marcelowa/acornd/gateway/internal/workerpool"
)

const noProxyForOneTime = "One-time values need a workspace that already has a running secrets proxy. " +
	"Add a stored secret first, or ask for a stored secret."

const proxyGoneForOneTime = "The workspace no longer has a running secrets proxy, so the one-time value " +
	"was not applied. The request is still waiting; cancel it or try again."

const sandboxNotReadyForOneTime = "The sandbox has to restart before it can use the secrets proxy. " +
	"Try again after the running work ends, or ask for a stored secret."

// oneTimeGrant is one live value. It is never serialized.
type oneTimeGrant struct {
	id             string
	conversationID string
	grant          secretsproxy.Grant
	// sending is set while the continuation that names the placeholder is on its way, and
	// submission is the run that took it. settled holds runs that ended in between.
	sending    bool
	submission string
	settled    []string
}

// delivered reports whether a run has been given the placeholder.
func (g oneTimeGrant) delivered() bool { return g.sending || g.submission != "" }

// oneTimeStore holds the live grants. mu also orders every grant change on the proxy, so an
// older set cannot replace a newer one.
type oneTimeStore struct {
	mu     sync.Mutex
	grants map[string]*oneTimeGrant
	// ended is the grants that are over, for a continuation that has not been sent yet.
	ended map[string]bool
	// spent is the values of ended grants. A server may have echoed one into a log, so a support
	// bundle still redacts it.
	spent []string
}

// OneTimeAnswer is what the card sent for a one-time request.
type OneTimeAnswer struct {
	Value        string
	Description  string
	Hosts        []string
	Substitution *vault.Substitution
	Placeholder  *string
	Format       *string
}

// OneTimeResult is what the card is told about the grant. It has no value.
type OneTimeResult struct {
	Placeholder  string
	Hosts        []string
	Substitution protocol.Substitution
}

// AnswerOneTime turns a claimed one-time request into a single-use grant and its continuation.
// An error means nothing was applied and the request is still waiting; false without one means
// the request was not recorded.
func (c *Control) AnswerOneTime(prompt SecretPrompt, answer OneTimeAnswer) (OneTimeResult, bool, error) {
	if refusal := c.oneTimeRefusal(proxyGoneForOneTime); refusal != "" {
		return OneTimeResult{}, false, SecretRefusedError{Message: refusal}
	}
	hosts := answer.Hosts
	entry, err := c.oneTimeEntry(vault.Upsert{
		Name:         prompt.Name,
		Description:  answer.Description,
		Value:        answer.Value,
		Hosts:        &hosts,
		Substitution: answer.Substitution,
		Placeholder:  answer.Placeholder,
		Format:       answer.Format,
	})
	if err != nil {
		return OneTimeResult{}, false, err
	}
	substitution := protocol.Substitution{
		Headers: entry.Substitution.Headers,
		Query:   entry.Substitution.Query,
		Body:    entry.Substitution.Body,
	}
	grant := oneTimeGrant{
		id:             prompt.RequestID,
		conversationID: prompt.ConversationID,
		grant: secretsproxy.Grant{
			ID: prompt.RequestID, SingleUse: true,
			Name: entry.Name, Value: entry.Value, Placeholder: entry.Placeholder, Hosts: entry.Hosts,
			Headers: substitution.Headers, Query: substitution.Query, Body: substitution.Body,
		},
	}
	result := OneTimeResult{Placeholder: entry.Placeholder, Hosts: entry.Hosts, Substitution: substitution}
	outcome := SecretResolution{
		OneTime:      true,
		Active:       true,
		Placeholder:  result.Placeholder,
		Hosts:        result.Hosts,
		Substitution: &substitution,
		Format:       entry.Format,
		admit:        func() (func(), error) { return c.admitOneTime(entry, grant) },
	}
	recorded, err := c.resolveClaim(prompt, outcome)
	if err != nil {
		return OneTimeResult{}, false, err
	}
	return result, recorded, nil
}

// oneTimeRefusal is why this workspace cannot deliver a one-time value right now, or "". Only a
// proxy this process runs can spend a value once, and it must already be there: a new one would
// need a new sandbox.
func (c *Control) oneTimeRefusal(noProxy string) string {
	manager := c.sandboxManager()
	if manager == nil || manager.SecretDelivery() != sandbox.DeliverySubstitute {
		return "One-time values are not supported on the environment engine. Ask for a stored secret."
	}
	if !manager.SecretProxyInControl() {
		return "One-time values are not supported on microsandbox. Ask for a stored secret, " +
			"or use a bwrap or youki workspace with a running secrets proxy."
	}
	c.mu.RLock()
	running := c.proxy != nil
	c.mu.RUnlock()
	if !running || !c.opts.Workspace.SandboxPolicy(c.opts.DataDir, c.opts.UserHome).Egress {
		return noProxy
	}
	// A proxy that started after the sandbox did is not one its commands can reach yet.
	if kind := c.SecretsRestartKind(); kind == restartSandboxKind || kind == restartWorkerSandboxKind {
		return sandboxNotReadyForOneTime
	}
	return ""
}

// refuseOneTimeRequest checks a one-time ask before it becomes a card.
func (c *Control) refuseOneTimeRequest(frame protocol.Frame) string {
	if refusal := c.oneTimeRefusal(noProxyForOneTime); refusal != "" {
		return refusal
	}
	request, refusal := c.resolveSecretRequest(frame)
	if refusal != "" {
		return refusal
	}
	// There is no value yet: a stand-in that no placeholder can be found in checks the rest.
	description := request.description
	if description == "" {
		description = "one-time"
	}
	var substitution *vault.Substitution
	if sub := request.substitution; sub != nil {
		substitution = &vault.Substitution{Headers: sub.Headers, Query: sub.Query, Body: sub.Body}
	}
	_, err := c.oneTimeEntry(vault.Upsert{
		Name: request.name, Description: description, Value: "\x00", Hosts: &request.hosts,
		Substitution: substitution, Placeholder: &request.placeholder, Format: &request.format,
	})
	if err != nil {
		return err.Error()
	}
	return ""
}

// oneTimeEntry validates a one-time value against everything the proxy would hold beside it.
// The vault is read, never written.
func (c *Control) oneTimeEntry(in vault.Upsert) (vault.Entry, error) {
	in.Scope, in.Workspace = vault.Workspace, c.opts.Workspace.Path
	entry, err := vault.TransientEntry(in)
	if err != nil {
		return vault.Entry{}, err
	}
	stored, err := c.storedEntries()
	if err != nil {
		return vault.Entry{}, err
	}
	c.oneTime.mu.Lock()
	defer c.oneTime.mu.Unlock()
	if err := c.fitsOneTimeLocked(stored, entry); err != nil {
		return vault.Entry{}, err
	}
	return entry, nil
}

func (c *Control) storedEntries() ([]vault.Entry, error) {
	if c.opts.Vault == nil {
		return nil, nil
	}
	return c.opts.Vault.Resolve(c.opts.Workspace.Path)
}

// fitsOneTimeLocked is whether a one-time entry can sit beside the stored and the live ones.
func (c *Control) fitsOneTimeLocked(stored []vault.Entry, entry vault.Entry) error {
	sameName := func(other vault.Entry) bool { return other.Name == entry.Name }
	if slices.ContainsFunc(stored, sameName) {
		return SecretRefusedError{
			Message: entry.Name + " is already stored. Choose a different name for a one-time value.",
		}
	}
	effective := slices.Clone(stored)
	for _, live := range c.oneTime.grants {
		if live.grant.Name == entry.Name {
			return SecretRefusedError{
				Message: entry.Name + " already has a live one-time value. Wait until it is used, or choose a different name.",
			}
		}
		effective = append(effective, vault.Entry{
			Name: live.grant.Name, Value: live.grant.Value, Placeholder: live.grant.Placeholder,
		})
	}
	return vault.ValidateEffectiveSet(append(effective, entry))
}

// admitOneTime checks and installs a grant in one step, so two answers cannot take one
// placeholder and the proxy cannot stop in between. The returned function takes it back.
func (c *Control) admitOneTime(entry vault.Entry, grant oneTimeGrant) (func(), error) {
	c.proxyMu.Lock()
	defer c.proxyMu.Unlock()
	if refusal := c.oneTimeRefusal(proxyGoneForOneTime); refusal != "" {
		return nil, SecretRefusedError{Message: refusal}
	}
	stored, err := c.storedEntries()
	if err != nil {
		return nil, err
	}
	c.mu.RLock()
	proxy := c.proxy
	c.mu.RUnlock()
	c.oneTime.mu.Lock()
	defer c.oneTime.mu.Unlock()
	if err := c.fitsOneTimeLocked(stored, entry); err != nil {
		return nil, err
	}
	if c.oneTime.grants == nil {
		c.oneTime.grants = map[string]*oneTimeGrant{}
		c.oneTime.ended = map[string]bool{}
	}
	c.oneTime.grants[grant.id] = &grant
	proxy.Add(grant.grant)
	workerpool.Log("secrets %s: one-time %s created", c.opts.Workspace.Name, grant.grant.Name)
	return func() {
		c.oneTime.mu.Lock()
		defer c.oneTime.mu.Unlock()
		delete(c.oneTime.grants, grant.id)
		proxy.Remove(grant.id)
	}, nil
}

// setProxyGrants gives the proxy the stored secrets and the live one-time values together.
func (c *Control) setProxyGrants(proxy *secretsproxy.Proxy, delivered []sandbox.Secret) {
	grants := grantsForActive(delivered, c.activeSubstitutes())
	names, placeholders := map[string]bool{}, map[string]bool{}
	for _, grant := range grants {
		names[grant.Name], placeholders[grant.Placeholder] = true, true
	}
	// A stored secret that takes a live one-time value's name or placeholder ends it, so its
	// card does not go on saying it is active.
	c.dropOneTime(func(live oneTimeGrant) bool {
		return names[live.grant.Name] || placeholders[live.grant.Placeholder]
	})
	c.oneTime.mu.Lock()
	defer c.oneTime.mu.Unlock()
	for _, live := range c.oneTime.grants {
		grants = append(grants, live.grant)
	}
	proxy.SetGrants(grants)
}

func (c *Control) hasOneTimeGrants() bool {
	c.oneTime.mu.Lock()
	defer c.oneTime.mu.Unlock()
	return len(c.oneTime.grants) > 0
}

// oneTimeValues is the live and ended values, for redaction only.
func (c *Control) oneTimeValues() []string {
	c.oneTime.mu.Lock()
	defer c.oneTime.mu.Unlock()
	values := slices.Clone(c.oneTime.spent)
	for _, live := range c.oneTime.grants {
		values = append(values, live.grant.Value)
	}
	return values
}

func (c *Control) oneTimeEnded(id string) bool {
	c.oneTime.mu.Lock()
	defer c.oneTime.mu.Unlock()
	return c.oneTime.ended[id]
}

func (c *Control) oneTimeSending(ids []string) {
	c.oneTime.mu.Lock()
	defer c.oneTime.mu.Unlock()
	for _, id := range ids {
		if live := c.oneTime.grants[id]; live != nil {
			live.sending, live.settled = true, nil
		}
	}
}

// oneTimeSent ties the grants to the run that took their continuation. An empty submission
// means it was not sent.
func (c *Control) oneTimeSent(ids []string, submission string) {
	c.oneTime.mu.Lock()
	over := map[string]bool{}
	for _, id := range ids {
		if live := c.oneTime.grants[id]; live != nil {
			live.sending, live.submission = false, submission
			over[id] = slices.Contains(live.settled, submission)
		}
	}
	c.oneTime.mu.Unlock()
	c.dropOneTime(func(grant oneTimeGrant) bool { return over[grant.id] })
}

// oneTimeSettled drops what was not used by the run that was given it.
func (c *Control) oneTimeSettled(conversationID, submission string) {
	if submission == "" {
		return
	}
	c.oneTime.mu.Lock()
	for _, live := range c.oneTime.grants {
		if live.sending && live.conversationID == conversationID {
			live.settled = append(live.settled, submission)
		}
	}
	c.oneTime.mu.Unlock()
	c.dropOneTime(func(grant oneTimeGrant) bool {
		return grant.conversationID == conversationID && grant.submission == submission
	})
}

func (c *Control) endOneTimeLocked(id string) {
	c.oneTime.spent = append(c.oneTime.spent, c.oneTime.grants[id].grant.Value)
	delete(c.oneTime.grants, id)
	c.oneTime.ended[id] = true
}

// dropOneTime ends the matching grants unused.
func (c *Control) dropOneTime(match func(oneTimeGrant) bool) {
	c.mu.RLock()
	proxy := c.proxy
	c.mu.RUnlock()
	var dropped []oneTimeGrant
	c.oneTime.mu.Lock()
	for id, live := range c.oneTime.grants {
		if !match(*live) {
			continue
		}
		if proxy != nil {
			proxy.Revoke(id)
		}
		c.endOneTimeLocked(id)
		dropped = append(dropped, *live)
	}
	c.oneTime.mu.Unlock()
	for _, grant := range dropped {
		workerpool.Log("secrets %s: one-time %s dropped unused", c.opts.Workspace.Name, grant.grant.Name)
		c.announceOneTimeEnd(grant, outcomeUnused)
	}
}

// oneTimeUsed is the proxy's report that it spent a grant.
func (c *Control) oneTimeUsed(id, name, host string) {
	c.oneTime.mu.Lock()
	live := c.oneTime.grants[id]
	if live != nil {
		c.endOneTimeLocked(id)
	}
	c.oneTime.mu.Unlock()
	if live == nil {
		return
	}
	workerpool.Log("secrets %s: one-time %s used for %s", c.opts.Workspace.Name, name, host)
	c.announceOneTimeEnd(*live, outcomeUsed)
}

func (c *Control) announceOneTimeEnd(grant oneTimeGrant, outcome string) {
	c.finishOneTimeAnswer(grant.id, outcome)
	c.publish(protocol.Frame{Type: "secret", ConversationID: grant.conversationID, Secret: &protocol.SecretEvent{
		Kind:           "used",
		RequestID:      grant.id,
		ConversationID: grant.conversationID,
		Action:         "request",
		OneTime:        true,
	}})
	c.publish(protocol.Frame{Type: "state"})
}
