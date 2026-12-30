// the placeholder-change refusal contract between control and a sandbox driver
//
// Part of the control package. A microsandbox placeholder lives in the sandbox's own config at
// create time; a change on an existing sandbox has to be applied through a supported driver
// path or refused before the vault is written. The driver implements the optional seam below
// and returns a readable refusal when it has no supported path.
package control

import (
	"context"
	"errors"
	"strings"

	"github.com/marcelowa/acornd/gateway/internal/sandbox"
)

// PlaceholderRefusalMessage is the readable sentence shown when an existing sandbox cannot
// apply a placeholder change. It never contains a secret value.
const PlaceholderRefusalMessage = sandbox.SecretPlaceholderRefusal

// SecretRefusedError is a readable caller mistake from control itself, mapped to HTTP 400.
type SecretRefusedError struct{ Message string }

func (e SecretRefusedError) Error() string { return e.Message }

// PlaceholderPreflight is the optional driver seam. A driver that implements it answers
// whether a placeholder change on an existing sandbox can be applied without changing
// anything; nil means the driver's SecretsChanged path will apply it, an error means the save
// is refused before the vault is written.
//
// The refusal error is readable and has no value. A sandbox.SecretRefusalError is recognized
// directly; another error may implement PlaceholderRefused() bool so control recognizes it as
// a deliberate refusal rather than an engine failure.
type PlaceholderPreflight interface {
	PreflightPlaceholderChange(ctx context.Context, sandboxName string, desired []sandbox.Secret) error
}

// placeholderRefusal is the marker a driver's refusal error can implement without importing
// this package. Any error returned from PlaceholderPreflight is still mapped to a refusal.
type placeholderRefusal interface {
	PlaceholderRefused() bool
}

func refusalFromDriver(err error) error {
	if err == nil {
		return nil
	}
	var secretRefusal sandbox.SecretRefusalError
	if sandbox.IsSecretRefusal(err) && errors.As(err, &secretRefusal) {
		message := strings.TrimSpace(secretRefusal.Message)
		if message == "" {
			message = PlaceholderRefusalMessage
		}
		return SecretRefusedError{Message: message}
	}
	var refusal placeholderRefusal
	if errors.As(err, &refusal) && !refusal.PlaceholderRefused() {
		return err
	}
	message := strings.TrimSpace(err.Error())
	if message == "" {
		message = PlaceholderRefusalMessage
	}
	return SecretRefusedError{Message: message}
}
