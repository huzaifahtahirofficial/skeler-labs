package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/skelersecurity/skeler-labs/internal/store"
	"github.com/skelersecurity/skeler-labs/internal/supauth"
)

type supaCall struct {
	Method string
	Path   string
	Body   map[string]any
}

// supaMock answers the GoTrue endpoints used by the sync helpers. Shared
// identities live in others; local identities created through the admin API
// are added to them.
type supaMock struct {
	mu        sync.Mutex
	calls     []supaCall
	others    []map[string]any
	passwords map[string]string
	usernames map[string]string
}

func (m *supaMock) userByEmail(email string) map[string]any {
	for _, u := range m.others {
		if strings.EqualFold(u["email"].(string), email) {
			return u
		}
	}
	return nil
}

func (m *supaMock) client(t *testing.T) *supauth.Client {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("apikey") == "" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		call := supaCall{Method: r.Method, Path: r.URL.Path}
		if r.Body != nil && (r.Method == http.MethodPut || r.Method == http.MethodPost) {
			_ = json.NewDecoder(r.Body).Decode(&call.Body)
		}
		m.mu.Lock()
		m.calls = append(m.calls, call)
		users := make([]map[string]any, len(m.others))
		copy(users, m.others)
		m.mu.Unlock()

		trimmed := strings.TrimPrefix(r.URL.Path, "/auth/v1")
		switch {
		case r.Method == http.MethodGet && trimmed == "/admin/users":
			_ = json.NewEncoder(w).Encode(map[string]any{"users": users})
		case r.Method == http.MethodPut && strings.HasPrefix(trimmed, "/admin/users/"):
			id := strings.TrimPrefix(trimmed, "/admin/users/")
			m.mu.Lock()
			for _, u := range m.others {
				if u["id"].(string) == id {
					m.mu.Unlock()
					_, _ = w.Write([]byte(`{}`))
					return
				}
			}
			m.mu.Unlock()
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"code":404,"error_code":"user_not_found"}`))
		case r.Method == http.MethodPost && trimmed == "/admin/users":
			m.mu.Lock()
			exists := m.userByEmail(call.Body["email"].(string)) != nil
			if !exists {
				m.others = append(m.others, map[string]any{
					"id":                 call.Body["id"],
					"email":              call.Body["email"],
					"email_confirmed_at": "2026-01-01T00:00:00Z",
					"app_metadata":       map[string]any{"provider": "email", "providers": []string{"email"}},
				})
			}
			m.mu.Unlock()
			if exists {
				w.WriteHeader(http.StatusUnprocessableEntity)
				_, _ = w.Write([]byte(`{"code":422,"error_code":"email_exists"}`))
				return
			}
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{}`))
		case r.Method == http.MethodGet && r.URL.Path == "/rest/v1/profiles":
			id := strings.TrimPrefix(r.URL.Query().Get("id"), "eq.")
			m.mu.Lock()
			username := m.usernames[id]
			m.mu.Unlock()
			if username == "" {
				_ = json.NewEncoder(w).Encode([]map[string]any{})
				return
			}
			_ = json.NewEncoder(w).Encode([]map[string]any{{"username": username}})
		case r.Method == http.MethodPost && r.URL.Query().Get("grant_type") == "password":
			email, _ := call.Body["email"].(string)
			password, _ := call.Body["password"].(string)
			m.mu.Lock()
			want := m.passwords[strings.ToLower(email)]
			m.mu.Unlock()
			if want == "" || want != password {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = w.Write([]byte(`{"code":400,"error_code":"invalid_credentials"}`))
				return
			}
			payload, _ := json.Marshal(map[string]any{"user": map[string]any{
				"id": "99999999-9999-9999-9999-999999999999", "email": email,
				"email_confirmed_at": "2026-01-01T00:00:00Z",
			}})
			_, _ = w.Write(payload)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)
	return supauth.New(supauth.Options{URL: srv.URL, AnonKey: "anon-key", ServiceRoleKey: "service-key"})
}

func (m *supaMock) putsTo(id string) []supaCall {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []supaCall
	for _, c := range m.calls {
		if c.Method == http.MethodPut && c.Path == "/auth/v1/admin/users/"+id {
			out = append(out, c)
		}
	}
	return out
}

func sharedEmailUser(id, email, provider string) map[string]any {
	return map[string]any{
		"id":                 id,
		"email":              email,
		"email_confirmed_at": "2026-01-01T00:00:00Z",
		"app_metadata":       map[string]any{"provider": provider, "providers": []string{provider}},
	}
}

func TestLinkSupabaseIdentityKeepsAcademyPasswordOnMerge(t *testing.T) {
	m := &supaMock{
		others: []map[string]any{sharedEmailUser("shared-academy-id", "ada@example.com", "email")},
	}
	a := &API{supa: m.client(t)}
	kept, identityID := a.linkSupabaseIdentity(context.Background(), "local-user-id", "ada@example.com", "lab-password", false)
	if !kept {
		t.Fatal("merge should report the shared Academy password was kept")
	}
	if identityID != "shared-academy-id" {
		t.Fatalf("merged identity id = %q, want shared-academy-id", identityID)
	}
	if puts := m.putsTo("shared-academy-id"); len(puts) != 0 {
		t.Fatalf("merge must not overwrite the shared identity, got PUTs: %+v", puts)
	}
}

func TestLinkSupabaseIdentityOverwritesAcademyPasswordOnExplicitChange(t *testing.T) {
	m := &supaMock{
		others: []map[string]any{sharedEmailUser("shared-academy-id", "ada@example.com", "email")},
	}
	a := &API{supa: m.client(t)}
	kept, _ := a.linkSupabaseIdentity(context.Background(), "local-user-id", "ada@example.com", "new-password", true)
	if kept {
		t.Fatal("explicit password change should overwrite the shared identity")
	}
	puts := m.putsTo("shared-academy-id")
	if len(puts) != 1 || puts[0].Body["password"] != "new-password" {
		t.Fatalf("unexpected PUTs: %+v", puts)
	}
}

func TestLinkSupabaseIdentityGivesPasswordlessGoogleIdentityAPassword(t *testing.T) {
	m := &supaMock{
		others: []map[string]any{sharedEmailUser("shared-google-id", "ada@gmail.com", "google")},
	}
	a := &API{supa: m.client(t)}
	kept, _ := a.linkSupabaseIdentity(context.Background(), "local-user-id", "ada@gmail.com", "lab-password", false)
	if kept {
		t.Fatal("a Google-only identity has no password to keep")
	}
	puts := m.putsTo("shared-google-id")
	if len(puts) != 1 || puts[0].Body["password"] != "lab-password" {
		t.Fatalf("unexpected PUTs: %+v", puts)
	}
}

func TestLinkSupabaseIdentityCreatesIdentityForFreshEmail(t *testing.T) {
	m := &supaMock{}
	a := &API{supa: m.client(t)}
	kept, identityID := a.linkSupabaseIdentity(context.Background(), "local-user-id", "fresh@example.com", "lab-password", false)
	if kept {
		t.Fatal("fresh email should not report a merge")
	}
	if identityID != "local-user-id" {
		t.Fatalf("fresh identity id = %q, want local-user-id", identityID)
	}
	if puts := m.putsTo("fresh@example.com"); len(puts) != 0 {
		t.Fatalf("fresh email must not trigger PUTs: %+v", puts)
	}
	if puts := m.putsTo("local-user-id"); len(puts) != 1 {
		t.Fatalf("expected only the initial local-id probe PUT, got: %+v", puts)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	var created bool
	for _, c := range m.calls {
		if c.Method == http.MethodPost && c.Path == "/auth/v1/admin/users" &&
			c.Body["id"] == "local-user-id" && c.Body["password"] == "lab-password" && c.Body["email_confirm"] == true {
			created = true
		}
	}
	if !created {
		t.Fatalf("expected admin create call, got: %+v", m.calls)
	}
}

func TestSupabasePasswordVerifiesAcademyCredentials(t *testing.T) {
	m := &supaMock{passwords: map[string]string{"ada@gmail.com": "academy-password"}}
	a := &API{supa: m.client(t)}
	user := store.User{ID: "local-user-id", Email: "ada@gmail.com"}
	if ok, id := a.supabasePassword(context.Background(), user, "academy-password"); !ok || id == "" {
		t.Fatal("Academy password should verify through Supabase with an identity id")
	}
	if ok, _ := a.supabasePassword(context.Background(), user, "lab-password"); ok {
		t.Fatal("wrong password must not verify")
	}
}

func TestAdoptSharedUsernameReadsProfileUsername(t *testing.T) {
	m := &supaMock{usernames: map[string]string{"shared-id": "skeler_user"}}
	a := &API{supa: m.client(t)}
	// Without a store the lookup still runs and leaves the user untouched.
	user := store.User{ID: "local-user-id", Handle: "local_handle"}
	if got := a.adoptSharedUsername(context.Background(), user, "shared-id"); got.Handle != "local_handle" {
		t.Fatalf("handle = %q, want unchanged without a store", got.Handle)
	}
	username, err := a.supa.ProfileUsername(context.Background(), "shared-id")
	if err != nil || username != "skeler_user" {
		t.Fatalf("ProfileUsername = %q, %v; want skeler_user", username, err)
	}
}

func TestAdoptSharedUsernameSkipsInvalidSharedUsername(t *testing.T) {
	m := &supaMock{usernames: map[string]string{"shared-id": "not valid!"}}
	a := &API{supa: m.client(t)}
	user := store.User{ID: "local-user-id", Handle: "local_handle"}
	if got := a.adoptSharedUsername(context.Background(), user, "shared-id"); got.Handle != "local_handle" {
		t.Fatalf("invalid shared username changed handle to %q", got.Handle)
	}
}
