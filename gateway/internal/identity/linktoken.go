// The link token shared by claim, invite and reset (plan D3): sixteen Crockford base32
// characters, typed as four groups of four, normalized by dropping separators, and stored only
// as a SHA-256 hash for invite and reset.
package identity

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strings"
	"unicode"
)

// tokenAlphabet is Crockford's base32 without the characters people misread and retype: no I, L, O
// or U, and no 0 or 1. A code is read off a terminal and typed into a browser, often on another
// device, which is exactly the trip where those pairs go wrong.
const tokenAlphabet = "23456789ABCDEFGHJKMNPQRSTVWXYZ"

// linkTokenLength is sixteen characters: four groups of four, about 80 bits of randomness.
const linkTokenLength = 16

// NewLinkToken mints a canonical 16-character token with no separators. Callers show it with
// DisplayLinkToken and store only HashLinkToken.
func NewLinkToken() (string, error) {
	token, err := mintLinkToken()
	if err != nil {
		return "", fmt.Errorf("minting a link token: %w", err)
	}
	return token, nil
}

// DisplayLinkToken groups a token in fours for a person to read off a screen or paste into a
// message. Normalization fixes any spelling so display and storage cannot disagree.
func DisplayLinkToken(token string) string {
	runes := []rune(NormalizeLinkToken(token))
	if len(runes) == 0 {
		return ""
	}
	var out strings.Builder
	for index, r := range runes {
		if index > 0 && index%4 == 0 {
			out.WriteByte('-')
		}
		out.WriteRune(r)
	}
	return out.String()
}

// NormalizeLinkToken trims the ends, uppercases, and drops hyphens, whitespace and a pasted
// fragment marker. A pasted link or a code typed in groups reaches the same canonical token as
// the one minted.
func NormalizeLinkToken(raw string) string {
	var out strings.Builder
	for _, r := range strings.ToUpper(strings.TrimSpace(raw)) {
		if r == '-' || r == '#' || unicode.IsSpace(r) {
			continue
		}
		out.WriteRune(r)
	}
	return out.String()
}

// HashLinkToken is the at-rest form of an invite or reset token: hex SHA-256 over the normalized
// token, so a token typed with spaces or hyphens still finds its record and the file never
// holds the usable token.
func HashLinkToken(token string) string {
	sum := sha256.Sum256([]byte(NormalizeLinkToken(token)))
	return hex.EncodeToString(sum[:])
}

// mintLinkToken draws sixteen unbiased characters. A byte at or above the largest multiple of the
// alphabet's length is one of 224..255, and taking it modulo 30 would favour the first characters;
// those bytes are drawn again instead.
func mintLinkToken() (string, error) {
	alphabet := len(tokenAlphabet)
	limit := drawLimit(alphabet)
	letters := make([]byte, 0, linkTokenLength)
	// Twenty-four bytes a draw for sixteen characters. The number of draws is bounded rather than
	// "until it works": a wrong limit (a mutation of the arithmetic above, say) would otherwise
	// reject every byte and spin forever. Thirty-two draws are 768 bytes, and a byte is rejected
	// about one time in sixteen, so this is a formality that also cannot hang.
	draw := make([]byte, 24)
	for range 32 {
		if _, err := rand.Read(draw); err != nil {
			return "", err
		}
		for _, value := range draw {
			if !acceptable(int(value), limit) {
				continue
			}
			letters = append(letters, tokenAlphabet[int(value)%alphabet])
			if len(letters) == linkTokenLength {
				break
			}
		}
		if len(letters) == linkTokenLength {
			break
		}
	}
	if len(letters) != linkTokenLength {
		return "", fmt.Errorf("the draws never produced %d characters", linkTokenLength)
	}
	return string(letters), nil
}

// drawLimit is the largest multiple of the alphabet that fits in a byte. Bytes at or above it are
// drawn again because modulo does not divide evenly into 256.
func drawLimit(alphabet int) int { return 256 - 256%alphabet }

// acceptable reports whether a drawn byte is inside that unbiased range.
func acceptable(value, limit int) bool { return value < limit }
