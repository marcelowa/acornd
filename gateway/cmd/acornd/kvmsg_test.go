package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// An argument handed to `sg -c` goes through a shell: quoting keeps a path with a space, or a quote, one word.
func TestSGQuoteKeepsAnArgumentWhole(t *testing.T) {
	for _, test := range []struct{ in, want string }{
		{"/home/marcelo/.acornd/bin/acornd", `'/home/marcelo/.acornd/bin/acornd'`},
		{"/tmp/a b", `'/tmp/a b'`},
		{"it's", `'it'"'"'s'`},
	} {
		if got := sgQuote(test.in); got != test.want {
			t.Errorf("sgQuote(%q) = %q, want %q", test.in, got, test.want)
		}
	}
}

// The pid somebody started has to be the gateway after the re-launch, or a signal sent to it stops a wrapper and
// leaves the gateway and its sandboxes running. The test binary plays both sides: it re-launches itself through a
// stand-in `sg`, and the re-launched run says which process it is.
func TestTheKVMRelaunchKeepsThePid(t *testing.T) {
	const role = "ACORND_TEST_KVM_RELAUNCH"
	if os.Getenv(role) != "" {
		if os.Getenv("ACORND_KVM_SG") == "" {
			if err := startUnderKVMGroup([]string{"-test.run=^TestTheKVMRelaunchKeepsThePid$", "-test.v"}); err != nil {
				t.Fatal(err)
			}
			return
		}
		t.Log("relaunched as pid=" + strconv.Itoa(os.Getpid()) + ".")
		return
	}
	bin := t.TempDir()
	if err := os.WriteFile(filepath.Join(bin, "sg"), []byte("#!/bin/sh\nexec /bin/sh -c \"$3\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	command := exec.Command(os.Args[0], "-test.run=^TestTheKVMRelaunchKeepsThePid$", "-test.v")
	command.Env = append(os.Environ(), role+"=1", "ACORND_KVM_SG=", "PATH="+bin)
	out, err := command.CombinedOutput()
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	if want := "pid=" + strconv.Itoa(command.Process.Pid) + "."; !strings.Contains(string(out), want) {
		t.Errorf("the relaunched process is not the one that was started (want %s):\n%s", want, out)
	}
}
