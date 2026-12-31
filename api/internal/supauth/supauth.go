// Package supauth wraps the Supabase Auth (GoTrue) REST endpoints used to
// store and verify account credentials.
//
// The API never hands Supabase tokens to browsers: it calls the password grant
// to verify a login, and the admin endpoints to provision or update an identity.
// Identities are created with the local user id so no mapping column is needed.
package supauth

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

var (
	ErrDisabled           = errors.New("supabase auth is not configured")
	ErrInvalidCredentials = errors.New("invalid credentials")
	ErrEmailExists        = errors.New("email already registered")
	ErrNotFound           = errors.New("auth user not found")
)

type Options struct {
	URL            string
	AnonKey        string
	ServiceRoleKey string
}

type User struct {
	ID             string
	Email          string
	EmailConfirmed bool
	// IsGoogle reports whether a Google identity is linked to this user. OAuth
	// sign-ins must carry it so other providers cannot reach the Google route.
	IsGoogle bool
	// HasPassword reports whether an email/password credential exists on the
	// identity. Google-only identities have none.
	HasPassword bool
}

// userPayload mirrors the GoTrue user object returned by token and user
// endpoints. A clean Google OAuth identity lists google in identities and
// app_metadata; linked accounts can carry several providers.
type userPayload struct {
	ID               string  `json:"id"`
	Email            string  `json:"email"`
	EmailConfirmedAt *string `json:"email_confirmed_at"`
	AppMetadata      struct {
		Provider  string   `json:"provider"`
		Providers []string `json:"providers"`
	} `json:"app_metadata"`
	Identities []struct {
		Provider string `json:"provider"`
	} `json:"identities"`
}

func (p userPayload) user() User {
	u := User{
		ID:             p.ID,
		Email:          p.Email,
		EmailConfirmed: p.EmailConfirmedAt != nil && *p.EmailConfirmedAt != "",
	}
	switch p.AppMetadata.Provider {
	case "google":
		u.IsGoogle = true
	case "email":
		u.HasPassword = true
	}
	for _, provider := range p.AppMetadata.Providers {
		switch provider {
		case "google":
			u.IsGoogle = true
		case "email":
			u.HasPassword = true
		}
	}
	for _, identity := range p.Identities {
		switch identity.Provider {
		case "google":
			u.IsGoogle = true
		case "email":
			u.HasPassword = true
		}
	}
	return u
}

type CreateUserParams struct {
	ID           string
	Email        string
	Password     string
	EmailConfirm bool
}

type Client struct {
	baseURL        string
	anonKey        string
	serviceRoleKey string
	http           *http.Client
}

func New(opts Options) *Client {
	return &Client{
		baseURL:        strings.TrimRight(strings.TrimSpace(opts.URL), "/"),
		anonKey:        strings.TrimSpace(opts.AnonKey),
		serviceRoleKey: strings.TrimSpace(opts.ServiceRoleKey),
		http:           &http.Client{Timeout: 10 * time.Second},
	}
}

func (c *Client) Enabled() bool {
	return c != nil && c.baseURL != "" && c.anonKey != "" && c.serviceRoleKey != ""
}

// SignIn verifies an email and password with the password grant. The returned
// access token is discarded; only identity facts leave this function.
func (c *Client) SignIn(ctx context.Context, email, password string) (User, error) {
	if !c.Enabled() {
		return User{}, ErrDisabled
	}
	payload, err := json.Marshal(map[string]string{"email": email, "password": password})
	if err != nil {
		return User{}, fmt.Errorf("supabase sign-in payload: %w", err)
	}
	status, body, err := c.do(ctx, http.MethodPost, "/auth/v1/token?grant_type=password", c.anonKey, payload)
	if err != nil {
		return User{}, fmt.Errorf("supabase sign-in: %w", err)
	}
	if status >= 200 && status < 300 {
		var parsed struct {
			User userPayload `json:"user"`
		}
		if err := json.Unmarshal(body, &parsed); err != nil {
			return User{}, fmt.Errorf("supabase sign-in response: %w", err)
		}
		return parsed.User.user(), nil
	}
	if status == http.StatusBadRequest || status == http.StatusUnauthorized {
		return User{}, ErrInvalidCredentials
	}
	return User{}, fmt.Errorf("supabase sign-in rejected: status %d %s", status, errorCode(body))
}

// ExchangeCode completes an OAuth PKCE flow. The browser sends the one-time
// authorization code and the verifier it generated at start; GoTrue returns the
// session, from which only the identity facts are kept.
func (c *Client) ExchangeCode(ctx context.Context, authCode, codeVerifier string) (User, error) {
	if !c.Enabled() {
		return User{}, ErrDisabled
	}
	payload, err := json.Marshal(map[string]string{
		"auth_code":     authCode,
		"code_verifier": codeVerifier,
	})
	if err != nil {
		return User{}, fmt.Errorf("supabase pkce payload: %w", err)
	}
	status, body, err := c.do(ctx, http.MethodPost, "/auth/v1/token?grant_type=pkce", c.anonKey, payload)
	if err != nil {
		return User{}, fmt.Errorf("supabase pkce exchange: %w", err)
	}
	if status >= 200 && status < 300 {
		var parsed struct {
			User userPayload `json:"user"`
		}
		if err := json.Unmarshal(body, &parsed); err != nil {
			return User{}, fmt.Errorf("supabase pkce response: %w", err)
		}
		return parsed.User.user(), nil
	}
	// GoTrue answers an unknown or expired auth code with 404 flow_state_not_found.
	if status == http.StatusBadRequest || status == http.StatusUnauthorized || status == http.StatusForbidden || status == http.StatusUnprocessableEntity ||
		(status == http.StatusNotFound && errorCode(body) == "flow_state_not_found") {
		return User{}, ErrInvalidCredentials
	}
	return User{}, fmt.Errorf("supabase pkce exchange rejected: status %d %s", status, errorCode(body))
}

// UserByToken resolves a Supabase access token to its identity. Used when the
// OAuth callback delivered tokens directly instead of a PKCE code.
func (c *Client) UserByToken(ctx context.Context, accessToken string) (User, error) {
	if !c.Enabled() {
		return User{}, ErrDisabled
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+"/auth/v1/user", nil)
	if err != nil {
		return User{}, err
	}
	req.Header.Set("apikey", c.anonKey)
	req.Header.Set("Authorization", "Bearer "+accessToken)
	req.Header.Set("Accept", "application/json")
	res, err := c.http.Do(req)
	if err != nil {
		return User{}, fmt.Errorf("supabase user lookup: %w", err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		return User{}, fmt.Errorf("supabase user read: %w", err)
	}
	if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden {
		return User{}, ErrInvalidCredentials
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return User{}, fmt.Errorf("supabase user lookup rejected: status %d %s", res.StatusCode, errorCode(body))
	}
	var parsed userPayload
	if err := json.Unmarshal(body, &parsed); err != nil {
		return User{}, fmt.Errorf("supabase user response: %w", err)
	}
	return parsed.user(), nil
}

// GoogleAuthorizeURL builds the GoTrue authorize URL that hands off to Google.
// When codeChallenge is set the callback receives a one-time code (PKCE);
// otherwise GoTrue falls back to implicit tokens in the URL fragment.
func (c *Client) GoogleAuthorizeURL(redirectTo, codeChallenge string) string {
	q := url.Values{}
	q.Set("provider", "google")
	q.Set("redirect_to", redirectTo)
	if codeChallenge != "" {
		q.Set("code_challenge", codeChallenge)
		q.Set("code_challenge_method", "s256")
	}
	q.Set("apikey", c.anonKey)
	return c.baseURL + "/auth/v1/authorize?" + q.Encode()
}

// CreateUser provisions an identity with a fixed id (the local user id) so the
// two stores cannot drift apart. Creating with an email that already belongs
// to another user in the shared Supabase project returns ErrEmailExists.
func (c *Client) CreateUser(ctx context.Context, p CreateUserParams) error {
	if !c.Enabled() {
		return ErrDisabled
	}
	payload, err := json.Marshal(map[string]any{
		"id":            p.ID,
		"email":         p.Email,
		"password":      p.Password,
		"email_confirm": p.EmailConfirm,
	})
	if err != nil {
		return fmt.Errorf("supabase create payload: %w", err)
	}
	status, body, err := c.do(ctx, http.MethodPost, "/auth/v1/admin/users", c.serviceRoleKey, payload)
	if err != nil {
		return fmt.Errorf("supabase create user: %w", err)
	}
	if status >= 200 && status < 300 {
		return nil
	}
	code := errorCode(body)
	if status == http.StatusUnprocessableEntity && code == "email_exists" {
		return ErrEmailExists
	}
	return fmt.Errorf("supabase create user rejected: status %d %s", status, code)
}

// UserByEmail finds an identity by email in the admin user list. GoTrue has no
// admin email filter, so the list is paged; the shared project holds a few
// hundred accounts.
func (c *Client) UserByEmail(ctx context.Context, email string) (User, error) {
	if !c.Enabled() {
		return User{}, ErrDisabled
	}
	want := strings.TrimSpace(email)
	for page := 1; page <= 50; page++ {
		path := fmt.Sprintf("/auth/v1/admin/users?page=%d&per_page=1000", page)
		status, body, err := c.do(ctx, http.MethodGet, path, c.serviceRoleKey, nil)
		if err != nil {
			return User{}, fmt.Errorf("supabase list users: %w", err)
		}
		if status < 200 || status >= 300 {
			return User{}, fmt.Errorf("supabase list users rejected: status %d %s", status, errorCode(body))
		}
		var parsed struct {
			Users []userPayload `json:"users"`
		}
		if err := json.Unmarshal(body, &parsed); err != nil {
			return User{}, fmt.Errorf("supabase list users response: %w", err)
		}
		for _, u := range parsed.Users {
			if strings.EqualFold(u.Email, want) {
				return u.user(), nil
			}
		}
		if len(parsed.Users) < 1000 {
			break
		}
	}
	return User{}, ErrNotFound
}

// ProfileUsername reads the SkelerSecurity Account username from the shared
// project's profile row for an identity. The profiles table is authoritative;
// auth user_metadata.username is only written at sign-up and goes stale after
// profile edits. A missing profile or blank username returns an empty string.
func (c *Client) ProfileUsername(ctx context.Context, id string) (string, error) {
	if !c.Enabled() {
		return "", ErrDisabled
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return "", nil
	}
	path := "/rest/v1/profiles?select=username&id=eq." + url.QueryEscape(id) + "&limit=1"
	status, body, err := c.do(ctx, http.MethodGet, path, c.serviceRoleKey, nil)
	if err != nil {
		return "", fmt.Errorf("supabase profile lookup: %w", err)
	}
	if status < 200 || status >= 300 {
		return "", fmt.Errorf("supabase profile lookup rejected: status %d %s", status, errorCode(body))
	}
	var rows []struct {
		Username *string `json:"username"`
	}
	if err := json.Unmarshal(body, &rows); err != nil {
		return "", fmt.Errorf("supabase profile response: %w", err)
	}
	if len(rows) == 0 || rows[0].Username == nil {
		return "", nil
	}
	return strings.TrimSpace(*rows[0].Username), nil
}

// UpdatePassword sets a new password on an identity and marks the email
// confirmed, matching SKLRLABS's model where accounts are usable before the
// verification link is clicked. A missing identity is reported as ErrNotFound
// so the caller can provision or merge it.
func (c *Client) UpdatePassword(ctx context.Context, id, password string) error {
	if !c.Enabled() {
		return ErrDisabled
	}
	payload, err := json.Marshal(map[string]any{"password": password, "email_confirm": true})
	if err != nil {
		return fmt.Errorf("supabase password payload: %w", err)
	}
	status, body, err := c.do(ctx, http.MethodPut, "/auth/v1/admin/users/"+url.PathEscape(id), c.serviceRoleKey, payload)
	if err != nil {
		return fmt.Errorf("supabase update password: %w", err)
	}
	if status >= 200 && status < 300 {
		return nil
	}
	if status == http.StatusNotFound {
		return ErrNotFound
	}
	return fmt.Errorf("supabase update password rejected: status %d %s", status, errorCode(body))
}

func (c *Client) do(ctx context.Context, method, path, key string, payload []byte) (int, []byte, error) {
	var reader io.Reader
	if payload != nil {
		reader = bytes.NewReader(payload)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, reader)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("apikey", key)
	req.Header.Set("Authorization", "Bearer "+key)
	req.Header.Set("Accept", "application/json")
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := c.http.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer res.Body.Close()
	// Admin user lists page 1000 identities at a time, which is well over 64KB.
	body, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		return res.StatusCode, nil, err
	}
	return res.StatusCode, body, nil
}

// errorCode extracts GoTrue's machine-readable error_code without echoing the
// response body, which for sign-in can carry session material on success paths.
func errorCode(body []byte) string {
	var parsed struct {
		ErrorCode string          `json:"error_code"`
		Code      json.RawMessage `json:"code"`
	}
	if json.Unmarshal(body, &parsed) != nil {
		return ""
	}
	if parsed.ErrorCode != "" {
		return parsed.ErrorCode
	}
	// Older responses use a string code; newer ones send the HTTP status there.
	var code string
	if json.Unmarshal(parsed.Code, &code) == nil {
		return code
	}
	return ""
}
