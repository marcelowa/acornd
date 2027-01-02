package control

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/sandbox"
)

// wakingWorker is a harness that needs its sandbox woken before it can describe itself.
func wakingWorker(t *testing.T) []string {
	t.Helper()
	script := filepath.Join(t.TempDir(), "worker.sh")
	body := `#!/bin/sh
ok() { printf '{"type":"response","id":"%s","ok":true,"data":{"conversations":[{"id":"7"}]}}\n' "$1"; }
asked=
while IFS= read -r line; do
	id=${line#*\"id\":\"}
	id=${id%%\"*}
	case $line in
	*'"type":"describe"'*) asked=$id; echo '{"type":"sandbox_wake","id":"wake-1"}' ;;
	*'"type":"sandbox_wake"'*) ok "$id"; ok "$asked" ;;
	*) ok "$id" ;;
	esac
done
`
	if err := os.WriteFile(script, []byte(body), 0o700); err != nil {
		t.Fatal(err)
	}
	return []string{"/bin/sh", script}
}

func TestAWakeDuringASecretRestartIsAnswered(t *testing.T) {
	control := controlWithWorker(t, newFakeWorker())
	manager, err := sandbox.Open(context.Background(), sandbox.Options{
		DataDir: t.TempDir(), Driver: &fakeProxyDriver{fakeMicroDriver{Host: sandbox.NewHost(), workspace: t.TempDir()}},
	})
	if err != nil {
		t.Fatal(err)
	}
	control.opts.Sandbox = manager
	control.opts.WorkerCommand = wakingWorker(t)
	control.recordSecretsWithKind(nil, "", new(true), "worker")

	restarted := make(chan struct{})
	go func() {
		defer close(restarted)
		control.applyPendingSecretRestart(context.Background())
	}()
	t.Cleanup(func() {
		control.stopWorker()
		<-restarted
	})
	select {
	case <-restarted:
	case <-time.After(10 * time.Second):
		t.Fatal("the restart never finished: its worker's wake was not answered")
	}
	if control.SecretsRestart() {
		t.Error("the owed restart was not applied")
	}
}
