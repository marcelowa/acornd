package identity

import (
	"crypto/sha256"
	"encoding/hex"
	"regexp"
	"strings"
	"testing"
)

func TestNewLinkTokenIsSixteenCrockfordCharacters(t *testing.T) {
	shape := regexp.MustCompile(`^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{16}$`)
	for range 50 {
		token, err := NewLinkToken()
		if err != nil {
			t.Fatalf("new link token: %v", err)
		}
		if !shape.MatchString(token) {
			t.Fatalf("%q is not sixteen unambiguous base32 characters", token)
		}
	}
}

func TestLinkTokenDisplayAndNormalization(t *testing.T) {
	token := "ABCD2345EFGH6789"
	display := DisplayLinkToken(token)
	if display != "ABCD-2345-EFGH-6789" {
		t.Fatalf("display = %q, want four groups of four", display)
	}
	if got := DisplayLinkToken(display); got != display {
		t.Errorf("display of a display = %q, want %q", got, display)
	}
	cases := []struct {
		name string
		raw  string
		want string
	}{
		{"canonical", token, token},
		{"displayed", display, token},
		{"lower case", strings.ToLower(display), token},
		{"padded with whitespace", " \t" + display + "\n ", token},
		{"spaces between groups", "ABCD 2345 EFGH 6789", token},
		{"fragment marker pasted with it", "#" + display, token},
		{"dropped separators", "A-B-C-D-2-3-4-5-E-F-G-H-6-7-8-9", token},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			if got := NormalizeLinkToken(test.raw); got != test.want {
				t.Errorf("normalize(%q) = %q, want %q", test.raw, got, test.want)
			}
		})
	}
}

func TestHashLinkTokenHashesTheNormalizedToken(t *testing.T) {
	token := "ABCD2345EFGH6789"
	wantSum := sha256.Sum256([]byte(token))
	want := hex.EncodeToString(wantSum[:])
	if got := HashLinkToken(DisplayLinkToken(strings.ToLower(token))); got != want {
		t.Errorf("hash = %q, want %q", got, want)
	}
	if got := HashLinkToken("ABCD2345EFGH6788"); got == want {
		t.Error("a different token hashed to the same value")
	}
}
