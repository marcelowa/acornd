package cloudflared

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// pin makes payload the binary this build trusts, for one test.
func pin(t *testing.T, payload []byte) {
	t.Helper()
	previous := sums["linux/amd64"]
	t.Cleanup(func() { sums["linux/amd64"] = previous })
	sum := sha256.Sum256(payload)
	sums["linux/amd64"] = hex.EncodeToString(sum[:])
}

func TestTheDownloadedBinaryIsInstalledExecutable(t *testing.T) {
	payload := []byte("the pinned connector")
	pin(t, payload)
	dir := t.TempDir()
	var asked string
	path, err := Ensure(t.Context(), dir, func(_ context.Context, url string) ([]byte, error) {
		asked = url
		return payload, nil
	})
	if err != nil {
		t.Fatalf("ensure: %v", err)
	}
	if want := DownloadBase + "/" + Version + "/cloudflared-linux-amd64"; asked != want {
		t.Errorf("fetched %q, want %q", asked, want)
	}
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0o700 {
		t.Fatalf("installed %v, %v; want an executable only its owner reads", info, err)
	}
}

func TestAnInstallThatCannotBeDoneSaysWhy(t *testing.T) {
	payload := []byte("the pinned connector")
	pin(t, payload)
	answer := func(context.Context, string) ([]byte, error) { return payload, nil }

	refused := errors.New("no network")
	if _, err := Ensure(t.Context(), t.TempDir(), func(context.Context, string) ([]byte, error) { return nil, refused }); !errors.Is(err, refused) {
		t.Errorf("a failed fetch = %v", err)
	}

	// The real fetch, which a cancelled context stops before it reaches the network.
	cancelled, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := Ensure(cancelled, t.TempDir(), nil); !errors.Is(err, context.Canceled) {
		t.Errorf("a cancelled download = %v", err)
	}

	file := filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Ensure(t.Context(), file, answer); err == nil {
		t.Error("installed inside a file")
	}

	// A folder where the binary goes: the rename onto it fails.
	taken := t.TempDir()
	if err := os.MkdirAll(filepath.Join(Path(taken), "inside"), 0o700); err != nil {
		t.Fatal(err)
	}
	if _, err := Ensure(t.Context(), taken, answer); err == nil {
		t.Error("installed over a folder")
	}

	if os.Geteuid() != 0 { // root writes into a read-only folder
		locked := t.TempDir()
		folder := filepath.Dir(Path(locked))
		if err := os.MkdirAll(folder, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.Chmod(folder, 0o500); err != nil {
			t.Fatal(err)
		}
		if _, err := Ensure(t.Context(), locked, answer); !errors.Is(err, os.ErrPermission) {
			t.Errorf("a read-only folder = %v", err)
		}
	}

	delete(sums, "linux/amd64")
	if _, err := Ensure(t.Context(), t.TempDir(), answer); !errors.Is(err, ErrUnpinned) {
		t.Errorf("a platform with no checksum = %v, want ErrUnpinned", err)
	}
}

func TestDownloadAnswersTheBodyOrTheStatus(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/binary" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte("bytes"))
	}))
	defer server.Close()

	got, err := Download(t.Context(), server.URL+"/binary")
	if err != nil || string(got) != "bytes" {
		t.Fatalf("download = %q, %v", got, err)
	}
	if _, err := Download(t.Context(), server.URL+"/absent"); err == nil || !strings.Contains(err.Error(), "404") {
		t.Errorf("a missing asset = %v, want the status", err)
	}
	if _, err := Download(t.Context(), "://not a url"); err == nil {
		t.Error("a broken url was fetched")
	}
}

// A connector that cannot be started is reported and tried again, not given up on.
func TestAConnectorThatCannotStartIsReportedAsRestarting(t *testing.T) {
	commands := map[string]func(ctx context.Context) *exec.Cmd{
		"no binary": func(ctx context.Context) *exec.Cmd {
			return exec.CommandContext(ctx, filepath.Join(t.TempDir(), "absent"))
		},
		"stdout taken": func(ctx context.Context) *exec.Cmd {
			command := exec.CommandContext(ctx, "true")
			command.Stdout = os.Stdout
			return command
		},
		"stderr taken": func(ctx context.Context) *exec.Cmd {
			command := exec.CommandContext(ctx, "true")
			command.Stderr = os.Stderr
			return command
		},
	}
	for name, build := range commands {
		t.Run(name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			var reason string
			// No Base or Max: the defaults apply, and the first report ends the run.
			supervisor := &Supervisor{
				Command: func(ctx context.Context, _, _ string) *exec.Cmd { return build(ctx) },
				Report: func(status Status) {
					if status.State == StateRestarting {
						reason = status.Detail
						cancel()
					}
				},
			}
			if err := supervisor.Run(ctx); err != nil {
				t.Fatalf("run: %v", err)
			}
			if reason == "" {
				t.Error("the failure was never reported")
			}
		})
	}
}
