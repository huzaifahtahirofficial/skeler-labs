package openlinevpn

import (
	"fmt"
	"strings"
	"testing"
)

func TestAddresses(t *testing.T) {
	slots := make([]string, 10)
	for i := range slots {
		slots[i] = fmt.Sprintf("skeler-lab-slot-%d", i+1)
	}
	for i, slot := range slots {
		octet := i + 1
		lab, peer, ok := Addresses(slots, slot)
		wantLab := fmt.Sprintf("10.20.%d.10", octet)
		wantPeer := fmt.Sprintf("10.20.0.%d", octet+1)
		if !ok || lab != wantLab || peer != wantPeer {
			t.Fatalf("Addresses(%q) = %q, %q, %v; want %q, %q, true", slot, lab, peer, ok, wantLab, wantPeer)
		}
	}
	if _, _, ok := Addresses(slots, "unknown-slot"); ok {
		t.Fatal("unknown slot must not get an address")
	}
}

func TestInitScriptIsParameterized(t *testing.T) {
	if InitScript == "" {
		t.Fatal("embedded init script is empty")
	}
	for _, want := range []string{"LAB_WG_IP", "LAB_WG_PEER", "LAB_WG_PRIVATE_KEY", "VPN_HUB_PUBLIC_KEY", "VPN_HUB_ENDPOINT"} {
		if !strings.Contains(InitScript, want) {
			t.Fatalf("init script missing %q", want)
		}
	}
	for _, banned := range []string{"chisel", "VPN_TOKEN", "PUBLIC_HOST"} {
		if strings.Contains(InitScript, banned) {
			t.Fatalf("init script must not reference legacy %q", banned)
		}
	}
}

func TestLabInitScriptIsParameterized(t *testing.T) {
	if LabInitScript == "" {
		t.Fatal("embedded lab init script is empty")
	}
	for _, want := range []string{"LAB_WG_IP", "LAB_WG_PEER", "LAB_WG_PRIVATE_KEY", "VPN_HUB_PUBLIC_KEY", "VPN_HUB_ENDPOINT", "anondrop", "memoryleak", "lightsaber", "scjpt-range"} {
		if !strings.Contains(LabInitScript, want) {
			t.Fatalf("lab init script missing %q", want)
		}
	}
	for _, banned := range []string{"chisel", "VPN_TOKEN", "PUBLIC_HOST"} {
		if strings.Contains(LabInitScript, banned) {
			t.Fatalf("lab init script must not reference legacy %q", banned)
		}
	}
}

func TestWebInitScriptIsParameterized(t *testing.T) {
	if WebInitScript == "" {
		t.Fatal("embedded web init script is empty")
	}
	for _, want := range []string{
		"LAB_WG_IP", "LAB_WG_PEER", "LAB_WG_PRIVATE_KEY", "VPN_HUB_PUBLIC_KEY",
		"VPN_HUB_ENDPOINT", "apk", "apt-get", "/app/entrypoint.sh",
		"/usr/local/bin/lab-entrypoint.sh", "su -p",
		"VPN_HUB_RELAY_ENDPOINT", "VPN_HUB_RELAY_TOKEN", "/opt/lab-vpn/relay.js",
	} {
		if !strings.Contains(WebInitScript, want) {
			t.Fatalf("web init script missing %q", want)
		}
	}
	for _, banned := range []string{"chisel", "VPN_TOKEN", "PUBLIC_HOST"} {
		if strings.Contains(WebInitScript, banned) {
			t.Fatalf("web init script must not reference legacy %q", banned)
		}
	}
}

func TestSpecCoversVPNLabs(t *testing.T) {
	openline, ok := Spec("openline")
	if !ok || openline.Image != MachineImage || openline.InternalPort != 8080 || openline.InitScript != InitScript {
		t.Fatalf("openline spec = %+v, ok = %v", openline, ok)
	}
	for _, slug := range []string{"anondrop", "memoryleak", "lightsaber", "scjpt-range"} {
		spec, ok := Spec(slug)
		if !ok || spec.Image != "" || spec.InternalPort != 8081 || spec.InitScript != LabInitScript {
			t.Fatalf("%s spec = %+v, ok = %v", slug, spec, ok)
		}
		if !IsVPNLab(slug) {
			t.Fatalf("%s must be a VPN lab", slug)
		}
	}
	if lightsaber, _ := Spec("lightsaber"); lightsaber.MemoryMB != 512 {
		t.Fatalf("lightsaber memory = %d, want 512", lightsaber.MemoryMB)
	}
	if rangeSpec, _ := Spec("scjpt-range"); rangeSpec.MemoryMB != 1024 {
		t.Fatalf("scjpt-range memory = %d, want 1024", rangeSpec.MemoryMB)
	}
	// Every hosted lab plays over WireGuard through the generic bootstrap.
	for _, slug := range []string{
		"apileak", "authbypass", "commandinjection", "cookiehijack",
		"pixelshop", "ssrf-cloud", "filedrop", "web-exposed-backup",
		"some-future-lab",
	} {
		spec, ok := Spec(slug)
		if !ok || spec.Image != "" || spec.InternalPort != 8080 || spec.InitScript != WebInitScript {
			t.Fatalf("%s spec = %+v, ok = %v", slug, spec, ok)
		}
		if spec.MemoryMB != 0 {
			t.Fatalf("%s memory = %d, want default", slug, spec.MemoryMB)
		}
		if !IsVPNLab(slug) {
			t.Fatalf("%s must be a VPN lab", slug)
		}
	}
	if _, ok := Spec(""); ok {
		t.Fatal("empty slug must not be a VPN lab")
	}
	if IsVPNLab("") {
		t.Fatal("empty slug must not be a VPN lab")
	}
}
