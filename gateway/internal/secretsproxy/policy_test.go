package secretsproxy

import (
	"net/http"
	"strings"
	"testing"
)

// The policy is the part that decides, and it is a pure function of the request and the grants.
// These tests are the table of situations: each one is a request, and the verdict it deserves.

func TestDecideForwardsARequestWithNoPlaceholder(t *testing.T) {
	t.Parallel()
	grants := []Grant{{Name: "TOKEN", Value: "v", Placeholder: "$ACORND_TOKEN", Hosts: []string{"example.com"}, Headers: true}}
	header := http.Header{"Authorization": []string{"Bearer something-else"}}

	if got := decide(grants, "example.com", header, "", nil); got.action != forward {
		t.Errorf("a request with no placeholder should be forwarded, got %v", got.action)
	}
}

// A grant with no placeholder cannot match anything: the vault refuses to store a substitute
// secret without one, and this is the second line of that defence.
func TestDecideSkipsAGrantWithNoPlaceholder(t *testing.T) {
	t.Parallel()
	grants := []Grant{{Name: "TOKEN", Value: "v", Hosts: []string{"example.com"}, Headers: true}}
	if got := decide(grants, "example.com", http.Header{}, "", nil); got.action != forward {
		t.Errorf("a grant with no placeholder should match nothing, got %v", got.action)
	}
}

func TestDecideRefusesEveryDisabledLocation(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name   string
		grant  Grant
		header http.Header
		query  string
		body   []byte
		reason string
	}{
		{
			name:   "header disabled",
			grant:  Grant{Name: "TOKEN", Placeholder: "$ACORND_TOKEN", Hosts: []string{"example.com"}, Query: true},
			header: http.Header{"Authorization": []string{"Bearer $ACORND_TOKEN"}},
			reason: "header",
		},
		{
			name:   "query disabled",
			grant:  Grant{Name: "TOKEN", Placeholder: "$ACORND_TOKEN", Hosts: []string{"example.com"}, Headers: true},
			query:  "api_key=$ACORND_TOKEN",
			reason: "query",
		},
		{
			name:   "body disabled",
			grant:  Grant{Name: "TOKEN", Placeholder: "$ACORND_TOKEN", Hosts: []string{"example.com"}, Headers: true},
			body:   []byte(`{"token":"$ACORND_TOKEN"}`),
			reason: "body",
		},
		{
			name:   "host not named",
			grant:  Grant{Name: "TOKEN", Placeholder: "$ACORND_TOKEN", Hosts: []string{"api.example.com"}, Headers: true},
			header: http.Header{"Authorization": []string{"Bearer $ACORND_TOKEN"}},
			reason: "not allowed to reach",
		},
	}
	for _, one := range cases {
		t.Run(one.name, func(t *testing.T) {
			t.Parallel()
			got := decide([]Grant{one.grant}, "example.com", one.header, one.query, one.body)
			if got.action != refuse {
				t.Fatalf("want a refusal, got %v", got.action)
			}
			if !strings.Contains(got.reason, one.reason) {
				t.Errorf("the reason should mention %q: %q", one.reason, got.reason)
			}
			if got.reason == "" || strings.Contains(got.reason, "SECRET-VALUE") {
				t.Errorf("a reason is a sentence about a name, not a value: %q", got.reason)
			}
		})
	}
}

// The proxy's own credential is not the workspace's business: a token that happened to contain a
// placeholder must neither be rewritten nor refused.
func TestDecideAndRewriteIgnoreTheProxysOwnCredential(t *testing.T) {
	t.Parallel()
	grants := []Grant{{Name: "TOKEN", Value: "real", Placeholder: "$ACORND_TOKEN", Hosts: []string{"example.com"}, Headers: true}}
	header := http.Header{"Proxy-Authorization": []string{"Basic $ACORND_TOKEN"}}
	if got := decide(grants, "example.com", header, "", nil); got.action != forward {
		t.Fatalf("a placeholder only in Proxy-Authorization should not be substituted, got %v", got.action)
	}
	query, body := "$ACORND_TOKEN=1", []byte("$ACORND_TOKEN")
	rewrite(header, &query, &body, grants)
	if header.Get("Proxy-Authorization") != "Basic $ACORND_TOKEN" {
		t.Errorf("the proxy's own credential was rewritten: %q", header.Get("Proxy-Authorization"))
	}
}

// A grant's enabled locations are the only ones touched, and the ones it does not enable keep
// their text. This is the shape a partially configured secret has to have: header only, and the
// query left exactly as the client wrote it.
func TestRewriteTouchesOnlyTheEnabledLocations(t *testing.T) {
	t.Parallel()
	grants := []Grant{{Name: "TOKEN", Value: "real", Placeholder: "$ACORND_TOKEN", Hosts: []string{"example.com"}, Headers: true}}
	header := http.Header{"Authorization": []string{"Bearer $ACORND_TOKEN"}}
	query := "left=$ACORND_TOKEN"
	body := []byte("$ACORND_TOKEN")

	rewrite(header, &query, &body, grants)

	if got := header.Get("Authorization"); got != "Bearer real" {
		t.Errorf("the header should be rewritten: %q", got)
	}
	if query != "left=$ACORND_TOKEN" {
		t.Errorf("a disabled query was rewritten: %q", query)
	}
	if string(body) != "$ACORND_TOKEN" {
		t.Errorf("a disabled body was rewritten: %q", body)
	}
}

// A placeholder matches only as a whole token: a letter, digit or underscore next to it means the
// text is a longer word or number, not the placeholder. This matters most for digit-only
// placeholders chosen from a form's format hint.
func TestDecideRequiresWholeTokenBoundaries(t *testing.T) {
	t.Parallel()
	grants := []Grant{{
		Name: "NUMERIC", Value: "SECRET-VALUE", Placeholder: "123456789",
		Hosts: []string{"example.com"}, Headers: true, Query: true, Body: true,
	}}
	cases := []struct {
		name   string
		header http.Header
		query  string
		body   []byte
		want   verdict
	}{
		{"header delimited", http.Header{"Authorization": []string{"Bearer 123456789"}}, "", nil, substitute},
		{"header punctuation", http.Header{"X-Id": []string{"id=123456789&x=1"}}, "", nil, substitute},
		{"header inside longer digits", http.Header{"Authorization": []string{"Bearer 91234567890"}}, "", nil, forward},
		{"header inside letters", http.Header{"Authorization": []string{"Bearer abc123456789"}}, "", nil, forward},
		{"header underscore suffix", http.Header{"Authorization": []string{"Bearer 123456789_extra"}}, "", nil, forward},
		{"header longer number", http.Header{"Authorization": []string{"Bearer 1234567890"}}, "", nil, forward},
		{"query delimited", nil, "id=123456789&x=1", nil, substitute},
		{"query inside longer digits", nil, "id=91234567890", nil, forward},
		{"query inside letters", nil, "id=abc123456789", nil, forward},
		{"query underscore suffix", nil, "id=123456789_extra", nil, forward},
		{"body delimited", nil, "", []byte(`{"id":"123456789"}`), substitute},
		{"body inside longer digits", nil, "", []byte(`{"id":91234567890}`), forward},
		{"body inside letters", nil, "", []byte(`{"id":"abc123456789"}`), forward},
		{"body underscore suffix", nil, "", []byte(`{"id":"123456789_extra"}`), forward},
	}
	for _, one := range cases {
		t.Run(one.name, func(t *testing.T) {
			t.Parallel()
			if got := decide(grants, "example.com", one.header, one.query, one.body); got.action != one.want {
				t.Errorf("decide(...) = %v, want %v", got.action, one.want)
			}
		})
	}
}

// The default $ACORND_<NAME> placeholder follows the same whole-token rule: it does not match inside a
// longer placeholder name or a word that happens to end with it.
func TestDecideKeepsDefaultPlaceholdersAsWholeTokens(t *testing.T) {
	t.Parallel()
	grants := []Grant{{
		Name: "TOKEN", Value: "SECRET-VALUE", Placeholder: "$ACORND_TOKEN",
		Hosts: []string{"example.com"}, Headers: true, Query: true, Body: true,
	}}
	cases := []struct {
		name   string
		header http.Header
		query  string
		body   []byte
		want   verdict
	}{
		{"exact", http.Header{"Authorization": []string{"Bearer $ACORND_TOKEN"}}, "", nil, substitute},
		{"delimited punctuation", http.Header{"Authorization": []string{"Bearer $ACORND_TOKEN-extra"}}, "", nil, substitute},
		{"longer placeholder", http.Header{"Authorization": []string{"Bearer $ACORND_TOKEN_X"}}, "", nil, forward},
		{"prefix letter", http.Header{"Authorization": []string{"Bearer X$ACORND_TOKEN"}}, "", nil, forward},
		{"query longer placeholder", nil, "token=$ACORND_TOKEN_X", nil, forward},
		{"body longer placeholder", nil, "", []byte(`{"token":"$ACORND_TOKEN_X"}`), forward},
	}
	for _, one := range cases {
		t.Run(one.name, func(t *testing.T) {
			t.Parallel()
			if got := decide(grants, "example.com", one.header, one.query, one.body); got.action != one.want {
				t.Errorf("decide(...) = %v, want %v", got.action, one.want)
			}
		})
	}
}

// Rewrite replaces every delimited occurrence in every enabled location and leaves a longer number,
// word or identifier untouched.
func TestRewriteReplacesEveryWholeTokenAndLeavesLongerTokens(t *testing.T) {
	t.Parallel()
	grants := []Grant{{
		Name: "NUMERIC", Value: "real-value", Placeholder: "123456789",
		Hosts: []string{"example.com"}, Headers: true, Query: true, Body: true,
	}}
	header := http.Header{
		"Authorization": []string{"Bearer 123456789"},
		"X-Ids": []string{
			"123456789/123456789",
			"91234567890",
			"abc123456789",
			"123456789_extra",
			"1234567890",
		},
	}
	query := "a=123456789&b=123456789&long=91234567890&letters=abc123456789&under=123456789_extra&ten=1234567890"
	body := []byte(`{"a":"123456789","b":"123456789","long":"91234567890","letters":"abc123456789","under":"123456789_extra","ten":"1234567890"}`)

	rewrite(header, &query, &body, grants)

	if got := header.Get("Authorization"); got != "Bearer real-value" {
		t.Errorf("the header should be rewritten: %q", got)
	}
	wantIDs := []string{"real-value/real-value", "91234567890", "abc123456789", "123456789_extra", "1234567890"}
	gotIDs := header.Values("X-Ids")
	if len(gotIDs) != len(wantIDs) {
		t.Fatalf("got %d X-Ids values, want %d", len(gotIDs), len(wantIDs))
	}
	for index := range wantIDs {
		if gotIDs[index] != wantIDs[index] {
			t.Errorf("X-Ids[%d] = %q, want %q", index, gotIDs[index], wantIDs[index])
		}
	}
	wantQuery := "a=real-value&b=real-value&long=91234567890&letters=abc123456789&under=123456789_extra&ten=1234567890"
	if query != wantQuery {
		t.Errorf("query = %q, want %q", query, wantQuery)
	}
	wantBody := `{"a":"real-value","b":"real-value","long":"91234567890","letters":"abc123456789","under":"123456789_extra","ten":"1234567890"}`
	if string(body) != wantBody {
		t.Errorf("body = %q, want %q", body, wantBody)
	}
}

// Two grants are rewritten together, and the result does not depend on the order the vault listed
// them. The containment case is a safety belt: validation forbids it, but the longer placeholder
// must still win so a shorter one never leaves a partial rewrite behind.
func TestRewriteIsOrderIndependentAcrossGrants(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name       string
		grants     []Grant
		header     http.Header
		query      string
		body       string
		wantHeader string
		wantQuery  string
		wantBody   string
	}{
		{
			name: "two separate grants",
			grants: []Grant{
				{Name: "ONE", Value: "one-value", Placeholder: "123456789", Headers: true, Query: true, Body: true},
				{Name: "TWO", Value: "two-value", Placeholder: "987654321", Headers: true, Query: true, Body: true},
			},
			header:     http.Header{"X-Tokens": []string{"123456789/987654321"}},
			query:      "a=123456789&b=987654321",
			body:       "123456789 987654321",
			wantHeader: "one-value/two-value",
			wantQuery:  "a=one-value&b=two-value",
			wantBody:   "one-value two-value",
		},
		{
			name: "contained placeholders",
			grants: []Grant{
				{Name: "SHORT", Value: "short-value", Placeholder: "$ACORND_A", Headers: true, Query: true, Body: true},
				{Name: "LONG", Value: "long-value", Placeholder: "$ACORND_A-X", Headers: true, Query: true, Body: true},
			},
			header:     http.Header{"X-Tokens": []string{"$ACORND_A-X/$ACORND_A"}},
			query:      "a=$ACORND_A-X&b=$ACORND_A",
			body:       "$ACORND_A-X $ACORND_A",
			wantHeader: "long-value/short-value",
			wantQuery:  "a=long-value&b=short-value",
			wantBody:   "long-value short-value",
		},
	}
	for _, one := range cases {
		t.Run(one.name, func(t *testing.T) {
			t.Parallel()
			orders := [][]Grant{one.grants, []Grant{one.grants[1], one.grants[0]}}
			for _, order := range orders {
				header := one.header.Clone()
				query := one.query
				body := []byte(one.body)
				rewrite(header, &query, &body, order)
				if got := header.Get("X-Tokens"); got != one.wantHeader {
					t.Errorf("header = %q, want %q", got, one.wantHeader)
				}
				if query != one.wantQuery {
					t.Errorf("query = %q, want %q", query, one.wantQuery)
				}
				if string(body) != one.wantBody {
					t.Errorf("body = %q, want %q", body, one.wantBody)
				}
			}
		})
	}
}

// A replacement must not change the boundary for the next occurrence: the byte before an adjacent
// occurrence is still the original byte, so an invalid boundary stays invalid.
func TestRewriteKeepsOriginalBoundariesBetweenAdjacentOccurrences(t *testing.T) {
	t.Parallel()
	grants := []Grant{{
		Name: "ODD", Value: "V", Placeholder: "!a",
		Hosts: []string{"example.com"}, Query: true,
	}}
	query := "!a!a"
	rewrite(http.Header{}, &query, nil, grants)
	if query != "V!a" {
		t.Errorf("rewrite produced %q, want %q", query, "V!a")
	}
}

// The proxy's own credential is skipped for whole-token placeholders too, both when deciding and
// when rewriting, even when another header carries the same placeholder.
func TestDecideAndRewriteSkipProxyAuthorizationForWholeTokenPlaceholders(t *testing.T) {
	t.Parallel()
	grant := Grant{
		Name: "NUMERIC", Value: "real-value", Placeholder: "123456789",
		Hosts: []string{"example.com"}, Headers: true, Query: true, Body: true,
	}
	onlyOwn := http.Header{"Proxy-Authorization": []string{"Bearer 123456789"}}
	if got := decide([]Grant{grant}, "example.com", onlyOwn, "", nil); got.action != forward {
		t.Fatalf("a placeholder only in Proxy-Authorization should not be matched, got %v", got.action)
	}
	header := http.Header{
		"Authorization":       []string{"Bearer 123456789"},
		"Proxy-Authorization": []string{"Bearer 123456789"},
	}
	query, body := "123456789", []byte("123456789")
	if got := decide([]Grant{grant}, "example.com", header, query, body); got.action != substitute {
		t.Fatalf("a placeholder in an allowed location should be substituted, got %v", got.action)
	}
	rewrite(header, &query, &body, []Grant{grant})
	if got := header.Get("Authorization"); got != "Bearer real-value" {
		t.Errorf("the header should be rewritten: %q", got)
	}
	if got := header.Get("Proxy-Authorization"); got != "Bearer 123456789" {
		t.Errorf("the proxy's own credential was rewritten: %q", got)
	}
	if query != "real-value" {
		t.Errorf("the query should be rewritten: %q", query)
	}
	if string(body) != "real-value" {
		t.Errorf("the body should be rewritten: %q", body)
	}
}
