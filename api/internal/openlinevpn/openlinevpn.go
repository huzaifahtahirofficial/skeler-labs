// Package openlinevpn carries the embedded VPN bootstraps and the per-slot
// WireGuard addressing shared by the Fly launcher.
package openlinevpn

import (
	_ "embed"
	"fmt"
	"strings"
)

// Slug is the catalogue row that owns the original VPN lab runtime.
const Slug = "openline"

// MachineImage is the base image for the inline VPN bootstrap. node:24-bookworm-slim
// ships Node.js, which the one-time script backend and port checks rely on.
const MachineImage = "node:24-bookworm-slim"

//go:embed init.sh
var InitScript string

//go:embed init_labs.sh
var LabInitScript string

//go:embed init_web.sh
var WebInitScript string

// LabSpec describes how one VPN lab is layered onto its runtime image. An empty
// Image keeps the catalogue runtime image; an empty MemoryMB keeps the API
// default.
type LabSpec struct {
	Image        string
	InternalPort int
	MemoryMB     int
	InitScript   string
}

// Spec returns the VPN bootstrap configuration for a lab slug. Every hosted
// lab plays over WireGuard; the four wrapper labs that need special service
// wiring have dedicated bootstraps, and every other web lab uses the generic
// HTTP bootstrap that supports Debian and Alpine base images.
func Spec(slug string) (LabSpec, bool) {
	switch slug {
	case Slug:
		return LabSpec{
			Image:        MachineImage,
			InternalPort: 8080,
			InitScript:   InitScript,
		}, true
	case "anondrop", "memoryleak":
		return LabSpec{
			InternalPort: 8081,
			InitScript:   LabInitScript,
		}, true
	case "lightsaber":
		return LabSpec{
			InternalPort: 8081,
			MemoryMB:     512,
			InitScript:   LabInitScript,
		}, true
	case "scjpt-range":
		return LabSpec{
			InternalPort: 8081,
			MemoryMB:     1024,
			InitScript:   LabInitScript,
		}, true
	case "":
		return LabSpec{}, false
	default:
		return LabSpec{
			InternalPort: 8080,
			InitScript:   WebInitScript,
		}, true
	}
}

// IsVPNLab reports whether a slug uses the shared-hub WireGuard runtime. Every
// hosted lab plays over WireGuard, so only an empty slug is rejected.
func IsVPNLab(slug string) bool {
	_, ok := Spec(slug)
	return ok
}

// Addresses returns the WireGuard lab address and client peer address for a
// configured Fly slot. The first slot maps to 10.20.1.10 / 10.20.0.2, the
// second to 10.20.2.10 / 10.20.0.3, and so on, so concurrent sessions never
// share a WireGuard subnet or peer identity.
func Addresses(slots []string, slotApp string) (labIP, peerIP string, ok bool) {
	slotApp = strings.TrimSpace(slotApp)
	if slotApp == "" {
		return "", "", false
	}
	for i, slot := range slots {
		if strings.TrimSpace(slot) != slotApp {
			continue
		}
		octet := i + 1
		if octet < 1 || octet > 253 {
			return "", "", false
		}
		return fmt.Sprintf("10.20.%d.10", octet), fmt.Sprintf("10.20.0.%d", octet+1), true
	}
	return "", "", false
}
