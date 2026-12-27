package openlinevpn

import (
	"strings"
	"testing"
)

// The hub treats the lab's first WireGuard handshake as the readiness signal.
// Every bootstrap must therefore add the hub peer only after the lab service is
// listening and the nftables firewall has been loaded.
func TestBootstrapsAddHubPeerAfterServiceAndFirewall(t *testing.T) {
	cases := []struct {
		name      string
		script    string
		serviceOK string
	}{
		{name: "openline", script: InitScript, serviceOK: `${LAB_WG_IP}:2323`},
		{name: "specialized", script: LabInitScript, serviceOK: `wait_listen "$LAB_WG_IP" 22`},
		{name: "web", script: WebInitScript, serviceOK: "wait_http"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			serviceAt := strings.Index(tc.script, tc.serviceOK)
			nftAt := strings.Index(tc.script, "nft -f ")
			peerAt := strings.Index(tc.script, "wg set wg0 peer")
			if serviceAt < 0 || nftAt < 0 || peerAt < 0 {
				t.Fatalf("script missing readiness markers: service=%d nft=%d peer=%d", serviceAt, nftAt, peerAt)
			}
			if !(serviceAt < nftAt && nftAt < peerAt) {
				t.Fatalf("peer must be added after service readiness and firewall: service=%d nft=%d peer=%d",
					serviceAt, nftAt, peerAt)
			}
			if strings.Count(tc.script, "[Peer]") != 1 {
				t.Fatalf("[Peer] appears %d times; the live wg0 config must be interface-only until ready",
					strings.Count(tc.script, "[Peer]"))
			}
		})
	}
}
