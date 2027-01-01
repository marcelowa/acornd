package control

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/protocol"
	"github.com/marcelowa/acornd/gateway/internal/sandbox"
)

const oneTimeTestValue = "one-time-test-value"

// oneTimeControl is a pending-queue control whose engine substitutes through a proxy here, with
// that proxy running for one stored secret.
func oneTimeControl(t *testing.T) (*Control, *fakeWorker, string) {
	t.Helper()
	control, worker, path := newPendingTestControl(t)
	manager, err := sandbox.Open(context.Background(), sandbox.Options{DataDir: t.TempDir(), Driver: &stuckProxyDriver{}})
	if err != nil {
		t.Fatal(err)
	}
	control.opts.Sandbox = manager
	t.Cleanup(control.stopSecretsProxy)
	if _, err := control.startSecretsProxy(sandbox.DeliverySubstitute, []sandbox.Secret{{
		Name: "STORED", Value: "stored-value", Hosts: []string{"api.example.com"}, Headers: true,
	}}); err != nil {
		t.Fatal(err)
	}
	worker.answer["prompt"] = map[string]string{"submissionId": "42"}
	return control, worker, path
}

func (c *Control) hasOneTimeGrants() bool {
	c.oneTime.mu.Lock()
	defer c.oneTime.mu.Unlock()
	return len(c.oneTime.grants) > 0
}

func askOneTime(t *testing.T, control *Control, worker *fakeWorker, id, name string) protocol.Command {
	t.Helper()
	control.handleSecretRequest(protocol.Frame{
		Type: "secret_request", ID: id, ConversationID: "7", ToolCallID: "call-" + id, Name: name,
		Description: "a code", Hosts: []string{"api.example.com"}, OneTime: true,
	})
	return waitForSecretAnswer(t, worker, id)
}

func answerOneTime(t *testing.T, control *Control, value string) (string, error) {
	t.Helper()
	pending := control.StateFor(Caller{}, "7").Pending
	if len(pending) != 1 {
		t.Fatalf("pending = %+v", pending)
	}
	prompt, ok := control.ClaimSecretRequest(pending[0].RequestID)
	if !ok {
		t.Fatal("claim")
	}
	result, recorded, err := control.AnswerOneTime(prompt, OneTimeAnswer{
		Value: value, Description: prompt.Description, Hosts: prompt.Hosts,
	})
	if err != nil {
		control.ReleaseSecretRequest(prompt.RequestID)
		return "", err
	}
	if !recorded {
		t.Fatal("not recorded")
	}
	return result.Placeholder, nil
}

func oneTimeOutcome(t *testing.T, control *Control) string {
	t.Helper()
	answered := control.answeredSnapshot()
	if len(answered) != 1 || !answered[0].OneTime {
		t.Fatalf("answered = %+v", answered)
	}
	return answered[0].Outcome
}

func TestAOneTimeAnswerMakesAGrantThatEndsWithItsContinuationRun(t *testing.T) {
	control, worker, path := oneTimeControl(t)
	if answer := askOneTime(t, control, worker, "s1", "OTP"); !answer.Queued || !answer.OneTime {
		t.Fatalf("answer = %+v", answer)
	}
	placeholder, err := answerOneTime(t, control, oneTimeTestValue)
	if err != nil {
		t.Fatal(err)
	}
	prompt := findPromptCommand(worker, "7")
	if prompt == nil || !strings.Contains(prompt.Text, "active for one use") ||
		!strings.Contains(prompt.Text, placeholder) || strings.Contains(prompt.Text, oneTimeTestValue) {
		t.Fatalf("continuation = %+v", prompt)
	}
	if payload, _ := os.ReadFile(path); strings.Contains(string(payload), oneTimeTestValue) {
		t.Error("the pending file holds the value")
	}
	if control.SecretsRestart() {
		t.Error("a one-time answer owes no restart")
	}
	if got := control.supportOptions().Ephemeral; len(got) != 1 || got[0] != oneTimeTestValue {
		t.Errorf("redaction values = %v", got)
	}

	// Another run ending leaves the grant; the continuation's own run ends it.
	control.oneTimeSettled("7", "41")
	if !control.hasOneTimeGrants() || oneTimeOutcome(t, control) != outcomeActive {
		t.Fatal("an earlier run dropped the grant")
	}
	control.oneTimeSettled("7", "42")
	if control.hasOneTimeGrants() || oneTimeOutcome(t, control) != outcomeUnused {
		t.Fatalf("outcome = %s", oneTimeOutcome(t, control))
	}
}

func TestAOneTimeGrantEndsWhenUsedStoppedOrRestarted(t *testing.T) {
	for name, end := range map[string]struct {
		end  func(*Control)
		want string
	}{
		"used": {func(c *Control) {
			id := c.answeredSnapshot()[0].RequestID
			c.oneTimeUsed(id, "OTP", "api.example.com")
		}, outcomeUsed},
		"stopped": {func(c *Control) { c.cancelSecrets("7") }, outcomeUnused},
		"closed":  {func(c *Control) { c.Close() }, outcomeUnused},
		"worker died": {func(c *Control) {
			c.workerFailed(c.worker, errors.New("gone"))
		}, outcomeUnused},
	} {
		t.Run(name, func(t *testing.T) {
			control, worker, _ := oneTimeControl(t)
			askOneTime(t, control, worker, "s1", "OTP")
			if _, err := answerOneTime(t, control, oneTimeTestValue); err != nil {
				t.Fatal(err)
			}
			end.end(control)
			if control.hasOneTimeGrants() || oneTimeOutcome(t, control) != end.want {
				t.Errorf("outcome = %s, want %s", oneTimeOutcome(t, control), end.want)
			}
		})
	}
}

// Issue #211: a workspace with no stored secret takes a one-time value on first use.
func TestAOneTimeRequestNeedsNoStoredSecret(t *testing.T) {
	control, worker, _ := newPendingTestControl(t)
	manager, err := sandbox.Open(context.Background(), sandbox.Options{DataDir: t.TempDir(), Driver: &stuckProxyDriver{}})
	if err != nil {
		t.Fatal(err)
	}
	control.opts.Sandbox = manager
	t.Cleanup(control.stopSecretsProxy)
	policy := control.opts.Workspace.SandboxPolicy(control.opts.DataDir, control.opts.UserHome)
	control.applyProxyToPolicy(&policy, manager, sandbox.DeliverySubstitute, &sandboxSecrets{})
	if policy.SecretProxy == nil {
		t.Fatal("a workspace with no secrets has no proxy")
	}
	if answer := askOneTime(t, control, worker, "s1", "OTP"); !answer.Queued {
		t.Fatalf("answer = %+v", answer)
	}
	worker.answer["prompt"] = map[string]string{"submissionId": "42"}
	if _, err := answerOneTime(t, control, oneTimeTestValue); err != nil {
		t.Fatal(err)
	}
}

// A gateway restart loses the value, and the card says it was not used.
func TestALiveOneTimeValueDoesNotSurviveARestart(t *testing.T) {
	control, worker, path := oneTimeControl(t)
	askOneTime(t, control, worker, "s1", "OTP")
	if _, err := answerOneTime(t, control, oneTimeTestValue); err != nil {
		t.Fatal(err)
	}
	reopened, _ := reopenPendingControl(t, control.opts.DataDir, path)
	if got := oneTimeOutcome(t, reopened); got != outcomeUnused {
		t.Errorf("outcome after a restart = %s", got)
	}
}

func TestOneTimeRefusals(t *testing.T) {
	control, worker, _ := oneTimeControl(t)
	askOneTime(t, control, worker, "s1", "OTP")

	// A refused answer leaves the card waiting.
	for value, want := range map[string]string{"": "needs a value", "x$ACORND_OTP x": "OTP"} {
		if _, err := answerOneTime(t, control, value); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("value %q: %v", value, err)
		}
	}
	control.stopSecretsProxy()
	if _, err := answerOneTime(t, control, oneTimeTestValue); err == nil ||
		!strings.Contains(err.Error(), "no longer has a running secrets proxy") {
		t.Errorf("proxy gone: %v", err)
	}
	if control.hasOneTimeGrants() || len(control.pendingSnapshot()) != 1 {
		t.Fatalf("pending = %+v", control.pendingSnapshot())
	}

	answer := askOneTime(t, control, worker, "s2", "OTHER")
	if !answer.Cancelled || !strings.Contains(answer.Reason, "secrets proxy, which is not running") {
		t.Errorf("request without a proxy = %+v", answer)
	}
}

// Two cards for one name, both past their first check: only one may take the placeholder.
func TestTwoOneTimeAnswersCannotShareAPlaceholder(t *testing.T) {
	control, worker, _ := oneTimeControl(t)
	control.handleSecretRequest(protocol.Frame{
		Type: "secret_request", ID: "s1", ConversationID: "7", Name: "OTP",
		Description: "a code", Hosts: []string{"api.example.com"}, OneTime: true,
	})
	waitForSecretAnswer(t, worker, "s1")
	control.handleSecretRequest(protocol.Frame{
		Type: "secret_request", ID: "s2", ConversationID: "8", Name: "OTP",
		Description: "a code", Hosts: []string{"api.example.com"}, OneTime: true,
	})
	waitForSecretAnswer(t, worker, "s2")
	var prompts []SecretPrompt
	for _, pending := range control.pendingSnapshot() {
		prompt, _ := control.ClaimSecretRequest(pending.RequestID)
		prompts = append(prompts, prompt)
	}
	if len(prompts) != 2 {
		t.Fatalf("cards = %+v", prompts)
	}
	// Both wait for lifecycle, so both have checked before either installs.
	control.lifecycle.Lock()
	results := make(chan error, len(prompts))
	for _, prompt := range prompts {
		go func() {
			_, _, err := control.AnswerOneTime(prompt, OneTimeAnswer{
				Value: prompt.RequestID, Description: "a code", Hosts: prompt.Hosts,
			})
			results <- err
		}()
	}
	time.Sleep(100 * time.Millisecond)
	control.lifecycle.Unlock()
	first := await(t, results, "the first answer")
	second := await(t, results, "the second answer")
	if (first == nil) == (second == nil) {
		t.Fatalf("answers = %v, %v", first, second)
	}
	if err := errors.Join(first, second); !strings.Contains(err.Error(), "already has a live one-time value") {
		t.Errorf("refusal = %v", err)
	}
	if got := len(control.oneTimeValues()); got != 1 {
		t.Errorf("live values = %d", got)
	}
}

func TestAOneTimeValueWaitsForTheSandboxThatCanReachTheProxy(t *testing.T) {
	control, worker, _ := oneTimeControl(t)
	askOneTime(t, control, worker, "s1", "OTP")
	restart := true
	control.recordSecretsWithKind(nil, "", &restart, restartWorkerSandboxKind)
	if _, err := answerOneTime(t, control, oneTimeTestValue); err == nil ||
		!strings.Contains(err.Error(), "has to restart") {
		t.Fatalf("answer = %v", err)
	}
	if control.hasOneTimeGrants() || len(control.pendingSnapshot()) != 1 {
		t.Fatalf("pending = %+v", control.pendingSnapshot())
	}
}

// A stored secret that takes the name ends the one-time value, and a bundle still redacts it.
func TestAStoredSecretEndsALiveOneTimeValueOfItsName(t *testing.T) {
	control, worker, _ := oneTimeControl(t)
	askOneTime(t, control, worker, "s1", "OTP")
	if _, err := answerOneTime(t, control, oneTimeTestValue); err != nil {
		t.Fatal(err)
	}
	if _, err := control.startSecretsProxy(sandbox.DeliverySubstitute, []sandbox.Secret{{
		Name: "OTP", Value: "kept-value", Hosts: []string{"api.example.com"}, Headers: true,
	}}); err != nil {
		t.Fatal(err)
	}
	if control.hasOneTimeGrants() || oneTimeOutcome(t, control) != outcomeUnused {
		t.Fatalf("outcome = %s", oneTimeOutcome(t, control))
	}
	if got := control.supportOptions().Ephemeral; len(got) != 1 || got[0] != oneTimeTestValue {
		t.Errorf("redaction values = %v", got)
	}
}
