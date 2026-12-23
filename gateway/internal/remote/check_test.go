package remote

import (
	"context"
	"crypto/tls"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// host is a fake public hostname: it answers one status and redirect location over TLS. The real check refuses
// anything but https, so the fake edge speaks TLS too; the client skips verification because the certificate is
// made here and thrown away with the server.
func host(t *testing.T, status int, location string) (*http.Client, string) {
	t.Helper()
	client := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}}
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if location != "" {
			w.Header().Set("Location", location)
		}
		w.WriteHeader(status)
	}))
	t.Cleanup(server.Close)
	return client, strings.TrimPrefix(server.URL, "https://")
}

// This acornd answering on its own public hostname is what the check expects now: the login page (200) or its
// API refusing an anonymous call (401) both prove traffic reaches the gateway, with Cloudflare only carrying it.
func TestThisAcorndAnsweringIsOK(t *testing.T) {
	for _, status := range []int{http.StatusOK, http.StatusUnauthorized} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			client, address := host(t, status, "")
			report := CheckDoor(context.Background(), client, address)
			if !report.OK {
				t.Fatalf("this acornd answering %d reported %+v", status, report)
			}
			if report.Status != status {
				t.Errorf("status = %d, want %d", report.Status, status)
			}
			if !strings.Contains(report.Detail, "acornd") || !strings.Contains(report.Detail, "sign-in") {
				t.Errorf("the sentence does not say what answered: %q", report.Detail)
			}
		})
	}
}

// A redirect to a Cloudflare Access login is the old door still standing in front: the request must reach
// acornd's own sign-in instead.
func TestARedirectToCloudflareAccessIsAFailure(t *testing.T) {
	client, address := host(t, http.StatusFound, "https://acornd.cloudflareaccess.com/cdn-cgi/access/login?kid=x")
	report := CheckDoor(context.Background(), client, address)
	if report.OK {
		t.Fatalf("a Cloudflare Access redirect counted as this acornd: %+v", report)
	}
	if report.Status != http.StatusFound {
		t.Errorf("status = %d, want 302", report.Status)
	}
	for _, want := range []string{"Cloudflare Access", "acornd.cloudflareaccess.com", "Access application"} {
		if !strings.Contains(report.Detail, want) {
			t.Errorf("the sentence does not name %q: %q", want, report.Detail)
		}
	}
}

// Any redirect is not acornd answering: the check says where it went instead.
func TestARedirectElsewhereIsAFailure(t *testing.T) {
	client, address := host(t, http.StatusMovedPermanently, "https://somewhere.example/login")
	report := CheckDoor(context.Background(), client, address)
	if report.OK {
		t.Fatalf("a redirect counted as this acornd: %+v", report)
	}
	if !strings.Contains(report.Detail, "redirected") || !strings.Contains(report.Detail, "somewhere.example") {
		t.Errorf("the sentence does not say where the redirect went: %q", report.Detail)
	}
}

// A server error is not a working public URL.
func TestAnErrorStatusIsAFailure(t *testing.T) {
	client, address := host(t, http.StatusBadGateway, "")
	report := CheckDoor(context.Background(), client, address)
	if report.OK {
		t.Fatalf("a 502 counted as this acornd: %+v", report)
	}
	if !strings.Contains(report.Detail, "502") {
		t.Errorf("the sentence does not name the status: %q", report.Detail)
	}
}

// No hostname is the state of an install that never made the tunnel, and the answer says what to do rather than
// pretending a check happened.
func TestAnInstallWithNoHostnameSaysSo(t *testing.T) {
	report := CheckDoor(context.Background(), nil, "")
	if report.OK || !strings.Contains(report.Detail, "no hostname") {
		t.Errorf("the report says %+v", report)
	}
}

// A hostname that does not answer is a failure with the reason, not a panic and not a pass.
func TestAHostnameThatDoesNotAnswerIsRefused(t *testing.T) {
	report := CheckDoor(context.Background(), &http.Client{}, "127.0.0.1:1")
	if report.OK {
		t.Fatalf("an unreachable hostname counted: %+v", report)
	}
	if !strings.Contains(report.Detail, "did not answer") {
		t.Errorf("the sentence does not say what happened: %q", report.Detail)
	}
}

// The helper predicates handle malformed input without panicking or claiming a login domain.
func TestTheCheckHelpersHandleOddInput(t *testing.T) {
	for _, location := range []string{"", "://bad", "https://other.example/login"} {
		if pointsAtAccessLogin(location) {
			t.Errorf("%q counted as an Access login", location)
		}
	}
	if !pointsAtAccessLogin("https://team.cloudflareaccess.com/login") {
		t.Error("an Access login domain did not count")
	}
	if got := trimURL("://bad"); got != "://bad" {
		t.Errorf("trimURL kept a malformed URL as %q", got)
	}
	if got := shortError(io.ErrUnexpectedEOF); got != io.ErrUnexpectedEOF.Error() {
		t.Errorf("shortError = %q", got)
	}
	report := CheckDoor(context.Background(), &http.Client{}, "bad\x7fhost")
	if report.OK || !strings.Contains(report.Detail, "not a URL") {
		t.Errorf("a malformed hostname reported %+v", report)
	}
}
