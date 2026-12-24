// the route table, grouped by resource
//
// Part of the httpapi package. The layer table is in ADR 0002: this is the transport edge,
// and it forwards frames it does not interpret.
package httpapi

import (
	"net/http"
	"strings"
)

func (s *Server) Handler() http.Handler {
	s.initRuntime()
	mux := http.NewServeMux()
	// A conversation is addressed under the workspace it belongs to, because ids are only
	// unique inside a workspace's storage. The earlier paths without a workspace mean the
	// general one, so existing links and scripts keep working.
	for _, base := range []string{"/api/workspaces/{ws}", "/api"} {
		s.conversationRoutes(mux, base)
	}
	// Install-wide defaults: no workspace in the path, because the point of them is that they
	// are not any one workspace's.
	// Install-wide decisions are the admin's, and they say so in the table rather than in each handler: a
	// reader can see at a glance which routes are about a workspace and which are about the install.
	mux.HandleFunc("POST /api/defaults/model", s.admin(s.setInstallDefaultModel))
	mux.HandleFunc("POST /api/defaults/thinking", s.admin(s.setInstallDefaultThinking))
	mux.HandleFunc("POST /api/defaults/agent", s.admin(s.setInstallDefaultAgent))

	mux.HandleFunc("GET /healthz", s.health)
	s.sessionRoutes(mux)
	s.desktopHandoffRoutes(mux)
	s.accountRoutes(mux)
	s.linkRoutes(mux)
	s.updateRoutes(mux)
	s.secretRoutes(mux)
	s.workspaceRoutes(mux)
	s.peopleRoutes(mux)
	s.pageRoutes(mux)
	s.nextRedirects(mux)
	// The built interface: files are served as themselves, missing assets stay 404, and every
	// other non-API path gets the document so client-side routes survive a reload or shared link.
	mux.Handle("GET /", noCache(http.HandlerFunc(s.frontend)))

	// The door is in front of everything, which is what makes "no path reaches a handler unproven" true
	// by construction rather than by each handler remembering. Setup is a state of the same door: the
	// routes that have to answer without a proof are named in one place, and admit decides per request
	// which ones they are (ADR 0036 §3).
	if s.gate.mode() != modeOpen {
		return securityHeaders(s.admit(mux))
	}
	return securityHeaders(mux)
}

// conversationRoutes is everything scoped to one conversation, under a base path. Two bases are
// registered: the workspace-scoped one, and the older one that means the caller's own workspace.
func (s *Server) conversationRoutes(mux *http.ServeMux, base string) {
	mux.HandleFunc("GET "+base+"/state", s.state)
	mux.HandleFunc("GET "+base+"/status", s.workspaceStatus)
	mux.HandleFunc("GET "+base+"/stream", s.stream)
	mux.HandleFunc("GET "+base+"/conversations", s.conversations)
	mux.HandleFunc("POST "+base+"/conversations", s.createConversation)
	mux.HandleFunc("POST "+base+"/conversations/{id}/select", s.selectConversation)
	mux.HandleFunc("POST "+base+"/conversations/{id}/rename", s.renameConversation)
	mux.HandleFunc("POST "+base+"/conversations/{id}/hide", s.hideConversation)
	mux.HandleFunc("POST "+base+"/conversations/{id}/fork", s.forkConversation)
	mux.HandleFunc("POST "+base+"/conversations/{id}/compact", s.compactConversation)
	mux.HandleFunc("POST "+base+"/conversations/{id}/compact-preview", s.compactPreview)
	mux.HandleFunc("POST "+base+"/conversations/{id}/messages", s.messages)
	mux.HandleFunc("POST "+base+"/conversations/{id}/draft", s.draft)
	mux.HandleFunc("POST "+base+"/attachments", s.attachments)
	mux.HandleFunc("POST "+base+"/conversations/{id}/abort", s.abort)
	mux.HandleFunc("POST "+base+"/conversations/{id}/inbox/{submissionId}/withdraw", s.withdrawSubmission)
	mux.HandleFunc("POST "+base+"/conversations/{id}/agent", s.agent)
	mux.HandleFunc("GET "+base+"/conversations/{id}/policy", s.policy)
	mux.HandleFunc("GET "+base+"/conversations/{id}/messages", s.messagesDoc)
	mux.HandleFunc("GET "+base+"/conversations/{id}/entries", s.conversationEntries)
	mux.HandleFunc("GET "+base+"/agents", s.agents)
	mux.HandleFunc("GET "+base+"/commands", s.commands)
	mux.HandleFunc("POST "+base+"/agents/reload", s.reload)
	mux.HandleFunc("GET "+base+"/usage", s.usage)
	// A provider key is the install's, spent by everyone: adding or removing one is the admin's.
	mux.HandleFunc("POST "+base+"/providers/login", s.admin(s.login))
	mux.HandleFunc("POST "+base+"/providers/logout", s.admin(s.logout))
	mux.HandleFunc("POST "+base+"/providers/refresh", s.admin(s.refresh))
	mux.HandleFunc("POST "+base+"/auth/answer", s.authAnswer)
	mux.HandleFunc("POST "+base+"/auth/cancel", s.authCancel)
	mux.HandleFunc("POST "+base+"/default-model", s.setDefaultModel)
	mux.HandleFunc("POST "+base+"/default-thinking", s.setDefaultThinking)
	mux.HandleFunc("POST "+base+"/default-agent", s.setDefaultAgent)
}

func (s *Server) updateRoutes(mux *http.ServeMux) {
	// Replacing the binary is the admin's: a person who could restart the gateway could take the install
	// down for everybody, which is not a workspace-sized decision.
	mux.HandleFunc("GET /api/update/status", s.admin(s.updateStatus))
	// The remote-access screen: what the install recorded, what a pasted token can see, the apply that makes
	// Cloudflare carry traffic to this console, and the press that restarts the console so the tunnel starts.
	// All of them are the install's own business, and the token they take is used and dropped (ADR 0033 §4,
	// ADR 0036 §6).
	mux.HandleFunc("GET /api/remote", s.admin(s.remoteStatus))
	mux.HandleFunc("POST /api/remote/preview", s.admin(s.remotePreview))
	mux.HandleFunc("POST /api/remote/apply", s.admin(s.sensitive(s.remoteApply)))
	mux.HandleFunc("POST /api/remote/enable", s.admin(s.sensitive(s.remoteEnable)))
	mux.HandleFunc("POST /api/remote/check", s.admin(s.remoteCheck))
	// What a provider's key may be spent on, and the catalog it is chosen from: the install's own business.
	mux.HandleFunc("GET /api/providers/allowlist", s.admin(s.providerAllowlist))
	mux.HandleFunc("PUT /api/providers/allowlist", s.admin(s.setProviderAllowlist))
	mux.HandleFunc("GET /api/providers/catalog", s.admin(s.providerCatalog))
	mux.HandleFunc("GET /api/update/releases", s.admin(s.updateReleases))
	mux.HandleFunc("GET /api/update/releases/{tag}", s.admin(s.updateRelease))
	mux.HandleFunc("GET /api/update/notes", s.admin(s.updateNotes))
	mux.HandleFunc("POST /api/update/check", s.admin(s.updateCheck))
	mux.HandleFunc("POST /api/update/apply", s.admin(s.sensitive(s.updateApply)))
	mux.HandleFunc("POST /api/update/restart", s.admin(s.sensitive(s.updateRestart)))
	mux.HandleFunc("POST /api/update/rollback", s.admin(s.sensitive(s.updateRollback)))
	mux.HandleFunc("POST /api/update/settings", s.admin(s.updateSettings))
}

// secretRoutes: install-wide entries at /api/secrets, a workspace's own under the workspace.
// Values go in and never come back out.
func (s *Server) secretRoutes(mux *http.ServeMux) {
	// A global secret reaches every workspace, so it is the admin's; a workspace's own secret is its
	// members', and is routed by the workspace below.
	mux.HandleFunc("GET /api/secrets", s.admin(s.secretListGlobal))
	mux.HandleFunc("POST /api/secrets", s.admin(s.secretPutGlobal))
	mux.HandleFunc("POST /api/secrets/{name}/rotate", s.admin(s.secretRotateGlobal))
	mux.HandleFunc("DELETE /api/secrets/{name}", s.admin(s.secretDeleteGlobal))
	mux.HandleFunc("GET /api/workspaces/{ws}/secrets", s.secretListWorkspace)
	mux.HandleFunc("POST /api/workspaces/{ws}/secrets", s.secretPutWorkspace)
	mux.HandleFunc("POST /api/workspaces/{ws}/conversations/{id}/secrets/{request}", s.secretRequestAnswer)
	mux.HandleFunc("POST /api/workspaces/{ws}/secrets/{name}/rotate", s.secretRotateWorkspace)
	mux.HandleFunc("DELETE /api/workspaces/{ws}/secrets/{name}", s.secretDeleteWorkspace)
}

func (s *Server) workspaceRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/workspaces", s.workspaceList)
	// The Runs window asks across workspaces: started rooms only, filtered by membership like
	// the workspace list, and never starting a workspace just to answer.
	mux.HandleFunc("GET /api/runs", s.runningRuns)
	// Making and re-making a workspace is the install's own business: creation becomes a member's when
	// `can_create` is wired, and not before. Forgetting one is the room's owner's, not the install's: owning
	// the machine does not mean reading, or ending, somebody's room (ADR 0034 §3, §6).
	mux.HandleFunc("POST /api/workspaces", s.sensitive(s.workspaceCreate))
	mux.HandleFunc("POST /api/workspaces/{ws}/update", s.admin(s.sensitive(s.workspaceUpdate)))
	mux.HandleFunc("POST /api/workspaces/{ws}/remove", s.sensitive(s.workspaceRemove))
	// A room's members: its owner invites and removes, and a guest may leave. The book is the edge's, so the
	// address is checked against people.json here and not in control (ADR 0002).
	mux.HandleFunc("POST /api/workspaces/{ws}/members", s.addMember)
	mux.HandleFunc("DELETE /api/workspaces/{ws}/members/{email}", s.removeMember)
	// A support bundle carries the machine's cgroups and logs, so it is the room owner's
	// or the install admin's act. Control checks it: a guest can read the room, not the host.
	mux.HandleFunc("GET /api/workspaces/{ws}/support/preview", s.supportPreview)
	mux.HandleFunc("GET /api/workspaces/{ws}/support/bundle", s.supportBundle)
}

// pageRoutes are the interface's own screens: /c/<workspace>/<conversation> is a conversation,
// /w/<workspace> is a workspace with whichever conversation it lands on. Registered explicitly
// so a reload and a shared link land there even when a name contains a dot; the root handler
// covers the rest of the client routes.
//
// /setup is a page for the same reason every other one is: `acornd start` prints it with the code
// in the query, and the browser has to load the document that draws the claim form before it holds
// a cookie. The page carries nothing of the install; the claim route behind it does (ADR 0036 §3).
func (s *Server) pageRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /c", s.page)
	mux.HandleFunc("GET /c/{ws}/{id}", s.page)
	mux.HandleFunc("GET /c/{id}", s.page)
	mux.HandleFunc("GET /w/{ws}", s.page)
	mux.HandleFunc("GET /update", s.page)
	mux.HandleFunc("GET /update/{tag}", s.page)
	mux.HandleFunc("GET /desktop/connect", s.page)
	mux.HandleFunc("GET /desktop/connect/", s.page)
	mux.HandleFunc("GET /setup", s.page)
	mux.HandleFunc("GET /setup/", s.page)
	mux.HandleFunc("GET /setup/{step}", s.page)
	mux.HandleFunc("GET /invite", s.page)
	mux.HandleFunc("GET /invite/", s.page)
	mux.HandleFunc("GET /reset", s.page)
	mux.HandleFunc("GET /reset/", s.page)
	mux.HandleFunc("GET /settings", s.page)
	mux.HandleFunc("GET /settings/", s.page)
	mux.HandleFunc("GET /workspaces", s.page)
	mux.HandleFunc("GET /runs", s.page)
	mux.HandleFunc("GET /gateways", s.page)
	mux.HandleFunc("GET /sessions", s.page)
	mux.HandleFunc("GET /inspector", s.page)
}

// nextRedirects keeps old /next links working now the interface is served at `/`.
func (s *Server) nextRedirects(mux *http.ServeMux) {
	redirect := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rest := strings.TrimPrefix(r.URL.Path, "/next")
		// A path beginning with // or /\ would be a scheme-relative URL in Location, so strip
		// every leading slash or backslash before redirecting: /next can only leave for a path
		// on this server.
		target := "/" + strings.TrimLeft(rest, "/\\")
		if r.URL.RawQuery != "" {
			target += "?" + r.URL.RawQuery
		}
		// target is a path on this server: the leading slashes and backslashes that could make
		// it scheme-relative were stripped above, and the query cannot change the host.
		// #nosec G710 -- redirect target is normalized to a single-slash path on this host.
		http.Redirect(w, r, target, http.StatusMovedPermanently)
	})
	mux.Handle("GET /next", redirect)
	mux.Handle("GET /next/", redirect)
}
