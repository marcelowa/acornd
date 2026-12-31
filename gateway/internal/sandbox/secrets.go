// Secret delivery: what a sandbox engine can do with a value a command needs. The vault is
// engine-neutral; this is the part that is not. See docs/adr/0021-a-vault-for-tool-secrets.md.
package sandbox

import (
	"context"
	"errors"
)

// Delivery is how an engine makes a secret available to a command.
type Delivery int

const (
	// DeliverySubstitute keeps the value on the host and puts a placeholder in the guest. The
	// engine substitutes the real value only for the secret's allowed hosts. The value never
	// enters the sandbox.
	DeliverySubstitute Delivery = iota
	// DeliveryEnvironment puts the value in the sandbox environment. The guest can read it,
	// and the interface must say so.
	DeliveryEnvironment
)

func (d Delivery) String() string {
	switch d {
	case DeliverySubstitute:
		return "substitute"
	case DeliveryEnvironment:
		return "environment"
	default:
		return "unknown"
	}
}

// Secret is one value a sandbox receives. Value is handed only to a Driver; Policy.Render
// writes a source reference, never this field.
type Secret struct {
	Name        string
	Description string
	Value       string
	Hosts       []string
	Placeholder string
	Headers     bool
	Query       bool
	Body        bool
	AllowEnv    bool
}

// SecretChange says how an update landed. RestartRequired is true when the engine could not
// put the change into the running sandbox: the next start will have it.
type SecretChange struct {
	RestartRequired bool
}

// SecretPlaceholderRefusal is the sentence shown when a sandbox cannot apply a placeholder
// change. It never names a value.
const SecretPlaceholderRefusal = "This sandbox cannot apply the placeholder change. Nothing was saved; the existing placeholder is unchanged."

// SecretRefusalError is a secret change an engine refuses before it modifies anything. The
// vault write, the sandbox config and the running sandbox stay as they were. Control maps it
// to a readable 400 response instead of reporting a sandbox problem.
type SecretRefusalError struct {
	Message string
}

func (e SecretRefusalError) Error() string { return e.Message }

// RefuseSecretChange builds the typed refusal control turns into a 400 response.
func RefuseSecretChange(message string) error {
	return SecretRefusalError{Message: message}
}

// IsSecretRefusal reports whether err is an engine's pre-save secret refusal.
func IsSecretRefusal(err error) bool {
	var refusal SecretRefusalError
	return errors.As(err, &refusal)
}

// PlaceholderMigrator is an engine that keeps placeholders in stored sandbox config. The
// gateway runs it once at boot before rewriting the vault's old default placeholders, so every
// existing sandbox gets the new literal and a crash leaves the work to repeat safely.
type PlaceholderMigrator interface {
	MigrateDefaultPlaceholders(ctx context.Context, name string, secrets []Secret) error
}

// EnvRunner is the test seam for a command that needs extra environment entries. A Runner that
// implements it can assert what a secret's value looked like on its way to the engine without the
// test having to read the host's environment.
type EnvRunner interface {
	RunEnv(ctx context.Context, env []string, args ...string) (string, error)
}
