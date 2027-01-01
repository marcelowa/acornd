package sandbox

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// "the install CA" in a certificate block, and a key that must never leave the machine.
const (
	testCert = "-----BEGIN CERTIFICATE-----\ndGhlIGluc3RhbGwgQ0E=\n-----END CERTIFICATE-----\n"
	testCA   = testCert + "-----BEGIN RSA PRIVATE KEY-----\nc2VjcmV0\n-----END RSA PRIVATE KEY-----\n"
)

func testProxyPolicy(t *testing.T, url, ca string) *Policy {
	t.Helper()
	return &Policy{SecretProxy: &SecretProxy{URL: url, CAFile: ca}}
}

// The bundle a sandbox trusts is the image's own roots followed by this install's CA. Binding only
// ours would work for a secret and break every package install; binding only the image's is a
// proxy nobody trusts.
func TestSecretProxyForBuildsTheBundleAndPort(t *testing.T) {
	rootfs := t.TempDir()
	imageBundle := filepath.Join(rootfs, "etc", "ssl", "certs", "ca-certificates.crt")
	if err := os.MkdirAll(filepath.Dir(imageBundle), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(imageBundle, []byte("the image roots\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	ca := filepath.Join(t.TempDir(), "ca.pem")
	if err := os.WriteFile(ca, []byte(testCA), 0o600); err != nil {
		t.Fatal(err)
	}
	workspace := t.TempDir()
	proxy, err := SecretProxyFor(testProxyPolicy(t, "http://acornd:token@127.0.0.1:18443", ca), workspace, rootfs)
	if err != nil {
		t.Fatalf("SecretProxyFor: %v", err)
	}
	if proxy.URL != "http://acornd:token@127.0.0.1:18443" || proxy.Port != 18443 {
		t.Fatalf("proxy = %+v, want the policy's URL and port", proxy)
	}
	if proxy.Bundle != GuestCABundle {
		t.Errorf("bundle = %q, want %q", proxy.Bundle, GuestCABundle)
	}
	raw, err := os.ReadFile(proxy.BundleFile)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), "the image roots") || !strings.Contains(string(raw), testCert) {
		t.Errorf("the bundle should carry both roots:\n%s", raw)
	}
	certificate, err := os.ReadFile(proxy.CertFile)
	if err != nil || string(certificate) != testCert {
		t.Errorf("certificate file = %q, %v", certificate, err)
	}
	if strings.Contains(string(raw)+string(certificate), "PRIVATE KEY") {
		t.Error("the sandbox was handed the CA's private key")
	}
}

func TestSecretProxyForIsNilWithoutAProxy(t *testing.T) {
	proxy, err := SecretProxyFor(&Policy{}, t.TempDir(), "")
	if err != nil || proxy != nil {
		t.Fatalf("no proxy = %+v, %v", proxy, err)
	}
}

func TestSecretProxyForRefusesAURLWithoutAPort(t *testing.T) {
	ca := filepath.Join(t.TempDir(), "ca.pem")
	if err := os.WriteFile(ca, []byte(testCA), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, url := range []string{
		"http://acornd:token@127.0.0.1",
		"http://acornd:token@127.0.0.1:not-a-port",
		"http://acornd:token@127.0.0.1:0",
		"http://acornd:token@127.0.0.1:70000",
	} {
		if _, err := SecretProxyFor(testProxyPolicy(t, url, ca), t.TempDir(), ""); err == nil {
			t.Errorf("%q should be refused", url)
		}
	}
}

func TestSecretProxyForNamesAnUnreadableCA(t *testing.T) {
	_, err := SecretProxyFor(testProxyPolicy(t, "http://acornd:token@127.0.0.1:18443", filepath.Join(t.TempDir(), "gone")), t.TempDir(), "")
	if err == nil || !strings.Contains(err.Error(), "CA") {
		t.Fatalf("an unreadable CA should be named, got %v", err)
	}
}

func TestImageRootsPrefersTheImagesBundle(t *testing.T) {
	rootfs := t.TempDir()
	path := filepath.Join(rootfs, "etc", "ssl", "certs", "ca-certificates.crt")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("image roots"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := string(ImageRoots(rootfs)); got != "image roots" {
		t.Fatalf("ImageRoots = %q", got)
	}
}

func TestWriteTrustBundleSeparatesTheBlocks(t *testing.T) {
	path := filepath.Join(t.TempDir(), "bundle.pem")
	if err := WriteTrustBundle(path, []byte("roots"), []byte("ca")); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if got, want := string(raw), "roots\nca\n"; got != want {
		t.Fatalf("bundle = %q, want %q", got, want)
	}
}

func TestProxyNeedsRestart(t *testing.T) {
	ca := filepath.Join(t.TempDir(), "ca.pem")
	if err := os.WriteFile(ca, []byte(testCA), 0o600); err != nil {
		t.Fatal(err)
	}
	proxy := func(port string) *SecretProxy {
		return &SecretProxy{URL: "http://acornd:token@127.0.0.1:" + port, CAFile: ca}
	}
	running := &SandboxSecretProxy{Port: 18443, CertSum: certificateSum([]byte(testCert))}
	for _, tc := range []struct {
		name    string
		running *SandboxSecretProxy
		wanted  *SecretProxy
		want    bool
	}{
		{"neither", nil, nil, false},
		{"the first proxy", nil, proxy("18443"), true},
		{"the last proxy removed", running, nil, true},
		{"the same port is a rotation", running, proxy("18443"), false},
		{"a boot from before the key was kept out", &SandboxSecretProxy{Port: 18443}, proxy("18443"), true},
		{"a moved port", running, proxy("18444"), true},
		{"a URL with no port", running, proxy(""), true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := ProxyNeedsRestart(tc.running, tc.wanted); got != tc.want {
				t.Fatalf("ProxyNeedsRestart = %v, want %v", got, tc.want)
			}
		})
	}
}

// The sandbox keeps what it already trusts, gains the proxy once, and starts from the image's
// roots when it has none or only the empty file an earlier bind left.
func TestInstallTrust(t *testing.T) {
	const own = "-----BEGIN CERTIFICATE-----\nb3du\n-----END CERTIFICATE-----\n"
	dir := t.TempDir()
	cert, seed := filepath.Join(dir, "ca.crt"), filepath.Join(dir, "seed.pem")
	write := func(path, content string) {
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	read := func(path string) string {
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	bundle := filepath.Join(dir, "certs", "bundle.crt")
	if err := InstallTrust(cert, seed, bundle); err != nil {
		t.Fatalf("no proxy: %v", err)
	}
	write(cert, testCert)
	write(seed, "seeded\n"+testCert)
	if err := InstallTrust(cert, seed, bundle); err != nil || read(bundle) != "seeded\n"+testCert {
		t.Fatalf("no bundle: %q, %v", read(bundle), err)
	}
	write(bundle, "")
	if err := InstallTrust(cert, seed, bundle); err != nil || read(bundle) != "seeded\n"+testCert {
		t.Fatalf("empty bundle: %q, %v", read(bundle), err)
	}
	write(bundle, own)
	for range 2 {
		if err := InstallTrust(cert, seed, bundle); err != nil || read(bundle) != own+testCert {
			t.Fatalf("own roots: %q, %v", read(bundle), err)
		}
	}
}

// A replaced CA leaves the sandbox's trust with it, and what else the sandbox trusts stays.
func TestInstallTrustRemovesAnOlderProxyCA(t *testing.T) {
	dir := t.TempDir()
	certFile, seed, bundle := filepath.Join(dir, "ca.crt"), filepath.Join(dir, "seed.pem"), filepath.Join(dir, "bundle.crt")
	own, old, current := testCertificate(t, "a company CA"), testCertificate(t, proxyCAName), testCertificate(t, proxyCAName)
	for path, content := range map[string]string{certFile: current, seed: own + old + current, bundle: "# roots\n" + own + old} {
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	read := func() string {
		data, err := os.ReadFile(bundle)
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	if err := InstallTrust(certFile, seed, bundle); err != nil || read() != "# roots\n"+own+current {
		t.Fatalf("replaced: %q, %v", read(), err)
	}
	// Without a proxy, as after an empty mount point or none, none of its CAs stays trusted.
	if err := InstallTrust(filepath.Join(dir, "gone"), seed, bundle); err != nil || read() != "# roots\n"+own {
		t.Fatalf("no proxy: %q, %v", read(), err)
	}
}

func testCertificate(t *testing.T, name string) string {
	t.Helper()
	public, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: name}}
	der, err := x509.CreateCertificate(rand.Reader, template, template, public, private)
	if err != nil {
		t.Fatal(err)
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
}

func TestAReplacedCARestartsTheSandbox(t *testing.T) {
	ca := filepath.Join(t.TempDir(), "ca.pem")
	write := func() {
		if err := os.WriteFile(ca, []byte(testCertificate(t, proxyCAName)), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write()
	wanted := testProxyPolicy(t, "http://acornd:token@127.0.0.1:18443", ca)
	running, err := SecretProxyFor(wanted, t.TempDir(), "")
	if err != nil {
		t.Fatal(err)
	}
	if ProxyNeedsRestart(running, wanted.SecretProxy) {
		t.Error("the same CA owes no restart")
	}
	write()
	if !ProxyNeedsRestart(running, wanted.SecretProxy) {
		t.Error("a sandbox booted with the old CA has to restart")
	}
}
