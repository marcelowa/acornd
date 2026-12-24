// Password hashing: argon2id with its parameters in a PHC string, so a future cost increase is a
// rehash on the next successful login rather than a flag day.
package identity

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"

	"golang.org/x/crypto/argon2"
)

const (
	// Measured on the 8 vCPU, 16 GiB host on 2026-12-23 with Go 1.27.5: argon2.IDKey over 5 runs
	// averaged 125 ms for t=4, m=65536 KiB, p=2 with a 16-byte salt and a 32-byte key. That sits in
	// the 100-250 ms target while keeping 4 concurrent hashes under 256 MiB (plan D4/D7).
	argon2Time    = 4
	argon2Memory  = 64 * 1024 // KiB
	argon2Threads = 2
	argon2SaltLen = 16
	argon2KeyLen  = 32

	minPasswordLength = 12
	maxPasswordLength = 256
)

// The password policy refusals. Each is a sentence the person can act on, not an internal code.
var (
	ErrPasswordTooShort = fmt.Errorf("password must be at least %d characters", minPasswordLength)
	ErrPasswordTooLong  = fmt.Errorf("password must be at most %d characters", maxPasswordLength)
	ErrCommonPassword   = errors.New("choose a password that is not in the common-password list")
	ErrBadPasswordHash  = errors.New("this password hash is not a valid argon2id PHC string")
)

// A small bundled refusal list. The length policy already refuses short choices; these are common
// choices long enough to pass it. Matching is exact: the password is never trimmed, lowercased or
// normalized (plan D4).
var commonPasswords = []string{
	"123456789012",
	"1234567890123",
	"000000000000",
	"111111111111",
	"password1234",
	"password12345",
	"passwordpassword",
	"passw0rd1234",
	"qwertyuiop12",
	"qwertyuiop123",
	"qwertyuiopasdf",
	"qwerty123456",
	"1q2w3e4r5t6y",
	"letmein123456",
	"welcome12345",
	"admin1234567",
	"abc123456789",
	"iloveyou1234",
	"football1234",
	"monkey123456",
	"dragon123456",
	"aaaaaaaaaaaa",
	"correcthorsebattery",
	"trustno1trustno1",
	"changeme12345",
}

// PasswordCheck is what verifying a password says when the encoded hash itself was readable.
// Matched is false for a wrong password; NeedsRehash is meaningful only when Matched is true.
type PasswordCheck struct {
	Matched     bool
	NeedsRehash bool
}

type argonParams struct {
	memory  uint32
	time    uint32
	threads uint8
}

func currentArgonParams() argonParams {
	return argonParams{memory: argon2Memory, time: argon2Time, threads: argon2Threads}
}

// ValidatePassword enforces the length and common-password rules. It counts Unicode characters
// and never changes the bytes, because a password that is trimmed or normalized on one side and
// not the other stops matching itself.
func ValidatePassword(password string) error {
	count := utf8.RuneCountInString(password)
	if count < minPasswordLength {
		return ErrPasswordTooShort
	}
	if count > maxPasswordLength {
		return ErrPasswordTooLong
	}
	for _, common := range commonPasswords {
		if password == common {
			return ErrCommonPassword
		}
	}
	return nil
}

// HashPassword validates and hashes a password with argon2id, returning a PHC string carrying
// the salt and parameters so verification does not depend on today's constants.
func HashPassword(password string) (string, error) {
	if err := ValidatePassword(password); err != nil {
		return "", err
	}
	salt := make([]byte, argon2SaltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", fmt.Errorf("hashing a password: %w", err)
	}
	params := currentArgonParams()
	digest := argon2.IDKey([]byte(password), salt, params.time, params.memory, params.threads, argon2KeyLen)
	return encodePasswordHash(params, salt, digest), nil
}

// VerifyPassword checks a password against an encoded hash. A wrong password is
// PasswordCheck{Matched: false} and no error; an unreadable hash is ErrBadPasswordHash. The
// derived keys are compared in constant time, because a byte-by-byte compare leaks a prefix.
func VerifyPassword(encoded, password string) (PasswordCheck, error) {
	params, salt, digest, err := parsePasswordHash(encoded)
	if err != nil {
		return PasswordCheck{}, err
	}
	// #nosec G115 -- digest is the base64-decoded PHC field; hashes this gateway writes are
	// argon2KeyLen (32) bytes, well inside uint32.
	computed := argon2.IDKey([]byte(password), salt, params.time, params.memory, params.threads, uint32(len(digest)))
	if subtle.ConstantTimeCompare(computed, digest) != 1 {
		return PasswordCheck{}, nil
	}
	return PasswordCheck{Matched: true, NeedsRehash: params.below(currentArgonParams())}, nil
}

// DummyPasswordHash is a valid encoded hash with the current parameters and a digest nobody
// knows. Login runs VerifyPassword against it when the email is unknown so the answer takes the
// same work as a wrong password (plan D4/D7).
// #nosec G101 -- a public dummy hash with no known preimage; unknown-account logins check
// against it to spend the same argon2id work.
const DummyPasswordHash = "$argon2id$v=19$m=65536,t=4,p=2$YWNvcm5kLWR1bW15LXNhbA$zB6VQhkapYI0M77uJq6aVPx2pzTjeEF8RUqOrw2VQqo"

func (p argonParams) below(current argonParams) bool {
	return p.memory < current.memory || p.time < current.time || p.threads < current.threads
}

func encodePasswordHash(params argonParams, salt, digest []byte) string {
	encoding := base64.RawStdEncoding
	return fmt.Sprintf("$argon2id$v=19$m=%d,t=%d,p=%d$%s$%s",
		params.memory, params.time, params.threads,
		encoding.EncodeToString(salt), encoding.EncodeToString(digest))
}

func parsePasswordHash(encoded string) (argonParams, []byte, []byte, error) {
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 || parts[0] != "" || parts[1] != "argon2id" || parts[2] != "v=19" {
		return argonParams{}, nil, nil, fmt.Errorf("%w: expected the $argon2id$v=19$ form", ErrBadPasswordHash)
	}
	params, err := parseArgonParams(parts[3])
	if err != nil {
		return argonParams{}, nil, nil, err
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil || len(salt) == 0 {
		return argonParams{}, nil, nil, fmt.Errorf("%w: salt is not base64", ErrBadPasswordHash)
	}
	digest, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil || len(digest) == 0 {
		return argonParams{}, nil, nil, fmt.Errorf("%w: digest is not base64", ErrBadPasswordHash)
	}
	return params, salt, digest, nil
}

func parseArgonParams(spec string) (argonParams, error) {
	parts := strings.Split(spec, ",")
	if len(parts) != 3 {
		return argonParams{}, fmt.Errorf("%w: expected m,t,p", ErrBadPasswordHash)
	}
	memory, ok := parseArgonPart(parts[0], "m=")
	if !ok {
		return argonParams{}, fmt.Errorf("%w: malformed m parameter", ErrBadPasswordHash)
	}
	timeValue, ok := parseArgonPart(parts[1], "t=")
	if !ok {
		return argonParams{}, fmt.Errorf("%w: malformed t parameter", ErrBadPasswordHash)
	}
	threads, ok := parseArgonPart(parts[2], "p=")
	if !ok {
		return argonParams{}, fmt.Errorf("%w: malformed p parameter", ErrBadPasswordHash)
	}
	if threads > 255 {
		return argonParams{}, fmt.Errorf("%w: parameter out of range", ErrBadPasswordHash)
	}
	params := argonParams{memory: memory, time: timeValue, threads: uint8(threads)}
	if !validArgonParams(params) {
		return argonParams{}, fmt.Errorf("%w: parameter out of range", ErrBadPasswordHash)
	}
	return params, nil
}

func parseArgonPart(part, prefix string) (uint32, bool) {
	raw, found := strings.CutPrefix(part, prefix)
	if !found || raw == "" {
		return 0, false
	}
	number, err := strconv.ParseUint(raw, 10, 32)
	if err != nil {
		return 0, false
	}
	return uint32(number), true
}

func validArgonParams(params argonParams) bool {
	return params.memory > 0 && params.time > 0 && params.threads > 0
}
