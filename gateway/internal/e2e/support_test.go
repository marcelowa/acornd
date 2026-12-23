package e2e

import (
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A browser downloads a support bundle with its session cookie and no Authorization header: claiming
// the fresh install mints the cookie, and the download route accepts it as the proof.
func TestSupportBundleDownloadsWithASessionCookie(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	s := start(t)
	client := &http.Client{Timeout: 60 * time.Second}
	setupRaw, err := os.ReadFile(filepath.Join(s.DataDir, "setup-code"))
	if err != nil {
		t.Fatalf("read setup code: %v", err)
	}
	claimBody, err := json.Marshal(map[string]string{
		"code": strings.TrimSpace(string(setupRaw)), "email": "owner@example.com", "name": "Owner",
		"password": "a long enough password",
	})
	if err != nil {
		t.Fatal(err)
	}
	signIn, err := client.Post(s.Addr+"/api/setup/claim", "application/json", strings.NewReader(string(claimBody)))
	if err != nil {
		t.Fatalf("claim: %v", err)
	}
	body, err := io.ReadAll(signIn.Body)
	_ = signIn.Body.Close()
	if err != nil {
		t.Fatalf("read claim: %v", err)
	}
	if signIn.StatusCode != http.StatusOK {
		t.Fatalf("claim = %d %s", signIn.StatusCode, body)
	}
	var cookie *http.Cookie
	for _, candidate := range signIn.Cookies() {
		if candidate.Name == "acornd_session" {
			cookie = candidate
		}
	}
	if cookie == nil {
		t.Fatal("claim set no session cookie")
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
