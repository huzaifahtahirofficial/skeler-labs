package fly

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestCreateMachinePayload(t *testing.T) {
	var got createMachineRequest
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Fatalf("method = %s", r.Method)
		}
		if r.URL.Path != "/v1/apps/slot-1/machines" {
			t.Fatalf("path = %s", r.URL.Path)
		}
		if r.Header.Get("Authorization") != "Bearer test-token" {
			t.Fatalf("authorization = %q", r.Header.Get("Authorization"))
		}
		if err := json.NewDecoder(r.Body).Decode(&got); err != nil {
			t.Fatalf("decode: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":"m1","name":"lab-abc","state":"created","region":"sin"}`))
	}))
	defer srv.Close()

	c := New(Options{Token: "test-token", BaseURL: srv.URL + "/v1"})
	machine, err := c.CreateMachine(context.Background(), MachineSpec{
		App:      "slot-1",
		Name:     "lab-abc",
		Region:   "sin",
		Image:    "registry.fly.io/lab:latest",
		MemoryMB: 256,
		CPUs:     1,
		Env:      map[string]string{"LAB_FLAG": "SKLER{test}"},
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if machine.ID != "m1" || machine.State != "created" {
		t.Fatalf("machine = %+v", machine)
	}
	if got.Name != "lab-abc" || got.Region != "sin" {
		t.Fatalf("request = %+v", got)
	}
	if !got.Config.AutoDestroy || got.Config.Restart.Policy != "no" {
		t.Fatalf("lifecycle = %+v", got.Config)
	}
	if got.Config.Image != "registry.fly.io/lab:latest" {
		t.Fatalf("image = %q", got.Config.Image)
	}
	if got.Config.Guest.MemoryMB != 256 || got.Config.Guest.CPUs != 1 {
		t.Fatalf("guest = %+v", got.Config.Guest)
	}
	if got.Config.Env["LAB_FLAG"] != "SKLER{test}" {
		t.Fatalf("env = %+v", got.Config.Env)
	}
	if len(got.Config.Services) != 1 || got.Config.Services[0].InternalPort != 8080 {
		t.Fatalf("services = %+v", got.Config.Services)
	}
	if len(got.Config.Services[0].Ports) != 2 {
		t.Fatalf("ports = %+v", got.Config.Services[0].Ports)
	}
}

func TestCreateMachinePayloadIncludesInit(t *testing.T) {
	var got createMachineRequest
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := json.NewDecoder(r.Body).Decode(&got); err != nil {
			t.Fatalf("decode: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":"m1","state":"created"}`))
	}))
	defer srv.Close()

	c := New(Options{Token: "test-token", BaseURL: srv.URL})
	_, err := c.CreateMachine(context.Background(), MachineSpec{
		App:   "slot-1",
		Name:  "lab-abc",
		Image: "node:24-bookworm-slim",
		Env:   map[string]string{"VPN_TOKEN": "token"},
		Init:  &MachineInit{Entrypoint: []string{"/bin/sh"}, Cmd: []string{"-c", "echo hi"}},
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if got.Config.Init == nil ||
		len(got.Config.Init.Entrypoint) != 1 || got.Config.Init.Entrypoint[0] != "/bin/sh" ||
		len(got.Config.Init.Cmd) != 2 || got.Config.Init.Cmd[1] != "echo hi" {
		t.Fatalf("init = %+v", got.Config.Init)
	}
}

func TestDestroyMachineNotFound(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, `{"error":"machine not found"}`, http.StatusNotFound)
	}))
	defer srv.Close()

	c := New(Options{Token: "test-token", BaseURL: srv.URL})
	err := c.DestroyMachine(context.Background(), "slot-1", "missing")
	if !errors.Is(err, ErrMachineNotFound) {
		t.Fatalf("err = %v", err)
	}
}

func TestWaitForState(t *testing.T) {
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		state := "starting"
		if calls >= 2 {
			state = "started"
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":"m1","state":"` + state + `"}`))
	}))
	defer srv.Close()

	c := New(Options{Token: "test-token", BaseURL: srv.URL})
	machine, err := c.WaitForState(context.Background(), "slot-1", "m1", "started", 10*time.Second)
	if err != nil {
		t.Fatalf("wait: %v", err)
	}
	if machine.State != "started" {
		t.Fatalf("state = %q", machine.State)
	}
}
