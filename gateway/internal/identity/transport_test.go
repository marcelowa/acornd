package identity

import (
	"crypto/tls"
	"net/http/httptest"
	"testing"
)

// The cookie's Secure flag and the passkey rule both ask whether the browser arrived over TLS. A
// plain request, a TLS connection here and the tunnel's forwarded header are the three answers.
func TestOverTLSReadsTheConnectionAndTheProxyHeader(t *testing.T) {
	cases := []struct {
		name  string
		tls   *tls.ConnectionState
		proto string
		want  bool
	}{
		{"plain http", nil, "", false},
		{"tls here", &tls.ConnectionState{}, "", true},
		{"behind a proxy", nil, "https", true},
		{"proxy says http", nil, "http", false},
		{"proxy header with spaces", nil, " https ", true},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			request := httptest.NewRequest("GET", "http://127.0.0.1:7777/", nil)
			request.TLS = test.tls
			if test.proto != "" {
				request.Header.Set("X-Forwarded-Proto", test.proto)
			}
			if got := OverTLS(request); got != test.want {
				t.Errorf("OverTLS = %v, want %v", got, test.want)
			}
		})
	}
}
