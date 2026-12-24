package httpapi

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/marcelowa/acornd/gateway/internal/control"
	"github.com/marcelowa/acornd/gateway/internal/identity"
	"github.com/marcelowa/acornd/gateway/internal/layout"
	"github.com/marcelowa/acornd/gateway/internal/people"
	"github.com/marcelowa/acornd/gateway/internal/sessions"
)

// interfaceBuild is the new frontend with a distinct document and asset, so an answer says which
// build served it.
func interfaceBuild() fstest.MapFS {
	return fstest.MapFS{
		"index.html":    &fstest.MapFile{Data: []byte("<!doctype html><html data-build=\"frontend\"></html>")},
		"assets/app.js": &fstest.MapFile{Data: []byte("console.log('frontend')")},
		"favicon.svg":   &fstest.MapFile{Data: []byte("<svg></svg>")},
	}
}

func buildHandler(t *testing.T, gate Gate) http.Handler {
	t.Helper()
	return New(nil, interfaceBuild(), nil, gate).Handler()
}

// The frontend build answers its document, files, explicit page routes, and unknown app paths
// with the document, while missing files with extensions stay 404.
func TestFrontendServesItsDocumentAssetsAndAppRoutes(t *testing.T) {
	handler := buildHandler(t, Gate{})
	cases := []struct {
		path string
		kind string
	}{
		{"/", "root document"},
		{"/settings", "settings route"},
		{"/settings/general", "settings pane route"},
		{"/workspaces", "workspaces route"},
		{"/runs", "runs route"},
		{"/gateways", "gateways route"},
		{"/setup", "setup route"},
		{"/setup/code", "setup step route"},
		{"/invite", "invite link route"},
		{"/reset", "reset link route"},
		{"/c", "console route"},
		{"/c/personal", "workspace console route"},
		{"/c/personal/abc", "conversation route"},
		{"/w/personal", "workspace route"},
		{"/sessions", "sessions route"},
		{"/inspector", "inspector route"},
		{"/update", "update route"},
		{"/update/v1.2.3", "release route"},
		{"/some/client/route", "SPA fallback route"},
	}
	for _, test := range cases {
		t.Run(test.path, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			handler.ServeHTTP(recorder, mustRequest(t, http.MethodGet, test.path))
			if recorder.Code != http.StatusOK {
				t.Fatalf("%s = %d, want 200 (%s)", test.kind, recorder.Code, recorder.Body.String())
			}
			if !strings.Contains(recorder.Body.String(), "data-build=\"frontend\"") {
				t.Errorf("%s = %q, want the frontend document", test.kind, recorder.Body.String())
			}
			if cache := recorder.Header().Get("Cache-Control"); !strings.Contains(cache, "no-cache") {
				t.Errorf("%s cache-control = %q, want no-cache", test.kind, cache)
			}
		})
	}
}

// A build file is served as itself instead of the document.
func TestFrontendServesItsAssets(t *testing.T) {
	handler := buildHandler(t, Gate{})
	for path, want := range map[string]string{
		"/assets/app.js": "console.log('frontend')",
		"/favicon.svg":   "<svg></svg>",
	} {
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, mustRequest(t, http.MethodGet, path))
		if recorder.Code != http.StatusOK {
			t.Errorf("%s = %d, want 200", path, recorder.Code)
		}
		if !strings.Contains(recorder.Body.String(), want) {
			t.Errorf("%s = %q, want %q", path, recorder.Body.String(), want)
		}
		if strings.Contains(recorder.Body.String(), "data-build") {
			t.Errorf("%s answered the document", path)
		}
	}
}

// A file that is not in the build is a 404 when its path names an extension: answering the
// document with 200 would turn a stale asset URL into an app that silently fails to load.
func TestMissingAssetsAreA404NotTheDocument(t *testing.T) {
	handler := buildHandler(t, Gate{})
	for _, path := range []string{"/assets/missing.js", "/favicon.ico", "/styles.css", "/api/missing"} {
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, mustRequest(t, http.MethodGet, path))
		if recorder.Code != http.StatusNotFound {
			t.Errorf("%s = %d, want 404", path, recorder.Code)
		}
		if strings.Contains(recorder.Body.String(), "data-build=\"frontend\"") {
			t.Errorf("%s answered the frontend document", path)
		}
	}
}

// Old /next links redirect to the same path at `/`, keeping the query.
func TestNextLinksRedirectToRoot(t *testing.T) {
	handler := buildHandler(t, Gate{})
	cases := map[string]string{
		"/next":                          "/",
		"/next/":                         "/",
		"/next/settings":                 "/settings",
		"/next/settings?workspace=house": "/settings?workspace=house",
		"/next/assets/app.js":            "/assets/app.js",
		"/next/setup/code":               "/setup/code",
	}
	for path, want := range cases {
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, mustRequest(t, http.MethodGet, path))
		if recorder.Code != http.StatusMovedPermanently {
			t.Errorf("GET %s = %d, want 301", path, recorder.Code)
		}
		if got := recorder.Header().Get("Location"); got != want {
			t.Errorf("GET %s Location = %q, want %q", path, got, want)
		}
	}
}

// A /next link cannot become a scheme-relative redirect to another host.
func TestNextRedirectsStayOnThisHost(t *testing.T) {
	handler := buildHandler(t, Gate{})
	for _, path := range []string{"/next//evil.example", `/next/\evil.example`} {
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, mustRequest(t, http.MethodGet, path))
		if recorder.Code < 300 || recorder.Code >= 400 {
			t.Errorf("GET %s = %d, want a redirect", path, recorder.Code)
		}
		location := recorder.Header().Get("Location")
		if !strings.HasPrefix(location, "/") || strings.HasPrefix(location, "//") || strings.HasPrefix(location, `/\`) {
			t.Errorf("GET %s Location = %q, want a path on this server", path, location)
		}
	}
}

// The frontend is a static document, so it loads before a proof; the API behind it stays closed
// in both setup and door modes.
func TestTheFrontendIsPublicWhileTheAPINeedsProof(t *testing.T) {
	for _, test := range []struct {
		name   string
		people func(*testing.T) *people.Book
	}{
		{"setup mode", book},
		{"door mode", claimed},
	} {
		t.Run(test.name, func(t *testing.T) {
			handler := buildHandler(t, Gate{
				Door:   stubDoor{err: errors.New("no install token in the Authorization header")},
				People: test.people(t),
			})
			for _, path := range []string{"/", "/settings/general", "/sessions"} {
				recorder := httptest.NewRecorder()
				handler.ServeHTTP(recorder, mustRequest(t, http.MethodGet, path))
				if recorder.Code != http.StatusOK {
					t.Errorf("GET %s = %d, want 200", path, recorder.Code)
				}
			}
			recorder := httptest.NewRecorder()
			handler.ServeHTTP(recorder, mustRequest(t, http.MethodGet, "/api/state"))
			if recorder.Code != http.StatusUnauthorized {
				t.Errorf("GET /api/state = %d, want 401", recorder.Code)
			}
		})
	}
}

// Session cookies are the browser's proof on API routes, including the support bundle route: the
// cookie reaches the workspace lookup rather than the door's refusal.
func TestSupportBundleRouteAcceptsTheSessionCookie(t *testing.T) {
	console := newConsole(t)
	book, err := people.Open(layout.People(console.dir))
	if err != nil {
		t.Fatalf("book: %v", err)
	}
	if _, err := book.Claim("marcelo@example.com", "Marcelo"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	workspaces := control.NewWorkspaces(control.WorkspacesOptions{DataDir: t.TempDir(), AdminEmail: "marcelo@example.com"})
	sessionStore, err := sessions.Open(layout.Sessions(console.dir))
	if err != nil {
		t.Fatalf("sessions: %v", err)
	}
	gate := Gate{
		Door:     identity.Token{Dir: console.dir},
		People:   book,
		Sessions: sessionStore,
		Dir:      console.dir,
	}
	handler := New(workspaces, interfaceBuild(), nil, gate).Handler()

	signIn := do(t, handler, http.MethodPost, "/api/session/token", `{"secret":"`+console.token+`"}`)
	if signIn.Code != http.StatusOK {
		t.Fatalf("sign in = %d (%s)", signIn.Code, signIn.Body.String())
	}
	cookie := cookieOf(t, signIn)
	if cookie == nil {
		t.Fatal("sign in minted no session cookie")
	}
	request := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:7777/api/workspaces/missing/support/bundle", nil)
	request.AddCookie(cookie)
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusNotFound {
		t.Fatalf("GET support bundle = %d, want 404 from the workspace lookup (%s)", recorder.Code, recorder.Body.String())
	}
	if strings.Contains(recorder.Body.String(), "needs to know who is calling") {
		t.Errorf("the support bundle route refused a valid session cookie: %s", recorder.Body.String())
	}
}
