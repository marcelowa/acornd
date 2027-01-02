package workerpool

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/protocol"
)

// answering is a stand-in harness: for every command line it runs reply, with the command's id in
// $id. It ends when its stdin closes.
func answering(reply string) Config {
	return Config{
		Command: "sh",
		Args:    []string{"-c", `while read -r line; do id=${line#*'"id":"'}; id=${id%%'"'*}; ` + reply + `; done`},
	}
}

// respond is the shell that writes one response frame; rest is the frame after its id.
func respond(rest string) string {
	return `printf '{"type":"response","id":"%s",` + rest + `}\n' "$id"`
}

// bounded is the context of a call that should be answered at once: a lost answer then fails the
// test that lost it instead of hanging the whole run.
func bounded(t *testing.T) context.Context {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	t.Cleanup(cancel)
	return ctx
}

func started(t *testing.T, config Config) *Worker {
	t.Helper()
	worker := New(config)
	if err := worker.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(worker.Close)
	return worker
}

// A value the gateway hands the worker must beat one the shell already exported, and the rest of
// the shell's environment still has to arrive.
func TestTheConfiguredEnvironmentReachesTheWorker(t *testing.T) {
	t.Setenv("ACORND_TEST_SHADOWED", "shell")
	t.Setenv("ACORND_TEST_INHERITED", "inherited")
	config := answering(`printf '{"type":"response","id":"%s","ok":true,"data":"%s %s"}\n' "$id" "$ACORND_TEST_SHADOWED" "$ACORND_TEST_INHERITED"`)
	config.Env = []string{"ACORND_TEST_SHADOWED=configured"}
	worker := started(t, config)

	var got string
	if err := worker.CallInto(bounded(t), protocol.Command{Type: "describe"}, &got); err != nil {
		t.Fatal(err)
	}
	if got != "configured inherited" {
		t.Errorf("the worker saw %q", got)
	}
}

// An answer nobody wants to read and an answer with nothing in it are both successes.
func TestACallWithNothingToDecodeSucceeds(t *testing.T) {
	withData := started(t, answering(respond(`"ok":true,"data":{"a":1}`)))
	if err := withData.CallInto(bounded(t), protocol.Command{Type: "abort"}, nil); err != nil {
		t.Errorf("no destination: %v", err)
	}
	empty := started(t, answering(respond(`"ok":true`)))
	var out map[string]any
	if err := empty.CallInto(bounded(t), protocol.Command{Type: "abort"}, &out); err != nil {
		t.Errorf("no data: %v", err)
	}
}

func TestARefusedCommandReportsTheWorkersReason(t *testing.T) {
	worker := started(t, answering(respond(`"ok":false,"error":"the harness refused"`)))
	var out map[string]any
	err := worker.CallInto(bounded(t), protocol.Command{Type: "fork"}, &out)
	if err == nil || err.Error() != "the harness refused" {
		t.Errorf("err = %v", err)
	}
}

// Frames nobody asked for go to the consumer, and a line that is not a frame does not end the
// stream.
func TestUnpromptedFramesReachTheConsumer(t *testing.T) {
	worker := New(answering(`echo 'not a frame'; echo '{"type":"view"}'; ` + respond(`"ok":true`)))
	frames := make(chan protocol.Frame, 2)
	worker.OnFrame(func(frame protocol.Frame) { frames <- frame })
	if err := worker.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(worker.Close)

	if _, err := worker.Call(bounded(t), protocol.Command{Type: "attach"}); err != nil {
		t.Fatal(err)
	}
	// One reader delivers in order, so the frame is here before the response was.
	if len(frames) != 1 {
		t.Fatalf("%d unprompted frames, want 1", len(frames))
	}
	if got := (<-frames).Type; got != "view" {
		t.Errorf("frame type = %q", got)
	}
}

func TestACallStopsWaitingWhenItsContextEnds(t *testing.T) {
	worker := started(t, answering(`:`))
	ctx, cancel := context.WithCancel(bounded(t))
	cancel()
	if _, err := worker.Call(ctx, protocol.Command{Type: "prompt"}); !errors.Is(err, context.Canceled) {
		t.Errorf("err = %v", err)
	}
	worker.mu.Lock()
	defer worker.mu.Unlock()
	if len(worker.pending) != 0 {
		t.Errorf("%d waiters left behind", len(worker.pending))
	}
}

// A worker that dies with a command outstanding must fail the call, not leave it waiting.
func TestACallFailsWhenTheWorkerDies(t *testing.T) {
	worker := started(t, answering(`exit 1`))
	if _, err := worker.Call(bounded(t), protocol.Command{Type: "prompt"}); err == nil {
		t.Error("a call the worker never answered should fail")
	}
}

// Closing its stdin is how a worker is asked to stop. Only one that ignores that is killed, so a
// well-behaved one exits cleanly and its last writes are its own.
func TestCloseLetsTheWorkerExitByItself(t *testing.T) {
	worker := New(Config{Command: "cat"})
	exit := make(chan error, 1)
	worker.OnExit(func(err error) { exit <- err })
	if err := worker.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	worker.Close()
	if err := <-exit; err != nil {
		t.Errorf("the worker was not left to exit: %v", err)
	}
}

func TestACallToAWorkerThatIsNotRunningIsRefused(t *testing.T) {
	closed := started(t, Config{Command: "cat"})
	closed.Close()
	for name, worker := range map[string]*Worker{"never started": New(Config{}), "closed": closed} {
		_, err := worker.Call(bounded(t), protocol.Command{Type: "describe"})
		if err == nil || err.Error() != "worker is not running" {
			t.Errorf("%s: err = %v", name, err)
		}
	}
}

// A stack trace or a serialised error can be one very long line. It is the diagnosis, so it has to
// be read whole rather than end the reading.
func TestALongDiagnosticLineIsKept(t *testing.T) {
	line := "error: " + strings.Repeat("x", 100*1024)
	worker := New(Config{})
	worker.readStderr(strings.NewReader(line + "\n"))
	if got := worker.LastWords(); got != line {
		t.Errorf("kept %d bytes of %d", len(got), len(line))
	}
}
