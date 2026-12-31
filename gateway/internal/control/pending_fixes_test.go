package control

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/marcelowa/acornd/gateway/internal/protocol"
)

func TestOneTimeRequestIsRefusedAndNothingIsKept(t *testing.T) {
	control, worker, path := newPendingTestControl(t)
	control.handleSecretRequest(protocol.Frame{
		Type: "secret_request", ID: "s1", ConversationID: "7", Name: "CODE", OneTime: true,
	})
	answer := waitForSecretAnswer(t, worker, "s1")
	if !answer.Cancelled || answer.Queued || !answer.OneTime ||
		!strings.Contains(answer.Reason, "one-time secrets are not supported yet") {
		t.Fatalf("one-time answer = %+v", answer)
	}
	if pending := control.StateFor(Caller{}, "7").Pending; len(pending) != 0 {
		t.Errorf("refused one-time request became pending: %+v", pending)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Errorf("refused one-time request wrote the pending file: %v", err)
	}
}

func TestDrainKeepsPendingRequestsAndContinuations(t *testing.T) {
	control, worker, path := newPendingTestControl(t)
	answered := queueTestRequest(t, control, worker, "s1", "ANSWERED", false)
	control.workerUp = false
	if !control.ResolveSecretOutcome(answered.ID, SecretResolution{}) {
		t.Fatal("answer should commit")
	}
	control.workerUp = true
	queueTestRequest(t, control, worker, "s2", "WAITING", false)
	control.conversations = []protocol.ConversationInfo{{ID: "7", Running: true}}
	workspaces := NewWorkspaces(WorkspacesOptions{})
	workspaces.controls["w"] = control

	if err := workspaces.AbortAll(context.Background()); err != nil {
		t.Fatal(err)
	}
	if !worker.ran("abort") {
		t.Fatal("the drain did not stop the run")
	}
	document, _ := readPendingFile(t, path)
	if len(document.Requests) != 1 || len(document.Continuations) != 1 {
		t.Errorf("drain changed durable records: %+v", document)
	}
}
