// The setup code: the one credential an install has before it has an owner.
//
// ADR 0036 §3. Until an admin exists nothing proves the person at the browser, and a console that
// answers whoever reaches the port is the window ADR 0032 left between "open by default" and "a
// door". The code closes it: `acornd start` prints it on the terminal (or into the 0600 log), it
// proves ownership when somebody claims the install, and it stops being accepted the moment an
// admin exists — the check is "no admin", not a deleted file, so a code left on disk is harmless.
package identity

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// SetupCodeFile is the file inside the install folder that holds the code. It sits beside the token
// and people.json, and ADR 0014 keeps that folder out of every sandbox mount, so an agent in a
// workspace cannot read the code that would let it claim the install.
const SetupCodeFile = "setup-code"

// ErrNoSetupCode is an install with no code file: nothing has asked for one, or it was disabled.
var ErrNoSetupCode = errors.New("this install has no setup code")

// ReadSetupCode is the install's code. A missing file is ErrNoSetupCode, which the caller can print
// as it is.
func ReadSetupCode(dir string) (string, error) {
	path := filepath.Join(dir, SetupCodeFile)
	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", fmt.Errorf("%w: run `acornd setup-code`", ErrNoSetupCode)
		}
		return "", err
	}
	code := strings.TrimSpace(string(data))
	if code == "" {
		return "", fmt.Errorf("%s is empty", path)
	}
	return code, nil
}

// EnsureSetupCode returns the install's code, minting one when there is none, and reports whether it
// minted one so the caller can say where it went instead of printing a credential nobody asked for.
//
// A file that exists and cannot be read is a problem to report, not a reason to mint over it: the
// running console may be about to accept exactly that code.
func EnsureSetupCode(dir string) (code string, minted bool, err error) {
	code, err = ReadSetupCode(dir)
	if err == nil {
		return code, false, nil
	}
	if !errors.Is(err, ErrNoSetupCode) {
		return "", false, err
	}
	if code, err = RotateSetupCode(dir); err != nil {
		return "", false, err
	}
	return code, true, nil
}

// RotateSetupCode replaces the install's code and returns the new one. The old code stops working at
// once, which is the answer to a code read over somebody's shoulder.
func RotateSetupCode(dir string) (string, error) {
	token, err := NewLinkToken()
	if err != nil {
		return "", fmt.Errorf("minting a setup code: %w", err)
	}
	code := DisplayLinkToken(token)
	if err := writeWhole(dir, SetupCodeFile, code+"\n"); err != nil {
		return "", err
	}
	return code, nil
}

// DisableSetupCode removes the code. It is never a lockout: the install token still signs in on the
// same form, which is why removing the code is a decision somebody may make (ADR 0036 §3).
func DisableSetupCode(dir string) error {
	if err := os.Remove(filepath.Join(dir, SetupCodeFile)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// MatchSetupCode compares a code somebody typed against the install's, in constant time. A missing
// file is not a match and not an error: a disabled code is refused like a wrong one, and the form
// says the same sentence either way.
func MatchSetupCode(dir, given string) (bool, error) {
	want, err := ReadSetupCode(dir)
	if err != nil {
		if errors.Is(err, ErrNoSetupCode) {
			return false, nil
		}
		return false, err
	}
	return sameSecret(NormalizeLinkToken(given), NormalizeLinkToken(want)), nil
}

// writeWhole replaces a file inside the install folder with its content, 0600 and whole: written
// beside its destination and renamed onto it, so a reader never sees a half-written credential and
// the mode is never looser than 0600 — a secret created world-readable for one syscall is a secret
// that leaked.
func writeWhole(dir, name, content string) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	file, err := os.CreateTemp(dir, "."+name+"-")
	if err != nil {
		return err
	}
	// CreateTemp creates 0600 by design; the explicit chmod is for the umask on a filesystem that
	// ignores it, which is the difference between a secret and a public file.
	if err := file.Chmod(0o600); err != nil {
		_ = file.Close()
		return err
	}
	_, writeErr := file.WriteString(content)
	closeErr := file.Close()
	if writeErr != nil || closeErr != nil {
		_ = os.Remove(file.Name())
		return errors.Join(writeErr, closeErr)
	}
	if err := os.Rename(file.Name(), filepath.Join(dir, name)); err != nil {
		_ = os.Remove(file.Name())
		return err
	}
	return nil
}
