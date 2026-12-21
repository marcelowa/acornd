package httpapi

import (
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"os"
)

// One file may be 100 MB; the transport allows 4 MB of multipart framing on top.
// The worker rechecks the bytes themselves, so a lying size still refuses.
const maxAttachmentBytes = 100 << 20
const maxUploadBytes = maxAttachmentBytes + (4 << 20)

// attachments stages one file: the bytes land in the workspace's hidden
// folder, answered with the id messages carry. One file per call, so a big
// file fails alone and the transport limit is the per-file cap with margin.
func (s *Server) attachments(w http.ResponseWriter, r *http.Request) {
	ctl, err := s.controlFor(r)
	if err != nil {
		http.Error(w, err.Error(), statusFor(err))
		return
	}
	stagedPath, header, written, ok := stageUpload(w, r)
	if !ok {
		return
	}
	defer os.Remove(stagedPath)
	attached, err := ctl.UploadAttachment(r.Context(), stagedPath, header.Filename, mimeOf(stagedPath, header), written)
	if err != nil {
		http.Error(w, err.Error(), statusFor(err))
		return
	}
	writeJSON(w, http.StatusCreated, attached)
}

// stageUpload reads one multipart file into a temporary staging file and enforces the size
// limits. It writes the refusal response itself and removes the staging file on failure.
func stageUpload(w http.ResponseWriter, r *http.Request) (stagedPath string, header *multipart.FileHeader, written int64, ok bool) {
	r.Body = http.MaxBytesReader(w, r.Body, maxUploadBytes)
	var file multipart.File
	file, header, err := r.FormFile("file")
	if err != nil {
		if _, tooLarge := errors.AsType[*http.MaxBytesError](err); tooLarge {
			http.Error(w, fmt.Sprintf("one file carries %d MB at most", maxAttachmentBytes>>20), http.StatusRequestEntityTooLarge)
			return "", nil, 0, false
		}
		http.Error(w, "a multipart file field carries the bytes", http.StatusBadRequest)
		return "", nil, 0, false
	}
	defer file.Close()
	staged, err := os.CreateTemp("", "acornd-upload-*")
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return "", nil, 0, false
	}
	stagedPath = staged.Name()
	defer func() {
		if !ok {
			_ = os.Remove(stagedPath)
		}
	}()
	written, err = io.Copy(staged, io.LimitReader(file, maxUploadBytes+1))
	if closeErr := staged.Close(); closeErr != nil && err == nil {
		err = closeErr
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return "", nil, 0, false
	}
	if written == 0 {
		http.Error(w, "empty files carry nothing", http.StatusBadRequest)
		return "", nil, 0, false
	}
	if written > maxAttachmentBytes {
		http.Error(w, fmt.Sprintf("one file carries %d MB at most", maxAttachmentBytes>>20), http.StatusRequestEntityTooLarge)
		return "", nil, 0, false
	}
	return stagedPath, header, written, true
}

// mimeOf trusts the client's type unless it says nothing: a form upload
// names octet-stream for everything, and the shape decision needs better.
func mimeOf(stagedPath string, header *multipart.FileHeader) string {
	if claimed := header.Header.Get("Content-Type"); claimed != "" && claimed != "application/octet-stream" {
		return claimed
	}
	handle, err := os.Open(stagedPath)
	if err != nil {
		return "application/octet-stream"
	}
	defer handle.Close()
	var head [512]byte
	n, _ := handle.Read(head[:])
	if n == 0 {
		return "application/octet-stream"
	}
	return http.DetectContentType(head[:n])
}
