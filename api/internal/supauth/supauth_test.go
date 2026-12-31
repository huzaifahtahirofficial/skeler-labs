package supauth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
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

func TestOAuthExchangeAndTokenLookup(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Query().Get("grant_type") == "pkce":
			if r.Header.Get("apikey") != "anon-key" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["auth_code"] == "expired-flow" {
				w.WriteHeader(http.StatusNotFound)
				_, _ = w.Write([]byte(`{"code":404,"error_code":"flow_state_not_found","msg":"invalid flow state"}`))
				return
			}
			if body["auth_code"] != "code-123" || body["code_verifier"] != "verifier-456" {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = w.Write([]byte(`{"code":400,"error_code":"invalid_grant"}`))
				return
			}
			_, _ = w.Write([]byte(`{"access_token":"secret-token","user":{"id":"33333333-3333-4333-8333-333333333333","email":"ada@gmail.com","email_confirmed_at":"2026-01-01T00:00:00Z","app_metadata":{"provider":"google","providers":["google"]},"identities":[{"provider":"google"}]}}`))
		case r.Method == http.MethodGet && r.URL.Path == "/auth/v1/user":
			if r.Header.Get("apikey") != "anon-key" || r.Header.Get("Authorization") != "Bearer good-token" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			_, _ = w.Write([]byte(`{"id":"33333333-3333-4333-8333-333333333333","email":"ada@gmail.com","email_confirmed_at":"2026-01-01T00:00:00Z","app_metadata":{"provider":"email","providers":["email","google"]},"identities":[{"provider":"google"}]}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	c := New(Options{URL: srv.URL, AnonKey: "anon-key", ServiceRoleKey: "service-key"})
	user, err := c.ExchangeCode(context.Background(), "code-123", "verifier-456")
	if err != nil {
		t.Fatalf("exchange code: %v", err)
	}
	if user.ID != "33333333-3333-4333-8333-333333333333" || !user.IsGoogle || !user.EmailConfirmed {
		t.Fatalf("unexpected pkce user: %+v", user)
	}
	if _, err := c.ExchangeCode(context.Background(), "code-123", "wrong"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("bad verifier error = %v, want ErrInvalidCredentials", err)
	}
	if _, err := c.ExchangeCode(context.Background(), "expired-flow", "verifier-456"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("expired flow error = %v, want ErrInvalidCredentials", err)
	}

	linked, err := c.UserByToken(context.Background(), "good-token")
	if err != nil {
		t.Fatalf("user by token: %v", err)
	}
	if !linked.IsGoogle || !linked.EmailConfirmed || linked.Email != "ada@gmail.com" {
		t.Fatalf("unexpected linked user: %+v", linked)
	}
	if _, err := c.UserByToken(context.Background(), "bad-token"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("bad token error = %v, want ErrInvalidCredentials", err)
	}
}

func TestUserPayloadRequiresConfirmedGoogleIdentity(t *testing.T) {
	emailOnly := userPayload{}
	emailOnly.Email = "ada@gmail.com"
	emailOnly.AppMetadata.Provider = "email"
	emailOnly.Identities = append(emailOnly.Identities, struct{ Provider string `json:"provider"` }{Provider: "email"})
	if u := emailOnly.user(); u.IsGoogle || u.EmailConfirmed {
		t.Fatalf("email-only payload should not pass google gate: %+v", u)
	}
	unconfirmed := userPayload{}
	unconfirmed.Email = "ada@gmail.com"
	unconfirmed.AppMetadata.Provider = "google"
	if u := unconfirmed.user(); !u.IsGoogle || u.EmailConfirmed {
		t.Fatalf("unconfirmed google payload must report unconfirmed: %+v", u)
	}
	stamp := "2026-01-01T00:00:00Z"
	confirmed := userPayload{Email: "ada@gmail.com", EmailConfirmedAt: &stamp}
	confirmed.Identities = append(confirmed.Identities, struct{ Provider string `json:"provider"` }{Provider: "google"})
	if u := confirmed.user(); !u.IsGoogle || !u.EmailConfirmed {
		t.Fatalf("linked google identity should pass gate: %+v", u)
	}
}

func TestUserPayloadTracksPasswordCredential(t *testing.T) {
	emailOnly := userPayload{}
	emailOnly.Email = "ada@gmail.com"
	emailOnly.AppMetadata.Provider = "email"
	if u := emailOnly.user(); !u.HasPassword || u.IsGoogle {
		t.Fatalf("email identity should report password: %+v", u)
	}
	googleOnly := userPayload{}
	googleOnly.Email = "ada@gmail.com"
	googleOnly.AppMetadata.Provider = "google"
	googleOnly.AppMetadata.Providers = []string{"google"}
	if u := googleOnly.user(); u.HasPassword || !u.IsGoogle {
		t.Fatalf("google-only identity must not report password: %+v", u)
	}
	linked := userPayload{}
	linked.Email = "ada@gmail.com"
	linked.AppMetadata.Provider = "email"
	linked.AppMetadata.Providers = []string{"email", "google"}
	if u := linked.user(); !u.HasPassword || !u.IsGoogle {
		t.Fatalf("linked identity should report both: %+v", u)
	}
}

func TestUserByEmailReadsCredentialProviders(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("page") != "1" {
			_, _ = w.Write([]byte(`{"users":[]}`))
			return
		}
		_, _ = w.Write([]byte(`{"users":[
			{"id":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa","email":"academy@example.com","email_confirmed_at":"2026-01-01T00:00:00Z","app_metadata":{"provider":"email","providers":["email"]}},
			{"id":"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb","email":"google@example.com","email_confirmed_at":"2026-01-01T00:00:00Z","app_metadata":{"provider":"google","providers":["google"]}}
		]}`))
	}))
	defer srv.Close()

	c := New(Options{URL: srv.URL, AnonKey: "anon-key", ServiceRoleKey: "service-key"})
	academy, err := c.UserByEmail(context.Background(), "academy@example.com")
	if err != nil {
		t.Fatalf("academy lookup: %v", err)
	}
	if !academy.HasPassword || academy.IsGoogle || !academy.EmailConfirmed {
		t.Fatalf("academy identity should have a password: %+v", academy)
	}
	google, err := c.UserByEmail(context.Background(), "google@example.com")
	if err != nil {
		t.Fatalf("google lookup: %v", err)
	}
	if google.HasPassword || !google.IsGoogle {
		t.Fatalf("google-only identity should have no password: %+v", google)
	}
}

func TestGoogleAuthorizeURLIncludesChallengeOnlyWhenGiven(t *testing.T) {
	c := New(Options{URL: "https://example.supabase.co/", AnonKey: "anon", ServiceRoleKey: "service"})
	withPKCE := c.GoogleAuthorizeURL("https://app.example.com/auth-callback", "challenge-x")
	parsed, err := url.Parse(withPKCE)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	q := parsed.Query()
	if parsed.Host != "example.supabase.co" || parsed.Path != "/auth/v1/authorize" ||
		q.Get("provider") != "google" || q.Get("redirect_to") != "https://app.example.com/auth-callback" ||
		q.Get("code_challenge") != "challenge-x" || q.Get("code_challenge_method") != "s256" {
		t.Fatalf("unexpected authorize url: %s", withPKCE)
	}
	withoutPKCE := c.GoogleAuthorizeURL("https://app.example.com/auth-callback", "")
	p2, _ := url.Parse(withoutPKCE)
	if p2.Query().Has("code_challenge") || p2.Query().Has("code_challenge_method") {
		t.Fatalf("challenge should be omitted: %s", withoutPKCE)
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

func TestProfileUsernameReadsSharedProfile(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("apikey") != "service-key" || r.Header.Get("Authorization") != "Bearer service-key" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if r.Method != http.MethodGet || r.URL.Path != "/rest/v1/profiles" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		if r.URL.Query().Get("select") != "username" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		switch r.URL.Query().Get("id") {
		case "eq.shared-id":
			_, _ = w.Write([]byte(`[{"username":"skeler_user"}]`))
		case "eq.blank-id":
			_, _ = w.Write([]byte(`[{"username":null}]`))
		default:
			_, _ = w.Write([]byte(`[]`))
		}
	}))
	defer srv.Close()

	c := New(Options{URL: srv.URL, AnonKey: "anon-key", ServiceRoleKey: "service-key"})
	name, err := c.ProfileUsername(context.Background(), "shared-id")
	if err != nil || name != "skeler_user" {
		t.Fatalf("ProfileUsername(shared-id) = %q, %v; want skeler_user", name, err)
	}
	if name, err := c.ProfileUsername(context.Background(), "blank-id"); err != nil || name != "" {
		t.Fatalf("ProfileUsername(blank-id) = %q, %v; want empty", name, err)
	}
	if name, err := c.ProfileUsername(context.Background(), "missing-id"); err != nil || name != "" {
		t.Fatalf("ProfileUsername(missing-id) = %q, %v; want empty", name, err)
	}
}
