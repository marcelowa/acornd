package e2e

import (
	"compress/gzip"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/identity"
)

// A browser downloads a support bundle with its session cookie and no Authorization header: the
// sign-in route mints the cookie, and the download route accepts it as the proof.
func TestSupportBundleDownloadsWithASessionCookie(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	s := start(t)
	client := &http.Client{Timeout: 60 * time.Second}

	signIn, err := client.Post(s.Addr+"/api/session", "application/json",
		strings.NewReader(`{"secret":"`+s.token()+`"}`))
	if err != nil {
		t.Fatalf("sign in: %v", err)
	}
	body, err := io.ReadAll(signIn.Body)
	_ = signIn.Body.Close()
	if err != nil {
		t.Fatalf("read sign-in: %v", err)
	}
	if signIn.StatusCode != http.StatusOK {
		t.Fatalf("sign in = %d %s", signIn.StatusCode, body)
	}
	var cookie *http.Cookie
	for _, candidate := range signIn.Cookies() {
		if candidate.Name == identity.SessionCookie {
			cookie = candidate
		}
	}
	if cookie == nil {
		t.Fatal("sign in set no session cookie")
	}

	request, err := http.NewRequest(http.MethodGet, s.Addr+"/api/workspaces/personal/support/bundle", nil)
	if err != nil {
		t.Fatal(err)
	}
	request.AddCookie(cookie)
	response, err := client.Do(request)
	if err != nil {
		t.Fatalf("GET support bundle: %v", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(response.Body)
		t.Fatalf("GET support bundle = %d %s", response.StatusCode, body)
	}
	if got := response.Header.Get("Content-Type"); got != "application/gzip" {
		t.Errorf("content-type = %q, want application/gzip", got)
	}
	if got := response.Header.Get("Content-Disposition"); !strings.Contains(got, `attachment; filename="acornd-support-personal-`) {
		t.Errorf("content-disposition = %q", got)
	}
	archive, err := gzip.NewReader(response.Body)
	if err != nil {
		t.Fatalf("bundle is not gzip: %v", err)
	}
	defer func() { _ = archive.Close() }()
	raw, err := io.ReadAll(archive)
	if err != nil {
		t.Fatalf("read bundle: %v", err)
	}
	if len(raw) == 0 {
		t.Error("support bundle is empty")
	}
}
