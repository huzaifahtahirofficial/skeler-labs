// Package northflank is a small Deployment Service client for paid lab
// sessions.
//
// Each paid session becomes one short-lived deployment service created from a
// public container image. The service carries the per-session LAB_FLAG, a
// public HTTP port on 8080, and an expiry so a lost database row cannot leave a
// container running indefinitely. The API stores only the service ID; the
// public URL is read from the port's DNS entry.
package northflank

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	// DefaultBaseURL is the public Northflank API.
	DefaultBaseURL = "https://api.northflank.com/v1"

	// maxAPIResponse keeps a malformed or hostile upstream response from
	// filling memory during an incident.
	maxAPIResponse = 1 << 20
)

var (
	// ErrNotConfigured is returned when the client has no API key or project.
	ErrNotConfigured = errors.New("northflank: not configured")

	// ErrServiceNotFound lets the reaper treat an already-deleted service as
	// success.
	ErrServiceNotFound = errors.New("northflank: service not found")
)

// Options configures a Client. ProjectID is the project that owns every lab
// deployment; APIKey needs Services write permission.
type Options struct {
	APIKey     string
	BaseURL    string
	ProjectID  string
	HTTPClient *http.Client
}

// Client is safe for concurrent use.
type Client struct {
	apiKey    string
	baseURL   string
	projectID string
	http      *http.Client
}

// New builds a Deployment Service client. An empty key or project is allowed so
// the API can start with the paid path disabled; Enabled reports the difference.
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
		apiKey:    strings.TrimSpace(opts.APIKey),
		baseURL:   base,
		projectID: strings.TrimSpace(opts.ProjectID),
		http:      hc,
	}
}

// Enabled is true when the client can create and delete deployments.
func (c *Client) Enabled() bool {
	return c != nil && c.apiKey != "" && c.projectID != ""
}

// ProjectID returns the configured project.
func (c *Client) ProjectID() string {
	if c == nil {
		return ""
	}
	return c.projectID
}

// DeploySpec is the subset of a deployment service that the lab orchestrator
// controls. Nothing here is user-supplied.
type DeploySpec struct {
	Name         string
	Description  string
	Image        string
	Plan         string
	Instances    int
	InternalPort int
	PortName     string
	Env          map[string]string
	TTL          time.Duration
	// HealthPath is the readiness probe path. Wrapper labs gate "/" behind a
	// per-session token, so they pass "/healthz" instead; empty means "/".
	HealthPath string
}

// Deployment is the response shape used by the orchestrator. URL is the public
// HTTPS address of the first public HTTP port.
type Deployment struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Status      string `json:"status,omitempty"`
	URL         string `json:"url,omitempty"`
	// CreatedAt lets the reaper apply the TTL and orphan grace without relying
	// on a database row. Northflank omits it on some responses, so callers must
	// treat the zero value as unknown rather than expired.
	CreatedAt time.Time `json:"createdAt,omitempty"`
}

// APIError is a structured Northflank API failure.
type APIError struct {
	Status  int
	Message string
}

func (e *APIError) Error() string {
	if e.Message == "" {
		return fmt.Sprintf("northflank: api returned %d", e.Status)
	}
	return fmt.Sprintf("northflank: api returned %d: %s", e.Status, e.Message)
}

// CreateDeployment creates one deployment service in the configured project.
func (c *Client) CreateDeployment(ctx context.Context, spec DeploySpec) (Deployment, error) {
	if !c.Enabled() {
		return Deployment{}, ErrNotConfigured
	}
	if strings.TrimSpace(spec.Name) == "" || strings.TrimSpace(spec.Image) == "" {
		return Deployment{}, errors.New("northflank: name and image are required")
	}

	port := spec.InternalPort
	if port == 0 {
		port = 8080
	}
	portName := strings.TrimSpace(spec.PortName)
	if portName == "" {
		portName = "web"
	}
	plan := strings.TrimSpace(spec.Plan)
	if plan == "" {
		plan = "nf-compute-20"
	}
	instances := spec.Instances
	if instances <= 0 {
		instances = 1
	}
	healthPath := strings.TrimSpace(spec.HealthPath)
	if healthPath == "" {
		healthPath = "/"
	}

	body := createServiceRequest{
		Name:        spec.Name,
		Description: spec.Description,
		Billing:     billing{DeploymentPlan: plan},
		Deployment: deploymentConfig{
			Instances: instances,
			External:  externalImage{ImagePath: spec.Image},
			Docker:    dockerConfig{ConfigType: "default"},
		},
		Ports: []portSpec{{
			Name:         portName,
			InternalPort: port,
			Public:       true,
			VPC:          false,
			Protocol:     "HTTP",
		}},
		RuntimeEnvironment: spec.Env,
		HealthChecks: []healthCheck{{
			Protocol:           "HTTP",
			Type:               "readinessProbe",
			Path:               healthPath,
			Port:               port,
			InitialDelaySecond: 5,
			PeriodSeconds:      10,
			TimeoutSeconds:     3,
			FailureThreshold:   6,
			SuccessThreshold:   1,
		}},
	}
	if spec.TTL > 0 {
		body.CreateOptions = &createOptions{ExpiryTime: int(spec.TTL / time.Second)}
	}

	var envelope serviceEnvelope
	path := "/projects/" + url.PathEscape(c.projectID) + "/services/deployment"
	if err := c.doJSON(ctx, http.MethodPost, path, body, &envelope); err != nil {
		return Deployment{}, err
	}
	if envelope.Data.ID == "" {
		return Deployment{}, errors.New("northflank: create returned no service id")
	}
	return Deployment{
		ID:          envelope.Data.ID,
		Name:        envelope.Data.Name,
		Description: envelope.Data.Description,
		Status:      envelope.Data.Status.Deployment.Status,
		URL:         publicURL(envelope.Data.Ports),
	}, nil
}

// GetDeployment reads one service, including the public URL from its ports.
// projectID may be empty to use the client's configured project.
func (c *Client) GetDeployment(ctx context.Context, projectID, serviceID string) (Deployment, error) {
	if !c.Enabled() {
		return Deployment{}, ErrNotConfigured
	}
	if strings.TrimSpace(serviceID) == "" {
		return Deployment{}, errors.New("northflank: service id is required")
	}

	var envelope serviceEnvelope
	path := "/projects/" + url.PathEscape(c.projectFor(projectID)) + "/services/" + url.PathEscape(serviceID)
	if err := c.doJSON(ctx, http.MethodGet, path, nil, &envelope); err != nil {
		return Deployment{}, err
	}

	deployment := Deployment{
		ID:          envelope.Data.ID,
		Name:        envelope.Data.Name,
		Description: envelope.Data.Description,
		Status:      envelope.Data.Status.Deployment.Status,
		URL:         publicURL(envelope.Data.Ports),
		CreatedAt:   envelope.Data.CreatedAt,
	}
	if deployment.URL == "" {
		ports, err := c.servicePorts(ctx, projectID, serviceID)
		if err != nil && !errors.Is(err, ErrServiceNotFound) {
			return deployment, err
		}
		deployment.URL = publicURL(ports)
	}
	return deployment, nil
}

// WaitForDeployment polls until the service reports COMPLETED or its public URL
// is resolvable. A FAILED deployment is terminal.
func (c *Client) WaitForDeployment(ctx context.Context, projectID, serviceID string, timeout time.Duration) (Deployment, error) {
	if timeout <= 0 {
		timeout = 120 * time.Second
	}
	deadline := time.Now().Add(timeout)
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()

	var last Deployment
	lastErr := error(nil)
	for {
		deployment, err := c.GetDeployment(ctx, projectID, serviceID)
		switch {
		case err == nil:
			last = deployment
			lastErr = nil
			switch deployment.Status {
			case "FAILED":
				return deployment, fmt.Errorf("northflank: deployment failed")
			case "COMPLETED":
				if deployment.URL != "" {
					return deployment, nil
				}
			case "":
				if deployment.URL != "" {
					return deployment, nil
				}
			}
		case errors.Is(err, ErrServiceNotFound):
			lastErr = err
		default:
			return last, err
		}

		if !time.Now().Before(deadline) {
			switch {
			case last.Status != "":
				return last, fmt.Errorf("northflank: timed out waiting for deployment (last status %s)", last.Status)
			case lastErr != nil:
				return last, fmt.Errorf("northflank: timed out waiting for deployment: %w", lastErr)
			default:
				return last, errors.New("northflank: timed out waiting for deployment")
			}
		}

		select {
		case <-ctx.Done():
			return last, ctx.Err()
		case <-ticker.C:
		}
	}
}

// DeleteDeployment removes a service. A 404 is normal when the service already
// expired or was deleted, so it is reported as ErrServiceNotFound.
func (c *Client) DeleteDeployment(ctx context.Context, projectID, serviceID string) error {
	if !c.Enabled() {
		return ErrNotConfigured
	}
	if strings.TrimSpace(serviceID) == "" {
		return errors.New("northflank: service id is required")
	}
	path := "/projects/" + url.PathEscape(c.projectFor(projectID)) + "/services/" + url.PathEscape(serviceID)
	return c.doJSON(ctx, http.MethodDelete, path, nil, nil)
}

// ListDeployments returns every service in the project. The reaper uses it to
// find lab services whose database row disappeared. Results are paged at 100
// per request; a runaway pagination loop is capped defensively.
func (c *Client) ListDeployments(ctx context.Context, projectID string) ([]Deployment, error) {
	if !c.Enabled() {
		return nil, ErrNotConfigured
	}

	const perPage = 100
	var out []Deployment
	for page := 1; page <= 50; page++ {
		var envelope serviceListEnvelope
		path := "/projects/" + url.PathEscape(c.projectFor(projectID)) +
			"/services?per_page=" + strconv.Itoa(perPage) + "&page=" + strconv.Itoa(page)
		if err := c.doJSON(ctx, http.MethodGet, path, nil, &envelope); err != nil {
			return nil, err
		}
		for _, service := range envelope.Data.Services {
			out = append(out, Deployment{
				ID:          service.ID,
				Name:        service.Name,
				Description: service.Description,
				Status:      service.Status.Deployment.Status,
				CreatedAt:   service.CreatedAt,
			})
		}
		if !envelope.Pagination.HasNextPage || len(envelope.Data.Services) == 0 {
			break
		}
	}
	return out, nil
}

func (c *Client) servicePorts(ctx context.Context, projectID, serviceID string) ([]portData, error) {
	var envelope portsEnvelope
	path := "/projects/" + url.PathEscape(c.projectFor(projectID)) +
		"/services/" + url.PathEscape(serviceID) + "/ports"
	if err := c.doJSON(ctx, http.MethodGet, path, nil, &envelope); err != nil {
		return nil, err
	}
	return envelope.Data.Ports, nil
}

func (c *Client) projectFor(projectID string) string {
	if project := strings.TrimSpace(projectID); project != "" {
		return project
	}
	return c.projectID
}

func publicURL(ports []portData) string {
	for _, port := range ports {
		if !port.Public {
			continue
		}
		dns := strings.TrimSpace(port.DNS)
		if dns == "" {
			continue
		}
		if strings.HasPrefix(dns, "https://") || strings.HasPrefix(dns, "http://") {
			return dns
		}
		return "https://" + dns
	}
	return ""
}

func (c *Client) doJSON(ctx context.Context, method, path string, in, out any) error {
	var reader io.Reader
	if in != nil {
		payload, err := json.Marshal(in)
		if err != nil {
			return fmt.Errorf("northflank: encode request: %w", err)
		}
		reader = bytes.NewReader(payload)
	}

	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, reader)
	if err != nil {
		return fmt.Errorf("northflank: build request: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+c.apiKey)
	req.Header.Set("Accept", "application/json")
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	resp, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("northflank: request: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxAPIResponse))
	if err != nil {
		return fmt.Errorf("northflank: read response: %w", err)
	}

	if resp.StatusCode == http.StatusNotFound {
		return ErrServiceNotFound
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		message := strings.TrimSpace(string(body))
		var apiErr struct {
			Error   string `json:"error"`
			Message string `json:"message"`
		}
		if json.Unmarshal(body, &apiErr) == nil {
			switch {
			case apiErr.Message != "":
				message = apiErr.Message
			case apiErr.Error != "":
				message = apiErr.Error
			}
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
		return fmt.Errorf("northflank: decode response: %w", err)
	}
	return nil
}

type createServiceRequest struct {
	Name               string            `json:"name"`
	Description        string            `json:"description,omitempty"`
	Billing            billing           `json:"billing"`
	Deployment         deploymentConfig  `json:"deployment"`
	Ports              []portSpec        `json:"ports"`
	RuntimeEnvironment map[string]string `json:"runtimeEnvironment,omitempty"`
	HealthChecks       []healthCheck     `json:"healthChecks,omitempty"`
	CreateOptions      *createOptions    `json:"createOptions,omitempty"`
}

type billing struct {
	DeploymentPlan string `json:"deploymentPlan"`
}

type deploymentConfig struct {
	Instances int           `json:"instances"`
	External  externalImage `json:"external"`
	Docker    dockerConfig  `json:"docker"`
}

type externalImage struct {
	ImagePath string `json:"imagePath"`
}

type dockerConfig struct {
	ConfigType string `json:"configType"`
}

type portSpec struct {
	Name         string `json:"name"`
	InternalPort int    `json:"internalPort"`
	Public       bool   `json:"public"`
	VPC          bool   `json:"vpcAccessible"`
	Protocol     string `json:"protocol"`
}

type healthCheck struct {
	Protocol           string `json:"protocol"`
	Type               string `json:"type"`
	Path               string `json:"path"`
	Port               int    `json:"port"`
	InitialDelaySecond int    `json:"initialDelaySeconds"`
	PeriodSeconds      int    `json:"periodSeconds"`
	TimeoutSeconds     int    `json:"timeoutSeconds"`
	FailureThreshold   int    `json:"failureThreshold"`
	SuccessThreshold   int    `json:"successThreshold"`
}

type createOptions struct {
	ExpiryTime int `json:"expiryTime"`
}

type serviceEnvelope struct {
	Data serviceData `json:"data"`
}

type serviceData struct {
	ID          string     `json:"id"`
	Name        string     `json:"name"`
	Description string     `json:"description"`
	Ports       []portData `json:"ports"`
	CreatedAt   time.Time  `json:"createdAt"`
	Status      struct {
		Deployment struct {
			Status string `json:"status"`
		} `json:"deployment"`
	} `json:"status"`
}

type serviceListEnvelope struct {
	Data struct {
		Services []serviceData `json:"services"`
	} `json:"data"`
	Pagination struct {
		HasNextPage bool `json:"hasNextPage"`
		Count       int  `json:"count"`
	} `json:"pagination"`
}

type portsEnvelope struct {
	Data struct {
		Ports []portData `json:"ports"`
	} `json:"data"`
}

type portData struct {
	Name         string `json:"name"`
	InternalPort int    `json:"internalPort"`
	Public       bool   `json:"public"`
	Protocol     string `json:"protocol"`
	DNS          string `json:"dns"`
}
