package sandbox

import (
	"bytes"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// SecretProxyFor assembles what a sandbox needs to trust and reach the workspace's proxy: the port
// pasta forwards, the URL a command puts in HTTPS_PROXY, and a trust bundle built from the image's
// own roots plus this install's CA.
//
// The bundle is the image's roots *and* ours on purpose. Binding only ours would work for a secret
// and break every other TLS connection a command makes, which is a sandbox that cannot install a
// package; binding only the image's is a proxy nobody trusts.
func SecretProxyFor(policy *Policy, workspaceDir, rootfs string) (*SandboxSecretProxy, error) {
	if policy.SecretProxy == nil {
		return nil, nil
	}
	addr := policy.SecretProxy.Addr()
	_, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, fmt.Errorf("sandbox: the secrets proxy has no usable address (%q): %w", policy.SecretProxy.URL, err)
	}
	number, err := strconv.Atoi(port)
	if err != nil || number <= 0 || number > 65535 {
		return nil, fmt.Errorf("sandbox: the secrets proxy port %q is not a port", port)
	}
	ca, err := readCertificates(policy.SecretProxy.CAFile)
	if err != nil {
		return nil, fmt.Errorf("sandbox: reading the secrets proxy's CA: %w", err)
	}
	certFile := filepath.Join(workspaceDir, "proxy-ca.crt")
	if err := os.WriteFile(certFile, ca, 0o644); err != nil {
		return nil, fmt.Errorf("sandbox: writing the secrets proxy's certificate: %w", err)
	}
	bundleFile := filepath.Join(workspaceDir, "ca-bundle.pem")
	if err := WriteTrustBundle(bundleFile, ImageRoots(rootfs), ca); err != nil {
		return nil, err
	}
	return &SandboxSecretProxy{
		URL:        policy.SecretProxy.URL,
		BundleFile: bundleFile,
		Bundle:     GuestCABundle,
		CertFile:   certFile,
		CertSum:    certificateSum(ca),
		Port:       number,
	}, nil
}

// proxyCAName is the name the secrets proxy signs its CA with, which is how an older one of its
// CAs is told from a certificate the sandbox's user added.
const proxyCAName = "Acornd Workspace Proxy CA"

func certificateSum(certificates []byte) string {
	sum := sha256.Sum256(certificates)
	return hex.EncodeToString(sum[:])
}

// withoutOtherProxyCAs drops every CA of the proxy but current from a bundle, and nothing else.
func withoutOtherProxyCAs(bundle, current []byte) []byte {
	keep, _ := pem.Decode(current)
	var kept []byte
	for {
		block, rest := pem.Decode(bundle)
		if block == nil {
			return append(kept, bundle...)
		}
		text := bundle[:len(bundle)-len(rest)]
		certificate, err := x509.ParseCertificate(block.Bytes)
		if err == nil && certificate.Subject.CommonName == proxyCAName &&
			(keep == nil || !bytes.Equal(keep.Bytes, block.Bytes)) {
			// What came before the block is not part of it.
			text = text[:bytes.LastIndex(text, []byte("-----BEGIN "))]
		}
		kept, bundle = append(kept, text...), rest
	}
}

// readCertificates is the certificates in a PEM file and nothing else. The proxy keeps its key in
// the same file, and a sandbox must never be handed it.
func readCertificates(path string) ([]byte, error) {
	rest, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var certificates []byte
	for {
		var block *pem.Block
		block, rest = pem.Decode(rest)
		if block == nil {
			break
		}
		if block.Type == "CERTIFICATE" {
			certificates = append(certificates, pem.EncodeToMemory(block)...)
		}
	}
	if len(certificates) == 0 {
		return nil, fmt.Errorf("%s holds no certificate", path)
	}
	return certificates, nil
}

// InstallTrust is the sandbox's half: it makes the system bundle trust the proxy's current CA and
// no older one, keeping what else the sandbox trusts. With no certificate at certPath the sandbox
// has no proxy, and none of the proxy's CAs stays.
func InstallTrust(certPath, seedPath, bundlePath string) error {
	cert, err := readIfThere(certPath)
	if err != nil {
		return err
	}
	bundle, err := readIfThere(bundlePath)
	if err != nil {
		return err
	}
	trusted := withoutOtherProxyCAs(bundle, cert)
	switch {
	case len(cert) == 0 || bytes.Contains(trusted, bytes.TrimSpace(cert)):
		if bytes.Equal(trusted, bundle) {
			return nil
		}
	case bytes.Contains(trusted, []byte("-----BEGIN CERTIFICATE-----")):
		trusted = appendBlock(appendBlock(nil, trusted), cert)
	default:
		// No bundle, or the empty file an earlier bind left: start from the image's and the CA.
		seed, err := os.ReadFile(seedPath)
		if err != nil {
			return err
		}
		trusted = withoutOtherProxyCAs(seed, cert)
	}
	if err := os.MkdirAll(filepath.Dir(bundlePath), 0o755); err != nil {
		return err
	}
	return os.WriteFile(bundlePath, trusted, 0o644)
}

// readIfThere reads a file, and nothing for one that does not exist.
func readIfThere(path string) ([]byte, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	return data, err
}

// ImageRoots is the roots a sandbox would have trusted before this install's CA was added: its own
// image's bundle, or the machine's when the workspace binds the host root read-only.
func ImageRoots(rootfs string) []byte {
	paths := []string{GuestCABundle}
	if rootfs != "" {
		paths = append([]string{filepath.Join(rootfs, GuestCABundle)}, paths...)
	}
	for _, path := range paths {
		if data, err := os.ReadFile(path); err == nil {
			return data
		}
	}
	return nil
}

// WriteTrustBundle writes the image's roots followed by the install's CA, each on its own lines so
// a PEM reader sees two blocks rather than one concatenated blob.
func WriteTrustBundle(path string, roots, ca []byte) error {
	bundle := make([]byte, 0, len(roots)+len(ca)+2)
	bundle = appendBlock(bundle, roots)
	bundle = appendBlock(bundle, ca)
	if err := os.WriteFile(path, bundle, 0o644); err != nil {
		return fmt.Errorf("sandbox: writing the trust bundle: %w", err)
	}
	return nil
}

func appendBlock(bundle, block []byte) []byte {
	if len(block) == 0 {
		return bundle
	}
	bundle = append(bundle, block...)
	if !strings.HasSuffix(string(block), "\n") {
		bundle = append(bundle, '\n')
	}
	return bundle
}

// ProxyNeedsRestart is whether the running sandbox and the policy disagree about the one port
// pasta forwards or the CA it trusts. A secret's rotation keeps both, so it restarts nothing;
// adding the first proxy, removing the last one, moving the port or replacing the CA does.
func ProxyNeedsRestart(running *SandboxSecretProxy, wanted *SecretProxy) bool {
	if running == nil || wanted == nil {
		return running != nil || wanted != nil
	}
	_, port, err := net.SplitHostPort(wanted.Addr())
	if err != nil {
		return true
	}
	number, err := strconv.Atoi(port)
	if err != nil || running.Port != number {
		return true
	}
	ca, err := readCertificates(wanted.CAFile)
	return err != nil || running.CertSum != certificateSum(ca)
}
