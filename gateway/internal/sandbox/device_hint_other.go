//go:build !linux

package sandbox

// DeviceHint is empty where there is no Linux device node or group to explain.
func DeviceHint(string) string { return "" }
