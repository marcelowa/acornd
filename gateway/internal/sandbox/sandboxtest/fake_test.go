package sandboxtest

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

// The fake image is what the driver tests boot from, so a root it could not finish has to be said
// there rather than surface later as a sandbox that will not start.
func TestAnImageThatCannotBeMadeSaysSo(t *testing.T) {
	blocked := t.TempDir()
	file := filepath.Join(blocked, "file")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := FakeImage(t.Context(), "debian", file, nil); err == nil {
		t.Error("an image was made inside a file")
	}
	release := filepath.Join(blocked, "root")
	if err := os.MkdirAll(filepath.Join(release, "etc", "os-release"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := FakeImage(t.Context(), "debian", release, nil); err == nil {
		t.Error("an image was made with no release file")
	}
}

// A machine without ldd, or with an ldd naming what cannot be copied, still gets a root.
func TestALibraryThatCannotBeCopiedIsLeftOut(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	dest := t.TempDir()
	if err := FakeImage(t.Context(), "debian", dest, nil); err != nil {
		t.Fatalf("without ldd: %v", err)
	}

	source := t.TempDir()
	library := filepath.Join(source, "libc.so")
	if err := os.WriteFile(library, []byte("library"), 0o600); err != nil {
		t.Fatal(err)
	}
	// One that does not exist, one whose folder in the image is a file, and one that copies.
	blocked := filepath.Join(source, "blocked", "lib.so")
	if err := os.WriteFile(filepath.Join(dest, "usr", "blocked"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dest, source), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dest, source, "blocked"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	bin := t.TempDir()
	script := fmt.Sprintf("#!/bin/sh\necho 'a => %s/missing.so'\necho 'b => %s'\necho 'c => %s'\n", source, blocked, library)
	if err := os.WriteFile(filepath.Join(bin, "ldd"), []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin)
	if err := FakeImage(t.Context(), "debian", dest, nil); err != nil {
		t.Fatalf("with a broken library: %v", err)
	}
	if got, err := os.ReadFile(filepath.Join(dest, library)); err != nil || string(got) != "library" {
		t.Errorf("the good library was not copied: %q, %v", got, err)
	}
}
