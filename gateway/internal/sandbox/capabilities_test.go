package sandbox

import (
	"context"
	"errors"
	"testing"
)

// How a value reaches a command is a promise made to the person who typed it, so the two names
// are pinned: "substitute" is the one where the guest never sees it.
func TestDeliverySaysWhichPromiseItIs(t *testing.T) {
	cases := map[Delivery]string{
		DeliverySubstitute: "substitute",
		DeliveryNone:       "none",
		Delivery(99):       "unknown",
	}
	for delivery, want := range cases {
		if got := delivery.String(); got != want {
			t.Errorf("Delivery(%d).String() = %q, want %q", int(delivery), got, want)
		}
	}
}

// The host engine is the one that is not isolated, and everything it says follows from that: no
// artifacts to install, no state of its own, no environment to find it by — and no tool secrets,
// because there is no guest to keep a value out of. A surface that
// describes the sandbox reads these answers, so a wrong one is a lie in the interface.
func TestTheHostEngineSaysWhatItIs(t *testing.T) {
	host := &Host{}
	if host.Isolated() {
		t.Error("the host engine is not isolated")
	}
	if host.InstallDir() != "" || host.StateDir() != "" {
		t.Error("the host engine has no artifacts and no state folder")
	}
	if host.Env() != nil {
		t.Errorf("the host engine has no store to find, env = %v", host.Env())
	}
	if !host.Installed() || host.Install(context.Background(), nil) != nil {
		t.Error("the host engine is always installed and installing it does nothing")
	}
	if host.Usable() != nil || host.Egress() != nil {
		t.Error("the host engine runs where the gateway already runs")
	}
	if err := host.Create(context.Background(), Policy{}, "w"); err != nil {
		t.Errorf("there is nothing to create for a workspace on the host: %v", err)
	}
	if host.SecretDelivery() != DeliveryNone {
		t.Error("the host engine has no secrets")
	}
	change, err := host.SecretsChanged(context.Background(), "w", nil)
	if err != nil || change.RestartRequired {
		t.Errorf("there are no secrets to change: %v, %+v", err, change)
	}
	for name, call := range map[string]error{
		"start": host.Start(context.Background(), "w", nil),
		"stop":  host.Stop(context.Background(), "w"),
		"rm":    host.Remove(context.Background(), "w"),
	} {
		if call != nil {
			t.Errorf("%s on the host engine = %v", name, call)
		}
	}
}

// What a secret can do is the engine's answer, not this package's: the manager asks the engine and
// reports what it says. With no engine it does not claim the workspace has none.
func TestTheManagerReportsWhatTheEngineCanDo(t *testing.T) {
	driver := &capabilityDriver{}
	manager := openWith(t, driver)
	if manager.SecretDelivery() != DeliveryNone {
		t.Error("the engine said none")
	}
	if got := manager.Nesting(context.Background()); !got.Available || got.Reason != "the CPU has it" {
		t.Errorf("nesting = %+v, want the engine's answer passed through", got)
	}

	withoutDriver := &Manager{}
	if withoutDriver.SecretDelivery() != DeliverySubstitute {
		t.Error("a missing engine is not an engine without secrets")
	}
}

// A manager that has recorded why sandboxes cannot run refuses to change secrets, and never asks
// the engine: the answer would be about a sandbox that does not exist.
func TestSecretsAreRefusedWhenSandboxesCannotRunHere(t *testing.T) {
	driver := &capabilityDriver{}
	manager := openWith(t, driver)
	manager.problem = errors.New("no hypervisor")
	if _, err := manager.SecretsChanged(context.Background(), "w", []Secret{{Name: "K", Value: "v"}}); err == nil {
		t.Fatal("a machine that cannot sandbox should refuse the change")
	}
	if driver.ran("secrets") {
		t.Error("the engine should not be asked about a sandbox that cannot run")
	}

	manager.problem = nil
	if _, err := manager.SecretsChanged(context.Background(), "w", nil); err != nil {
		t.Fatal(err)
	}
	if !driver.ran("secrets") {
		t.Error("the engine should be asked once the machine can sandbox")
	}
}

// capabilityDriver is the engine the capability questions are asked of: its answers are the
// interesting ones, so they are not the zero values the other fake returns.
type capabilityDriver struct {
	fakeDriver
}

func (c *capabilityDriver) SecretDelivery() Delivery { return DeliveryNone }
func (c *capabilityDriver) Nesting(context.Context) NestingSupport {
	return NestingSupport{Available: true, Reason: "the CPU has it"}
}
func (c *capabilityDriver) SecretsChanged(context.Context, string, []Secret) (SecretChange, error) {
	c.calls = append(c.calls, "secrets")
	return SecretChange{}, nil
}
