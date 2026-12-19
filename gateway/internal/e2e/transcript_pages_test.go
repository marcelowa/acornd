package e2e

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

type streamedView struct {
	Pages   bool    `json:"pages"`
	Entries []entry `json:"entries"`
	Before  *int    `json:"before"`
}

// The paged stream and the entries route are the lazy transcript path (ADR 0042). The old
// stream without pages still carries the legacy view; pages=1 marks the newest-window frame;
// the page route reads one older page at a time with a stable entry-id cursor.
func TestTranscriptPagesOnDemandAndLegacyStream(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	s := start(t, withScript(
		scriptRule{Match: "page one", Reply: "first answer"},
		scriptRule{Match: "page two", Reply: "second answer"},
	))
	c := s.client()
	root := c.waitForConversation("personal")
	c.prompt("personal", root, "page one")
	c.waitForText("personal", root, "first answer")
	c.prompt("personal", root, "page two")
	c.waitForText("personal", root, "second answer")

	// The stream asks explicitly: pages=1 returns the newest-window marker; absent keeps the
	// legacy whole transcript.
	legacy := firstStreamView(t, c, fmt.Sprintf("/api/stream?workspace=personal&conversation=%s", root), root)
	if legacy.Pages {
		t.Errorf("a legacy stream frame should not be marked pages: %+v", legacy)
	}
	paged := firstStreamView(t, c, fmt.Sprintf("/api/stream?workspace=personal&conversation=%s&pages=1", root), root)
	if !paged.Pages {
		t.Errorf("a pages=1 stream frame should be marked pages: %+v", paged)
	}
	if len(paged.Entries) == 0 || len(paged.Entries) > 50 {
		t.Errorf("a paged stream frame carried %d entries, want one newest window", len(paged.Entries))
	}

	// The route returns one page before a cursor, entries oldest-first in the view entry shape.
	var first struct {
		Entries []entry `json:"entries"`
		Next    string  `json:"next"`
		HasMore bool    `json:"hasMore"`
	}
	status, payload := c.do("GET", "/api/workspaces/personal/conversations/"+root+"/entries?limit=1", nil)
	if status != http.StatusOK {
		t.Fatalf("entries: %d %s", status, payload)
	}
	if err := json.Unmarshal(payload, &first); err != nil {
		t.Fatalf("entries decode: %v\n%s", err, payload)
	}
	if len(first.Entries) != 1 || !first.HasMore || first.Next == "" {
		t.Fatalf("first page = %s, want one entry with hasMore and next", payload)
	}
	if first.Next != fmt.Sprintf("%d", first.Entries[0].ID) {
		t.Errorf("next cursor = %q, want oldest entry id %d", first.Next, first.Entries[0].ID)
	}

	var second struct {
		Entries []entry `json:"entries"`
		Next    string  `json:"next"`
		HasMore bool    `json:"hasMore"`
	}
	status, payload = c.do("GET", "/api/workspaces/personal/conversations/"+root+"/entries?before="+first.Next+"&limit=1", nil)
	if status != http.StatusOK {
		t.Fatalf("second page: %d %s", status, payload)
	}
	if err := json.Unmarshal(payload, &second); err != nil {
		t.Fatalf("second page decode: %v\n%s", err, payload)
	}
	if len(second.Entries) != 1 || second.Entries[0].ID >= first.Entries[0].ID {
		t.Fatalf("second page = %s, want one entry older than %d", payload, first.Entries[0].ID)
	}
}

// firstStreamView opens one stream and reads its first matching view frame, then closes it.
func firstStreamView(t *testing.T, c *client, path, conversationID string) streamedView {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, c.base+path, nil)
	if err != nil {
		t.Fatal(err)
	}
	response, err := c.stream.Do(request)
	if err != nil {
		t.Fatalf("stream %s: %v", path, err)
	}
	defer response.Body.Close()
	scanner := bufio.NewScanner(response.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 8*1024*1024)
	event, data := "", ""
	for scanner.Scan() {
		line := scanner.Text()
		switch {
		case strings.HasPrefix(line, "event: "):
			event = strings.TrimPrefix(line, "event: ")
		case strings.HasPrefix(line, "data: "):
			data = strings.TrimPrefix(line, "data: ")
		case line == "":
			if event == "frame" && data != "" {
				var raw struct {
					Type           string          `json:"type"`
					ConversationID string          `json:"conversationId"`
					Pages          bool            `json:"pages"`
					Value          json.RawMessage `json:"value"`
				}
				if json.Unmarshal([]byte(data), &raw) == nil && raw.Type == "view" && raw.ConversationID == conversationID {
					value := streamedView{}
					if err := json.Unmarshal(raw.Value, &value); err != nil {
						t.Fatalf("view decode: %v", err)
					}
					value.Pages = raw.Pages
					return value
				}
			}
			event, data = "", ""
		}
	}
	t.Fatalf("stream %s ended before a view frame", path)
	return streamedView{}
}
