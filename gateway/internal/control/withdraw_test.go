package control

import (
	"context"
	"errors"
	"strings"
	"testing"
)

// Withdrawing a queued submission is one worker command, and its answer is the harness's
// status word passed through unchanged: the interface decides what to show from it.
func TestWithdrawSubmissionSendsTheWorkerCommandAndReturnsItsStatus(t *testing.T) {
	for _, status := range []string{"aborted", "already_placed", "settled", "not_found"} {
		worker := newFakeWorker()
		worker.answer["withdraw"] = map[string]any{"status": status}
		control := controlWithWorker(t, worker)
		got, err := control.WithdrawSubmission(context.Background(), "7", "12")
		if err != nil {
			t.Fatalf("%s: withdraw: %v", status, err)
		}
		if got != status {
			t.Errorf("status = %q, want %q", got, status)
		}
		asked := worker.asked()
		if len(asked) != 1 || asked[0].Type != "withdraw" || asked[0].ConversationID != "7" || asked[0].SubmissionID != "12" {
			t.Errorf("asked = %+v, want withdraw for conversation 7 submission 12", asked)
		}
	}
}

func TestWithdrawSubmissionReportsRefusals(t *testing.T) {
	worker := newFakeWorker()
	control := controlWithWorker(t, worker)
	for _, one := range []struct{ conversation, submission string }{
		{"", "12"},
		{"7", ""},
		{"7", "   "},
	} {
		if _, err := control.WithdrawSubmission(context.Background(), one.conversation, one.submission); err == nil {
			t.Errorf("withdraw(%q, %q) should be refused", one.conversation, one.submission)
		}
	}
	if len(worker.asked()) != 0 {
		t.Errorf("a blank id should not reach the worker: %+v", worker.asked())
	}

	worker.failOn["withdraw"] = errors.New("the harness refused")
	if _, err := control.WithdrawSubmission(context.Background(), "7", "12"); err == nil || !strings.Contains(err.Error(), "harness refused") {
		t.Errorf("a failed withdraw = %v, want the harness's sentence", err)
	}

	empty := newFakeWorker()
	empty.answer["withdraw"] = map[string]any{}
	control = controlWithWorker(t, empty)
	if _, err := control.WithdrawSubmission(context.Background(), "7", "12"); err == nil || !strings.Contains(err.Error(), "no withdraw status") {
		t.Errorf("a withdraw with no status = %v, want a refusal", err)
	}

	down := controlWithWorker(t, newFakeWorker())
	down.workerUp = false
	down.worker = nil
	if _, err := down.WithdrawSubmission(context.Background(), "7", "12"); err == nil {
		t.Error("a withdraw with no harness should be reported")
	}
}
