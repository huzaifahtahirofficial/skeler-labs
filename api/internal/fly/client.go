// Package fly is a small Machines API client for the lab orchestrator.
//
// It only implements the operations Skeler Labs needs: create one Machine in a
// pre-created slot app, poll until it is started, list the machines in a slot,
// and force-destroy a machine. Apps, IPs and certificates are provisioned once
// with flyctl; nothing here creates billable app-level resources.
package fly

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
	// DefaultBaseURL is the public Machines API.
	DefaultBaseURL = "https://api.machines.dev/v1"

	// maxAPIResponse keeps a malformed or hostile upstream response from
	// filling memory during an incident.
	maxAPIResponse = 1 << 20
)

var (
	// ErrNotConfigured is returned by callers that try to use a client with no
	// API token or base URL.
	ErrNotConfigured = errors.New("fly: not configured")

	// ErrMachineNotFound lets the reaper treat an already-destroyed machine as
	// success.
	ErrMachineNotFound = errors.New("fly: machine not found")
)

// Options configures a Client. Token is an organisation or deploy token with
// Machines write access. BaseURL is overridable for tests and for Fly-compatible
// gateways.
type Options struct {
	Token      string
	BaseURL    string
	HTTPClient *http.Client
}

// Client is safe for concurrent use.
type Client struct {
	token   string
	baseURL string
	http    *http.Client
}

// New builds a Machines API client. An empty token is allowed so the API can
// start with lab hosting disabled; Enabled reports the difference.
func New(opts Options) *Client {
	base := strings.TrimRight(strings.TrimSpace(opts.BaseURL), "/")
	if base == "" {
		base = DefaultBaseURL
	}
	hc := opts.HTTPClient
	if hc == nil {
		hc = &http.Client{Timeout: 30 * time.Second}
	}
	return &Client{
		token:   strings.TrimSpace(opts.Token),
		baseURL: base,
		http:    hc,
	}
}

// Enabled is true when the client has a token and can make API calls.
func (c *Client) Enabled() bool {
	return c != nil && c.token != ""
}

// MachineSpec is the subset of a Machine create request that the lab runtime
// controls. Nothing here is user-supplied.
type MachineSpec struct {
	App          string
	Name         string
	Region       string
	Image        string
	MemoryMB     int
	CPUs         int
	Env          map[string]string
	Init         *MachineInit
	InternalPort int
	TTL          time.Duration
}

// MachineInit overrides the image entrypoint for a single machine. The
// OpenLine VPN lab uses it to run its bootstrap script without baking an image.
type MachineInit struct {
	Entrypoint []string `json:"entrypoint,omitempty"`
	Cmd        []string `json:"cmd,omitempty"`
}

// Machine is the response shape used by the orchestrator. PrivateIP is
// deliberately not exported to the HTTP API: it is the 6PN address and is not
// reachable by a browser.
type Machine struct {
	ID         string    `json:"id"`
	Name       string    `json:"name"`
	State      string    `json:"state"`
	Region     string    `json:"region"`
	InstanceID string    `json:"instance_id"`
	PrivateIP  string    `json:"private_ip"`
	CreatedAt  time.Time `json:"created_at"`
}

// APIError is a structured Machines API failure.
type APIError struct {
	Status  int
	Message string
}

func (e *APIError) Error() string {
	if e.Message == "" {
		return fmt.Sprintf("fly: api returned %d", e.Status)
	}
	return fmt.Sprintf("fly: api returned %d: %s", e.Status, e.Message)
}

// CreateMachine creates one Machine in spec.App. The caller must have already
// allocated shared IPv4/IPv6 on that app.
func (c *Client) CreateMachine(ctx context.Context, spec MachineSpec) (Machine, error) {
	if !c.Enabled() {
		return Machine{}, ErrNotConfigured
	}
	if spec.App == "" || spec.Image == "" || spec.Name == "" {
		return Machine{}, errors.New("fly: app, name and image are required")
	}

	internalPort := spec.InternalPort
	if internalPort == 0 {
		internalPort = 8080
	}
	memory := spec.MemoryMB
	if memory <= 0 {
		memory = 256
	}
	cpus := spec.CPUs
	if cpus <= 0 {
		cpus = 1
	}

	body := createMachineRequest{
		Name:   spec.Name,
		Region: spec.Region,
		Config: machineConfig{
			Image:       spec.Image,
			Guest:       guest{CPUKind: "shared", CPUs: cpus, MemoryMB: memory},
			Env:         spec.Env,
			Init:        spec.Init,
			AutoDestroy: true,
			Restart:     restartPolicy{Policy: "no"},
			Services: []service{{
				Protocol:     "tcp",
				InternalPort: internalPort,
				Ports: []port{
					{Port: 80, Handlers: []string{"http"}, ForceHTTPS: true},
					{Port: 443, Handlers: []string{"tls", "http"}},
				},
				Autostart: true,
				Autostop:  "off",
			}},
		},
	}

	var machine Machine
	if err := c.doJSON(ctx, http.MethodPost, "/apps/"+url.PathEscape(spec.App)+"/machines", body, &machine); err != nil {
		return Machine{}, err
	}
	return machine, nil
}

// GetMachine returns one machine's current state.
func (c *Client) GetMachine(ctx context.Context, app, machineID string) (Machine, error) {
	var machine Machine
	path := "/apps/" + url.PathEscape(app) + "/machines/" + url.PathEscape(machineID)
	if err := c.doJSON(ctx, http.MethodGet, path, nil, &machine); err != nil {
		return Machine{}, err
	}
	return machine, nil
}

// WaitForState polls until the machine reaches want or the context/timeout
// expires. Fly's state endpoint is convenient but not present in every API
// version, so polling is the portable option.
func (c *Client) WaitForState(ctx context.Context, app, machineID, want string, timeout time.Duration) (Machine, error) {
	if timeout <= 0 {
		timeout = 90 * time.Second
	}
	deadline := time.Now().Add(timeout)
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()

	var last Machine
	for {
		machine, err := c.GetMachine(ctx, app, machineID)
		if err == nil {
			last = machine
			switch machine.State {
			case want:
				return machine, nil
			case "failed", "destroyed", "destroying":
				return machine, fmt.Errorf("fly: machine entered %s while waiting for %s", machine.State, want)
			}
		} else if !errors.Is(err, ErrMachineNotFound) {
			return Machine{}, err
		}

		if !time.Now().Before(deadline) {
			if last.State == "" {
				return last, fmt.Errorf("fly: timed out waiting for %s", want)
			}
			return last, fmt.Errorf("fly: timed out waiting for %s (last state %s)", want, last.State)
		}

		select {
		case <-ctx.Done():
			return last, ctx.Err()
		case <-ticker.C:
		}
	}
}

// ListMachines returns every machine in an app, including stopped ones that
// have not been destroyed yet.
func (c *Client) ListMachines(ctx context.Context, app string) ([]Machine, error) {
	var machines []Machine
	if err := c.doJSON(ctx, http.MethodGet, "/apps/"+url.PathEscape(app)+"/machines", nil, &machines); err != nil {
		return nil, err
	}
	return machines, nil
}

// DestroyMachine force-destroys a machine. A 404 is normal when auto_destroy
// already removed it, so it is reported as ErrMachineNotFound.
func (c *Client) DestroyMachine(ctx context.Context, app, machineID string) error {
	path := "/apps/" + url.PathEscape(app) + "/machines/" + url.PathEscape(machineID) + "?force=true"
	err := c.doJSON(ctx, http.MethodDelete, path, nil, nil)
	if errors.Is(err, ErrMachineNotFound) {
		return err
	}
	return err
}

func (c *Client) doJSON(ctx context.Context, method, path string, in, out any) error {
	var reader io.Reader
	if in != nil {
		payload, err := json.Marshal(in)
		if err != nil {
			return fmt.Errorf("fly: encode request: %w", err)
		}
		reader = bytes.NewReader(payload)
	}

	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, reader)
	if err != nil {
		return fmt.Errorf("fly: build request: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Accept", "application/json")
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	resp, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("fly: request: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxAPIResponse))
	if err != nil {
		return fmt.Errorf("fly: read response: %w", err)
	}

	if resp.StatusCode == http.StatusNotFound {
		return ErrMachineNotFound
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		message := strings.TrimSpace(string(body))
		var apiErr struct {
			Error string `json:"error"`
		}
		if json.Unmarshal(body, &apiErr) == nil && apiErr.Error != "" {
			message = apiErr.Error
		}
		if len(message) > 300 {
			message = message[:300]
		}
		return &APIError{Status: resp.StatusCode, Message: message}
	}
	if out == nil || len(body) == 0 {
		return nil
	}
	if err := json.Unmarshal(body, out); err != nil {
		return fmt.Errorf("fly: decode response: %w", err)
	}
	return nil
}

type createMachineRequest struct {
	Name   string        `json:"name"`
	Region string        `json:"region"`
	Config machineConfig `json:"config"`
}

type machineConfig struct {
	Image       string            `json:"image"`
	Guest       guest             `json:"guest"`
	Env         map[string]string `json:"env,omitempty"`
	Init        *MachineInit      `json:"init,omitempty"`
	AutoDestroy bool              `json:"auto_destroy"`
	Restart     restartPolicy     `json:"restart"`
	Services    []service         `json:"services,omitempty"`
}

type guest struct {
	CPUKind  string `json:"cpu_kind"`
	CPUs     int    `json:"cpus"`
	MemoryMB int    `json:"memory_mb"`
}

type restartPolicy struct {
	Policy string `json:"policy"`
}

type service struct {
	Protocol     string `json:"protocol"`
	InternalPort int    `json:"internal_port"`
	Ports        []port `json:"ports"`
	Autostart    bool   `json:"autostart"`
	Autostop     string `json:"autostop,omitempty"`
}

type port struct {
	Port       int      `json:"port"`
	Handlers   []string `json:"handlers"`
	ForceHTTPS bool     `json:"force_https,omitempty"`
}
