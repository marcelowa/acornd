package main

import (
	"bytes"
	"context"
	"log"
	"strings"
	"testing"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/remote"
)

// logs captures what the standard logger writes, which is where a boot says what it did.
func logs(t *testing.T, run func()) string {
	t.Helper()
	var buffer bytes.Buffer
	previous := log.Writer()
	log.SetOutput(&buffer)
	defer log.SetOutput(previous)
	run()
	return buffer.String()
}

// The connector asks the file, not the environment, and no record is silence: a loopback install has no tunnel
// to run and no line to say about it.
func TestTheTunnelAsksTheFileNotTheEnvironment(t *testing.T) {
	t.Setenv("ACORND_IDENTITY", "access")
	report := &tunnelReport{}
	out := logs(t, func() { startTunnel(context.Background(), t.TempDir(), "", report) })
	if out != "" {
		t.Errorf("an install with no record said %q", out)
	}
}

// A record whose apply stopped before the tunnel had a token is one line, not a connector dialling nothing.
func TestTheTunnelSaysItHasNoToken(t *testing.T) {
	dir := t.TempDir()
	if err := remote.Save(dir, remote.Setup{
		Desired: remote.Desired{Hostname: "console.example.com", ZoneID: "z", AccountID: "a"},
		State:   remote.State{TunnelID: "t"},
	}, time.Now()); err != nil {
		t.Fatalf("save: %v", err)
	}
	report := &tunnelReport{}
	out := logs(t, func() { startTunnel(context.Background(), dir, "", report) })
	if !strings.Contains(out, "remote apply") {
		t.Errorf("the boot did not say what to run to finish the tunnel: %q", out)
	}
}

// The screen's tunnel line comes from this report, not from the public hostname: an install with no record is
// off, and one whose apply stopped before the tunnel had a token says why it is not running.
func TestTheTunnelReportsWhyItIsNotRunning(t *testing.T) {
	empty := &tunnelReport{}
	startTunnel(context.Background(), t.TempDir(), "", empty)
	if state, detail := empty.get(); state != "off" || !strings.Contains(detail, "no remote access") {
		t.Errorf("an install with no record reports %q (%q)", state, detail)
	}
	dir := t.TempDir()
	if err := remote.Save(dir, remote.Setup{
		Desired: remote.Desired{Hostname: "console.example.com", ZoneID: "z", AccountID: "a"},
		State:   remote.State{TunnelID: "t"},
	}, time.Now()); err != nil {
		t.Fatalf("save: %v", err)
	}
	report := &tunnelReport{}
	startTunnel(context.Background(), dir, "", report)
	if state, detail := report.get(); state != "not started" || !strings.Contains(detail, "remote apply") {
		t.Errorf("a record with no tunnel token reports %q (%q)", state, detail)
	}
}
