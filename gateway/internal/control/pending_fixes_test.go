package control

import (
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
