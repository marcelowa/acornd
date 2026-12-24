// What the install recorded about its remote access: the tunnel, the hostname it serves, and the ids the
// last apply wrote down.
package remote

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/layout"
)

// Setup is the file: what the admin asked for, and what exists because of it.
type Setup struct {
	Desired Desired `json:"desired"`
	State   State   `json:"state"`
	// Updated is when the last apply wrote this, so a status screen can say how old the answer is.
	Updated string `json:"updated,omitempty"`
	// Legacy holds Access ids recorded by an older release so the next apply can remove them. It is read
	// from an old file and never written back: Cloudflare Access is no longer part of this install.
	Legacy LegacyAccess `json:"-"`
}

// LegacyAccess is the old Cloudflare Access resources a previous apply recorded. The next apply deletes
// them when the token allows it, and then forgets them.
type LegacyAccess struct {
	AppID    string
	PolicyID string
	GroupID  string
}

// Empty reports whether an old file recorded no Access resources to clean up.
func (l LegacyAccess) Empty() bool {
	return l.AppID == "" && l.PolicyID == "" && l.GroupID == ""
}

// legacyFile reads only the Access fields an older remote.json may still carry. Everything else in that
// file is the tunnel setup, read by Setup itself; unknown Access fields are accepted and ignored.
type legacyFile struct {
	State struct {
		AppID    string `json:"app_id"`
		PolicyID string `json:"policy_id"`
		GroupID  string `json:"group_id"`
	} `json:"state"`
}

// Configured reports whether an apply has ever run.
func (s Setup) Configured() bool { return s.Desired.Hostname != "" }

// Load reads the setup, or an empty one when nothing has been configured. A file that cannot be read is an
// error rather than an empty setup: an install whose record vanished would make a second tunnel. An older
// file with Access ids, audience, team domain or a stored API token loads; only its Access ids are kept
// in memory for the next apply to remove.
func Load(dir string) (Setup, error) {
	path := layout.Remote(dir)
	payload, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return Setup{}, nil
		}
		return Setup{}, err
	}
	var setup Setup
	if err := json.Unmarshal(payload, &setup); err != nil {
		return Setup{}, fmt.Errorf("%s is not a remote access file: %w", path, err)
	}
	var legacy legacyFile
	if err := json.Unmarshal(payload, &legacy); err == nil {
		setup.Legacy = LegacyAccess{
			AppID:    legacy.State.AppID,
			PolicyID: legacy.State.PolicyID,
			GroupID:  legacy.State.GroupID,
		}
	}
	return setup, nil
}

// Save writes the setup, 0600 and whole. It holds the tunnel's token, which is a credential that can run one
// tunnel — the narrowest one this install keeps, and the one the supervised process reads (ADR 0033 §4).
// The Cloudflare API token is never stored here: an apply uses it and drops it.
func Save(dir string, setup Setup, now time.Time) error {
	if dir == "" {
		return errors.New("remote: a setup needs an install folder")
	}
	setup.Updated = now.UTC().Format(time.RFC3339)
	// #nosec G117 -- writing the tunnel token is what this file is for (ADR 0033 §4): it lands in a
	// 0600 file inside a 0700 install folder, which ADR 0014 keeps out of every sandbox mount, and it
	// can run one tunnel and nothing else.
	payload, err := json.MarshalIndent(setup, "", "  ")
	if err != nil {
		return err
	}
	return layout.WriteFile(layout.Remote(dir), append(payload, '\n'))
}
