package httpapi

import (
	"context"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"time"
)

// lookupTXT resolves DNS TXT records. Tests replace it with a stub so network
// identity lookups never touch the real resolver.
var lookupTXT = func(ctx context.Context, name string) ([]string, error) {
	return net.DefaultResolver.LookupTXT(ctx, name)
}

const (
	// vpnDiagInterval rate-limits network identity lookups per session and
	// event so a polling browser does not issue a DNS query on every read.
	vpnDiagInterval = 5 * time.Minute
	// vpnDiagLookupTimeout bounds one Team Cymru lookup pair. The lookup runs
	// in the background and never delays a session read.
	vpnDiagLookupTimeout = 3 * time.Second
)

// logVPNNetwork records the client's network operator (ASN, organisation and
// country from Team Cymru's public DNS service) next to a VPN lifecycle event.
// It exists so we can later pick UDP or TCP relay per network automatically.
// The client IP is only used for the DNS query and is never logged; the lookup
// runs asynchronously so session reads never wait on it.
func (a *API) logVPNNetwork(event, sessionID, clientIP string) {
	if sessionID == "" || event == "" {
		return
	}
	now := time.Now()
	key := sessionID + ":" + event
	a.vpnDiagMu.Lock()
	if a.vpnDiagAt == nil {
		a.vpnDiagAt = map[string]time.Time{}
	}
	if last, ok := a.vpnDiagAt[key]; ok && now.Sub(last) < vpnDiagInterval {
		a.vpnDiagMu.Unlock()
		return
	}
	if len(a.vpnDiagAt) > 2000 {
		for k, at := range a.vpnDiagAt {
			if now.Sub(at) > 3*vpnDiagInterval {
				delete(a.vpnDiagAt, k)
			}
		}
	}
	a.vpnDiagAt[key] = now
	a.vpnDiagMu.Unlock()

	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), vpnDiagLookupTimeout)
		defer cancel()
		asn, org, country := lookupNetworkIdentity(ctx, clientIP)
		slog.Info("vpn network diagnostic",
			"event", event, "session", sessionID,
			"asn", asn, "network", org, "country", country)
	}()
}

// diagnosticClientIP picks the address used for network-identity lookups.
// Render's edge appends an internal 10.x proxy hop to X-Forwarded-For after
// the client address, so clientIP's last hop is not routable. Diagnostics
// never authorize anything with the IP, so the last public address in the
// chain is the best match for the player's network.
func diagnosticClientIP(r *http.Request) string {
	best := ""
	for _, part := range strings.Split(r.Header.Get("X-Forwarded-For"), ",") {
		addr, err := netip.ParseAddr(strings.TrimSpace(part))
		if err != nil {
			continue
		}
		addr = addr.Unmap()
		if addr.IsGlobalUnicast() && !addr.IsPrivate() {
			best = addr.String()
		}
	}
	if best != "" {
		return best
	}
	return clientIP(r)
}

// lookupNetworkIdentity returns the ASN, organisation name and country code
// for a public client IP using Team Cymru's DNS interface. Private, loopback
// and otherwise non-global addresses are skipped instead of queried.
func lookupNetworkIdentity(ctx context.Context, clientIP string) (asn, org, country string) {
	addr, err := netip.ParseAddr(strings.TrimSpace(clientIP))
	if err != nil {
		return "", "", ""
	}
	addr = addr.Unmap()
	if !addr.IsGlobalUnicast() || addr.IsPrivate() {
		return "", "", ""
	}
	answers, err := lookupTXT(ctx, reverseIP(addr)+".origin.asn.cymru.com")
	if err != nil || len(answers) == 0 {
		return "", "", ""
	}
	asn, _, country = parseOriginTXT(answers[0])
	if asn == "" {
		return "", "", ""
	}
	orgAnswers, err := lookupTXT(ctx, "AS"+asn+".asn.cymru.com")
	if err == nil && len(orgAnswers) > 0 {
		_, whoisOrg, whoisCountry := parseASTXT(orgAnswers[0])
		if whoisOrg != "" {
			org = whoisOrg
		}
		if whoisCountry != "" {
			country = whoisCountry
		}
	}
	return asn, org, country
}

// parseOriginTXT parses a Team Cymru origin answer:
// "ASN | BGP prefix | CC | registry | allocated".
func parseOriginTXT(answer string) (asn, prefix, country string) {
	fields := splitTXTFields(answer)
	if len(fields) < 3 {
		return "", "", ""
	}
	asn = strings.TrimPrefix(strings.ToUpper(fields[0]), "AS")
	if !digitsOnly(asn) {
		return "", "", ""
	}
	return asn, fields[1], strings.ToUpper(fields[2])
}

// parseASTXT parses a Team Cymru AS answer:
// "ASN | CC | registry | allocated | AS name".
func parseASTXT(answer string) (asn, org, country string) {
	fields := splitTXTFields(answer)
	if len(fields) < 5 {
		return "", "", ""
	}
	asn = strings.TrimPrefix(strings.ToUpper(fields[0]), "AS")
	country = strings.ToUpper(fields[1])
	return asn, fields[4], country
}

func splitTXTFields(answer string) []string {
	parts := strings.Split(answer, "|")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		out = append(out, strings.TrimSpace(part))
	}
	return out
}

func digitsOnly(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

// reverseIP renders the reversed-address query label Team Cymru expects:
// IPv4 octets reversed, IPv6 nibbles reversed.
func reverseIP(addr netip.Addr) string {
	if addr.Is4() {
		b := addr.As4()
		return fmt.Sprintf("%d.%d.%d.%d", b[3], b[2], b[1], b[0])
	}
	b := addr.As16()
	parts := make([]string, 0, 32)
	for i := 15; i >= 0; i-- {
		parts = append(parts, fmt.Sprintf("%x", b[i]&0x0f), fmt.Sprintf("%x", b[i]>>4))
	}
	return strings.Join(parts, ".")
}
