// Package protocol is the Go side of the worker wire protocol.
// See docs/adr/0002-layers-and-protocol.md.
package protocol

import "encoding/json"

type WhenBusy string

const (
	// WhenBusyFollowUp places the message when the current run answers.
	WhenBusyFollowUp WhenBusy = "followUp"
	// WhenBusySteer places the message after the current tool round, inside the run.
	WhenBusySteer WhenBusy = "steer"
	// WhenBusyReject fails instead of queueing when the session is busy.
	WhenBusyReject WhenBusy = "reject"
)

type ModelBinding struct {
	Provider      string `json:"provider"`
	ModelID       string `json:"modelId"`
	ThinkingLevel string `json:"thinkingLevel,omitempty"`
	// ThinkingRequested is the level that was asked for when the model could not
	// honour it, so the UI can show why the applied level differs.
	ThinkingRequested string `json:"thinkingRequested,omitempty"`
	Instructions      string `json:"instructions,omitempty"`
	// Definition names an agent definition; empty selects the layered defaults only.
	Definition string `json:"definition,omitempty"`
}

// Author is who wrote a prompt: the address the door proved, the display name the book has for it, and the
// speaker the model is told about it — empty in a room with one person in it (ADR 0032 §7, ADR 0034 §7).
//
// The speaker is decided here rather than in the worker because it is a fact about a room's membership, and
// membership is this install's. A name written into the message is what a guest could type and be believed.
type Author struct {
	Email string `json:"email"`
	Name  string `json:"name,omitempty"`
	// Speaker is what the model reads in front of the words: nothing for a personal room or its admin, and
	// the person's name in a room with somebody else in it.
	Speaker string `json:"speaker,omitempty"`
}

// Command is a request from control to the worker.
type Command struct {
	ID             string `json:"id"`
	Type           string `json:"type"`
	ConversationID string `json:"conversationId,omitempty"`
	// SubmissionID is the queued submission a withdraw command cancels, stringified as on the wire.
	SubmissionID string        `json:"submissionId,omitempty"`
	Agent        *ModelBinding `json:"agent,omitempty"`
	Text         string        `json:"text,omitempty"`
	WhenBusy     WhenBusy      `json:"whenBusy,omitempty"`
	Title        string        `json:"title,omitempty"`
	// Author rides a prompt, a builtin's record, and an abort. Absent when nobody can be named: an install
	// with no admin claimed has no address to attribute words to, and an agent speaks for itself.
	Author *Author `json:"author,omitempty"`
	// No omitempty: `false` is a value here, and omitting it turns a restore into
	// a no-op that still reports success.
	Hidden     bool   `json:"hidden"`
	At         string `json:"at,omitempty"`
	AuthID     string `json:"authId,omitempty"`
	ProviderID string `json:"providerId,omitempty"`
	AuthType   string `json:"authType,omitempty"`
	PromptID   string `json:"promptId,omitempty"`
	Value      string `json:"value,omitempty"`
	Cancelled  bool   `json:"cancelled,omitempty"`
	Action     string `json:"action,omitempty"`
	// Stored attachment ids riding with a prompt.
	Attachments []string `json:"attachments,omitempty"`
	// SecretRequestID answers a tool's secret request; Scope and RestartRequired tell the
	// tool where the value went and whether the sandbox took it. Secrets is the answer to a
	// list request.
	SecretRequestID string       `json:"secretRequestId,omitempty"`
	Secrets         []SecretInfo `json:"secrets"`
	SecretScope     string       `json:"secretScope,omitempty"`
	// SecretAction is "request" or "remove"; omitted means "request", so an older worker that
	// never heard of remove still reads a plain answer the way it always did.
	SecretAction string `json:"secretAction,omitempty"`
	// Queued means the request was persisted to the durable pending queue and the tool
	// should stop; the live value, if any, arrives later in a continuation prompt, never
	// in this answer.
	Queued bool `json:"queued,omitempty"`
	// OneTime marks a queued one-time request's acknowledgement; the literal placeholder
	// is never here, only in the later continuation.
	OneTime bool `json:"oneTime,omitempty"`
	// Removed is the outcome of an approved remove answer; it never implies a restart by
	// itself, which still travels in RestartRequired/RestartKind.
	Removed         bool `json:"removed,omitempty"`
	RestartRequired bool `json:"restartRequired,omitempty"`
	// RestartKind is "worker", "sandbox" or "worker-sandbox" when the answer needs a
	// restart; a refusal is an HTTP 400 error, not a kind. A one-time answer never sets
	// this: it neither stores a value nor restarts anything.
	RestartKind  string        `json:"restartKind,omitempty"`
	Substitution *Substitution `json:"substitution,omitempty"`
	Placeholder  string        `json:"placeholder,omitempty"`
	Format       string        `json:"format,omitempty"`
	// Hosts rides a one-time continuation's allowed hosts; a stored answer has no use for it.
	Hosts  []string `json:"hosts,omitempty"`
	Reason string   `json:"reason,omitempty"`
	// ReplyTo answers a frame that asked control for something. The envelope's ID is the
	// worker pool's, so the frame's own id travels here.
	ReplyTo string `json:"replyTo,omitempty"`
	// Error answers a wake that could not start the sandbox. Empty is success.
	Error string `json:"error,omitempty"`
	// Host file an upload staged; the worker only reads it. Tag names match
	// the worker protocol, which says name, mime, and size.
	TempPath string `json:"tempPath,omitempty"`
	FileName string `json:"name,omitempty"`
	MIME     string `json:"mime,omitempty"`
	FileSize int64  `json:"size,omitempty"`
	// Pages selects the newest-window view on attach/detach (ADR 0042). Absent is
	// the legacy whole transcript the old browser interface reads.
	Pages bool `json:"pages,omitempty"`
	// Entries reads one page before an entry id: Before is the exclusive cursor,
	// Limit defaults to 50 and caps at 100.
	Before string `json:"before,omitempty"`
	Limit  int    `json:"limit,omitempty"`
}

func (c Command) Marshal() ([]byte, error) { return json.Marshal(c) }

// AuthEvent is one step of a provider login: pi-ai's AuthPrompt and AuthEvent, plus
// prompt_cancelled, which the worker sends when the provider resolves a prompt itself (a
// callback server winning the race against a pasted code) so the interface can drop a field
// nobody is waiting on. The gateway carries these opaquely: the kinds are the worker's.
type AuthEvent struct {
	Kind             string       `json:"kind"`
	PromptID         string       `json:"promptId,omitempty"`
	PromptType       string       `json:"promptType,omitempty"`
	Message          string       `json:"message,omitempty"`
	Placeholder      string       `json:"placeholder,omitempty"`
	Options          []AuthOption `json:"options,omitempty"`
	URL              string       `json:"url,omitempty"`
	Links            []AuthLink   `json:"links,omitempty"`
	Instructions     string       `json:"instructions,omitempty"`
	UserCode         string       `json:"userCode,omitempty"`
	VerificationURI  string       `json:"verificationUri,omitempty"`
	IntervalSeconds  int          `json:"intervalSeconds,omitempty"`
	ExpiresInSeconds int          `json:"expiresInSeconds,omitempty"`
	ProviderID       string       `json:"providerId,omitempty"`
}

type AuthOption struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
}

type AuthLink struct {
	URL   string `json:"url"`
	Label string `json:"label,omitempty"`
}

// Substitution says where a substitute engine may replace the placeholder in a request.
type Substitution struct {
	Headers bool `json:"headers"`
	Query   bool `json:"query"`
	Body    bool `json:"body"`
}

// SecretInfo is one secret as the agent may know it: name, description, and how it reaches
// the sandbox. The value is never in this struct.
type SecretInfo struct {
	Name        string   `json:"name"`
	Description string   `json:"description,omitempty"`
	Scope       string   `json:"scope,omitempty"`
	Hosts       []string `json:"hosts,omitempty"`
	Delivery    string   `json:"delivery,omitempty"`
	Status      string   `json:"status,omitempty"`
	// Substitution is present for substitute delivery and omitted on an environment engine.
	Substitution *Substitution `json:"substitution,omitempty"`
	// Placeholder is the effective literal for a substitute engine. The value is never here.
	// Empty for an environment engine, where the variable is the value.
	Placeholder string `json:"placeholder,omitempty"`
	Format      string `json:"format,omitempty"`
}

// SecretEvent is a secret request or its outcome on the stream. It is shown to the user as a
// card; the value travels from the card to the gateway, never through this struct.
//
// Kind is "request", "resolved", "cancelled" or "used". "used" is a conversation-scoped
// status with no name/value, published when a one-time grant is consumed or dropped. Old
// events with no Action/OneTime/Queued mean "request"/false/false, so a client that has not
// heard of the durable queue still reads a plain request the way it always did.
type SecretEvent struct {
	Kind           string `json:"kind"`
	RequestID      string `json:"requestId"`
	ConversationID string `json:"conversationId,omitempty"`
	// ToolCallID is the model's tool call that asked, which is where the transcript shows the card.
	ToolCallID string `json:"toolCallId,omitempty"`
	// Action is "request" or "remove"; omitted means "request".
	Action      string   `json:"action,omitempty"`
	Name        string   `json:"name,omitempty"`
	Description string   `json:"description,omitempty"`
	Hosts       []string `json:"hosts,omitempty"`
	// Scope is the backing entry's scope for a request or a remove: the workspace entry's
	// scope, or the global entry's scope when no workspace entry exists.
	Scope string `json:"scope,omitempty"`
	// RevealsGlobal is set on a remove when a workspace override is removed and a global
	// entry with the same name applies afterward.
	RevealsGlobal bool `json:"revealsGlobal,omitempty"`
	// Queued marks a durable pending request persisted before the tool was acknowledged;
	// it waits with no TTL until answered, cancelled, stopped, hidden or purged.
	Queued bool `json:"queued,omitempty"`
	// OneTime marks a request or its outcome as a one-time value: never stored, single-use,
	// delivered by a later continuation rather than this event.
	OneTime bool `json:"oneTime,omitempty"`
	// Active is set on a one-time "resolved" event: a live single-use grant now exists.
	// Never set together with RestartRequired/RestartKind.
	Active bool `json:"active,omitempty"`
	// Removed is set on a remove's "resolved" event; the entry's vault value is already
	// gone, independent of whether a restart is also required.
	Removed         bool          `json:"removed,omitempty"`
	Substitution    *Substitution `json:"substitution,omitempty"`
	Placeholder     string        `json:"placeholder,omitempty"`
	Format          string        `json:"format,omitempty"`
	Existing        bool          `json:"existing,omitempty"`
	RestartRequired bool          `json:"restartRequired,omitempty"`
	// RestartKind is "worker", "sandbox" or "worker-sandbox"; a one-time event never sets it.
	RestartKind string `json:"restartKind,omitempty"`
	Reason      string `json:"reason,omitempty"`
}

// Frame is an unprompted message from the worker to control.
type Frame struct {
	Type           string          `json:"type"`
	ID             string          `json:"id,omitempty"`
	OK             bool            `json:"ok,omitempty"`
	Error          string          `json:"error,omitempty"`
	Data           json.RawMessage `json:"data,omitempty"`
	ConversationID string          `json:"conversationId,omitempty"`
	Seq            int64           `json:"seq,omitempty"`
	Value          json.RawMessage `json:"value,omitempty"`
	// Pages marks a view frame as the newest window only (ADR 0042). Legacy
	// whole-transcript frames omit it.
	Pages        bool   `json:"pages,omitempty"`
	SubmissionID string `json:"submissionId,omitempty"`
	Status       string `json:"status,omitempty"`
	// Our own annotation on a view frame: the worker's documents are not mounted in
	// durable's view, so anything of ours travels beside the value.
	Acornd json.RawMessage `json:"acornd,omitempty"`
	AuthID string          `json:"authId,omitempty"`
	Event  *AuthEvent      `json:"event,omitempty"`
	// A tool's secret request: the worker asks; the gateway answers with a command.
	// Action is "request" or "remove"; omitted means "request". OneTime is only meaningful
	// with a request.
	ToolCallID   string        `json:"toolCallId,omitempty"`
	Action       string        `json:"action,omitempty"`
	OneTime      bool          `json:"oneTime,omitempty"`
	Name         string        `json:"name,omitempty"`
	Description  string        `json:"description,omitempty"`
	Hosts        []string      `json:"hosts,omitempty"`
	Substitution *Substitution `json:"substitution,omitempty"`
	Placeholder  string        `json:"placeholder,omitempty"`
	Format       string        `json:"format,omitempty"`
	// Secret carries a tool's secret request or its outcome to the interface.
	Secret *SecretEvent `json:"secret,omitempty"`
}

// LayerTrace records which layer contributed what, so a resolved agent can be
// explained rather than guessed at. Contributes stays raw: it is the layer's
// own contribution document, not a normalized form.
type LayerTrace struct {
	Layer       string          `json:"layer"`
	Path        string          `json:"path"`
	Contributes json.RawMessage `json:"contributes,omitempty"`
}

// Guard denies a tool call when its matcher matches. A guard can only deny, never allow.
type Guard struct {
	Tool    string `json:"tool"`
	Arg     string `json:"arg"`
	Pattern string `json:"pattern,omitempty"`
	Outside bool   `json:"outside,omitempty"`
	Reason  string `json:"reason"`
}

// ResolvedAgent is one agent after the overlay folded global, workspace, and
// definition layers together.
type ResolvedAgent struct {
	Name         string       `json:"name"`
	Description  string       `json:"description,omitempty"`
	Source       string       `json:"source,omitempty"`
	Model        string       `json:"model,omitempty"`
	Thinking     string       `json:"thinking,omitempty"`
	Instructions string       `json:"instructions,omitempty"`
	Skills       []string     `json:"skills"`
	AllowTools   []string     `json:"allowTools,omitempty"`
	DenyTools    []string     `json:"denyTools,omitempty"`
	Guards       []Guard      `json:"guards,omitempty"`
	Layers       []LayerTrace `json:"layers"`
}

// AgentSummary is one selectable definition.
type AgentSummary struct {
	Name        string        `json:"name"`
	Description string        `json:"description,omitempty"`
	Source      string        `json:"source"`
	Layer       string        `json:"layer"`
	Resolved    ResolvedAgent `json:"resolved"`
}

// SkillSummary is one discovered skill, for the picker and the explain view.
type SkillSummary struct {
	Name        string `json:"name"`
	Description string `json:"description"`
}

// AgentsData is the worker's overlay catalog.
type AgentsData struct {
	Defaults []LayerTrace   `json:"defaults"`
	Skills   []SkillSummary `json:"skills"`
	Agents   []AgentSummary `json:"agents"`
}

// ModelInfo is one model available under an authenticated provider.
type ModelInfo struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	ContextWindow int    `json:"contextWindow,omitempty"`
	// ThinkingLevels are the levels this model actually supports; ["off"] means
	// it cannot reason at all, so the UI never offers a level that is a lie.
	ThinkingLevels []string `json:"thinkingLevels,omitempty"`
}

// ConversationInfo is one conversation as the worker lists it. The id is the
// harness's own, stringified, and is opaque to this layer.
type ConversationInfo struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Root  bool   `json:"root"`
	// Hidden conversations are tombstoned, not deleted: storage is append-only,
	// so the UI filters them and can always bring one back.
	Hidden bool `json:"hidden,omitempty"`
	// Running is read from committed state, so a run that survived a restart still
	// reports as running and a background run is never invisible. It stays true while a
	// run is live even when nothing has moved for a while: the interface decides how old
	// is too old to keep pulsing a dot, but a quiet run is still one that can be stopped.
	Running bool `json:"running,omitempty"`
	// LastEntryID is the client's unread cursor.
	LastEntryID string `json:"lastEntryId,omitempty"`
	// UpdatedAt is last activity, Unix milliseconds: the newest entry's own
	// message timestamp. Zero when the conversation has no entries yet, which
	// the rail renders flat rather than as an activity that never happened.
	UpdatedAt int64 `json:"updatedAt,omitempty"`
	// Committed spend, so an unattended run is never invisible in cost.
	Tokens float64 `json:"tokens,omitempty"`
	Cost   float64 `json:"cost,omitempty"`
	// Parent is set when another conversation created this one, which is what makes
	// it a subagent rather than a peer.
	Parent string `json:"parent,omitempty"`
	// Children are the conversations this one created.
	Children []string `json:"children,omitempty"`
	// Model and Thinking are what the conversation actually runs, read from its
	// stored configuration. A subagent is configured by its creator, so this is the
	// only accurate source for it.
	Model    string `json:"model,omitempty"`
	Thinking string `json:"thinking,omitempty"`
	// CreatedBy is set when a conversation created this one without owning it: a peer,
	// which appears in the rail and therefore needs to say where it came from.
	CreatedBy string `json:"createdBy,omitempty"`
}

// ProviderInfo is one model provider and its auth state.
type ProviderInfo struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	Authenticated bool   `json:"authenticated"`
	Source        string `json:"source,omitempty"`
	// How this install authenticated, when it did: key or sign-in.
	AuthType string `json:"authType,omitempty"`
	// Login methods the provider offers: empty is ambient-only, nothing to type.
	AuthTypes []string    `json:"authTypes,omitempty"`
	Models    []ModelInfo `json:"models"`
}

// Capabilities reports optional worker features so the UI never assumes.
type Capabilities struct {
	Steer     bool   `json:"steer"`
	Subagents bool   `json:"subagents"`
	Sandbox   string `json:"sandbox"`
}

// Describe is the worker's self-report.
type Describe struct {
	Provider     string         `json:"provider"`
	Workdir      string         `json:"workdir"`
	Providers    []ProviderInfo `json:"providers"`
	Capabilities Capabilities   `json:"capabilities"`
}
