package secretsproxy

import (
	"net/http"
	"strings"
	"sync"
	"testing"
)

func oneTimeGrant(id string) Grant {
	return Grant{
		ID: id, SingleUse: true, Name: "OTP", Value: theValue, Placeholder: thePlaceholder,
		Hosts: []string{fakeHost}, Headers: true,
	}
}

// Of two requests carrying one placeholder at once, one gets the value. Neither the spent
// placeholder nor a later grant swap brings it back.
func TestASingleUseGrantIsSpentByExactlyOneRequest(t *testing.T) {
	t.Parallel()
	origin := newOrigin(t)
	h := newHarness(t, origin, oneTimeGrant("one"))
	var mu sync.Mutex
	var used []string
	h.proxy.used = func(id, name, host string) {
		mu.Lock()
		defer mu.Unlock()
		used = append(used, id+" "+name+" "+host)
	}
	client := h.client(t, h.token, h.caCert, origin.cert(t))
	header := map[string]string{"Authorization": "Bearer " + thePlaceholder}

	results := make(chan int, 4)
	var wg sync.WaitGroup
	for range 4 {
		wg.Go(func() {
			status, _ := do(t, client, http.MethodGet, "https://"+fakeHost+"/", header, "")
			results <- status
		})
	}
	wg.Wait()
	close(results)
	sent := 0
	for status := range results {
		if status == http.StatusOK {
			sent++
		} else if status != http.StatusForbidden {
			t.Errorf("status = %d", status)
		}
	}
	if sent != 1 || len(used) != 1 || used[0] != "one OTP "+fakeHost {
		t.Fatalf("sent = %d, used = %v", sent, used)
	}

	h.proxy.SetGrants([]Grant{oneTimeGrant("one")})
	status, body := do(t, client, http.MethodGet, "https://"+fakeHost+"/", header, "")
	if status != http.StatusForbidden || !strings.Contains(body, "OTP was already used") || strings.Contains(body, theValue) {
		t.Errorf("after a swap: %d %q", status, body)
	}

	// A new grant may take the placeholder over.
	h.proxy.Add(oneTimeGrant("two"))
	if status, _ := do(t, client, http.MethodGet, "https://"+fakeHost+"/", header, ""); status != http.StatusOK {
		t.Errorf("a new grant: %d", status)
	}
}

func TestARevokedGrantRefusesItsPlaceholder(t *testing.T) {
	t.Parallel()
	origin := newOrigin(t)
	h := newHarness(t, origin, oneTimeGrant("one"))
	h.proxy.Revoke("one")
	client := h.client(t, h.token, h.caCert, origin.cert(t))
	status, body := do(t, client, http.MethodGet, "https://"+fakeHost+"/",
		map[string]string{"Authorization": "Bearer " + thePlaceholder}, "")
	if status != http.StatusForbidden || !strings.Contains(body, "OTP is no longer available") {
		t.Errorf("%d %q", status, body)
	}
	if strings.Contains(h.logs.all(), theValue) {
		t.Error("the log holds the value")
	}
}
