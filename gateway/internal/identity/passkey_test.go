package identity

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/descope/virtualwebauthn"
	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
)

func passkeyRequest(t *testing.T, url, host, origin, forwarded string) *http.Request {
	t.Helper()
	request := httptest.NewRequest(http.MethodPost, url+"/api/session/passkey/begin", strings.NewReader("{}"))
	if host != "" {
		request.Host = host
	}
	if origin != "" {
		request.Header.Set("Origin", origin)
	}
	if forwarded != "" {
		request.Header.Set("X-Forwarded-Proto", forwarded)
	}
	return request
}

func TestPasskeyContextOriginRules(t *testing.T) {
	cases := []struct {
		name      string
		url       string
		host      string
		origin    string
		forwarded string
		wantErr   error
		wantRPID  string
		wantOrig  string
	}{
		{"missing origin", "https://console.example.com", "", "", "", ErrPasskeyOriginRequired, "", ""},
		{"https hostname", "https://console.example.com", "", "https://console.example.com", "", nil, "console.example.com", "https://console.example.com"},
		{"https with port", "https://console.example.com:8443", "", "https://console.example.com:8443", "", nil, "console.example.com", "https://console.example.com:8443"},
		{"https case folds", "https://Console.Example.com", "", "https://Console.Example.com", "", nil, "console.example.com", "https://console.example.com"},
		{"http localhost with port", "http://localhost:7777", "", "http://localhost:7777", "", nil, "localhost", "http://localhost:7777"},
		{"http localhost no port", "http://localhost", "", "http://localhost", "", nil, "localhost", "http://localhost"},
		{"http non localhost", "http://console.example.com", "", "http://console.example.com", "", ErrPasskeyScheme, "", ""},
		{"forwarded proto cannot rescue http", "http://console.example.com", "", "http://console.example.com", "https", ErrPasskeyScheme, "", ""},
		{"http ip loopback", "http://127.0.0.1:7777", "", "http://127.0.0.1:7777", "", ErrPasskeyIPHost, "", ""},
		{"https ip loopback", "https://127.0.0.1:7777", "", "https://127.0.0.1:7777", "", ErrPasskeyIPHost, "", ""},
		{"https ipv6", "https://[::1]:8443", "", "https://[::1]:8443", "", ErrPasskeyIPHost, "", ""},
		{"origin host mismatch", "https://console.example.com", "", "https://evil.example.com", "", ErrPasskeyOriginMismatch, "", ""},
		{"origin path rejected", "https://console.example.com", "", "https://console.example.com/path", "", ErrPasskeyOriginMalformed, "", ""},
		{"origin query rejected", "https://console.example.com", "", "https://console.example.com?x=1", "", ErrPasskeyOriginMalformed, "", ""},
		{"single label https rejected", "https://intranet", "", "https://intranet", "", ErrPasskeyRPID, "", ""},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			ctx, err := PasskeyContextForRequest(passkeyRequest(t, test.url, test.host, test.origin, test.forwarded))
			if !errors.Is(err, test.wantErr) {
				t.Fatalf("err = %v, want %v", err, test.wantErr)
			}
			if err != nil {
				return
			}
			if ctx.RPID != test.wantRPID || ctx.Origin != test.wantOrig {
				t.Errorf("context = rpid %q origin %q, want %q %q", ctx.RPID, ctx.Origin, test.wantRPID, test.wantOrig)
			}
			if ctx.WebAuthn.Config.RPID != test.wantRPID || len(ctx.WebAuthn.Config.RPOrigins) != 1 || ctx.WebAuthn.Config.RPOrigins[0] != test.wantOrig {
				t.Errorf("webauthn config = %+v", ctx.WebAuthn.Config)
			}
			if ctx.WebAuthn.Config.AuthenticatorSelection.UserVerification != protocol.VerificationRequired {
				t.Errorf("user verification = %q, want required", ctx.WebAuthn.Config.AuthenticatorSelection.UserVerification)
			}
		})
	}
}

func TestUserHandleIsDeterministicEmailHash(t *testing.T) {
	email := "Ana@Example.com"
	wantSum := sha256.Sum256([]byte("ana@example.com"))
	want := wantSum[:32]
	got := UserHandle("  " + strings.ToLower(email) + " ")
	if string(got) != string(want) {
		t.Fatalf("UserHandle = %x, want first 32 bytes of sha256", got)
	}
	if len(got) != 32 || string(UserHandle("bo@example.com")) == string(got) {
		t.Errorf("user handle shape or uniqueness is wrong")
	}
	got[0] ^= 1
	if string(UserHandle(email)) == string(got) {
		t.Error("mutating a returned handle mutated the next one")
	}
}

func TestPasskeyCredentialConversionPreservesRawFlags(t *testing.T) {
	flags := uint8(protocol.FlagUserPresent | protocol.FlagUserVerified | protocol.FlagBackupEligible | protocol.FlagBackupState)
	converted := toWebAuthnCredential(PasskeyCredential{
		CredentialID: []byte("cred-1"),
		PublicKey:    []byte("pub-1"),
		SignCount:    7,
		Flags:        flags,
	})
	if !converted.Flags.UserPresent || !converted.Flags.UserVerified || !converted.Flags.BackupEligible || !converted.Flags.BackupState {
		t.Fatalf("flags = %+v, want user present/verified and backup eligible/state", converted.Flags)
	}
	if got := uint8(converted.Flags.ProtocolValue()); got != flags {
		t.Errorf("raw flags = %#x, want %#x", got, flags)
	}
	converted.Authenticator.CloneWarning = true
	verified := VerifiedPasskeyFrom(&converted)
	if verified.Flags != flags || verified.SignCount != 7 || !verified.CloneWarning || string(verified.CredentialID) != "cred-1" || string(verified.PublicKey) != "pub-1" {
		t.Errorf("verified = %+v", verified)
	}
	if empty := VerifiedPasskeyFrom(nil); empty.Flags != 0 || empty.CredentialID != nil {
		t.Errorf("nil credential = %+v", empty)
	}
}

func TestPasskeyUserKeepsFallbacksAndCredentials(t *testing.T) {
	user := NewPasskeyUser("  ", "", "", []PasskeyCredential{{CredentialID: []byte("id")}})
	if len(user.WebAuthnCredentials()) != 1 {
		t.Errorf("empty user = %+v", user)
	}
	user = NewPasskeyUser("Ana@Example.com", "Ana", "", nil)
	if user.WebAuthnName() != "Ana" || user.WebAuthnDisplayName() != "Ana" || string(user.WebAuthnID()) != string(UserHandle("ana@example.com")) {
		t.Errorf("user = %+v", user)
	}
	user = NewPasskeyUser("ana@example.com", "ana@example.com", "Ana Display", nil)
	if user.WebAuthnDisplayName() != "Ana Display" {
		t.Errorf("display = %q, want Ana Display", user.WebAuthnDisplayName())
	}
}

func TestPasskeyCeremonyHelpersRoundTripWithBackupFlags(t *testing.T) {
	request := passkeyRequest(t, "https://console.example.com", "", "https://console.example.com", "")
	ctx, err := PasskeyContextForRequest(request)
	if err != nil {
		t.Fatalf("context: %v", err)
	}
	user := NewPasskeyUser("ana@example.com", "ana@example.com", "Ana", nil)
	creation, session, err := ctx.BeginRegistration(user, []PasskeyCredential{{CredentialID: []byte("old")}})
	if err != nil {
		t.Fatalf("begin registration: %v", err)
	}
	if len(creation.Response.CredentialExcludeList) != 1 || creation.Response.AuthenticatorSelection.ResidentKey != protocol.ResidentKeyRequirementRequired {
		t.Fatalf("creation options = %+v", creation.Response)
	}
	if creation.Response.RelyingParty.ID != ctx.RPID {
		t.Errorf("rp id = %q, want %q", creation.Response.RelyingParty.ID, ctx.RPID)
	}
	creationJSON, err := json.Marshal(creation)
	if err != nil {
		t.Fatalf("marshal creation: %v", err)
	}
	attestationOptions, err := virtualwebauthn.ParseAttestationOptions(string(creationJSON))
	if err != nil {
		t.Fatalf("parse attestation options: %v", err)
	}
	rp := virtualwebauthn.RelyingParty{ID: ctx.RPID, Name: "acornd", Origin: ctx.Origin}
	auth := virtualwebauthn.NewAuthenticatorWithOptions(virtualwebauthn.AuthenticatorOptions{
		BackupEligible: true,
		BackupState:    true,
	})
	cred := virtualwebauthn.NewCredential(virtualwebauthn.KeyTypeEC2)
	attestation := virtualwebauthn.CreateAttestationResponse(rp, auth, cred, *attestationOptions)
	registered, err := ctx.FinishRegistration(user, *session, []byte(attestation))
	if err != nil {
		t.Fatalf("finish registration: %v", err)
	}
	verified := VerifiedPasskeyFrom(registered)
	if verified.Flags&uint8(protocol.FlagBackupEligible) == 0 || verified.Flags&uint8(protocol.FlagBackupState) == 0 {
		t.Errorf("stored flags = %#x, want backup eligible and state", verified.Flags)
	}
	stored := &PasskeyCredential{
		CredentialID: verified.CredentialID,
		PublicKey:    verified.PublicKey,
		SignCount:    verified.SignCount,
		Flags:        verified.Flags,
	}
	loginUser := NewPasskeyUser("ana@example.com", "ana@example.com", "Ana", []PasskeyCredential{*stored})
	assertion, loginSession, err := ctx.BeginLogin(loginUser)
	if err != nil {
		t.Fatalf("begin login: %v", err)
	}
	assertionJSON, _ := json.Marshal(assertion)
	assertionOptions, err := virtualwebauthn.ParseAssertionOptions(string(assertionJSON))
	if err != nil {
		t.Fatalf("parse assertion options: %v", err)
	}
	cred.Counter = 1
	auth.Options.UserHandle = nil
	assertionResponse := virtualwebauthn.CreateAssertionResponse(rp, auth, cred, *assertionOptions)
	loggedIn, err := ctx.FinishLogin(loginUser, *loginSession, []byte(assertionResponse))
	if err != nil {
		t.Fatalf("finish login: %v", err)
	}
	if got := VerifiedPasskeyFrom(loggedIn); got.SignCount != 1 || got.CloneWarning {
		t.Errorf("login result = %+v", got)
	}

	discoverable, discoverableSession, err := ctx.BeginDiscoverableLogin()
	if err != nil {
		t.Fatalf("begin discoverable login: %v", err)
	}
	if len(discoverable.Response.AllowedCredentials) != 0 {
		t.Errorf("discoverable login offered allowed credentials: %+v", discoverable.Response.AllowedCredentials)
	}
	discoverableJSON, _ := json.Marshal(discoverable)
	discoverableOptions, err := virtualwebauthn.ParseAssertionOptions(string(discoverableJSON))
	if err != nil {
		t.Fatalf("parse discoverable options: %v", err)
	}
	cred.Counter = 2
	auth.Options.UserHandle = UserHandle("ana@example.com")
	discoverableResponse := virtualwebauthn.CreateAssertionResponse(rp, auth, cred, *discoverableOptions)
	lookup := func(rawID, userHandle []byte) (*PasskeyUser, error) {
		if string(rawID) != string(stored.CredentialID) || string(userHandle) != string(UserHandle("ana@example.com")) {
			return nil, errors.New("not this user")
		}
		return NewPasskeyUser("ana@example.com", "ana@example.com", "Ana", []PasskeyCredential{*stored}), nil
	}
	loggedIn, err = ctx.FinishDiscoverableLogin(lookup, *discoverableSession, []byte(discoverableResponse))
	if err != nil {
		t.Fatalf("finish discoverable login: %v", err)
	}
	if got := VerifiedPasskeyFrom(loggedIn); got.SignCount != 2 || got.CloneWarning {
		t.Errorf("discoverable login result = %+v", got)
	}
	rawID, err := CredentialIDFromAssertion([]byte(discoverableResponse))
	if err != nil || string(rawID) != string(cred.ID) {
		t.Errorf("credential id = %q, %v; want %q", rawID, err, cred.ID)
	}
	if _, err := CredentialIDFromAssertion([]byte("not json")); err == nil {
		t.Error("malformed assertion yielded a credential id")
	}
	if _, err := ctx.FinishDiscoverableLogin(func(_, _ []byte) (*PasskeyUser, error) { return nil, nil }, *discoverableSession, []byte(discoverableResponse)); err == nil {
		t.Error("nil lookup user was accepted")
	}
	// An interface value holding the user is enough for the library; compile-time check stays here.
	var _ webauthn.User = user
}
