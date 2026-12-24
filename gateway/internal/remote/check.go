// The public hostname, checked from outside: the one question a person asks after setting it up, answered
// without asking somebody to open a browser.
//
// Cloudflare is exposure only: the public URL must reach this acornd and answer as its own sign-in page (200,
// or 401 from its API), not send a browser to a Cloudflare Access login. A redirect to an Access domain is the
// failure that means the old door is still in front. The check talks to the hostname and never to the
// Cloudflare API, so it needs no API token.
package remote

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// DoorReport is what the check found, in the shape the screen renders: a verdict, a sentence, and the status
// underneath it.
type DoorReport struct {
	// OK is the whole answer: the public hostname answered as this acornd, not as a Cloudflare Access login.
	OK bool `json:"ok"`
	// Status is what the hostname answered with, for the sentence.
	Status int `json:"status"`
	// Detail is one line, in the words of the person who pressed the button.
	Detail string `json:"detail"`
}

// checkBudget is how long one check waits. A hostname that needs longer than this is down.
const checkBudget = 20 * time.Second

// CheckDoor fetches the public hostname the way a browser with nobody signed in would and judges the answer.
// A client is passed in so a test can answer without a network.
func CheckDoor(ctx context.Context, client *http.Client, hostname string) DoorReport {
	ctx, cancel := context.WithTimeout(ctx, checkBudget)
	defer cancel()
	if client == nil {
		client = &http.Client{Timeout: checkBudget}
	}
	if strings.TrimSpace(hostname) == "" {
		return DoorReport{Detail: "this install has no hostname yet: make the tunnel first"}
	}
	address := "https://" + strings.TrimPrefix(strings.TrimPrefix(hostname, "https://"), "http://")
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address+"/", nil)
	if err != nil {
		return DoorReport{Detail: "the hostname is not a URL: " + err.Error()}
	}
	// No redirect following: the redirect itself is the finding. Following it would land on a Cloudflare
	// Access login page and turn a failure into an ordinary 200.
	direct := *client
	direct.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	response, err := direct.Do(request)
	if err != nil {
		return DoorReport{Detail: "the hostname did not answer: " + shortError(err)}
	}
	defer response.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 1<<16))
	report := DoorReport{Status: response.StatusCode}
	switch {
	case response.StatusCode == http.StatusOK || response.StatusCode == http.StatusUnauthorized:
		report.OK = true
		report.Detail = "the hostname answers as this acornd: the public URL reaches its own sign-in, with no Cloudflare Access redirect"
	case response.StatusCode >= 300 && response.StatusCode < 400:
		location := response.Header.Get("Location")
		if pointsAtAccessLogin(location) {
			report.Detail = "the hostname still redirects to Cloudflare Access (" + trimURL(location) + "): remove the Access application so requests reach acornd's own sign-in"
		} else {
			report.Detail = fmt.Sprintf("the hostname redirected to %s instead of answering as this acornd", trimURL(location))
		}
	default:
		report.Detail = fmt.Sprintf("the hostname answered %d, which is not this acornd's sign-in page", response.StatusCode)
	}
	return report
}

// pointsAtAccessLogin reports whether a redirect goes to a Cloudflare Access login domain.
func pointsAtAccessLogin(location string) bool {
	if strings.TrimSpace(location) == "" {
		return false
	}
	to, err := url.Parse(location)
	if err != nil || to.Host == "" {
		return false
	}
	return strings.HasSuffix(strings.ToLower(to.Hostname()), ".cloudflareaccess.com")
}

// shortError is one line for a screen: a transport error's own text runs to several.
func shortError(err error) string {
	text := err.Error()
	if len(text) > 120 {
		return text[:120] + "…"
	}
	return text
}

// trimURL keeps a redirect readable: the query Cloudflare sends is longer than the sentence it belongs in.
func trimURL(raw string) string {
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Host == "" {
		return raw
	}
	return parsed.Scheme + "://" + parsed.Host + parsed.Path
}
