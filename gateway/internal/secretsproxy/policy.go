package secretsproxy

import (
	"bytes"
	"fmt"
	"net/http"
	"sort"
	"strings"
)

// Grant is one secret this proxy may substitute. The value never leaves the process except into a
// request for a host the grant names: it is not in a response, a log line, or an error.
type Grant struct {
	// Name is the vault's name for the secret, and the only thing a refusal may say about it.
	Name string
	// Value is the real secret.
	Value string
	// Placeholder is the literal the guest holds. Compared, never printed.
	Placeholder string
	// Hosts are the destinations the value may be sent to: exact names, or a leading "*." as in
	// the vault's own grammar (ADR 0021), which refuses a bare "*" before it can reach here.
	Hosts []string
	// Headers, Query and Body are where the placeholder may be replaced. A placeholder found
	// anywhere else is a refusal rather than a pass: a secret in a URL's query or a body that
	// echoes it is the leak this feature exists to prevent, and forwarding it unchanged would
	// spend the agent's mistake on an untrusted server.
	Headers bool
	Query   bool
	Body    bool
	// ID names a single-use grant, so it can be claimed and revoked. Empty for a stored secret.
	ID string
	// SingleUse grants are spent by the first request that carries their placeholder.
	SingleUse bool
	// spent is why a finished single-use grant is still listed: its placeholder is refused rather
	// than forwarded. A spent grant holds no value.
	spent string
}

// verdict is what one request gets.
type verdict int

const (
	// forward sends the request untouched: no placeholder was in it, or none this workspace has.
	forward verdict = iota
	// substitute rewrites the request in place and sends it.
	substitute
	// refuse answers the client without the upstream being contacted at all.
	refuse
)

// decision is the whole answer for one request, worked out before anything is changed so that a
// refusal leaves the request exactly as it arrived.
type decision struct {
	action verdict
	// reason is one sentence for the client and the log: a name and a host, never a value.
	reason string
	// grants are the secrets this request carried, in the order the vault listed them.
	grants []Grant
}

// decide works out what one request may have done to it.
func decide(grants []Grant, host string, header http.Header, rawQuery string, body []byte) decision {
	var matched []Grant
	for _, grant := range grants {
		if grant.Placeholder == "" {
			continue
		}
		found := findPlaces(grant.Placeholder, header, rawQuery, body)
		if !found.any() {
			continue
		}
		if refusal := found.refusal(grant, host); refusal != "" {
			return decision{action: refuse, reason: refusal}
		}
		matched = append(matched, grant)
	}
	if len(matched) == 0 {
		return decision{action: forward}
	}
	return decision{action: substitute, grants: matched}
}

// places is where one placeholder was found in a request: the three locations a grant can enable.
type places struct {
	header bool
	query  bool
	body   bool
}

func (p places) any() bool { return p.header || p.query || p.body }

// refusal is the first reason this placement may not be substituted, or "" when it may. Where the
// placeholder is and where the grant allows it to be are separate questions, which is why a
// request can be refused on a host the secret does name.
func (p places) refusal(grant Grant, host string) string {
	switch {
	case grant.spent != "":
		return grant.spent
	case !allowedHost(grant.Hosts, host):
		return fmt.Sprintf("%s is not allowed to reach %s", grant.Name, host)
	case p.header && !grant.Headers:
		return fmt.Sprintf("%s may not be substituted in a header", grant.Name)
	case p.query && !grant.Query:
		return fmt.Sprintf("%s may not be substituted in a query", grant.Name)
	case p.body && !grant.Body:
		return fmt.Sprintf("%s may not be substituted in a body", grant.Name)
	}
	return ""
}

// tokenByte reports whether b continues a token. A placeholder matches only as a whole token: the
// bytes on either side must be absent or outside this set, so a digit placeholder is not found
// inside a longer number, word or identifier.
func tokenByte(b byte) bool {
	return b >= 'A' && b <= 'Z' || b >= 'a' && b <= 'z' || b >= '0' && b <= '9' || b == '_'
}

// tokenIndexFrom returns the index of the first whole-token occurrence of placeholder in data at or
// after offset, or -1. Boundaries are checked against all of data, not just the slice from offset:
// an adjacent replacement must not make the next occurrence look like a new token.
func tokenIndexFrom(data, placeholder []byte, offset int) int {
	if len(placeholder) == 0 {
		return -1
	}
	for offset+len(placeholder) <= len(data) {
		index := bytes.Index(data[offset:], placeholder)
		if index < 0 {
			return -1
		}
		start := offset + index
		end := start + len(placeholder)
		if (start == 0 || !tokenByte(data[start-1])) && (end == len(data) || !tokenByte(data[end])) {
			return start
		}
		offset = start + 1
	}
	return -1
}

func containsToken(data []byte, placeholder string) bool {
	return tokenIndexFrom(data, []byte(placeholder), 0) >= 0
}

// replaceToken replaces every whole-token occurrence of placeholder in data in one pass. Bytes
// inserted for a replacement are not searched again, so a value cannot create another match.
func replaceToken(data []byte, placeholder, value string) []byte {
	needle := []byte(placeholder)
	if len(needle) == 0 {
		return data
	}
	var out []byte
	written, offset := 0, 0
	replaced := false
	for offset+len(needle) <= len(data) {
		index := tokenIndexFrom(data, needle, offset)
		if index < 0 {
			break
		}
		out = append(out, data[written:index]...)
		out = append(out, value...)
		offset = index + len(needle)
		written = offset
		replaced = true
	}
	if !replaced {
		return data
	}
	return append(out, data[written:]...)
}

func replaceTokenString(text, placeholder, value string) string {
	return string(replaceToken([]byte(text), placeholder, value))
}

// findPlaces looks for one placeholder in the locations a request has. The proxy's own credential
// is not one of them (see placeholderInHeader).
func findPlaces(placeholder string, header http.Header, rawQuery string, body []byte) places {
	return places{
		header: placeholderInHeader(header, placeholder),
		query:  containsToken([]byte(rawQuery), placeholder),
		body:   len(body) > 0 && containsToken(body, placeholder),
	}
}

// allowsAnyHost is whether this workspace substitutes anything for a destination at all. A host
// with no grant is tunnelled rather than intercepted, which keeps a client that pins a
// certificate working for everything that is not a secret's destination.
func allowsAnyHost(grants []Grant, host string) bool {
	for _, grant := range grants {
		if allowedHost(grant.Hosts, host) {
			return true
		}
	}
	return false
}

// allowedHost matches a host against a grant's patterns: exact, or a leading "*." meaning the
// suffix and at least one label before it. A bare "*" is refused when the secret is written, and
// it does not match here either, so a mistake upstream fails closed.
func allowedHost(patterns []string, host string) bool {
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	for _, pattern := range patterns {
		pattern = strings.ToLower(strings.TrimSuffix(pattern, "."))
		if suffix, wildcard := strings.CutPrefix(pattern, "*."); wildcard {
			// "*." covers subdomains and the apex is a separate question the vault's own grammar
			// answers: a pattern with no wildcard names one host and nothing else.
			if len(host) > len(suffix)+1 && strings.HasSuffix(host, "."+suffix) {
				return true
			}
			continue
		}
		if host == pattern {
			return true
		}
	}
	return false
}

// placeholderInHeader reports whether any header value carries the placeholder. The proxy's own
// credential is skipped: it is ours, it is checked before this runs, and a token that happened to
// look like a placeholder must not be rewritten or refused.
func placeholderInHeader(header http.Header, placeholder string) bool {
	for name, values := range header {
		if strings.EqualFold(name, "Proxy-Authorization") {
			continue
		}
		for _, value := range values {
			if containsToken([]byte(value), placeholder) {
				return true
			}
		}
	}
	return false
}

// rewrite replaces every whole-token occurrence of each granted placeholder in the locations the
// grant enables. It is called only after decide has accepted the request, so every placeholder here
// is one that may move. Grants are ordered longest placeholder first as a safety belt: validation
// elsewhere forbids one placeholder containing another, but if that invariant is broken the longer
// literal must win rather than being partly rewritten.
func rewrite(header http.Header, rawQuery *string, body *[]byte, grants []Grant) {
	ordered := append([]Grant(nil), grants...)
	sort.SliceStable(ordered, func(i, j int) bool {
		return len(ordered[i].Placeholder) > len(ordered[j].Placeholder)
	})
	for _, grant := range ordered {
		if grant.Placeholder == "" {
			continue
		}
		if grant.Headers {
			replaceInHeader(header, grant)
		}
		if grant.Query && rawQuery != nil {
			*rawQuery = replaceTokenString(*rawQuery, grant.Placeholder, grant.Value)
		}
		if grant.Body && body != nil {
			*body = replaceToken(*body, grant.Placeholder, grant.Value)
		}
	}
}

// replaceInHeader rewrites one grant's placeholder in the headers, skipping the proxy's own
// credential: it is ours, and forwarding it upstream is a different bug.
func replaceInHeader(header http.Header, grant Grant) {
	for name, values := range header {
		if strings.EqualFold(name, "Proxy-Authorization") {
			continue
		}
		for index, value := range values {
			values[index] = replaceTokenString(value, grant.Placeholder, grant.Value)
		}
	}
}
