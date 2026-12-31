package identity

import (
	"encoding/base64"
	"errors"
	"strings"
	"testing"

	"golang.org/x/crypto/argon2"
)

func TestPasswordHashRoundTripAndWrongPassword(t *testing.T) {
	password := "correct horse battery staple"
	encoded, err := HashPassword(password)
	if err != nil {
		t.Fatalf("hash: %v", err)
	}
	if !strings.HasPrefix(encoded, "$argon2id$v=19$m=65536,t=4,p=2$") {
		t.Fatalf("hash = %q, want the current argon2id parameters in PHC form", encoded)
	}
	if strings.Contains(encoded, password) {
		t.Fatalf("the encoded hash contains the password: %q", encoded)
	}
	check, err := VerifyPassword(encoded, password)
	if err != nil {
		t.Fatalf("verify: %v", err)
	}
	if !check.Matched || check.NeedsRehash {
		t.Errorf("check = %+v, want a current match", check)
	}

	other, err := HashPassword(password)
	if err != nil {
		t.Fatalf("second hash: %v", err)
	}
	if other == encoded {
		t.Error("two hashes of one password used the same salt")
	}

	wrong, err := VerifyPassword(encoded, password+"!")
	if err != nil {
		t.Fatalf("verify wrong: %v", err)
	}
	if wrong.Matched {
		t.Error("a wrong password matched")
	}
}

func TestPasswordPolicyCountsCharactersAndKeepsBytes(t *testing.T) {
	cases := []struct {
		name     string
		password string
		wantErr  error
	}{
		{"eleven characters", "abcdefghijk", ErrPasswordTooShort},
		{"twelve characters", "abcdefghijkl", nil},
		{"256 characters", strings.Repeat("a", 256), nil},
		{"257 characters", strings.Repeat("a", 257), ErrPasswordTooLong},
		{"twelve runes", strings.Repeat("🌰", 12), nil},
		{"eleven runes", strings.Repeat("🌰", 11), ErrPasswordTooShort},
		{"a listed common password", "password1234", ErrCommonPassword},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			_, err := HashPassword(test.password)
			if !errors.Is(err, test.wantErr) {
				t.Fatalf("err = %v, want %v", err, test.wantErr)
			}
		})
	}

	// No trim and no normalization: the exact bytes typed are what gets verified.
	spaced := "  correct horse  "
	encoded, err := HashPassword(spaced)
	if err != nil {
		t.Fatalf("hash spaced: %v", err)
	}
	if check, err := VerifyPassword(encoded, strings.TrimSpace(spaced)); err != nil || check.Matched {
		t.Errorf("the hash forgave the spaces: %+v, %v", check, err)
	}
	if check, err := VerifyPassword(encoded, spaced); err != nil || !check.Matched {
		t.Errorf("the exact spaced password did not match: %+v, %v", check, err)
	}

	nfc := "café-café-café"
	nfd := "cafe\u0301-cafe\u0301-cafe\u0301"
	encoded, err = HashPassword(nfc)
	if err != nil {
		t.Fatalf("hash nfc: %v", err)
	}
	if check, err := VerifyPassword(encoded, nfd); err != nil || check.Matched {
		t.Errorf("the hash normalized Unicode: %+v, %v", check, err)
	}
	// The common list is exact too: changing its case is a different string.
	if _, err := HashPassword("Password1234"); err != nil {
		t.Errorf("case was normalized before the common check: %v", err)
	}
}

func TestEveryBundledCommonPasswordIsRefused(t *testing.T) {
	if len(commonPasswords) == 0 {
		t.Fatal("the common-password list is empty")
	}
	for _, password := range commonPasswords {
		if _, err := HashPassword(password); !errors.Is(err, ErrCommonPassword) {
			t.Errorf("HashPassword(%q) = %v, want ErrCommonPassword", password, err)
		}
	}
}

func TestVerifyPasswordRefusesMalformedHashes(t *testing.T) {
	valid, err := HashPassword("abcdefghijkl")
	if err != nil {
		t.Fatalf("hash: %v", err)
	}
	cases := []struct {
		name    string
		encoded string
	}{
		{"empty", ""},
		{"not PHC", "not-a-hash"},
		{"wrong algorithm", strings.Replace(valid, "argon2id", "argon2i", 1)},
		{"wrong version", strings.Replace(valid, "v=19", "v=18", 1)},
		{"missing field", strings.Join(strings.Split(valid, "$")[:5], "$")},
		{"missing salt", "$argon2id$v=19$m=65536,t=3,p=1$$" + strings.Split(valid, "$")[5]},
		{"bad salt", replaceField(valid, 4, "not base64!")},
		{"bad digest", replaceField(valid, 5, "not base64!")},
		{"missing parameter", "$argon2id$v=19$m=65536,t=3$c2FsdHNhbHRzYWx0c2FsdA$aGFzaA"},
		{"unknown parameter", "$argon2id$v=19$m=65536,t=3,p=1,x=2$c2FsdHNhbHRzYWx0c2FsdA$aGFzaA"},
		{"zero memory", "$argon2id$v=19$m=0,t=3,p=1$c2FsdHNhbHRzYWx0c2FsdA$aGFzaA"},
		{"zero time", "$argon2id$v=19$m=65536,t=0,p=1$c2FsdHNhbHRzYWx0c2FsdA$aGFzaA"},
		{"zero threads", "$argon2id$v=19$m=65536,t=3,p=0$c2FsdHNhbHRzYWx0c2FsdA$aGFzaA"},
		{"bad number", "$argon2id$v=19$m=nope,t=3,p=1$c2FsdHNhbHRzYWx0c2FsdA$aGFzaA"},
		{"threads overflow", "$argon2id$v=19$m=65536,t=3,p=256$c2FsdHNhbHRzYWx0c2FsdA$aGFzaA"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			if _, err := VerifyPassword(test.encoded, "abcdefghijkl"); !errors.Is(err, ErrBadPasswordHash) {
				t.Fatalf("err = %v, want ErrBadPasswordHash", err)
			}
		})
	}
}

func TestVerifyPasswordNeedsRehashOnlyBelowCurrentParameters(t *testing.T) {
	password := "abcdefghijkl"
	salt := []byte("0123456789abcdef")
	cases := []struct {
		name         string
		time         uint32
		memory       uint32
		threads      uint8
		wantRehashed bool
	}{
		{"current", argon2Time, argon2Memory, argon2Threads, false},
		{"higher time", argon2Time + 1, argon2Memory, argon2Threads, false},
		{"higher memory", argon2Time, argon2Memory * 2, argon2Threads, false},
		{"higher threads", argon2Time, argon2Memory, argon2Threads + 1, false},
		{"most threads", argon2Time, argon2Memory, 255, false},
		{"lower time", argon2Time - 1, argon2Memory, argon2Threads, true},
		{"lower memory", argon2Time, argon2Memory / 2, argon2Threads, true},
		{"lower threads", argon2Time, argon2Memory, argon2Threads - 1, true},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			encoded := encodedWith(password, test.time, test.memory, test.threads, salt)
			check, err := VerifyPassword(encoded, password)
			if err != nil {
				t.Fatalf("verify: %v", err)
			}
			if !check.Matched || check.NeedsRehash != test.wantRehashed {
				t.Errorf("check = %+v, want matched=%v needs-rehash=%v", check, true, test.wantRehashed)
			}
		})
	}
}

func TestDummyPasswordHashWastesCurrentWorkAndNeverMatches(t *testing.T) {
	check, err := VerifyPassword(DummyPasswordHash, "any password at all")
	if err != nil {
		t.Fatalf("verify dummy: %v", err)
	}
	if check.Matched {
		t.Fatal("the dummy hash matched a password")
	}
	if check.NeedsRehash {
		t.Error("the dummy hash uses parameters below the current ones")
	}
	if !strings.HasPrefix(DummyPasswordHash, "$argon2id$v=19$m=65536,t=4,p=2$") {
		t.Errorf("DummyPasswordHash = %q, want the current parameters", DummyPasswordHash)
	}
}

func replaceField(encoded string, index int, value string) string {
	parts := strings.Split(encoded, "$")
	parts[index] = value
	return strings.Join(parts, "$")
}

func encodedWith(password string, time, memory uint32, threads uint8, salt []byte) string {
	digest := argon2.IDKey([]byte(password), salt, time, memory, threads, 32)
	enc := base64.RawStdEncoding
	return "$argon2id$v=19$m=" + itoa(memory) + ",t=" + itoa(time) + ",p=" + itoa(uint32(threads)) +
		"$" + enc.EncodeToString(salt) + "$" + enc.EncodeToString(digest)
}

func itoa(value uint32) string {
	if value == 0 {
		return "0"
	}
	var out []byte
	for value > 0 {
		out = append([]byte{byte('0' + value%10)}, out...)
		value /= 10
	}
	return string(out)
}
