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
