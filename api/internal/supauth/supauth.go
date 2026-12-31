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
			User struct {
				ID               string  `json:"id"`
				Email            string  `json:"email"`
				EmailConfirmedAt *string `json:"email_confirmed_at"`
			} `json:"user"`
		}
		if err := json.Unmarshal(body, &parsed); err != nil {
			return User{}, fmt.Errorf("supabase sign-in response: %w", err)
		}
		return User{
			ID:             parsed.User.ID,
			Email:          parsed.User.Email,
			EmailConfirmed: parsed.User.EmailConfirmedAt != nil && *parsed.User.EmailConfirmedAt != "",
		}, nil
	}
	if status == http.StatusBadRequest || status == http.StatusUnauthorized {
		return User{}, ErrInvalidCredentials
	}
	return User{}, fmt.Errorf("supabase sign-in rejected: status %d %s", status, errorCode(body))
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
			Users []struct {
				ID               string  `json:"id"`
				Email            string  `json:"email"`
				EmailConfirmedAt *string `json:"email_confirmed_at"`
			} `json:"users"`
		}
		if err := json.Unmarshal(body, &parsed); err != nil {
			return User{}, fmt.Errorf("supabase list users response: %w", err)
		}
		for _, u := range parsed.Users {
			if strings.EqualFold(u.Email, want) {
				return User{
					ID:             u.ID,
					Email:          u.Email,
					EmailConfirmed: u.EmailConfirmedAt != nil && *u.EmailConfirmedAt != "",
				}, nil
			}
		}
		if len(parsed.Users) < 1000 {
			break
		}
	}
	return User{}, ErrNotFound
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
