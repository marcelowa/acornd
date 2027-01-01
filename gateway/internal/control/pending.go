// the durable secret queue: requests waiting for a person and continuations still owed
//
// Part of the control package. Every pending record is metadata only; a value never enters
// this file, the file on disk, or a state snapshot.
package control

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/layout"
	"github.com/marcelowa/acornd/gateway/internal/protocol"
	"github.com/marcelowa/acornd/gateway/internal/vault"
	"github.com/marcelowa/acornd/gateway/internal/workerpool"
)

const pendingFileVersion = 1

// PendingSecret is one durable request as State carries it. It is metadata only: the value
// never travels here, and neither does anything deferred like expiry or task scope.
type PendingSecret struct {
	RequestID       string                 `json:"requestId"`
	ConversationID  string                 `json:"conversationId"`
	ToolCallID      string                 `json:"toolCallId,omitempty"`
	Action          string                 `json:"action"`
	Queued          bool                   `json:"queued"`
	OneTime         bool                   `json:"oneTime,omitempty"`
	Name            string                 `json:"name"`
	Description     string                 `json:"description,omitempty"`
	Hosts           []string               `json:"hosts,omitempty"`
	Scope           string                 `json:"scope,omitempty"`
	RevealsGlobal   bool                   `json:"revealsGlobal,omitempty"`
	Substitution    *protocol.Substitution `json:"substitution,omitempty"`
	Placeholder     string                 `json:"placeholder,omitempty"`
	Format          string                 `json:"format,omitempty"`
	Existing        bool                   `json:"existing,omitempty"`
	RestartRequired bool                   `json:"restartRequired,omitempty"`
	RestartKind     string                 `json:"restartKind,omitempty"`
}

// pendingRequest is one record in pending.json. workerRequestID is the worker's own correlation
// id, kept only while that worker process lives and never written to disk.
type pendingRequest struct {
	ID             string                 `json:"id"`
	ConversationID string                 `json:"conversationId"`
	ToolCallID     string                 `json:"toolCallId,omitempty"`
	Action         string                 `json:"action"`
	Name           string                 `json:"name"`
	Description    string                 `json:"description,omitempty"`
	Hosts          []string               `json:"hosts,omitempty"`
	Substitution   *protocol.Substitution `json:"substitution,omitempty"`
	Placeholder    string                 `json:"placeholder,omitempty"`
	Format         string                 `json:"format,omitempty"`
	Existing       bool                   `json:"existing,omitempty"`
	OneTime        bool                   `json:"oneTime,omitempty"`
	Scope          string                 `json:"scope,omitempty"`
	RevealsGlobal  bool                   `json:"revealsGlobal,omitempty"`
	CreatedAt      string                 `json:"createdAt,omitempty"`

	claimed         bool
	claimToken      string
	workerRequestID string
}

// pendingContinuation is an answered-but-not-started automatic turn. active is runtime only:
// a live one-time grant is memory-only and disappears on restart.
type pendingContinuation struct {
	ID               string                 `json:"id"`
	ConversationID   string                 `json:"conversationId"`
	Action           string                 `json:"action"`
	ContinuationKind string                 `json:"continuationKind"`
	OneTime          bool                   `json:"oneTime,omitempty"`
	Name             string                 `json:"name"`
	Scope            string                 `json:"scope,omitempty"`
	RevealsGlobal    bool                   `json:"revealsGlobal,omitempty"`
	Placeholder      string                 `json:"placeholder,omitempty"`
	Hosts            []string               `json:"hosts,omitempty"`
	Substitution     *protocol.Substitution `json:"substitution,omitempty"`
	Format           string                 `json:"format,omitempty"`
	CreatedAt        string                 `json:"createdAt,omitempty"`

	active bool
}

// AnsweredSecret is what stays of a closed request: where its card was and how it ended. It
// never holds a value.
type AnsweredSecret struct {
	RequestID      string `json:"requestId"`
	ConversationID string `json:"conversationId"`
	ToolCallID     string `json:"toolCallId"`
	Name           string `json:"name"`
	OneTime        bool   `json:"oneTime,omitempty"`
	// Outcome is "saved" or "cancelled"; a removal is "removed" or "kept"; a one-time value is
	// "active", then "used" or "unused".
	Outcome string `json:"outcome"`
}

const (
	outcomeSaved     = "saved"
	outcomeCancelled = "cancelled"
	outcomeRemoved   = "removed"
	outcomeKept      = "kept"
	outcomeActive    = "active"
	outcomeUsed      = "used"
	outcomeUnused    = "unused"
	// answeredLimit bounds the file and every state snapshot. An older card is a plain tool
	// block again.
	answeredLimit = 200
)

type pendingDocument struct {
	Version       int                   `json:"version"`
	Requests      []pendingRequest      `json:"requests"`
	Continuations []pendingContinuation `json:"continuations"`
	Answered      []AnsweredSecret      `json:"answered,omitempty"`
}

var (
	errNoPendingChange = errors.New("no pending change")
	errPendingGone     = errors.New("the secret request is no longer waiting")
)

func newPendingID() (string, error) {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	raw[6] = (raw[6] & 0x0f) | 0x40
	raw[8] = (raw[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", raw[0:4], raw[4:6], raw[6:8], raw[8:10], raw[10:16]), nil
}

func pendingTimestamp() string {
	return time.Now().UTC().Format(time.RFC3339Nano)
}

func actionOfRequest(request pendingRequest) string {
	if request.Action == "" {
		return "request"
	}
	return request.Action
}

func clonePendingRequest(request pendingRequest) pendingRequest {
	out := request
	out.Hosts = append([]string(nil), request.Hosts...)
	out.Substitution = copyWireSubstitution(request.Substitution)
	return out
}

func clonePendingContinuation(continuation pendingContinuation) pendingContinuation {
	out := continuation
	out.Hosts = append([]string(nil), continuation.Hosts...)
	out.Substitution = copyWireSubstitution(continuation.Substitution)
	return out
}

func clonePendingRequests(requests map[string]*pendingRequest) map[string]*pendingRequest {
	out := make(map[string]*pendingRequest, len(requests))
	for id, request := range requests {
		copied := clonePendingRequest(*request)
		out[id] = &copied
	}
	return out
}

func clonePendingContinuations(continuations map[string]*pendingContinuation) map[string]*pendingContinuation {
	out := make(map[string]*pendingContinuation, len(continuations))
	for id, continuation := range continuations {
		copied := clonePendingContinuation(*continuation)
		out[id] = &copied
	}
	return out
}

// pendingPath is where this workspace's queue lives. A test control with no explicit path
// still gets the production location under its data folder when it names a workspace.
func (c *Control) pendingPath() string {
	if c.opts.PendingPath != "" {
		return c.opts.PendingPath
	}
	if c.opts.DataDir == "" || c.opts.Workspace.Name == "" {
		return ""
	}
	return layout.Pending(layout.State(c.opts.DataDir, c.opts.Workspace.Name))
}

// loadPending reads the metadata-only file at open. A missing file is empty. A corrupt file
// or unknown version is reported and left untouched; later writes refuse instead of silently
// replacing it.
func (c *Control) loadPending() {
	path := c.pendingPath()
	if path == "" {
		return
	}
	payload, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return
	}
	if err != nil {
		c.failPendingLoad(fmt.Errorf("pending requests file is unreadable: %w", err))
		return
	}
	var document pendingDocument
	if err := json.Unmarshal(payload, &document); err != nil {
		c.failPendingLoad(fmt.Errorf("pending requests file is corrupt: %w", err))
		return
	}
	if document.Version != pendingFileVersion {
		c.failPendingLoad(fmt.Errorf("pending requests file has unsupported version %d", document.Version))
		return
	}
	requests, err := loadPendingRequests(document.Requests)
	if err != nil {
		c.failPendingLoad(err)
		return
	}
	continuations, err := loadPendingContinuations(document.Continuations)
	if err != nil {
		c.failPendingLoad(err)
		return
	}
	c.pendingMu.Lock()
	c.pendingRequests = requests
	c.pendingContinuations = continuations
	c.answeredSecrets = document.Answered
	// A one-time value lives in memory, so one still marked live did not survive.
	for index := range c.answeredSecrets {
		if c.answeredSecrets[index].Outcome == outcomeActive {
			c.answeredSecrets[index].Outcome = outcomeUnused
		}
	}
	c.pendingLoadErr = nil
	c.pendingMu.Unlock()
}

func loadPendingRequests(stored []pendingRequest) (map[string]*pendingRequest, error) {
	requests := make(map[string]*pendingRequest, len(stored))
	for _, value := range stored {
		if value.ID == "" {
			return nil, errors.New("pending request has no id")
		}
		if _, duplicate := requests[value.ID]; duplicate {
			return nil, fmt.Errorf("pending request id %q appears more than once", value.ID)
		}
		if value.Action == "" {
			value.Action = "request"
		}
		if value.Action != "request" && value.Action != "remove" {
			return nil, fmt.Errorf("pending request %q has unknown action", value.ID)
		}
		copied := clonePendingRequest(value)
		copied.claimed = false
		requests[copied.ID] = &copied
	}
	return requests, nil
}

func loadPendingContinuations(stored []pendingContinuation) (map[string]*pendingContinuation, error) {
	continuations := make(map[string]*pendingContinuation, len(stored))
	for _, value := range stored {
		if value.ID == "" {
			return nil, errors.New("pending continuation has no id")
		}
		if _, duplicate := continuations[value.ID]; duplicate {
			return nil, fmt.Errorf("pending continuation id %q appears more than once", value.ID)
		}
		if value.Action == "" {
			value.Action = "request"
		}
		if value.Action != "request" && value.Action != "remove" {
			return nil, fmt.Errorf("pending continuation %q has unknown action", value.ID)
		}
		if value.ContinuationKind != "queue" && value.ContinuationKind != "restart" {
			return nil, fmt.Errorf("pending continuation %q has unknown kind", value.ID)
		}
		copied := clonePendingContinuation(value)
		copied.active = false
		continuations[copied.ID] = &copied
	}
	return continuations, nil
}

func (c *Control) failPendingLoad(err error) {
	c.pendingMu.Lock()
	c.pendingRequests = map[string]*pendingRequest{}
	c.pendingContinuations = map[string]*pendingContinuation{}
	c.answeredSecrets = nil
	c.pendingLoadErr = err
	c.pendingMu.Unlock()
	workerpool.Log("workspace %s: pending requests unavailable: %v", c.opts.Workspace.Name, err)
}

func (c *Control) pendingDocumentLocked() pendingDocument {
	ids := make([]string, 0, len(c.pendingRequests))
	for id := range c.pendingRequests {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	requests := make([]pendingRequest, 0, len(ids))
	for _, id := range ids {
		requests = append(requests, clonePendingRequest(*c.pendingRequests[id]))
	}
	continuationIDs := make([]string, 0, len(c.pendingContinuations))
	for id := range c.pendingContinuations {
		continuationIDs = append(continuationIDs, id)
	}
	sort.Strings(continuationIDs)
	continuations := make([]pendingContinuation, 0, len(continuationIDs))
	for _, id := range continuationIDs {
		continuations = append(continuations, clonePendingContinuation(*c.pendingContinuations[id]))
	}
	return pendingDocument{
		Version: pendingFileVersion, Requests: requests, Continuations: continuations,
		Answered: slices.Clone(c.answeredSecrets),
	}
}

func (c *Control) writePendingDocument(document pendingDocument) error {
	path := c.pendingPath()
	if path == "" {
		return nil
	}
	folder := filepath.Dir(path)
	if info, err := os.Stat(folder); err != nil || !info.IsDir() {
		return fmt.Errorf("cannot write pending requests: %s is gone", folder)
	}
	payload, err := json.MarshalIndent(document, "", "  ")
	if err != nil {
		return err
	}
	return layout.WriteFile(path, append(payload, '\n'))
}

// mutatePending applies one in-memory transition under pendingMu, then writes the complete
// snapshot after releasing it. pendingWriteMu serializes writers so a slower write can never
// replace a newer one; a write failure restores the maps so no failed transition stays.
func (c *Control) mutatePending(apply func() error) error {
	c.pendingWriteMu.Lock()
	defer c.pendingWriteMu.Unlock()
	c.pendingMu.Lock()
	if c.pendingLoadErr != nil {
		err := fmt.Errorf("pending requests cannot be written: %w", c.pendingLoadErr)
		c.pendingMu.Unlock()
		return err
	}
	oldRequests := clonePendingRequests(c.pendingRequests)
	oldContinuations := clonePendingContinuations(c.pendingContinuations)
	oldAnswered := slices.Clone(c.answeredSecrets)
	err := apply()
	if errors.Is(err, errNoPendingChange) {
		c.pendingMu.Unlock()
		return nil
	}
	if err != nil {
		c.pendingRequests, c.pendingContinuations, c.answeredSecrets = oldRequests, oldContinuations, oldAnswered
		c.pendingMu.Unlock()
		return err
	}
	document := c.pendingDocumentLocked()
	c.pendingMu.Unlock()
	if err := c.writePendingDocument(document); err != nil {
		c.pendingMu.Lock()
		c.pendingRequests, c.pendingContinuations, c.answeredSecrets = oldRequests, oldContinuations, oldAnswered
		c.pendingMu.Unlock()
		return err
	}
	return nil
}

func findPendingLocked(requests map[string]*pendingRequest, requestID string) (*pendingRequest, bool) {
	if request, ok := requests[requestID]; ok {
		return request, true
	}
	if requestID == "" {
		return nil, false
	}
	ids := make([]string, 0, len(requests))
	for id := range requests {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		if requests[id].workerRequestID == requestID {
			return requests[id], true
		}
	}
	return nil, false
}

// forgetWorkerRequestIDs runs before a new worker starts: it numbers its requests from the
// beginning again, and an old number would name the wrong record.
func (c *Control) forgetWorkerRequestIDs() {
	c.pendingMu.Lock()
	defer c.pendingMu.Unlock()
	for _, request := range c.pendingRequests {
		request.workerRequestID = ""
	}
}

// putPendingRequest stores a new ask and returns the record the card shows. A conversation asking
// again for what it is already waiting on keeps one card: the newer wording replaces the older
// under the same id, unless somebody is answering it right now.
func (c *Control) putPendingRequest(request pendingRequest) (pendingRequest, error) {
	err := c.mutatePending(func() error {
		for _, existing := range c.pendingRequests {
			if !sameAsk(*existing, request) {
				continue
			}
			if existing.claimed {
				request = clonePendingRequest(*existing)
				return errNoPendingChange
			}
			request.ID, request.CreatedAt = existing.ID, existing.CreatedAt
		}
		copied := clonePendingRequest(request)
		c.pendingRequests[copied.ID] = &copied
		return nil
	})
	return request, err
}

func sameAsk(left, right pendingRequest) bool {
	return left.ConversationID == right.ConversationID && left.Name == right.Name &&
		left.OneTime == right.OneTime && actionOfRequest(left) == actionOfRequest(right)
}

func (c *Control) markPendingClaimed(requestID string) (pendingRequest, bool) {
	c.pendingWriteMu.Lock()
	defer c.pendingWriteMu.Unlock()
	c.pendingMu.Lock()
	defer c.pendingMu.Unlock()
	request, ok := findPendingLocked(c.pendingRequests, requestID)
	if !ok || request.claimed {
		return pendingRequest{}, false
	}
	token, err := newPendingID()
	if err != nil {
		return pendingRequest{}, false
	}
	request.claimed = true
	request.claimToken = token
	return clonePendingRequest(*request), true
}

func (c *Control) claimedPending(requestID, token string) (pendingRequest, bool) {
	c.pendingWriteMu.Lock()
	defer c.pendingWriteMu.Unlock()
	c.pendingMu.Lock()
	defer c.pendingMu.Unlock()
	request, ok := findPendingLocked(c.pendingRequests, requestID)
	if !ok || !request.claimed || token == "" || request.claimToken != token {
		return pendingRequest{}, false
	}
	return clonePendingRequest(*request), true
}

func (c *Control) releasePendingClaim(requestID string) {
	c.pendingWriteMu.Lock()
	defer c.pendingWriteMu.Unlock()
	c.pendingMu.Lock()
	defer c.pendingMu.Unlock()
	if request, ok := findPendingLocked(c.pendingRequests, requestID); ok {
		request.claimed = false
		request.claimToken = ""
	}
}

// ClaimSecretRequest reserves one pending request for one answer or cancellation. False means
// another caller already claimed it, or it was answered/cancelled. The returned prompt carries
// the claim token that ResolveSecretClaim or ReleaseSecretRequest expects.
func (c *Control) ClaimSecretRequest(requestID string) (SecretPrompt, bool) {
	request, ok := c.markPendingClaimed(requestID)
	if !ok {
		return SecretPrompt{}, false
	}
	return promptOfPending(request), true
}

// ReleaseSecretRequest gives a claim back after validation or permission refusal, leaving the
// pending record intact for another answer.
func (c *Control) ReleaseSecretRequest(requestID string) {
	c.releasePendingClaim(requestID)
}

func promptOfPending(request pendingRequest) SecretPrompt {
	return SecretPrompt{
		RequestID:      request.ID,
		ConversationID: request.ConversationID,
		Action:         actionOfRequest(request),
		Name:           request.Name,
		Description:    request.Description,
		Hosts:          append([]string(nil), request.Hosts...),
		Substitution:   copyWireSubstitution(request.Substitution),
		Placeholder:    request.Placeholder,
		Format:         request.Format,
		Existing:       request.Existing,
		OneTime:        request.OneTime,
		Scope:          request.Scope,
		RevealsGlobal:  request.RevealsGlobal,
		Queued:         true,
		ClaimToken:     request.claimToken,
	}
}

func pendingSecretOf(request pendingRequest) PendingSecret {
	return PendingSecret{
		RequestID:      request.ID,
		ConversationID: request.ConversationID,
		ToolCallID:     request.ToolCallID,
		Action:         actionOfRequest(request),
		Queued:         true,
		OneTime:        request.OneTime,
		Name:           request.Name,
		Description:    request.Description,
		Hosts:          append([]string(nil), request.Hosts...),
		Scope:          request.Scope,
		RevealsGlobal:  request.RevealsGlobal,
		Substitution:   copyWireSubstitution(request.Substitution),
		Placeholder:    request.Placeholder,
		Format:         request.Format,
		Existing:       request.Existing,
	}
}

func (c *Control) pendingSnapshot() []PendingSecret {
	c.pendingMu.Lock()
	ids := make([]string, 0, len(c.pendingRequests))
	for id := range c.pendingRequests {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	pending := make([]PendingSecret, 0, len(ids))
	for _, id := range ids {
		pending = append(pending, pendingSecretOf(*c.pendingRequests[id]))
	}
	c.pendingMu.Unlock()
	for index := range pending {
		if pending[index].Action != "remove" {
			continue
		}
		// Worked out now rather than stored: it depends on what is running.
		effect := c.RemovalEffect(vault.Scope(pending[index].Scope), pending[index].Name)
		pending[index].RestartRequired, pending[index].RestartKind = effect.RestartRequired, effect.RestartKind
		// So does whether a global value shows through afterwards.
		if scope, reveals, found := c.removeBacking(pending[index].Name); found && scope == pending[index].Scope {
			pending[index].RevealsGlobal = reveals
		}
	}
	return pending
}

// answeredSnapshot is the closed requests whose place in a transcript is known.
func (c *Control) answeredSnapshot() []AnsweredSecret {
	c.pendingMu.Lock()
	defer c.pendingMu.Unlock()
	return slices.Clone(c.answeredSecrets)
}

// rememberAnsweredLocked keeps how a card ended. A request whose tool call is unknown has no
// place to show the answer.
func (c *Control) rememberAnsweredLocked(request pendingRequest, outcome string) {
	if request.ToolCallID == "" {
		return
	}
	if actionOfRequest(request) == "remove" {
		switch outcome {
		case outcomeCancelled:
			outcome = outcomeKept
		default:
			outcome = outcomeRemoved
		}
	}
	c.answeredSecrets = append(c.answeredSecrets, AnsweredSecret{
		RequestID:      request.ID,
		ConversationID: request.ConversationID,
		ToolCallID:     request.ToolCallID,
		Name:           request.Name,
		OneTime:        request.OneTime,
		Outcome:        outcome,
	})
	if extra := len(c.answeredSecrets) - answeredLimit; extra > 0 {
		c.answeredSecrets = slices.Delete(c.answeredSecrets, 0, extra)
	}
}

func (c *Control) commitPendingResolution(requestID string, continuation *pendingContinuation) error {
	return c.mutatePending(func() error {
		request, ok := c.pendingRequests[requestID]
		if !ok {
			return errPendingGone
		}
		// Only a cancellation owes no continuation.
		outcome := outcomeSaved
		switch {
		case continuation == nil:
			outcome = outcomeCancelled
		case continuation.OneTime:
			outcome = outcomeActive
		}
		c.rememberAnsweredLocked(*request, outcome)
		delete(c.pendingRequests, requestID)
		if continuation == nil {
			return nil
		}
		copied := clonePendingContinuation(*continuation)
		c.pendingContinuations[copied.ID] = &copied
		return nil
	})
}

// finishOneTimeAnswer records on the card what became of a one-time value.
func (c *Control) finishOneTimeAnswer(requestID, outcome string) {
	err := c.mutatePending(func() error {
		for index, answered := range c.answeredSecrets {
			if answered.RequestID == requestID && answered.Outcome == outcomeActive {
				c.answeredSecrets[index].Outcome = outcome
				return nil
			}
		}
		return errNoPendingChange
	})
	if err != nil {
		workerpool.Log("workspace %s: record a one-time secret: %v", c.opts.Workspace.Name, err)
	}
}

// cancelPendingForConversation removes every pending request and every pending continuation for
// one conversation (or the whole workspace when conversationID is empty). A request somebody is
// answering goes too: their commit then finds nothing, so a stopped task is not started again.
func (c *Control) cancelPendingForConversation(conversationID, reason string) {
	c.dropOneTime(func(grant oneTimeGrant) bool { return grant.conversationID == conversationID })
	removed, changed, err := c.takePendingForConversation(conversationID)
	if err != nil {
		if !errors.Is(err, errNoPendingChange) {
			workerpool.Log("workspace %s: cancel pending requests: %v", c.opts.Workspace.Name, err)
		}
		return
	}
	if !changed {
		return
	}
	for _, request := range removed {
		c.publish(protocol.Frame{
			Type:           "secret",
			ConversationID: request.ConversationID,
			Secret:         cancelledRequestEvent(request, reason),
		})
	}
	c.publish(protocol.Frame{Type: "state"})
}

func (c *Control) takePendingForConversation(conversationID string) ([]pendingRequest, bool, error) {
	var removed []pendingRequest
	changed := false
	err := c.mutatePending(func() error {
		removed, changed = removePendingRequests(c.pendingRequests, conversationID)
		for _, request := range removed {
			c.rememberAnsweredLocked(request, outcomeCancelled)
		}
		removedContinuation := removePendingContinuations(c.pendingContinuations, conversationID)
		changed = changed || removedContinuation
		if !changed {
			return errNoPendingChange
		}
		return nil
	})
	return removed, changed, err
}

func removePendingRequests(requests map[string]*pendingRequest, conversationID string) ([]pendingRequest, bool) {
	ids := make([]string, 0, len(requests))
	for id := range requests {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	var removed []pendingRequest
	for _, id := range ids {
		request := requests[id]
		if conversationID != "" && request.ConversationID != conversationID {
			continue
		}
		removed = append(removed, clonePendingRequest(*request))
		delete(requests, id)
	}
	return removed, len(removed) > 0
}

func removePendingContinuations(continuations map[string]*pendingContinuation, conversationID string) bool {
	changed := false
	for id, continuation := range continuations {
		if conversationID == "" || continuation.ConversationID == conversationID {
			delete(continuations, id)
			changed = true
		}
	}
	return changed
}

func cancelledRequestEvent(request pendingRequest, reason string) *protocol.SecretEvent {
	action := actionOfRequest(request)
	scope := request.Scope
	if scope == "" && action == "request" {
		scope = "workspace"
	}
	return &protocol.SecretEvent{
		Kind:           "cancelled",
		RequestID:      request.ID,
		ConversationID: request.ConversationID,
		ToolCallID:     request.ToolCallID,
		Action:         action,
		Name:           request.Name,
		Hosts:          append([]string(nil), request.Hosts...),
		Scope:          scope,
		RevealsGlobal:  request.RevealsGlobal,
		Queued:         true,
		OneTime:        request.OneTime,
		Substitution:   copyWireSubstitution(request.Substitution),
		Placeholder:    request.Placeholder,
		Format:         request.Format,
		Existing:       request.Existing,
		Reason:         reason,
	}
}

// removePendingContinuations drops sent continuations. cancelled reports that one was already
// gone, which only a Stop or hide does.
func (c *Control) removePendingContinuations(ids []string) (cancelled bool, err error) {
	err = c.mutatePending(func() error {
		changed := false
		for _, id := range ids {
			if _, ok := c.pendingContinuations[id]; ok {
				delete(c.pendingContinuations, id)
				changed = true
			} else {
				cancelled = true
			}
		}
		if !changed {
			return errNoPendingChange
		}
		return nil
	})
	return cancelled, err
}

// owesContinuation reports whether a workspace's queue file holds an answered request whose turn
// was never started. An unreadable file reports false: opening the workspace reports it.
func owesContinuation(path string) bool {
	payload, err := os.ReadFile(path)
	if err != nil {
		return false
	}
	var document pendingDocument
	return json.Unmarshal(payload, &document) == nil && len(document.Continuations) > 0
}

// dispatchPendingContinuations starts the automatic turns owed after answers. One dispatcher
// runs at a time, or two callers would each send the same continuation. A call that arrives while
// one is running (including from inside it, after a restart) asks it for another pass.
func (c *Control) dispatchPendingContinuations(ctx context.Context) {
	c.pendingMu.Lock()
	if c.dispatching {
		c.dispatchAgain = true
		c.pendingMu.Unlock()
		return
	}
	c.dispatching = true
	for {
		c.dispatchAgain = false
		c.pendingMu.Unlock()
		// The pass may serve a later caller, so the first caller's cancellation must not end it.
		c.dispatchPass(context.WithoutCancel(ctx))
		c.pendingMu.Lock()
		if !c.dispatchAgain {
			c.dispatching = false
			c.pendingMu.Unlock()
			return
		}
	}
}

// dispatchPass sends what is ready once. A continuation is removed from disk only after the
// prompt is accepted, so a worker that is down keeps it for the next recovery. One-time
// continuations with no live grant fail closed in their wording.
func (c *Control) dispatchPass(ctx context.Context) {
	if !c.WorkerUp() {
		return
	}
	if c.SecretsRestart() && !c.AnyRunning() {
		c.applyPendingSecretRestart(ctx)
	}
	for _, conversationID := range c.continuationConversations() {
		c.dispatchConversationContinuations(ctx, conversationID)
	}
}

func (c *Control) dispatchConversationContinuations(ctx context.Context, conversationID string) {
	if info, found := c.conversationInfo(conversationID); found && info.Hidden {
		return
	}
	items, err := c.sendContinuations(ctx, conversationID)
	if err != nil {
		workerpool.Log("automatic continuation for %s: %v", conversationID, err)
		return
	}
	if len(items) == 0 {
		return
	}
	ids := make([]string, 0, len(items))
	for _, item := range items {
		ids = append(ids, item.ID)
	}
	cancelled, err := c.removePendingContinuations(ids)
	if err != nil {
		workerpool.Log("record continuation dispatch: %v", err)
	}
	// Stop or hide took a record while the prompt was on its way: its abort may have reached the
	// worker first, so the turn just started is stopped again.
	if cancelled {
		if err := c.abortRun(ctx, nil, conversationID); err != nil {
			workerpool.Log("stop cancelled continuation for %s: %v", conversationID, err)
		}
	}
}

// sendContinuations prompts one conversation with what is ready for it and returns what was sent.
// The records are read under the lifecycle lock: a restart may have held it for a long time, and
// a Stop during that wait must be seen.
func (c *Control) sendContinuations(ctx context.Context, conversationID string) ([]pendingContinuation, error) {
	c.lifecycle.Lock()
	defer c.lifecycle.Unlock()
	items := readyContinuations(c.continuationsFor(conversationID), c.SecretsRestart())
	if len(items) == 0 {
		return nil, nil
	}
	ids := make([]string, 0, len(items))
	for index, item := range items {
		ids = append(ids, item.ID)
		if c.oneTimeEnded(item.ID) {
			items[index].active = false
		}
	}
	c.oneTimeSending(ids)
	submission, err := c.submitLocked(ctx, Caller{Admin: true}, nil, conversationID, continuationPrompt(items), protocol.WhenBusyFollowUp, nil)
	c.oneTimeSent(ids, submission)
	return items, err
}

func (c *Control) continuationConversations() []string {
	c.pendingMu.Lock()
	defer c.pendingMu.Unlock()
	var conversations []string
	for _, continuation := range c.pendingContinuations {
		if !slices.Contains(conversations, continuation.ConversationID) {
			conversations = append(conversations, continuation.ConversationID)
		}
	}
	sort.Strings(conversations)
	return conversations
}

func (c *Control) continuationsFor(conversationID string) []pendingContinuation {
	c.pendingMu.Lock()
	var items []pendingContinuation
	for _, continuation := range c.pendingContinuations {
		if continuation.ConversationID == conversationID {
			items = append(items, clonePendingContinuation(*continuation))
		}
	}
	c.pendingMu.Unlock()
	sort.Slice(items, func(left, right int) bool {
		if items[left].CreatedAt != items[right].CreatedAt {
			return items[left].CreatedAt < items[right].CreatedAt
		}
		return items[left].ID < items[right].ID
	})
	return items
}

func readyContinuations(items []pendingContinuation, restartPending bool) []pendingContinuation {
	ready := make([]pendingContinuation, 0, len(items))
	for _, item := range items {
		if restartPending && !item.OneTime {
			continue
		}
		if item.ContinuationKind == "restart" && restartPending {
			continue
		}
		ready = append(ready, item)
	}
	return ready
}

func continuationPrompt(items []pendingContinuation) string {
	if len(items) == 1 {
		detail, tail := continuationDetail(items[0])
		text := "Automatic continuation: " + detail + " Continue the task you were doing before you requested it."
		if tail != "" {
			text += " " + tail
		}
		return text
	}
	parts := make([]string, 0, len(items)+1)
	parts = append(parts, "Automatic continuation:")
	names := make([]string, 0, len(items))
	for _, item := range items {
		detail, _ := continuationDetail(item)
		parts = append(parts, detail)
		if item.Action != "remove" && !item.OneTime {
			names = append(names, item.Name)
		}
	}
	parts = append(parts, "Continue the task you were doing before you requested it.")
	if len(names) > 0 {
		parts = append(parts, "Use the environment variable"+pluralSuffix(len(names))+" "+strings.Join(names, ", ")+".")
	}
	return strings.Join(parts, " ")
}

func pluralSuffix(count int) string {
	if count == 1 {
		return ""
	}
	return "s"
}

func continuationDetail(item pendingContinuation) (detail, tail string) {
	if item.Action == "remove" {
		return removeContinuationDetail(item), ""
	}
	if item.OneTime {
		if item.active {
			return oneTimeActiveDetail(item), ""
		}
		return fmt.Sprintf("the one-time value %s is no longer available because it is not stored and was dropped before it could be used: the gateway restarted, the workspace closed or the worker stopped. Ask for it again if you still need it.", item.Name), ""
	}
	detail = fmt.Sprintf("the secret %s is now available to commands in the sandbox.", item.Name)
	return detail, fmt.Sprintf("Use the environment variable %s.", item.Name)
}

func removeContinuationDetail(item pendingContinuation) string {
	switch {
	case item.Scope == "global":
		return fmt.Sprintf("the global secret %s was removed and is no longer available in every workspace.", item.Name)
	case item.RevealsGlobal:
		return fmt.Sprintf("this workspace's value of %s was removed; the global value now applies to commands in the sandbox.", item.Name)
	default:
		return fmt.Sprintf("the secret %s was removed and is no longer available to commands in the sandbox.", item.Name)
	}
}

func oneTimeActiveDetail(item pendingContinuation) string {
	locations := substitutionLocations(item.Substitution)
	hosts := strings.Join(item.Hosts, ", ")
	if hosts == "" {
		hosts = "no allowed host"
	}
	detail := fmt.Sprintf("the one-time value %s is active for one use. Use the literal placeholder %s for %s in %s.", item.Name, item.Placeholder, hosts, locations)
	if strings.TrimSpace(item.Format) != "" {
		detail += " Its format is: " + item.Format + "."
	}
	return detail + " It is not stored and is consumed by the first substitution; do not use it again."
}

func substitutionLocations(substitution *protocol.Substitution) string {
	if substitution == nil {
		return "headers"
	}
	locations := make([]string, 0, 3)
	if substitution.Headers {
		locations = append(locations, "headers")
	}
	if substitution.Query {
		locations = append(locations, "query")
	}
	if substitution.Body {
		locations = append(locations, "body")
	}
	if len(locations) == 0 {
		return "headers"
	}
	if len(locations) == 1 {
		return locations[0]
	}
	return strings.Join(locations[:len(locations)-1], ", ") + " and " + locations[len(locations)-1]
}
