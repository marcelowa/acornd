// Package sandbox keeps every model-driven touch of the world inside one microVM per
// workspace: commands, file reads, file writes, and the workspace's own resource files.
// See docs/adr/0012-sandbox.md for the decision and the measurements behind it.
//
// Control owns the sandbox's life (this package: install the engine, create, start, stop,
// remove) and the worker owns execution inside it (the engine's SDK, in worker/src/sandbox).
// The two speak to the same engine and the same state, which is why one side can be Go and
// the other JavaScript.
package sandbox

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/marcelowa/acornd/gateway/internal/layout"
)

// Policy is a workspace's intent for its sandbox. It says what the workspace needs; how that
// becomes an engine's configuration is the driver's business, which is why the engine's own
// vocabulary does not appear here. It is the whole policy: what the sandbox
// is made of, how big it may get, whether it may reach the network, whether it may nest
// virtual machines, and which host folder it may see. The engine reads it as sandbox.yaml.
type Policy struct {
	// Image is the project's environment — Go, Rust, Python, Node, Ruby, whatever the work
	// needs. It is deliberately not the worker's runtime: the worker is not in here.
	Image string
	// CPUs and Memory bound the sandbox. Zero or empty means no limit: a workspace is
	// uncapped unless its record asks for a limit.
	CPUs   int
	Memory string
	// DisableVMNesting is whether this workspace must not nest at all: no hypervisor, no
	// container, no user namespace inside its sandbox. False (the default) allows nesting
	// wherever the engine offers it and this machine can grant it; true refuses it, and the
	// engine is told so explicitly where it has the switch. A sandbox on a machine that cannot
	// nest still boots. See docs/adr/0018-disable-vm-nesting.md.
	DisableVMNesting bool
	// Devices grants a bwrap sandbox the host's /dev/net/tun and /dev/kvm, and the
	// capabilities nested pasta needs. It is what lets a workspace run another acornd
	// honestly: the inner engine gets a real bwrap sandbox and a real network instead of
	// falling back to the host escape hatch. False by default at this layer; control fills
	// it from the workspace's own opt-out. See docs/adr/0030-nested-engines.md.
	Devices bool
	// OnStage reports a step that takes time — pulling an image, copying it, booting the engine —
	// so the interface can say what is happening instead of showing an empty pane. Nil means
	// nobody is listening, which is the case for a command or a test.
	OnStage func(step string)
	// Egress allows the sandbox to reach the network. On by default for new workspaces;
	// ADR 0012 records what that exposes.
	Egress bool
	// PrivateEgress lets the sandbox reach private networks: the machine's own LAN, its
	// link-local metadata address, and any overlay the machine is part of, such as a tailnet.
	// Off by default, and the difference is visible on the machine: with it off the sandbox is
	// given routes that refuse those ranges, because egress that carries the machine's routing
	// table reaches them as the machine otherwise. See docs/adr/0025-sandbox-egress.md.
	PrivateEgress bool
	// Workspace is the host folder mounted into the sandbox at the same path, which is what
	// makes a path mean the same thing on both sides.
	Workspace string
	// Global lists host resource folders the sandbox mounts read-only at their own paths: the
	// user's `~/.agents` bundle and the install's agents, skills, and prompt templates. A
	// skill's instructions can then name `scripts/check.sh` and have it be a command that
	// works. Read-only because editing them is self-modification, which belongs behind review
	// (issue #17). GlobalPaths builds it.
	Global []string
	// IdleTimeout stops a sandbox nobody is using. Empty takes the default.
	IdleTimeout string
	// Owned lists paths inside the workspace that belong to the sandbox rather than to the
	// user's folder, so that build artifacts cannot fight between host and guest. Not used
	// yet, deliberately: see ADR 0012, "Not doing now, on purpose".
	Owned []string
	// SecretProxy is where this workspace's secrets proxy listens and the CA a client inside has
	// to trust. Nil means the engine substitutes nothing and secrets arrive as values. Only an
	// engine that reaches the host's network has one: a workspace with its network off has no
	// proxy, and nothing to use a secret on. See docs/adr/0031-a-proxy-for-bwrap-secrets.md.
	SecretProxy *SecretProxy
	// Secrets are the values a driver may deliver, already filtered for its capability. A
	// substitute engine writes source references into the policy file and keeps the values in
	// the create/modify process environment; an environment engine puts them in the sandbox.
	// See docs/adr/0021-a-vault-for-tool-secrets.md.
	Secrets []Secret
}

// SecretProxy is one workspace's proxy as the engine needs it.
type SecretProxy struct {
	// URL is the proxy with its session credential, which is what a client inside the sandbox puts
	// in HTTPS_PROXY. It is a loopback credential, not a secret with a host: whoever has it can ask
	// the proxy for a substitution, which is exactly what a command in this workspace may do.
	URL string
	// CAFile is the proxy's CA on the machine. A sandbox's trust bundle is built from it and the
	// image's own roots, because a client that does not trust the proxy cannot use a secret at all.
	CAFile string
}

// Addr is the listener's host:port, which is what a driver forwards into the sandbox.
func (p SecretProxy) Addr() string {
	parsed, err := url.Parse(p.URL)
	if err != nil || parsed.Host == "" {
		return ""
	}
	return parsed.Host
}

// Defaults, chosen to be unremarkable. The image matches this host's libc family so that
// artifacts already in the workspace can still run; the timeout is long enough that a
// workspace with dependencies installed is not rebuilt between two questions.
const (
	DefaultImage       = "debian:stable-slim"
	DefaultIdleTimeout = "30m"
	// KeptAliveIdleTimeout is what a workspace that runs something tells the engine instead: a
	// daemon or a cron job must not be stopped for being idle, and this is long enough that it
	// never fires in practice while still being a number the engine understands. Control owns the
	// rule; this is how a policy expresses it to an engine that keeps a timer of its own.
	KeptAliveIdleTimeout = "720h"
)

func (p Policy) WithDefaults() Policy {
	if strings.TrimSpace(p.Image) == "" {
		p.Image = DefaultImage
	}
	if strings.TrimSpace(p.IdleTimeout) == "" {
		p.IdleTimeout = DefaultIdleTimeout
	}
	return p
}

// ParseMemoryBytes reads a memory size in bytes. Suffixes are binary: 256M is 268435456,
// 2G is 2147483648. Empty means no limit. A unit this build does not know is a refusal rather
// than a guess, because the guess would be a budget nobody chose.
func ParseMemoryBytes(value string) (int64, error) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return 0, nil
	}
	digits := memoryDigits(trimmed)
	if digits == 0 {
		return 0, badMemorySize(value)
	}
	number, err := strconv.ParseInt(trimmed[:digits], 10, 64)
	if err != nil || number <= 0 {
		return 0, badMemorySize(value)
	}
	multiplier, ok := memoryMultiplier(strings.ToLower(strings.TrimSpace(trimmed[digits:])))
	if !ok {
		return 0, badMemorySize(value)
	}
	if number > math.MaxInt64/multiplier {
		return 0, fmt.Errorf("memory %q is larger than a byte count can hold", value)
	}
	return number * multiplier, nil
}

// ValidateLimits refuses a negative CPU count or a memory size this build cannot parse. Zero
// CPUs and empty memory are the no-limit defaults and pass.
func ValidateLimits(cpus int, memory string) error {
	if cpus < 0 {
		return fmt.Errorf("cpus %d cannot be negative (use 0 for no limit)", cpus)
	}
	if _, err := ParseMemoryBytes(memory); err != nil {
		return err
	}
	return nil
}

// memoryDigits is the length of the number at the front of a size. A size that does not start
// with one has no number to read.
func memoryDigits(value string) int {
	digits := 0
	for digits < len(value) && value[digits] >= '0' && value[digits] <= '9' {
		digits++
	}
	return digits
}

// memoryMultiplier is the binary suffix a size carries. A unit this build does not know is a
// refusal rather than a guess: the guess would be a budget nobody chose.
func memoryMultiplier(unit string) (int64, bool) {
	switch unit {
	case "", "b":
		return 1, true
	case "k", "kb", "kib":
		return 1 << 10, true
	case "m", "mb", "mib":
		return 1 << 20, true
	case "g", "gb", "gib":
		return 1 << 30, true
	}
	return 0, false
}

func badMemorySize(value string) error {
	return fmt.Errorf("memory %q is not a size (use 256M, 2G, or bytes)", value)
}

// ecosystemDir is the rest of the ecosystem's name for a resource bundle. The worker reads
// it as well as the install's own folders, so a bundle written for another harness works
// here, and the sandbox has to see the same paths the worker read the instructions from.
const ecosystemDir = ".agents"

// globalFolders are the install's resource folders, which exist in every install so that a
// sandbox's mount always resolves: the user's bundle in full, then the install's own. The
// prompt-template folder has two names because both are read.
func globalFolders(dataDir, userHome string) []string {
	folders := []string{filepath.Join(userHome, ecosystemDir)}
	for _, name := range []string{"agents", "skills", "prompts", "commands"} {
		folders = append(folders, filepath.Join(dataDir, name))
	}
	return folders
}

// GlobalPaths is what a workspace's sandbox mounts read-only at the same paths. A file is
// only mountable if it is there when the sandbox is created, so `<home>/config.json` is
// included when it exists and not otherwise; adding one later needs the sandbox recreated.
//
// `<home>` itself is deliberately absent: it holds credentials.json, token, and state/, and
// the agent has no business reading any of them. That is the whole reason the list is
// explicit. See docs/adr/0014-global-resources-in-the-sandbox.md.
func GlobalPaths(dataDir, userHome string) []string {
	paths := globalFolders(dataDir, userHome)
	config := layout.Config(dataDir)
	if info, err := os.Stat(config); err == nil && !info.IsDir() {
		paths = append(paths, config)
	}
	return paths
}

// EnsureGlobal creates the folders GlobalPaths names, so a fresh install has somewhere to
// mount from. It does not create config.json: an empty one would be a decision about
// defaults nobody made, and the mount is skipped while the file is absent.
func EnsureGlobal(dataDir, userHome string) error {
	for _, folder := range globalFolders(dataDir, userHome) {
		if err := os.MkdirAll(folder, 0o700); err != nil {
			return fmt.Errorf("create %s: %w", folder, err)
		}
	}
	return nil
}

// Name is the engine-level name for a workspace's sandbox. It is derived from the path so
// that two gateways pointed at one folder agree on which sandbox is which, and readable so
// that `msb ls` means something to a person.
func Name(workspace string) string {
	slug := slugify(base(workspace))
	return fmt.Sprintf("acornd-%s-%s", slug, shortHash(workspace))
}

// shortHash tells two workspaces apart that end in the same folder name.
func shortHash(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:4])
}

func base(path string) string {
	trimmed := strings.TrimRight(path, "/")
	if trimmed == "" {
		return "workspace"
	}
	if _, after, ok := strings.CutLast(trimmed, "/"); ok {
		return after
	}
	return trimmed
}

// slugify keeps a name inside what the engine accepts and a human can read.
func slugify(value string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(value) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			b.WriteRune(r)
		case r == '-' || r == '_' || r == '.':
			b.WriteRune('-')
		}
		if b.Len() >= 24 {
			break
		}
	}
	out := strings.Trim(b.String(), "-")
	if out == "" {
		return "ws"
	}
	return out
}

// ValidateWorkspace refuses a policy before anything is created for it. Every engine that roots
// a sandbox at a workspace needs the same check, and the sentence is what a person acts on.
func ValidateWorkspace(policy Policy) error {
	if strings.TrimSpace(policy.Workspace) == "" {
		return errors.New("sandbox: policy has no workspace")
	}
	info, err := os.Stat(policy.Workspace)
	if err != nil || !info.IsDir() {
		return fmt.Errorf("sandbox: no workspace folder at %s", policy.Workspace)
	}
	return nil
}

// Stage reports a step that takes time. It is nil-safe: a policy built by a caller with no
// interface attached says nothing.
func (p Policy) Stage(step string) {
	if p.OnStage != nil {
		p.OnStage(step)
	}
}

// HostDevices is where the host's tun and KVM nodes are. A path that is empty, missing, or not a
// device is simply not bound: a workspace still opens, and the engine says why it cannot nest
// instead of failing the boot.
type HostDevices struct {
	Tun string
	KVM string
}
