// Baseline HTTP response headers every route carries, and the no-store rule for credential routes.
package httpapi

import (
	"net/http"
	"strings"
)

// contentSecurityPolicy fits the built interface: scripts and styles are same-origin files (React
// sets inline style attributes, so style-src allows inline styles but not inline scripts), fonts
// are local, attachments download through a blob URL, and framing is refused outright. Same-origin
// fetch/SSE is all connect-src needs, and no route opens CORS (plan D7).
const contentSecurityPolicy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; media-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Security-Policy", contentSecurityPolicy)
		if credentialRoute(r.URL.Path) {
			w.Header().Set("Cache-Control", "no-store")
		}
		next.ServeHTTP(w, r)
	})
}

// credentialRoute is every path carrying a login answer, a session token, a password decision or a
// future account credential. A proxy must not cache one (plan D7).
func credentialRoute(path string) bool {
	return path == "/api/session" ||
		strings.HasPrefix(path, "/api/session/") ||
		strings.HasPrefix(path, "/api/setup/claim") ||
		strings.HasPrefix(path, "/api/links/redeem") ||
		strings.HasPrefix(path, "/api/desktop/handoff") ||
		strings.HasPrefix(path, "/api/account/")
}
