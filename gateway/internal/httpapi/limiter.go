// Rate limits, the argon2id concurrency cap and the client address key the credential routes use.
//
// Plan D7: counters are in memory and a restart clears them, which is accepted because an attacker
// cannot restart the gateway. They are temporary, never a permanent lock: a bucket pauses for a
// growing multiple of its window and then forgets. The authoritative limits are the per-account
// ones and the global hash cap; address limits are best effort because the sandbox can reach
// loopback and forge proxy headers.
package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"math"
	"net"
	"net/http"
	"net/netip"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/remote"
)

const (
	// credentialBodyLimit bounds login, token, verify, claim and future credential bodies. They
	// carry an email, a name and a password, and 4 KiB is far past any of them.
	credentialBodyLimit = 4 << 10
	// rateWindow is the 15-minute window every D7 starting value counts in.
	rateWindow = 15 * time.Minute
	// maxFailurePause caps the growing pause after repeated failures so a temporary limit never
	// becomes a permanent lock (plan D7).
	maxFailurePause = 24 * time.Hour
	// The D7 starting values, all in one place so tuning is one edit.
	limitWrongPassword  = 5
	limitFailedLogin    = 20
	limitLoginRequests  = 60
	limitWrongCode      = 5
	limitLinkRedemption = 10
	limitStepUpFailures = 5
	argonConcurrency    = 2
	argonRetryAfter     = time.Second
	stepUpWindow        = 15 * time.Minute
)

// limiter is a fixed-window counter with a growing pause on repeated failure limits. It is guarded
// by one mutex and never holds it across I/O or a hash call.
type limiter struct {
	mu      sync.Mutex
	now     func() time.Time
	buckets map[string]*limitBucket
}

type limitBucket struct {
	windowStart  time.Time
	count        int
	strikes      int
	blockedUntil time.Time
}

func newLimiter(now func() time.Time) *limiter {
	return &limiter{now: now, buckets: make(map[string]*limitBucket)}
}

func (l *limiter) bucket(key string) *limitBucket {
	b := l.buckets[key]
	if b == nil {
		b = &limitBucket{}
		l.buckets[key] = b
	}
	return b
}

// allowRequest counts one request in a fixed window and refuses past limit. Retry-After is the
// time left in the window.
func (l *limiter) allowRequest(key string, limit int, window time.Duration) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	b := l.bucket(key)
	if b.windowStart.IsZero() || !now.Before(b.windowStart.Add(window)) {
		b.windowStart = now
		b.count = 0
	}
	if b.count >= limit {
		retry := b.windowStart.Add(window).Sub(now)
		if retry < 0 {
			retry = 0
		}
		return false, retry
	}
	b.count++
	return true, 0
}

// ready reports whether a failure key is currently paused. It forgets an expired pause without
// clearing the strike count, which is what makes the next pause longer.
func (l *limiter) ready(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	b := l.buckets[key]
	if b == nil || b.blockedUntil.IsZero() {
		return true, 0
	}
	if now.Before(b.blockedUntil) {
		return false, b.blockedUntil.Sub(now)
	}
	b.blockedUntil = time.Time{}
	return true, 0
}

// fail records one failed credential attempt. The limit-th failure in a window pauses the key;
// the next pause after another full round doubles the window, capped at maxFailurePause.
func (l *limiter) fail(key string, limit int, window time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	b := l.bucket(key)
	if !b.blockedUntil.IsZero() && now.Before(b.blockedUntil) {
		return
	}
	if !b.blockedUntil.IsZero() && !now.Before(b.blockedUntil) {
		b.blockedUntil = time.Time{}
	}
	if b.windowStart.IsZero() || !now.Before(b.windowStart.Add(window)) {
		b.windowStart = now
		b.count = 0
	}
	b.count++
	if b.count < limit {
		return
	}
	b.strikes++
	b.count = 0
	b.windowStart = now
	b.blockedUntil = now.Add(failurePause(b.strikes, window))
}

// reset forgets a key, called on a successful login so a person's own failures do not outlive it.
func (l *limiter) reset(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.buckets, key)
}

func failurePause(strikes int, window time.Duration) time.Duration {
	if strikes < 1 {
		strikes = 1
	}
	shift := strikes - 1
	if shift > 7 {
		shift = 7
	}
	pause := window * time.Duration(1<<shift)
	if pause <= 0 || pause > maxFailurePause {
		return maxFailurePause
	}
	return pause
}

// accountKey is the normalized email a per-account counter keys on. An absurdly long string is
// hashed so a hostile body cannot make the in-memory map grow per request.
func accountKey(email string) string {
	key := strings.ToLower(strings.TrimSpace(email))
	if len(key) > 254 {
		sum := sha256.Sum256([]byte(key))
		return hex.EncodeToString(sum[:])
	}
	return key
}

// clientAddress is the socket address by default. A loopback request is what the Cloudflare tunnel
// dials, so only then, and only when remote access is configured, CF-Connecting-IP replaces it.
// IPv6 is keyed by /64: a host normally controls its whole /64 and privacy addresses rotate inside
// it, so keying one address would be a limit a client walks past; per-account limits still bind.
func (s *Server) clientAddress(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	addr, err := netip.ParseAddr(strings.Trim(strings.TrimSpace(host), "[]"))
	if err != nil {
		if host == "" {
			return "unknown"
		}
		return host
	}
	addr = addr.Unmap()
	if addr.IsLoopback() && s.remoteAccessConfigured() {
		header := strings.TrimSpace(r.Header.Get("CF-Connecting-IP"))
		if forwarded, err := netip.ParseAddr(header); err == nil {
			addr = forwarded.Unmap()
		}
	}
	if addr.Is6() {
		if prefix, err := addr.Prefix(64); err == nil {
			addr = prefix.Addr()
		}
	}
	return addr.String()
}

func (s *Server) remoteAccessConfigured() bool {
	if strings.TrimSpace(os.Getenv("ACORND_IDENTITY")) != "" {
		return true
	}
	if s.gate.Dir == "" {
		return false
	}
	setup, err := remote.Load(s.gate.Dir)
	return err == nil && setup.Configured()
}

// refuseTooMany writes the 429 every temporary pause shares: Retry-After in whole seconds, never a
// permanent refusal.
func (s *Server) refuseTooMany(w http.ResponseWriter, wait time.Duration) {
	seconds := int(math.Ceil(wait.Seconds()))
	if seconds < 1 {
		seconds = 1
	}
	w.Header().Set("Retry-After", strconv.Itoa(seconds))
	w.Header().Set("Cache-Control", "no-store")
	http.Error(w, "too many attempts: try again in "+strconv.Itoa(seconds)+" seconds", http.StatusTooManyRequests)
}

func (s *Server) limitRequest(w http.ResponseWriter, key string, limit int) bool {
	ok, wait := s.limiter.allowRequest(key, limit, rateWindow)
	if !ok {
		s.refuseTooMany(w, wait)
		return false
	}
	return true
}

func (s *Server) settleFailure(w http.ResponseWriter, key string) bool {
	ok, wait := s.limiter.ready(key)
	if !ok {
		s.refuseTooMany(w, wait)
		return false
	}
	return true
}

func (s *Server) failLimit(key string, limit int) {
	s.limiter.fail(key, limit, rateWindow)
}

// acquireArgon takes one of the two server-wide argon2id slots without waiting; a burst answers
// 429 rather than queueing work behind a slow hash.
func (s *Server) acquireArgon() bool {
	select {
	case s.argon <- struct{}{}:
		return true
	default:
		return false
	}
}

func (s *Server) releaseArgon() {
	<-s.argon
}

func (s *Server) refuseArgonBusy(w http.ResponseWriter) {
	s.refuseTooMany(w, argonRetryAfter)
}
