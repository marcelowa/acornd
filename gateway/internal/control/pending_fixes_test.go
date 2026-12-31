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

func TestAskingAgainKeepsOneCard(t *testing.T) {
	control, worker, path := newPendingTestControl(t)
	first := queueTestRequest(t, control, worker, "s1", "TOKEN", false)
	ask := func(id, conversation, description string) {
		control.handleSecretRequest(protocol.Frame{
			Type: "secret_request", ID: id, ConversationID: conversation, Name: "TOKEN", Description: description,
		})
		if answer := waitForSecretAnswer(t, worker, id); !answer.Queued {
			t.Fatalf("answer = %+v", answer)
		}
	}
	ask("s2", "7", "newer wording")
	pending := control.StateFor(Caller{}, "7").Pending
	if len(pending) != 1 || pending[0].RequestID != first.ID || pending[0].Description != "newer wording" {
		t.Fatalf("pending = %+v", pending)
	}

	// A card somebody is answering is left as they see it.
	if _, ok := control.ClaimSecretRequest(first.ID); !ok {
		t.Fatal("claim")
	}
	ask("s3", "7", "too late")
	document, _ := readPendingFile(t, path)
	if len(document.Requests) != 1 || document.Requests[0].Description != "newer wording" {
		t.Fatalf("claimed request changed: %+v", document.Requests)
	}

	// Another conversation waits on its own card.
	ask("s4", "8", "elsewhere")
	if got := control.pendingSnapshot(); len(got) != 2 {
		t.Errorf("pending = %+v, want one per conversation", got)
	}
}
