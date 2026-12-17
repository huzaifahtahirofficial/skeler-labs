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
	"math"
	"math/rand/v2"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// DefaultBaseURL is the public Northflank API.
	DefaultBaseURL = "https://api.northflank.com/v1"

	// maxAPIResponse keeps a malformed or hostile upstream response from
	// filling memory during an incident.
	maxAPIResponse = 1 << 20

	// publicURLWait bounds how long the launcher waits for the edge hostname
	// to answer after the container itself is healthy. Fresh Northflank edge
	// DNS and certificates can trail container readiness by more than 30s on a
	// cold project, so the window is sized for that worst case.
	publicURLWait = 90 * time.Second

	// publicURLInterval is the pause between public reachability probes.
	publicURLInterval = time.Second

	// The provider does not publish an official rate limit, so the client
	// paces itself. Reads and writes use separate buckets so a wall of status
	// polls can never starve a launch's create call. A poller must take a read
	// token before it sleeps, so polling self-limits to the read budget.
	readRatePerSecond  = 8.0
	readBurst          = 8.0
	writeRatePerSecond = 6.0
	writeBurst         = 6.0

	// createRetryAttempts caps how many times a rate-limited create is tried.
	createRetryAttempts = 4
	createRetryBase     = 500 * time.Millisecond
	createRetryCap      = 8 * time.Second

	// maxRetryAfter keeps an absurd Retry-After value from stalling a launch
	// past its own context budget.
	maxRetryAfter = 30 * time.Second

	// deployPollBase and deployPollJitter stagger status polls so many
	// simultaneous launches do not arrive at the provider in lockstep.
	deployPollBase   = 3 * time.Second
	deployPollJitter = time.Second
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
	apiKey       string
	baseURL      string
	projectID    string
	http         *http.Client
	readLimiter  *requestLimiter
	writeLimiter *requestLimiter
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
		apiKey:       strings.TrimSpace(opts.APIKey),
		baseURL:      base,
		projectID:    strings.TrimSpace(opts.ProjectID),
		http:         hc,
		readLimiter:  newRequestLimiter(readRatePerSecond, readBurst),
		writeLimiter: newRequestLimiter(writeRatePerSecond, writeBurst),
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
	// RetryAfter is the provider's requested cooldown, when it supplied one.
	RetryAfter time.Duration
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
	// A launch burst (an event room starting at once) can hit the provider's
	// rate limit before the service exists. A 429 rejects the request without
	// creating anything, so retrying is safe and keeps one busy moment from
	// failing an account's launch.
	err := retryRateLimited(ctx, func() error {
		envelope = serviceEnvelope{}
		return c.doJSON(ctx, http.MethodPost, path, body, &envelope)
	})
	if err != nil {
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

// WaitForDeployment polls until the service reports COMPLETED with a public
// URL. Readiness is internal only; callers must still gate the URL with
// WaitForPublicURL before publishing it to a browser. A FAILED deployment is
// terminal.
func (c *Client) WaitForDeployment(ctx context.Context, projectID, serviceID string, timeout time.Duration) (Deployment, error) {
	if timeout <= 0 {
		timeout = 120 * time.Second
	}
	deadline := time.Now().Add(timeout)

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
		case retryableError(err):
			// Rate limits and provider 5xx responses say nothing about the
			// deployment's health, so keep polling until the deadline instead
			// of failing a launch that is about to succeed.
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

		delay := pollDelay(lastErr)
		if remaining := time.Until(deadline); delay > remaining {
			delay = remaining
		}
		if err := sleepContext(ctx, delay); err != nil {
			return last, err
		}
	}
}

// pollDelay spreads status polls across a two-to-four second window. Launches
// that start together would otherwise poll in synchronized waves and produce
// bursts the provider may throttle. A 429 makes the next poll wait at least
// as long as the provider asked.
func pollDelay(lastErr error) time.Duration {
	delay := deployPollBase - deployPollJitter +
		time.Duration(rand.Int64N(int64(2*deployPollJitter)+1))
	if after := retryAfterOf(lastErr); after > 0 {
		delay = after + time.Duration(rand.Int64N(int64(500*time.Millisecond)))
	}
	return delay
}

// retryRateLimited retries fn while the provider answers 429. Anything else is
// returned immediately, including 5xx responses to a create (which may have
// been processed and must not be duplicated).
func retryRateLimited(ctx context.Context, fn func() error) error {
	prev := createRetryBase
	for attempt := 1; ; attempt++ {
		err := fn()
		if err == nil || !isRateLimited(err) || attempt >= createRetryAttempts {
			return err
		}
		delay := decorrelatedJitter(createRetryBase, prev, createRetryCap)
		prev = delay
		if after := retryAfterOf(err); after > 0 {
			// The provider told us exactly when to come back; ignore it only
			// if it exceeds the launch budget, which the caller's context
			// enforces anyway.
			delay = after + time.Duration(rand.Int64N(int64(500*time.Millisecond)))
		}
		if err := sleepContext(ctx, delay); err != nil {
			return err
		}
	}
}

// decorrelatedJitter is the AWS "Decorrelated Jitter" strategy:
// min(cap, random_between(base, previous*3)). It desynchronizes clients that
// were throttled at the same moment, instead of retrying them in lockstep.
func decorrelatedJitter(base, prev, cap time.Duration) time.Duration {
	upper := prev * 3
	if upper > cap {
		upper = cap
	}
	if upper <= base {
		return base
	}
	return base + time.Duration(rand.Int64N(int64(upper-base)+1))
}

func sleepContext(ctx context.Context, delay time.Duration) error {
	if delay <= 0 {
		return nil
	}
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func retryAfterOf(err error) time.Duration {
	var apiErr *APIError
	if errors.As(err, &apiErr) {
		return apiErr.RetryAfter
	}
	return 0
}

func isRateLimited(err error) bool {
	var apiErr *APIError
	return errors.As(err, &apiErr) && apiErr.Status == http.StatusTooManyRequests
}

// retryableError reports whether a failed poll is worth repeating. Reads are
// safe to retry; a 4xx other than 429 is a real problem.
func retryableError(err error) bool {
	if isRateLimited(err) {
		return true
	}
	var apiErr *APIError
	if errors.As(err, &apiErr) {
		return apiErr.Status >= 500
	}
	var urlErr *url.Error
	return errors.As(err, &urlErr)
}

// parseRetryAfter understands both numeric seconds and HTTP-date forms. The
// value is capped so a broken provider response cannot stall a launch.
func parseRetryAfter(value string) time.Duration {
	value = strings.TrimSpace(value)
	if value == "" {
		return 0
	}
	var delay time.Duration
	if seconds, err := strconv.Atoi(value); err == nil {
		if seconds <= 0 {
			return 0
		}
		delay = time.Duration(seconds) * time.Second
	} else if when, err := http.ParseTime(value); err == nil {
		delay = time.Until(when)
		if delay <= 0 {
			return 0
		}
	} else {
		return 0
	}
	if delay > maxRetryAfter {
		return maxRetryAfter
	}
	return delay
}

// requestLimiter is a token bucket shared by every outbound provider call. It
// refills from wall-clock time rather than a background goroutine, so the
// client owns no extra lifecycle.
type requestLimiter struct {
	mu     sync.Mutex
	rate   float64
	burst  float64
	tokens float64
	last   time.Time
}

func newRequestLimiter(rate, burst float64) *requestLimiter {
	return &requestLimiter{rate: rate, burst: burst, tokens: burst, last: time.Now()}
}

func (l *requestLimiter) wait(ctx context.Context) error {
	for {
		l.mu.Lock()
		now := time.Now()
		l.tokens = math.Min(l.burst, l.tokens+now.Sub(l.last).Seconds()*l.rate)
		l.last = now
		if l.tokens >= 1 {
			l.tokens--
			l.mu.Unlock()
			return nil
		}
		wait := time.Duration((1 - l.tokens) / l.rate * float64(time.Second))
		l.mu.Unlock()

		if err := sleepContext(ctx, wait); err != nil {
			return err
		}
	}
}

// WaitForPublicURL blocks until the deployment's public hostname answers an
// HTTP request. WaitForDeployment only proves the container is healthy behind
// the edge; the edge DNS record and certificate can trail that by a few
// seconds. Handing the URL out before it resolves is what produced the
// browser "DNS cannot be reached" error right after a launch.
func (c *Client) WaitForPublicURL(ctx context.Context, rawURL string) error {
	return waitForPublicURL(ctx, rawURL, publicURLWait, publicURLInterval)
}

// publicURLClient is used only for the reachability probe. Redirects are not
// followed because the first response already proves edge routing. The per
// attempt timeout is short so a hung connect or TLS handshake still leaves
// room for several probes inside the overall wait window.
var publicURLClient = &http.Client{
	Timeout: 5 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	},
}

func waitForPublicURL(ctx context.Context, rawURL string, timeout, interval time.Duration) error {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || parsed.Hostname() == "" {
		return fmt.Errorf("northflank: invalid public url %q", rawURL)
	}
	if timeout <= 0 {
		timeout = publicURLWait
	}
	if interval <= 0 {
		interval = publicURLInterval
	}

	deadline := time.Now().Add(timeout)
	var lastErr error
	for {
		lastErr = probePublicURL(ctx, rawURL)
		if lastErr == nil {
			return nil
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if !time.Now().Before(deadline) {
			return fmt.Errorf("northflank: public url did not become reachable within %s: %w", timeout, lastErr)
		}
		timer := time.NewTimer(interval)
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
	}
}

// probePublicURL resolves the host, completes TLS for HTTPS URLs, and treats
// any answer below 500 as reachable. Wrapper labs answer 403 on an
// unauthenticated "/", which is expected here.
func probePublicURL(ctx context.Context, rawURL string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "skeler-labs-readiness")
	resp, err := publicURLClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 500 {
		return fmt.Errorf("edge returned %s", resp.Status)
	}
	return nil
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

func (c *Client) limiterFor(method string) *requestLimiter {
	if method == http.MethodGet || method == http.MethodHead {
		return c.readLimiter
	}
	return c.writeLimiter
}

func (c *Client) doJSON(ctx context.Context, method, path string, in, out any) error {
	// Pace every outbound call through the bucket for its class. Creates get
	// their own budget so launching is never queued behind status polls.
	if err := c.limiterFor(method).wait(ctx); err != nil {
		return fmt.Errorf("northflank: request pacing: %w", err)
	}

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
		return &APIError{
			Status:     resp.StatusCode,
			Message:    message,
			RetryAfter: parseRetryAfter(resp.Header.Get("Retry-After")),
		}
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
