package netns

import (
	"errors"
	"flag"
	"fmt"
	"net/netip"
)

// ErrUsage is a flag the command does not know, or no command to become: the entry point exits
// 2 for it, so a person sees a usage error rather than a configuration failure.
var ErrUsage = errors.New("usage")

// Interface is the name of the namespace's interface. pasta is told it with -I
// (sandbox.SandboxInterface, which a test in the bwrap package holds equal to this); without
// that, pasta copies the machine's default interface name, and this helper would not find it.
const Interface = "eth0"

// Command configures the network namespace pasta made from the flags and returns the command
// to exec. It is the whole of what a sandbox's first process does before it becomes the
// sandbox's own process: the routes refusing private ranges are code rather than a script, so a
// machine without iproute2 cannot silently lose the boundary (ADR 0025, ADR 0026).
func Command(argv []string) ([]string, error) {
	flags := flag.NewFlagSet("netns", flag.ContinueOnError)
	address := flags.String("address", "", "the address this namespace's interface gets, with its prefix")
	gateway := flags.String("gateway", "", "the default route's gateway")
	refusePrivate := flags.Bool("refuse-private", false, "refuse every private, link-local, and overlay range: the default for a workspace that was not granted them")
	if err := flags.Parse(argv); err != nil {
		return nil, fmt.Errorf("%w: %w", ErrUsage, err)
	}
	command := flags.Args()
	if len(command) == 0 {
		return nil, fmt.Errorf("%w: no command to run", ErrUsage)
	}
	if err := Configure(*address, *gateway, *refusePrivate); err != nil {
		return nil, err
	}
	return command, nil
}

// Configure brings the two interfaces up, gives the tap its address and default route, and —
// when the workspace has no grant — refuses the ranges that mean "inside this machine". It is
// the real configurer; configure is the sequence a test can drive without CAP_NET_ADMIN.
func Configure(address, gateway string, refusePrivate bool) error {
	return configure(system{}, address, gateway, refusePrivate)
}

// configurer is the four namespace operations the sequence performs. It is an interface so the
// order and the refused ranges can be tested without a namespace; the real one is system.
type configurer interface {
	Up(string) error
	Address(string, string) error
	Gateway(string, string) error
	Unreachable(string) error
}

// system is the kernel: the package's own netlink calls.
type system struct{}

func (system) Up(name string) error               { return Up(name) }
func (system) Address(link, address string) error { return Address(link, address) }
func (system) Gateway(link, gateway string) error { return Gateway(link, gateway) }
func (system) Unreachable(range_ string) error    { return Unreachable(range_) }

func configure(c configurer, address, gateway string, refusePrivate bool) error {
	if address == "" || gateway == "" {
		return fmt.Errorf("no address or gateway: recreate the sandbox")
	}
	for _, name := range []string{"lo", Interface} {
		if err := c.Up(name); err != nil {
			return fmt.Errorf("cannot bring %s up: %w", name, err)
		}
	}
	if err := c.Address(Interface, address); err != nil {
		return fmt.Errorf("cannot give %s %s: %w", Interface, address, err)
	}
	if err := c.Gateway(Interface, gateway); err != nil {
		return fmt.Errorf("cannot route through %s: %w", gateway, err)
	}
	if !refusePrivate {
		return nil
	}
	for _, refused := range refusedRanges {
		if err := c.Unreachable(refused); err != nil {
			return fmt.Errorf("cannot refuse %s: %w", refused, err)
		}
	}
	return nil
}

// Refused is the ranges a workspace without a grant cannot reach, for what dials on its behalf
// from outside its namespace: the secrets proxy.
func Refused() []netip.Prefix {
	prefixes := make([]netip.Prefix, len(refusedRanges))
	for index, refused := range refusedRanges {
		prefixes[index] = netip.MustParsePrefix(refused)
	}
	return prefixes
}

// refusedRanges are the ranges a workspace without a grant cannot reach. They are code, not
// configuration, so that a sandbox cannot be given a smaller list by editing a file: adding one
// here is a change a reviewer sees. See docs/adr/0025-sandbox-egress.md.
var refusedRanges = []string{
	"10.0.0.0/8",       // private, and the tailnet's neighbours
	"100.64.0.0/10",    // carrier-grade NAT: Tailscale's own range
	"169.254.0.0/16",   // link-local, including cloud metadata endpoints
	"172.16.0.0/12",    // private
	"192.168.0.0/16",   // private
	"168.63.129.16/32", // Azure's platform services, on a public address
	"192.0.0.192/32",   // Oracle Cloud's metadata service
	"fc00::/7",         // IPv6 unique local
	"fe80::/10",        // IPv6 link-local
}
