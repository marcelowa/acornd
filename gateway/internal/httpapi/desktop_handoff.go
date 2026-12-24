// Desktop passkey handoff (ADR 0045): the desktop asks for a short-lived request, opens the
// gateway's real origin in the system browser, the signed-in person approves it there, and the
// desktop exchanges the one-time code once for a normal device session cookie.
package httpapi

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/control"
	"github.com/marcelowa/acornd/gateway/internal/people"
	"github.com/marcelowa/acornd/gateway/internal/sessions"
)

const (
	// handoffLifetime bounds both the browser approval request and the one-time code it issues.
	handoffLifetime = 5 * time.Minute
	// maxHandoffRequests bounds the in-memory handoff maps; expired records are purged on use.
	maxHandoffRequests = 1024
	// defaultHandoffLabel is the browser-visible device name when the desktop sends none.
	defaultHandoffLabel = "Desktop app"
	// handoffGoneText is the one sentence for unknown, expired, cancelled, replayed and wrongly
	// verified handoffs, so callers cannot tell which case they hit.
	handoffGoneText = "this desktop sign-in expired or was cancelled: start again from the desktop app"
	// Rate limits reuse the limiter's growing failure pause for wrong verifiers and codes.
	limitHandoffCreate   = 30
	limitHandoffPoll     = 400
	limitHandoffInfo     = 60
	limitHandoffDecision = 60
	limitHandoffRedeem   = 20
	limitWrongHandoff    = 5
)

var errHandoffGone = errors.New("desktop handoff is not pending")

type handoffStatus string

const (
	handoffPending   handoffStatus = "pending"
	handoffApproved  handoffStatus = "approved"
	handoffCancelled handoffStatus = "cancelled"
)

type handoffRequest struct {
	ID           string
	VerifierHash string
	Label        string
	Email        string
	Status       handoffStatus
	ExpiresAt    time.Time
	CodeHash     string
	seq          uint64
}

type handoffCode struct {
	RequestID    string
	VerifierHash string
	ExpiresAt    time.Time
}

type handoffGrant struct {
	Email string
	Label string
}

type handoffPoll struct {
	Status    string
	Code      string
	ExpiresAt *time.Time
}

type handoffStore struct {
	mu       sync.Mutex
	now      func() time.Time
	limit    int
	nextSeq  uint64
	requests map[string]*handoffRequest
	codes    map[string]*handoffCode
}

func newHandoffStore(now func() time.Time, limit int) *handoffStore {
	if now == nil {
		now = time.Now
	}
	if limit <= 0 {
		limit = maxHandoffRequests
	}
	return &handoffStore{
		now:      now,
		limit:    limit,
		requests: make(map[string]*handoffRequest),
		codes:    make(map[string]*handoffCode),
	}
}

func handoffHash(value string) string {
	sum := sha256.Sum256([]byte(value))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func validHandoffHash(value string) bool {
	if len(value) != 43 {
		return false
	}
	decoded, err := base64.RawURLEncoding.DecodeString(value)
	return err == nil && len(decoded) == 32
}

func newHandoffSecret() (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(raw), nil
}

func cleanHandoffLabel(raw string) string {
	label := strings.TrimSpace(raw)
	if label == "" {
		return defaultHandoffLabel
	}
	runes := []rune(label)
	if len(runes) > maxLabelLength {
		label = string(runes[:maxLabelLength])
	}
	return label
}

func (h *handoffStore) purgeLocked(now time.Time) {
	for id, request := range h.requests {
		if !now.Before(request.ExpiresAt) {
			h.dropRequestLocked(id, request)
		}
	}
	for hash, code := range h.codes {
		if !now.Before(code.ExpiresAt) {
			delete(h.codes, hash)
		}
	}
}

func (h *handoffStore) dropRequestLocked(id string, request *handoffRequest) {
	if request.CodeHash != "" {
		delete(h.codes, request.CodeHash)
	}
	delete(h.requests, id)
}

func (h *handoffStore) evictOldestLocked() {
	oldestID := ""
	var oldestSeq uint64
	for id, request := range h.requests {
		if oldestID == "" || request.seq < oldestSeq {
			oldestID, oldestSeq = id, request.seq
		}
	}
	if oldestID != "" {
		h.dropRequestLocked(oldestID, h.requests[oldestID])
	}
}

func handoffVerifierMatches(request *handoffRequest, verifierHash string) bool {
	return subtle.ConstantTimeCompare([]byte(request.VerifierHash), []byte(verifierHash)) == 1
}

func (h *handoffStore) add(id, verifierHash, label string) handoffRequest {
	h.mu.Lock()
	defer h.mu.Unlock()
	now := h.now()
	h.purgeLocked(now)
	if len(h.requests) >= h.limit {
		h.evictOldestLocked()
	}
	h.nextSeq++
	request := &handoffRequest{
		ID:           id,
		VerifierHash: verifierHash,
		Label:        label,
		Status:       handoffPending,
		ExpiresAt:    now.Add(handoffLifetime),
		seq:          h.nextSeq,
	}
	h.requests[id] = request
	return *request
}

func (h *handoffStore) info(id string) (handoffRequest, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.purgeLocked(h.now())
	request, ok := h.requests[id]
	if !ok {
		return handoffRequest{}, false
	}
	return *request, true
}

func (h *handoffStore) decide(id, decision, email string) (string, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.purgeLocked(h.now())
	request, ok := h.requests[id]
	if !ok {
		return "", false
	}
	if request.Status == handoffPending {
		if decision == "approve" {
			request.Status = handoffApproved
			request.Email = email
		} else {
			request.Status = handoffCancelled
		}
	}
	return string(request.Status), true
}

func (h *handoffStore) cancel(id, verifierHash string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.purgeLocked(h.now())
	request, ok := h.requests[id]
	if !ok || !handoffVerifierMatches(request, verifierHash) {
		return false
	}
	h.dropRequestLocked(id, request)
	return true
}

func (h *handoffStore) poll(id, verifierHash, newCode string) (handoffPoll, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.purgeLocked(h.now())
	request, ok := h.requests[id]
	if !ok || !handoffVerifierMatches(request, verifierHash) {
		return handoffPoll{}, errHandoffGone
	}
	expires := request.ExpiresAt
	switch request.Status {
	case handoffPending:
		return handoffPoll{Status: string(handoffPending), ExpiresAt: &expires}, nil
	case handoffCancelled:
		h.dropRequestLocked(id, request)
		return handoffPoll{Status: string(handoffCancelled)}, nil
	case handoffApproved:
		if request.CodeHash != "" {
			delete(h.codes, request.CodeHash)
		}
		hash := handoffHash(newCode)
		request.CodeHash = hash
		h.codes[hash] = &handoffCode{
			RequestID:    id,
			VerifierHash: request.VerifierHash,
			ExpiresAt:    expires,
		}
		return handoffPoll{Status: string(handoffApproved), Code: newCode, ExpiresAt: &expires}, nil
	default:
		return handoffPoll{}, errHandoffGone
	}
}

func (h *handoffStore) redeem(id, code, verifierHash string) (handoffGrant, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.purgeLocked(h.now())
	request, ok := h.requests[id]
	if !ok || request.Status != handoffApproved || !handoffVerifierMatches(request, verifierHash) {
		return handoffGrant{}, false
	}
	hash := handoffHash(code)
	stored, ok := h.codes[hash]
	if !ok || request.CodeHash != hash || stored.RequestID != id || stored.VerifierHash != request.VerifierHash {
		return handoffGrant{}, false
	}
	grant := handoffGrant{Email: request.Email, Label: request.Label}
	h.dropRequestLocked(id, request)
	return grant, true
}

func (s *Server) desktopHandoffRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/desktop/handoff", s.desktopHandoffCreate)
	mux.HandleFunc("POST /api/desktop/handoff/poll", s.desktopHandoffPoll)
	mux.HandleFunc("POST /api/desktop/handoff/cancel", s.desktopHandoffCancel)
	mux.HandleFunc("POST /api/desktop/handoff/redeem", s.desktopHandoffRedeem)
	mux.HandleFunc("POST /api/desktop/handoff/info", s.desktopHandoffInfo)
	mux.HandleFunc("POST /api/desktop/handoff/decision", s.sensitive(s.desktopHandoffDecision))
}

type handoffCreateBody struct {
	VerifierHash string `json:"verifier_hash"`
	Label        string `json:"label"`
}

type handoffCreateAnswer struct {
	RequestID string    `json:"request_id"`
	Path      string    `json:"path"`
	ExpiresAt time.Time `json:"expires_at"`
}

func (s *Server) desktopHandoffCreate(w http.ResponseWriter, r *http.Request) {
	s.initRuntime()
	if s.gate.mode() == modeSetup {
		http.Error(w, "this install has no owner yet: claim it with the setup code first", http.StatusConflict)
		return
	}
	var body handoffCreateBody
	if !decodeCredential(w, r, &body) {
		return
	}
	verifierHash := strings.TrimSpace(body.VerifierHash)
	if !validHandoffHash(verifierHash) {
		http.Error(w, "a desktop sign-in needs a 32-byte verifier hash", http.StatusBadRequest)
		return
	}
	if !s.limitRequest(w, "handoff-create:"+s.clientAddress(r), limitHandoffCreate) {
		return
	}
	id, err := newHandoffSecret()
	if err != nil {
		http.Error(w, "could not start the desktop sign-in: try again", http.StatusInternalServerError)
		return
	}
	request := s.handoffs.add(id, verifierHash, cleanHandoffLabel(body.Label))
	writeJSON(w, http.StatusOK, handoffCreateAnswer{
		RequestID: request.ID,
		Path:      "/desktop/connect#" + request.ID,
		ExpiresAt: request.ExpiresAt,
	})
}

type handoffPollBody struct {
	RequestID string `json:"request_id"`
	Verifier  string `json:"verifier"`
}

type handoffPollAnswer struct {
	Status    string     `json:"status"`
	Code      string     `json:"code,omitempty"`
	ExpiresAt *time.Time `json:"expires_at,omitempty"`
}

func handoffPollBodyOf(body handoffPollBody) (string, string, bool) {
	id := strings.TrimSpace(body.RequestID)
	verifier := strings.TrimSpace(body.Verifier)
	if id == "" || verifier == "" {
		return "", "", false
	}
	return id, verifier, true
}

func (s *Server) desktopHandoffPoll(w http.ResponseWriter, r *http.Request) {
	s.initRuntime()
	var body handoffPollBody
	if !decodeCredential(w, r, &body) {
		return
	}
	id, verifier, ok := handoffPollBodyOf(body)
	if !ok {
		http.Error(w, "a desktop sign-in request and verifier are required", http.StatusBadRequest)
		return
	}
	address := s.clientAddress(r)
	if !s.limitRequest(w, "handoff-poll:"+address, limitHandoffPoll) {
		return
	}
	failure := "handoff-fail:" + address
	if !s.settleFailure(w, failure) {
		return
	}
	code, err := newHandoffSecret()
	if err != nil {
		http.Error(w, "could not answer the desktop sign-in: try again", http.StatusInternalServerError)
		return
	}
	result, err := s.handoffs.poll(id, handoffHash(verifier), code)
	if err != nil {
		s.failLimit(failure, limitWrongHandoff)
		http.Error(w, handoffGoneText, http.StatusGone)
		return
	}
	if result.Status == string(handoffApproved) {
		s.limiter.reset(failure)
	}
	writeJSON(w, http.StatusOK, handoffPollAnswer(result))
}

func (s *Server) desktopHandoffCancel(w http.ResponseWriter, r *http.Request) {
	s.initRuntime()
	var body handoffPollBody
	if !decodeCredential(w, r, &body) {
		return
	}
	id, verifier, ok := handoffPollBodyOf(body)
	if !ok {
		http.Error(w, "a desktop sign-in request and verifier are required", http.StatusBadRequest)
		return
	}
	if !s.limitRequest(w, "handoff-cancel:"+s.clientAddress(r), limitHandoffPoll) {
		return
	}
	s.handoffs.cancel(id, handoffHash(verifier))
	writeJSON(w, http.StatusOK, map[string]bool{"cancelled": true})
}

func (s *Server) handoffBrowserAuth(w http.ResponseWriter, r *http.Request) (requestAuth, bool) {
	auth, _ := authOf(r)
	if auth.proof != proofSession || auth.session == nil || auth.caller.Email == "" {
		http.Error(w, "sign in to approve this desktop sign-in", http.StatusUnauthorized)
		return requestAuth{}, false
	}
	return auth, true
}

type handoffRequestIDBody struct {
	RequestID string `json:"request_id"`
}

type handoffInfoAnswer struct {
	Label     string    `json:"label"`
	Status    string    `json:"status"`
	ExpiresAt time.Time `json:"expires_at"`
}

func (s *Server) desktopHandoffInfo(w http.ResponseWriter, r *http.Request) {
	s.initRuntime()
	if _, ok := s.handoffBrowserAuth(w, r); !ok {
		return
	}
	var body handoffRequestIDBody
	if !decodeCredential(w, r, &body) {
		return
	}
	id := strings.TrimSpace(body.RequestID)
	if id == "" {
		http.Error(w, "a desktop sign-in request is required", http.StatusBadRequest)
		return
	}
	if !s.limitRequest(w, "handoff-info:"+s.clientAddress(r), limitHandoffInfo) {
		return
	}
	request, ok := s.handoffs.info(id)
	if !ok {
		http.Error(w, handoffGoneText, http.StatusGone)
		return
	}
	writeJSON(w, http.StatusOK, handoffInfoAnswer{
		Label:     request.Label,
		Status:    string(request.Status),
		ExpiresAt: request.ExpiresAt,
	})
}

type handoffDecisionBody struct {
	RequestID string `json:"request_id"`
	Decision  string `json:"decision"`
}

type handoffDecisionAnswer struct {
	Status string `json:"status"`
}

func (s *Server) desktopHandoffDecision(w http.ResponseWriter, r *http.Request) {
	s.initRuntime()
	auth, ok := s.handoffBrowserAuth(w, r)
	if !ok {
		return
	}
	var body handoffDecisionBody
	if !decodeCredential(w, r, &body) {
		return
	}
	id := strings.TrimSpace(body.RequestID)
	if id == "" || (body.Decision != "approve" && body.Decision != "cancel") {
		http.Error(w, "a desktop sign-in request and approve or cancel decision are required", http.StatusBadRequest)
		return
	}
	address := s.clientAddress(r)
	if !s.limitRequest(w, "handoff-decision:"+address, limitHandoffDecision) ||
		!s.limitRequest(w, "handoff-account:"+accountKey(auth.caller.Email), limitHandoffDecision) {
		return
	}
	status, ok := s.handoffs.decide(id, body.Decision, auth.caller.Email)
	if !ok {
		http.Error(w, handoffGoneText, http.StatusGone)
		return
	}
	writeJSON(w, http.StatusOK, handoffDecisionAnswer{Status: status})
}

type handoffRedeemBody struct {
	RequestID string `json:"request_id"`
	Code      string `json:"code"`
	Verifier  string `json:"verifier"`
}

func handoffRedeemFields(body handoffRedeemBody) (string, string, string, bool) {
	id := strings.TrimSpace(body.RequestID)
	code := strings.TrimSpace(body.Code)
	verifier := strings.TrimSpace(body.Verifier)
	if id == "" || code == "" || verifier == "" {
		return "", "", "", false
	}
	return id, code, verifier, true
}

func (s *Server) desktopHandoffRedeem(w http.ResponseWriter, r *http.Request) {
	s.initRuntime()
	var body handoffRedeemBody
	if !decodeCredential(w, r, &body) {
		return
	}
	id, code, verifier, ok := handoffRedeemFields(body)
	if !ok {
		http.Error(w, "a desktop sign-in request, code and verifier are required", http.StatusBadRequest)
		return
	}
	address := s.clientAddress(r)
	if !s.limitRequest(w, "handoff-redeem:"+address, limitHandoffRedeem) {
		return
	}
	failure := "handoff-fail:" + address
	if !s.settleFailure(w, failure) {
		return
	}
	grant, ok := s.handoffs.redeem(id, code, handoffHash(verifier))
	if !ok {
		s.failLimit(failure, limitWrongHandoff)
		http.Error(w, handoffGoneText, http.StatusGone)
		return
	}
	s.completeHandoffRedeem(w, r, grant, failure)
}

func (s *Server) completeHandoffRedeem(w http.ResponseWriter, r *http.Request, grant handoffGrant, failure string) {
	if s.gate.People == nil {
		http.Error(w, "this install has no book of people yet", http.StatusConflict)
		return
	}
	updated, err := s.gate.People.RecordLogin(grant.Email)
	if err != nil {
		s.refuseHandoffPerson(w, err)
		return
	}
	record, raw, err := s.createSession(updated.Email, sessions.ClientDesktop, grant.Label)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	s.limiter.reset(failure)
	s.setSessionCookie(w, r, raw)
	s.writeSession(w, control.Caller{Admin: updated.Role == people.RoleAdmin, Email: updated.Email}, record, raw)
}

func (s *Server) refuseHandoffPerson(w http.ResponseWriter, err error) {
	var unknown people.ErrUnknown
	var revoked people.ErrRevoked
	var invited people.ErrInvited
	if errors.As(err, &unknown) || errors.As(err, &revoked) || errors.As(err, &invited) {
		http.Error(w, err.Error(), http.StatusForbidden)
		return
	}
	http.Error(w, err.Error(), http.StatusInternalServerError)
}
