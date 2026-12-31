package control

// ResolveSecretOutcome claims and commits in one step, for tests that have nothing to check in
// between. The HTTP edge claims first, so no production caller needs it.
func (c *Control) ResolveSecretOutcome(requestID string, outcome SecretResolution) bool {
	prompt, ok := c.ClaimSecretRequest(requestID)
	if !ok {
		return false
	}
	return c.ResolveSecretClaim(prompt, outcome)
}
