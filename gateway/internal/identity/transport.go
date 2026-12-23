// Request transport facts the edge needs to set cookie attributes.
package identity

import (
	"net/http"
	"strings"
)

// OverTLS reports whether the browser reached this run over HTTPS, which is what the cookie's Secure
// attribute is set from. Behind cloudflared the connection here is plain loopback and the proxy is
// the only party that knows, so its X-Forwarded-Proto is read — a client that sets it itself only
// makes its own cookie stricter.
func OverTLS(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	forwarded, _, _ := strings.Cut(r.Header.Get("X-Forwarded-Proto"), ",")
	return strings.EqualFold(strings.TrimSpace(forwarded), "https")
}
