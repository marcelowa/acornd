// Package arch holds the gateway's import boundary as data, so an import that crosses a layer
// fails the build instead of waiting for a reviewer to notice it.
//
// The rows are ADR 0002's table, not this file's opinion: control owns workspaces and the
// worker, the edge translates HTTP into domain calls, and the engine package supervises the
// processes it owns. A package that needs a new edge adds a row and says why — that edit is the
// review, and it is the only way the boundary is allowed to move.
package arch

// Allowed is what each package's production files may import from inside this module, and
// nothing else. Every directory holding Go files needs a row, including test-only ones: an
// unlisted package fails, so adding one is a decision rather than an accident. A row that lists an
// import no production file uses fails too, because a permissive row silently outlives the reason
// for it. The edges only a _test.go file takes are in AllowedInTests, below.
var Allowed = map[string][]string{
	// The entry point constructs every layer; it is the one place allowed to know them all.
	"cmd/acornd": {
		"internal/cloudflared",
		"internal/control",
		"internal/httpapi",
		"internal/identity",
		"internal/layout",
		"internal/netns",
		"internal/people",
		"internal/protocol",
		"internal/ready",
		"internal/remote",
		"internal/sandbox",
		"internal/sandbox/bwrap",
		"internal/sandbox/microsandbox",
		"internal/sandbox/youki",
		"internal/sessions",
		"internal/supervise",
		"internal/support",
		"internal/update",
		"internal/vault",
		"web",
	},

	// The domain: it provisions the resources it owns and supervises the worker that uses them.
	// It also asks support for a workspace diagnosis and records the running build in it; both
	// are leaves, and neither knows how a workspace is opened. It asks layout where the registry, the install's
	// settings and each workspace's state folder are, and writes the registry with layout's lock and write.
	// Control is the package that knows the engines (G17), and it names one by its string rather than importing
	// it: cmd/acornd registers the drivers into sandbox's table before anything can choose one (bwrap/register.go).
	"internal/control": {
		"internal/layout",
		// The list of private ranges a sandbox's routes refuse, handed to the secrets proxy, which
		// dials outside those routes and must refuse the same (ADR 0031).
		"internal/netns",
		"internal/protocol",
		"internal/sandbox",
		"internal/secretsproxy",
		"internal/support",
		"internal/update",
		"internal/vault",
		"internal/workerpool",
	},

	// The feature suite is test-only: it has no production file, so its row is empty. Its edges are in AllowedInTests.
	"internal/e2e": {},

	// The edge translates HTTP into domain calls. It must not learn what an engine is: asking
	// control is the rule, and a second copy of "which engines exist" is how the two drift apart.
	// It reaches `remote` for the calls the remote-access screen makes: that package is a leaf
	// that talks to Cloudflare, and control does not own a tunnel (ADR 0033 §2).
	"internal/httpapi": {
		"internal/control",
		"internal/remote",
		"internal/identity",
		"internal/people",
		"internal/protocol",
		// Device sessions are the edge's own login records: the door looks a cookie token's hash up
		// here, and login, step-up, device listing and sign-out read and write the same store. The
		// package is a leaf over layout, so the edge learns no other layer through it (plan D5).
		"internal/sessions",
		"internal/support",
		"internal/update",
		"internal/vault",
	},

	"internal/arch": {},
	// The connector: a pinned binary, and the process that keeps it dialling out. A leaf — it knows how to
	// fetch a file, hash it, run it and restart it, and nothing about workspaces, people or Cloudflare's API
	// (ADR 0033 §5). The tunnel's token is handed in by cmd, which is the only layer that reads remote.json.
	"internal/cloudflared": {},
	// Who is calling, proven by the install token, plus password and link token helpers. A leaf, because the
	// door is a fact about a request and knows nothing about workspaces or engines (ADR 0032).
	"internal/identity": {},
	// The install folder's file layout: every file's name, the atomic write, and the lock two processes take
	// before they change a file. A leaf below every package that keeps a file there, so none of them spells a
	// name or locks a file its own way.
	"internal/layout": {},
	"internal/netns":  {},
	// Who may use the install: a list of people, a file, and the rule that nobody unnamed gets in. A
	// leaf at the workspace layer: it knows nothing about a workspace or an engine (ADR 0032 §3). It
	// locks and writes its file with layout's lock and write, which the vault and the registry share,
	// and asks identity to hash link tokens and verify password hashes so neither a token nor a hash
	// is compared or produced a second way.
	"internal/people":   {"internal/layout", "internal/identity"},
	"internal/protocol": {},
	// Device sessions: one record per signed-in device in the install folder. It asks layout for the
	// file, its lock and its atomic write and knows no other package, so the book, the edge and the
	// engines stay free to depend on sessions rather than the other way round (plan D5).
	"internal/sessions": {"internal/layout"},
	"internal/ready":    {"internal/update"},
	// What carries a browser to the console: the Cloudflare Tunnel, its ingress and its DNS record. A leaf —
	// it talks to Cloudflare and to nothing else (ADR 0033).
	"internal/remote": {"internal/layout"},
	// One workspace's secrets proxy: loopback, the vault's grants handed in, nothing of this
	// project imported. It is a leaf on purpose — the package that knows the vault stays control.
	"internal/secretsproxy": {},
	// The engines and their drivers. A driver names the sandbox interface and nothing else in production.
	// It asks layout where the install's config file is, the one file of the install folder a sandbox mounts.
	"internal/sandbox":              {"internal/layout"},
	"internal/sandbox/bwrap":        {"internal/sandbox", "internal/supervise"},
	"internal/sandbox/microsandbox": {"internal/sandbox"},
	"internal/sandbox/sandboxtest":  {},
	"internal/sandbox/youki":        {"internal/sandbox", "internal/supervise"},
	"internal/supervise":            {},
	// The support bundle collector: records, cgroups, and redaction. It knows the sandbox naming
	// scheme, and nothing about control.
	// It asks layout where the registry is, to copy one workspace's record.
	"internal/support": {"internal/layout", "internal/sandbox"},
	// It asks layout which files a backup copies and which secret stores it scrubs.
	"internal/update": {"internal/layout"},
	// It locks and writes secrets.json with layout's lock and write.
	"internal/vault":      {"internal/layout"},
	"internal/workerpool": {"internal/protocol"},
	"web":                 {},
}

// AllowedInTests is what a package's _test.go files may import from inside this module, on top of
// its Allowed row. A test is its own entry point, so it may reach an engine or a helper that
// production does not. Those edges live here, so a production import of one still fails. Like
// Allowed, a row that lists an import no test file uses fails.
var AllowedInTests = map[string][]string{
	// The domain's tests register the two engines they drive: a test binary is its own entry point,
	// so its TestMain registers the drivers, which production gets from cmd/acornd.
	"internal/control": {"internal/sandbox/bwrap", "internal/sandbox/microsandbox"},
	// The feature suite drives a real gateway binary; it reaches the engine only to install one, and the
	// door's credential file to sign its clients in — a console with no proof answers nobody (ADR 0036 §3).
	// Its foundation check also pins the install-folder contract across layout, people, identity and
	// sessions before the HTTP routes exist for it, which keeps the foundation reachable from the test root. It also
	// reaches bwrap to stop the sandboxes a test left, which run in sessions of their own.
	"internal/e2e": {"internal/identity", "internal/layout", "internal/people", "internal/sandbox", "internal/sandbox/bwrap", "internal/sandbox/microsandbox", "internal/sandbox/youki", "internal/sessions"},
	// The edge's unit tests build install folders and write layout's files directly, as a fixture for the
	// routes that read remote.json, people.json and the install settings. The secret refusal tests
	// build the production microsandbox driver and its sandbox types to prove the HTTP 400 maps the
	// real preflight contract, not a test copy of it.
	"internal/httpapi": {"internal/layout", "internal/sandbox", "internal/sandbox/microsandbox"},
	// The sandbox package's tests use the helpers in sandboxtest.
	"internal/sandbox": {"internal/sandbox/sandboxtest"},
	// The engines' tests reach netns for the test binary's netns helper, which runs the same
	// configuration the product's acornd runs before a sandbox's first process (ADR 0025); the
	// alternative was a second copy of the refused ranges in the test.
	"internal/sandbox/bwrap": {"internal/netns", "internal/sandbox/sandboxtest"},
	"internal/sandbox/youki": {"internal/netns", "internal/sandbox/sandboxtest"},
}
