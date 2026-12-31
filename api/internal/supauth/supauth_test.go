package supauth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
)

func TestDisabledRequiresAllThreeValues(t *testing.T) {
	if New(Options{URL: "https://example.supabase.co"}).Enabled() {
		t.Fatal("client without keys should be disabled")
	}
	if New(Options{}).Enabled() {
		t.Fatal("empty client should be disabled")
	}
	if !New(Options{URL: "https://example.supabase.co/", AnonKey: "a", ServiceRoleKey: "s"}).Enabled() {
		t.Fatal("fully configured client should be enabled")
	}
}

func TestSignInVerifiesCredentialsAndDiscardsTokens(t *testing.T) {
	var mu sync.Mutex
	var lastPath, lastKey, lastAuth string
	var lastBody map[string]string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		lastPath, lastKey, lastAuth = r.URL.RequestURI(), r.Header.Get("apikey"), r.Header.Get("Authorization")
		_ = json.NewDecoder(r.Body).Decode(&lastBody)
		mu.Unlock()
		switch r.URL.Query().Get("grant_type") {
		case "password":
			if lastBody["password"] != "correct-horse" {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = w.Write([]byte(`{"code":400,"error_code":"invalid_credentials","msg":"Invalid login credentials"}`))
				return
			}
			_, _ = w.Write([]byte(`{"access_token":"secret-token","refresh_token":"secret-refresh","user":{"id":"11111111-1111-1111-1111-111111111111","email":"ada@example.com","email_confirmed_at":"2026-01-01T00:00:00Z"}}`))
		default:
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer srv.Close()

	c := New(Options{URL: srv.URL, AnonKey: "anon-key", ServiceRoleKey: "service-key"})
	user, err := c.SignIn(context.Background(), "ada@example.com", "correct-horse")
	if err != nil {
		t.Fatalf("sign in: %v", err)
	}
	if user.ID != "11111111-1111-1111-1111-111111111111" || !user.EmailConfirmed {
		t.Fatalf("unexpected user: %+v", user)
	}
	if lastPath != "/auth/v1/token?grant_type=password" || lastKey != "anon-key" || lastAuth != "Bearer anon-key" {
		t.Fatalf("unexpected request: %s %s %s", lastPath, lastKey, lastAuth)
	}

	if _, err := c.SignIn(context.Background(), "ada@example.com", "wrong"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("wrong password error = %v, want ErrInvalidCredentials", err)
	}
}

type listUser struct {
	ID               string  `json:"id"`
	Email            string  `json:"email"`
	EmailConfirmedAt *string `json:"email_confirmed_at"`
}

func TestUserByEmailMatchesCaseInsensitivelyAcrossPages(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("apikey") != "service-key" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch r.URL.Query().Get("page") {
		case "1":
			users := make([]listUser, 1000)
			for i := range users {
				users[i] = listUser{ID: fmt.Sprintf("id-%d", i), Email: fmt.Sprintf("other%d@example.com", i)}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"users": users})
		case "2":
			_ = json.NewEncoder(w).Encode(map[string]any{"users": []listUser{
				{ID: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", Email: "Grace@Example.com"},
			}})
		default:
			_, _ = w.Write([]byte(`{"users":[]}`))
		}
	}))
	defer srv.Close()

	c := New(Options{URL: srv.URL, AnonKey: "anon-key", ServiceRoleKey: "service-key"})
	user, err := c.UserByEmail(context.Background(), "grace@example.com")
	if err != nil {
		t.Fatalf("user by email: %v", err)
	}
	if user.ID != "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb" || user.EmailConfirmed {
		t.Fatalf("unexpected match: %+v", user)
	}
	if _, err := c.UserByEmail(context.Background(), "missing@example.com"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing email error = %v, want ErrNotFound", err)
	}
}

func TestCreateUserMapsConflictAndUpdateMapsNotFound(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("apikey") != "service-key" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/auth/v1/admin/users":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["id"] != "22222222-2222-2222-2222-222222222222" || body["email_confirm"] != true {
				w.WriteHeader(http.StatusUnprocessableEntity)
				return
			}
			w.WriteHeader(http.StatusUnprocessableEntity)
			_, _ = w.Write([]byte(`{"code":422,"error_code":"email_exists","msg":"already registered"}`))
		case r.Method == http.MethodPut && r.URL.Path == "/auth/v1/admin/users/00000000-0000-0000-0000-000000000000":
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"code":404,"error_code":"user_not_found","msg":"User not found"}`))
		case r.Method == http.MethodPut && r.URL.Path == "/auth/v1/admin/users/22222222-2222-2222-2222-222222222222":
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{}`))
		default:
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer srv.Close()

	c := New(Options{URL: srv.URL, AnonKey: "anon-key", ServiceRoleKey: "service-key"})
	err := c.CreateUser(context.Background(), CreateUserParams{
		ID: "22222222-2222-2222-2222-222222222222", Email: "ada@example.com",
		Password: "correct-horse", EmailConfirm: true,
	})
	if !errors.Is(err, ErrEmailExists) {
		t.Fatalf("create conflict error = %v, want ErrEmailExists", err)
	}
	if err := c.UpdatePassword(context.Background(), "00000000-0000-0000-0000-000000000000", "pw"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("update missing error = %v, want ErrNotFound", err)
	}
	if err := c.UpdatePassword(context.Background(), "22222222-2222-2222-2222-222222222222", "pw"); err != nil {
		t.Fatalf("update existing: %v", err)
	}
}
