package e2e

import (
	"encoding/json"
	"strings"
	"testing"
)

// A file staged for a message comes back with what the message needs to carry: an id, the name it
// had, and the type it was read as. The bytes never come back out, because the worker reads them
// from where they were staged.
func TestAnUploadedFileIsStagedAndAnsweredWithWhatAMessageCarries(t *testing.T) {
	t.Parallel()
	workspaceResources(t)
	s := start(t)
	c := s.client()

	status, payload := c.uploadStatus("personal", "notes.txt", "text/plain", []byte("what the file said"))
	if status != 201 {
		t.Fatalf("status %d: %s", status, payload)
	}
	var attached struct {
		ID   string `json:"id"`
		Name string `json:"name"`
		Size int64  `json:"size"`
		MIME string `json:"mime"`
	}
	if err := json.Unmarshal(payload, &attached); err != nil {
		t.Fatalf("answer is not JSON: %s", payload)
	}
	if attached.ID == "" {
		t.Error("an uploaded file needs an id to be named by a message")
	}
	if attached.Name != "notes.txt" {
		t.Errorf("name = %q, want the one it was uploaded with", attached.Name)
	}
	if attached.Size != int64(len("what the file said")) {
		t.Errorf("size = %d", attached.Size)
	}
	if !strings.HasPrefix(attached.MIME, "text/plain") {
		t.Errorf("mime = %q", attached.MIME)
	}

	// Two uploads of the same file are two attachments: the second must not reuse the first's id,
	// or the two would be one file with two messages pointing at it.
	_, second := c.uploadStatus("personal", "notes.txt", "text/plain", []byte("what the file said"))
	var another struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(second, &another); err != nil {
		t.Fatalf("second answer is not JSON: %s", second)
	}
	if another.ID == attached.ID {
		t.Error("two uploads shared an id")
	}

	// A file at the cap is accepted: the cap is 100 MB, not 10.
	status, payload = c.uploadStatusSized("personal", "at-cap.bin", "application/octet-stream", 100<<20)
	if status != 201 {
		t.Fatalf("a file at the 100 MB cap: %d %s", status, truncate(payload, 200))
	}
	var capped struct {
		ID   string `json:"id"`
		Size int64  `json:"size"`
	}
	if err := json.Unmarshal(payload, &capped); err != nil {
		t.Fatalf("the capped answer is not JSON: %s", truncate(payload, 200))
	}
	if capped.ID == "" || capped.Size != 100<<20 {
		t.Errorf("a file at the cap answered %+v", capped)
	}
}

// What cannot be staged is refused with the reason, and each refusal is a different sentence
// because each is a different mistake: a file with no bytes, one too large to carry, and a request
// that is not a file at all.
func TestAnUploadThatCannotBeStagedSaysWhy(t *testing.T) {
	t.Parallel()
	workspaceResources(t)
	s := start(t)
	c := s.client()

	status, payload := c.uploadStatus("personal", "empty.txt", "text/plain", nil)
	if status != 400 || !strings.Contains(string(payload), "empty") {
		t.Errorf("an empty file: %d %s", status, payload)
	}

	status, payload = c.uploadStatusSized("personal", "big.bin", "application/octet-stream", (100<<20)+1)
	if status != 413 || !strings.Contains(string(payload), "one file carries 100 MB at most") {
		t.Errorf("a file over the cap: %d %s", status, truncate(payload, 200))
	}

	// A JSON body is not a multipart form, which is the mistake a script makes.
	status, payload = c.do("POST", "/api/workspaces/personal/attachments", map[string]any{"file": "not a file"})
	if status != 400 || !strings.Contains(string(payload), "multipart") {
		t.Errorf("a request that is not a form: %d %s", status, payload)
	}
}
