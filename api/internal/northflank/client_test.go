package northflank

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestCreateDeploymentPayload(t *testing.T) {
	var got createServiceRequest
	var gotPath string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Fatalf("method = %s", r.Method)
		}
		gotPath = r.URL.Path
		if r.Header.Get("Authorization") != "Bearer test-token" {
			t.Fatalf("authorization = %q", r.Header.Get("Authorization"))
		}
		if err := json.NewDecoder(r.Body).Decode(&got); err != nil {
			t.Fatalf("decode: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"data": {
				"id": "lab-abc",
				"name": "lab-abc",
				"description": "Skeler Labs disposable lab session",
				"ports": [{
					"name": "web",
					"internalPort": 8080,
					"public": true,
					"protocol": "HTTP",
					"dns": "p01--lab-abc--default-service--user-abc1.salvo.code.run"
				}],
				"status": {"deployment": {"status": "COMPLETED"}}
			}
		}`))
	}))
	defer srv.Close()

	c := New(Options{APIKey: "test-token", BaseURL: srv.URL, ProjectID: "project-1"})
	deployment, err := c.CreateDeployment(context.Background(), DeploySpec{
		Name:         "lab-abc",
		Description:  "Skeler Labs disposable lab session",
		Image:        "ghcr.io/example/lab:web-exposed-backup",
		Plan:         "nf-compute-20",
		Instances:    1,
		InternalPort: 8080,
		PortName:     "web",
		TTL:          35 * time.Minute,
		Env: map[string]string{
			"LAB_FLAG":        "SKLER{test}",
			"LAB_TTL_SECONDS": "2100",
		},
	})
	if err != nil {
		t.Fatalf("create deployment: %v", err)
	}

	if gotPath != "/projects/project-1/services/deployment" {
		t.Fatalf("path = %q", gotPath)
	}
	if got.Billing.DeploymentPlan != "nf-compute-20" {
		t.Fatalf("plan = %q", got.Billing.DeploymentPlan)
	}
	if got.Deployment.Instances != 1 {
		t.Fatalf("instances = %d", got.Deployment.Instances)
	}
	if got.Deployment.External.ImagePath != "ghcr.io/example/lab:web-exposed-backup" {
		t.Fatalf("image = %q", got.Deployment.External.ImagePath)
	}
	if len(got.Ports) != 1 || got.Ports[0].InternalPort != 8080 || !got.Ports[0].Public {
		t.Fatalf("ports = %+v", got.Ports)
	}
	if got.RuntimeEnvironment["LAB_FLAG"] != "SKLER{test}" {
		t.Fatalf("env = %+v", got.RuntimeEnvironment)
	}
	if got.CreateOptions == nil || got.CreateOptions.ExpiryTime != 2100 {
		t.Fatalf("expiry = %+v", got.CreateOptions)
	}
	if len(got.HealthChecks) != 1 || got.HealthChecks[0].Path != "/" {
		t.Fatalf("health checks = %+v", got.HealthChecks)
	}
	if deployment.ID != "lab-abc" || deployment.Status != "COMPLETED" {
		t.Fatalf("deployment = %+v", deployment)
	}
	wantURL := "https://p01--lab-abc--default-service--user-abc1.salvo.code.run"
	if deployment.URL != wantURL {
		t.Fatalf("url = %q, want %q", deployment.URL, wantURL)
	}
}

func TestGetDeploymentFallsBackToPorts(t *testing.T) {
	var portsPath string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/projects/project-1/services/lab-abc":
			_, _ = w.Write([]byte(`{
				"data": {
					"id": "lab-abc",
					"name": "lab-abc",
					"description": "Skeler Labs disposable lab session",
					"status": {"deployment": {"status": "COMPLETED"}}
				}
			}`))
		case "/projects/project-1/services/lab-abc/ports":
			portsPath = r.URL.Path
			_, _ = w.Write([]byte(`{
				"data": {
					"ports": [{
						"name": "web",
						"internalPort": 8080,
						"public": true,
						"protocol": "HTTP",
						"dns": "p01--lab-abc--default-service--user-abc1.salvo.code.run"
					}]
				}
			}`))
		default:
			t.Fatalf("unexpected path %s", r.URL.Path)
		}
	}))
	defer srv.Close()

	c := New(Options{APIKey: "test-token", BaseURL: srv.URL, ProjectID: "project-1"})
	deployment, err := c.GetDeployment(context.Background(), "", "lab-abc")
	if err != nil {
		t.Fatalf("get deployment: %v", err)
	}
	if portsPath == "" {
		t.Fatal("ports endpoint was not called")
	}
	if deployment.URL == "" || deployment.Description != "Skeler Labs disposable lab session" {
		t.Fatalf("deployment = %+v", deployment)
	}
}

func TestWaitForDeploymentReturnsWhenReady(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/projects/project-1/services/lab-abc":
			_, _ = w.Write([]byte(`{
				"data": {
					"id": "lab-abc",
					"name": "lab-abc",
					"status": {"deployment": {"status": "COMPLETED"}}
				}
			}`))
		case "/projects/project-1/services/lab-abc/ports":
			_, _ = w.Write([]byte(`{
				"data": {
					"ports": [{
						"name": "web",
						"internalPort": 8080,
						"public": true,
						"protocol": "HTTP",
						"dns": "p01--lab-abc--default-service--user-abc1.salvo.code.run"
					}]
				}
			}`))
		default:
			t.Fatalf("unexpected path %s", r.URL.Path)
		}
	}))
	defer srv.Close()

	c := New(Options{APIKey: "test-token", BaseURL: srv.URL, ProjectID: "project-1"})
	deployment, err := c.WaitForDeployment(context.Background(), "", "lab-abc", 2*time.Second)
	if err != nil {
		t.Fatalf("wait for deployment: %v", err)
	}
	wantURL := "https://p01--lab-abc--default-service--user-abc1.salvo.code.run"
	if deployment.URL != wantURL || deployment.Status != "COMPLETED" {
		t.Fatalf("deployment = %+v", deployment)
	}
}

func TestWaitForDeploymentSurvivesRateLimit(t *testing.T) {
	var polls int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/projects/project-1/services/lab-abc" {
			polls++
			// The first poll is rejected by a busy provider. A healthy
			// deployment must not be torn down because of it.
			if polls == 1 {
				w.WriteHeader(http.StatusTooManyRequests)
				_, _ = w.Write([]byte(`{"message": "rate limited"}`))
				return
			}
			_, _ = w.Write([]byte(`{
				"data": {
					"id": "lab-abc",
					"name": "lab-abc",
					"status": {"deployment": {"status": "COMPLETED"}},
					"ports": [{
						"name": "web",
						"internalPort": 8080,
						"public": true,
						"protocol": "HTTP",
						"dns": "p01--lab-abc--default-service--user-abc1.salvo.code.run"
					}]
				}
			}`))
			return
		}
		t.Fatalf("unexpected path %s", r.URL.Path)
	}))
	defer srv.Close()

	c := New(Options{APIKey: "test-token", BaseURL: srv.URL, ProjectID: "project-1"})
	deployment, err := c.WaitForDeployment(context.Background(), "", "lab-abc", 10*time.Second)
	if err != nil {
		t.Fatalf("wait for deployment: %v", err)
	}
	if polls < 2 || deployment.URL == "" {
		t.Fatalf("polls = %d, deployment = %+v", polls, deployment)
	}
}

func TestCreateDeploymentRetriesRateLimit(t *testing.T) {
	var creates int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		creates++
		if creates == 1 {
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte(`{"message": "rate limited"}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data": {"id": "lab-abc", "name": "lab-abc"}}`))
	}))
	defer srv.Close()

	c := New(Options{APIKey: "test-token", BaseURL: srv.URL, ProjectID: "project-1"})
	deployment, err := c.CreateDeployment(context.Background(), DeploySpec{Name: "lab-abc", Image: "ghcr.io/example/lab:pixelshop"})
	if err != nil {
		t.Fatalf("create deployment: %v", err)
	}
	if creates < 2 || deployment.ID != "lab-abc" {
		t.Fatalf("creates = %d, deployment = %+v", creates, deployment)
	}
}

func TestWaitForDeploymentStopsOnFailure(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"data": {
				"id": "lab-abc",
				"name": "lab-abc",
				"status": {"deployment": {"status": "FAILED"}}
			}
		}`))
	}))
	defer srv.Close()

	c := New(Options{APIKey: "test-token", BaseURL: srv.URL, ProjectID: "project-1"})
	_, err := c.WaitForDeployment(context.Background(), "", "lab-abc", 2*time.Second)
	if err == nil {
		t.Fatal("failed deployment should return an error")
	}
	if !strings.Contains(err.Error(), "deployment failed") {
		t.Fatalf("err = %v, want deployment failed", err)
	}
}

func TestDeleteDeploymentMapsNotFound(t *testing.T) {
	var deletedPath string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodDelete {
			t.Fatalf("method = %s", r.Method)
		}
		deletedPath = r.URL.Path
		w.WriteHeader(http.StatusNotFound)
	}))
	defer srv.Close()

	c := New(Options{APIKey: "test-token", BaseURL: srv.URL, ProjectID: "project-1"})
	err := c.DeleteDeployment(context.Background(), "", "lab-abc")
	if !errors.Is(err, ErrServiceNotFound) {
		t.Fatalf("err = %v, want ErrServiceNotFound", err)
	}
	if deletedPath != "/projects/project-1/services/lab-abc" {
		t.Fatalf("path = %q", deletedPath)
	}
}

func TestListDeploymentsFollowsPagination(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Query().Get("per_page") != "100" {
			t.Fatalf("per_page = %q", r.URL.Query().Get("per_page"))
		}
		switch r.URL.Query().Get("page") {
		case "1":
			_, _ = w.Write([]byte(`{
				"data": {"services": [
					{"id": "lab-a", "name": "lab-a", "description": "Skeler Labs disposable lab session",
					 "status": {"deployment": {"status": "COMPLETED"}}}
				]},
				"pagination": {"hasNextPage": true, "count": 2}
			}`))
		case "2":
			_, _ = w.Write([]byte(`{
				"data": {"services": [
					{"id": "lab-b", "name": "lab-b", "description": "Skeler Labs disposable lab session",
					 "status": {"deployment": {"status": "FAILED"}}}
				]},
				"pagination": {"hasNextPage": false, "count": 2}
			}`))
		default:
			t.Fatalf("unexpected page %q", r.URL.Query().Get("page"))
		}
	}))
	defer srv.Close()

	c := New(Options{APIKey: "test-token", BaseURL: srv.URL, ProjectID: "project-1"})
	services, err := c.ListDeployments(context.Background(), "")
	if err != nil {
		t.Fatalf("list deployments: %v", err)
	}
	if len(services) != 2 || services[0].ID != "lab-a" || services[1].Status != "FAILED" {
		t.Fatalf("services = %+v", services)
	}
}

func TestWaitForPublicURLRejectsInvalidURL(t *testing.T) {
	if err := waitForPublicURL(context.Background(), "not-a-url", time.Second, time.Millisecond); err == nil {
		t.Fatal("relative url should fail")
	}
}

func TestWaitForPublicURLRetriesUntilEdgeAnswers(t *testing.T) {
	var calls int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		// A wrapper lab answers 403 on an unauthenticated root; a not-yet-routed
		// edge answers 503.
		if calls < 3 {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusForbidden)
	}))
	defer srv.Close()

	if err := waitForPublicURL(context.Background(), srv.URL, 2*time.Second, 10*time.Millisecond); err != nil {
		t.Fatalf("wait for public url: %v", err)
	}
	if calls < 3 {
		t.Fatalf("calls = %d, want at least 3", calls)
	}
}

func TestWaitForPublicURLTimesOut(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer srv.Close()

	err := waitForPublicURL(context.Background(), srv.URL, 50*time.Millisecond, 10*time.Millisecond)
	if err == nil || !strings.Contains(err.Error(), "did not become reachable") {
		t.Fatalf("err = %v, want reachability timeout", err)
	}
}

func TestWaitForPublicURLHonoursContext(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer srv.Close()

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := waitForPublicURL(ctx, srv.URL, time.Second, 10*time.Millisecond); !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v, want context.Canceled", err)
	}
}

func TestParseRetryAfter(t *testing.T) {
	if got := parseRetryAfter("3"); got != 3*time.Second {
		t.Fatalf("seconds = %v", got)
	}
	if got := parseRetryAfter("0"); got != 0 {
		t.Fatalf("zero = %v", got)
	}
	if got := parseRetryAfter("-5"); got != 0 {
		t.Fatalf("negative = %v", got)
	}
	if got := parseRetryAfter("soon"); got != 0 {
		t.Fatalf("garbage = %v", got)
	}
	if got := parseRetryAfter("3600"); got != maxRetryAfter {
		t.Fatalf("cap = %v", got)
	}
	when := time.Now().Add(5 * time.Second).UTC()
	if got := parseRetryAfter(when.Format(http.TimeFormat)); got <= 3*time.Second || got > 5*time.Second {
		t.Fatalf("http date = %v", got)
	}
}

func TestGetDeploymentSurfacesRetryAfter(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Retry-After", "7")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte(`{"message": "rate limited"}`))
	}))
	defer srv.Close()

	c := New(Options{APIKey: "test-token", BaseURL: srv.URL, ProjectID: "project-1"})
	_, err := c.GetDeployment(context.Background(), "", "lab-abc")
	var apiErr *APIError
	if !errors.As(err, &apiErr) || apiErr.RetryAfter != 7*time.Second {
		t.Fatalf("err = %v", err)
	}
}

func TestRequestLimiterHonoursContextWhileEmpty(t *testing.T) {
	l := newRequestLimiter(1, 1)
	if err := l.wait(context.Background()); err != nil {
		t.Fatalf("first token: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if err := l.wait(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("err = %v, want deadline exceeded", err)
	}
}

func TestLimiterClassPerMethod(t *testing.T) {
	c := New(Options{APIKey: "k", ProjectID: "p"})
	if c.limiterFor(http.MethodGet) != c.readLimiter {
		t.Fatal("GET should use the read bucket")
	}
	for _, method := range []string{http.MethodPost, http.MethodDelete} {
		if c.limiterFor(method) != c.writeLimiter {
			t.Fatalf("%s should use the write bucket", method)
		}
	}
}

func TestCreateNotQueuedBehindStatusPolling(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data": {"id": "lab-abc", "name": "lab-abc"}}`))
	}))
	defer srv.Close()

	c := New(Options{APIKey: "test-token", BaseURL: srv.URL, ProjectID: "project-1"})
	// Simulate a saturated read bucket: the next GET would wait ~1000s.
	c.readLimiter.rate = 0.001
	c.readLimiter.tokens = 0
	c.readLimiter.last = time.Now()

	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if _, err := c.CreateDeployment(ctx, DeploySpec{Name: "lab-abc", Image: "ghcr.io/example/lab:pixelshop"}); err != nil {
		t.Fatalf("create deployment: %v", err)
	}
}

func TestDisabledClientRejectsCalls(t *testing.T) {
	c := New(Options{})
	if c.Enabled() {
		t.Fatal("client without a key should be disabled")
	}
	if _, err := c.CreateDeployment(context.Background(), DeploySpec{Name: "lab", Image: "image"}); !errors.Is(err, ErrNotConfigured) {
		t.Fatalf("err = %v, want ErrNotConfigured", err)
	}
}

func TestCreateDeploymentHealthPathOverride(t *testing.T) {
	var got createServiceRequest
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := json.NewDecoder(r.Body).Decode(&got); err != nil {
			t.Fatalf("decode: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data": {"id": "lab-abc", "name": "lab-abc"}}`))
	}))
	defer srv.Close()

	c := New(Options{APIKey: "test-token", BaseURL: srv.URL, ProjectID: "project-1"})
	if _, err := c.CreateDeployment(context.Background(), DeploySpec{
		Name:       "lab-abc",
		Image:      "ghcr.io/example/lab:openline",
		HealthPath: "/healthz",
	}); err != nil {
		t.Fatalf("create deployment: %v", err)
	}
	if len(got.HealthChecks) != 1 || got.HealthChecks[0].Path != "/healthz" {
		t.Fatalf("health checks = %+v", got.HealthChecks)
	}
}
