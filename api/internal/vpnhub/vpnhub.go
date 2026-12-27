// Package vpnhub is the control client for the shared WireGuard hub.
//
// The hub runs as one always-on Fly Machine in the SkelerSecurity org and owns
// the WireGuard interface plus per-session peers. The API registers a session
// before creating the lab Machine, polls the lab's handshake, and revokes the
// session when it stops or expires. Responses carry per-session WireGuard
// private keys, so this package never logs request or response bodies.
package vpnhub

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	// maxAPIResponse keeps a hostile or broken hub response from filling memory.
	maxAPIResponse = 64 * 1024
)

var (
	// ErrNotConfigured is returned when the client has no URL or token.
	ErrNotConfigured = errors.New("vpnhub: not configured")

	// ErrSessionNotFound is returned by the hub for an unknown session.
	ErrSessionNotFound = errors.New("vpnhub: session not found")
)

// Options configures a Client.
type Options struct {
	BaseURL    string
	Token      string
	HTTPClient *http.Client
}

// Client is safe for concurrent use.
type Client struct {
	baseURL string
	token   string
	http    *http.Client
}

// New builds a hub control client. Empty credentials are allowed so the API can
// start with VPN labs disabled; Enabled reports the difference.
func New(opts Options) *Client {
	base := strings.TrimRight(strings.TrimSpace(opts.BaseURL), "/")
	hc := opts.HTTPClient
	if hc == nil {
		hc = &http.Client{Timeout: 20 * time.Second}
	}
	return &Client{
		baseURL: base,
		token:   strings.TrimSpace(opts.Token),
		http:    hc,
	}
}

// Enabled is true when the client can call the hub.
func (c *Client) Enabled() bool {
	return c != nil && c.baseURL != "" && c.token != ""
}

// RegisterRequest asks the hub for a new lab peer and a player config.
type RegisterRequest struct {
	SessionID  string `json:"sessionId"`
	Slug       string `json:"slug"`
	LabIP      string `json:"labIp"`
	PeerIP     string `json:"peerIp"`
	PlayerID   string `json:"playerId"`
	TTLSeconds int    `json:"ttlSeconds"`
}

// PlayerProfile is the account's persistent OpenVPN identity and profiles.
// UDPConfig and TCPConfig carry private key material and must never be logged
// or stored in plain logs.
type PlayerProfile struct {
	PlayerID   string `json:"playerId"`
	UDPAddress string `json:"udpAddress"`
	TCPAddress string `json:"tcpAddress"`
	UDPConfig  string `json:"udpConfig"`
	TCPConfig  string `json:"tcpConfig"`
}

// Session is the hub's registration response. LabPrivateKey and PlayerConfig
// are secret key material and must never be logged or persisted in plain logs.
type Session struct {
	SessionID     string `json:"sessionId"`
	LabPrivateKey string `json:"labPrivateKey"`
	LabAddress    string `json:"labAddress"`
	PeerAddress   string `json:"peerAddress"`
	HubPublicKey  string `json:"hubPublicKey"`
	Endpoint      string `json:"endpoint"`
	// LabPrivateEndpoint is the hub's private 6PN WireGuard address for labs
	// that run in the hub's Fly organisation.
	LabPrivateEndpoint string `json:"labPrivateEndpoint"`
	// RelayEndpoint and RelayToken let labs outside the hub's Fly organisation
	// tunnel WireGuard datagrams over the hub's TCP relay.
	RelayEndpoint string `json:"relayEndpoint"`
	RelayToken    string `json:"relayToken"`
	PlayerConfig  string `json:"playerConfig"`
	ExpiresAt     string `json:"expiresAt"`
}

// Status is the hub's view of one session. PeerSeen reports that any packet
// from the player reached the hub (a handshake or received data); PeerAlive
// reports that the hub still sees the player's packets inside its liveness
// window. A handshake followed by PeerAlive=false is the signature of UDP that
// starts then gets dropped upstream.
type Status struct {
	SessionID         string `json:"sessionId"`
	Active            bool   `json:"active"`
	LabHandshake      bool   `json:"labHandshake"`
	PeerHandshake     bool   `json:"peerHandshake"`
	PeerSeen          bool   `json:"peerSeen"`
	PeerAlive         bool   `json:"peerAlive"`
	PeerLastRxSeconds int    `json:"peerLastRxSeconds"`
	ExpiresAt         string `json:"expiresAt"`
	QuotaBytes        int64  `json:"quotaBytes"`
	BytesUsed         int64  `json:"bytesUsed"`
	QuotaExceeded     bool   `json:"quotaExceeded"`
}

// RelayLocalPort is the loopback port the player relay helper listens on. The
// relay player config dials this port, so importing it while the helper runs
// sends WireGuard over the hub's TCP relay.
const RelayLocalPort = 51920

// RelayPlayerConfig rewrites a hub player config to point at the local relay
// helper instead of the hub's UDP endpoint. It returns "" when the config has
// no Endpoint line to replace.
func RelayPlayerConfig(playerConfig string) string {
	lines := strings.Split(playerConfig, "\n")
	found := false
	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		if !strings.Contains(trimmed, "=") {
			continue
		}
		key := strings.ToLower(strings.TrimSpace(trimmed[:strings.Index(trimmed, "=")]))
		if key != "endpoint" {
			continue
		}
		lines[i] = fmt.Sprintf("Endpoint = 127.0.0.1:%d", RelayLocalPort)
		found = true
	}
	if !found {
		return ""
	}
	return strings.Join(lines, "\n")
}

// APIError is a structured hub failure. Message is the hub's short error code,
// never key material.
type APIError struct {
	Status  int
	Message string
}

func (e *APIError) Error() string {
	if e.Message == "" {
		return fmt.Sprintf("vpnhub: http %d", e.Status)
	}
	return fmt.Sprintf("vpnhub: http %d: %s", e.Status, e.Message)
}

// RegisterSession creates or returns the hub session for req.SessionID. The hub
// is idempotent by session id, so a retried launch gets the same keys back.
func (c *Client) RegisterSession(ctx context.Context, req RegisterRequest) (Session, error) {
	if !c.Enabled() {
		return Session{}, ErrNotConfigured
	}
	body, err := json.Marshal(req)
	if err != nil {
		return Session{}, fmt.Errorf("vpnhub: encode request: %w", err)
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/v1/sessions", bytes.NewReader(body))
	if err != nil {
		return Session{}, fmt.Errorf("vpnhub: build request: %w", err)
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Authorization", "Bearer "+c.token)

	resp, err := c.http.Do(httpReq)
	if err != nil {
		return Session{}, fmt.Errorf("vpnhub: register session: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusCreated {
		return Session{}, decodeAPIError(resp)
	}
	var out Session
	if err := decodeJSON(resp.Body, &out); err != nil {
		return Session{}, fmt.Errorf("vpnhub: decode session: %w", err)
	}
	if out.SessionID == "" || out.LabPrivateKey == "" || out.PlayerConfig == "" ||
		out.LabAddress == "" || out.PeerAddress == "" || out.HubPublicKey == "" || out.Endpoint == "" {
		return Session{}, errors.New("vpnhub: incomplete session response")
	}
	return out, nil
}

// SessionStatus reports whether the hub still holds the session and whether
// the lab machine has completed a WireGuard handshake.
func (c *Client) SessionStatus(ctx context.Context, sessionID string) (Status, error) {
	if !c.Enabled() {
		return Status{}, ErrNotConfigured
	}
	resp, err := c.do(ctx, http.MethodGet, "/v1/sessions/"+url.PathEscape(sessionID))
	if err != nil {
		return Status{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return Status{}, ErrSessionNotFound
	}
	if resp.StatusCode != http.StatusOK {
		return Status{}, decodeAPIError(resp)
	}
	var out Status
	if err := decodeJSON(resp.Body, &out); err != nil {
		return Status{}, fmt.Errorf("vpnhub: decode status: %w", err)
	}
	return out, nil
}

// PlayerProfile returns the account's persistent OpenVPN identity and both
// profiles. The hub allocates the identity on first use, so this is safe to
// call before the account starts any lab.
func (c *Client) PlayerProfile(ctx context.Context, playerID string) (PlayerProfile, error) {
	if !c.Enabled() {
		return PlayerProfile{}, ErrNotConfigured
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost,
		c.baseURL+"/v1/players/"+url.PathEscape(playerID)+"/config", bytes.NewReader([]byte("{}")))
	if err != nil {
		return PlayerProfile{}, fmt.Errorf("vpnhub: build request: %w", err)
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Authorization", "Bearer "+c.token)
	resp, err := c.http.Do(httpReq)
	if err != nil {
		return PlayerProfile{}, fmt.Errorf("vpnhub: player profile: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return PlayerProfile{}, decodeAPIError(resp)
	}
	var out PlayerProfile
	if err := decodeJSON(resp.Body, &out); err != nil {
		return PlayerProfile{}, fmt.Errorf("vpnhub: decode player profile: %w", err)
	}
	if out.PlayerID == "" || out.UDPAddress == "" || out.TCPAddress == "" ||
		out.UDPConfig == "" || out.TCPConfig == "" {
		return PlayerProfile{}, errors.New("vpnhub: incomplete player profile response")
	}
	return out, nil
}

// RevokeSession removes the session's peers and firewall rules. It is
// idempotent: an already-absent session counts as success.
func (c *Client) RevokeSession(ctx context.Context, sessionID string) error {
	if !c.Enabled() {
		return ErrNotConfigured
	}
	resp, err := c.do(ctx, http.MethodDelete, "/v1/sessions/"+url.PathEscape(sessionID))
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNoContent || resp.StatusCode == http.StatusOK || resp.StatusCode == http.StatusNotFound {
		return nil
	}
	return decodeAPIError(resp)
}

func (c *Client) do(ctx context.Context, method, path string) (*http.Response, error) {
	httpReq, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, nil)
	if err != nil {
		return nil, fmt.Errorf("vpnhub: build request: %w", err)
	}
	httpReq.Header.Set("Authorization", "Bearer "+c.token)
	resp, err := c.http.Do(httpReq)
	if err != nil {
		return nil, fmt.Errorf("vpnhub: %s %s: %w", method, path, err)
	}
	return resp, nil
}

func decodeJSON(r io.Reader, out any) error {
	raw, err := io.ReadAll(io.LimitReader(r, maxAPIResponse))
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, out)
}

func decodeAPIError(resp *http.Response) error {
	var payload struct {
		Error string `json:"error"`
	}
	_ = decodeJSON(resp.Body, &payload)
	return &APIError{Status: resp.StatusCode, Message: payload.Error}
}
