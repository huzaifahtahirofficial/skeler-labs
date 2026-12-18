// Package pingram sends transactional SMS through the Pingram API.
//
// The API takes a dashboard-configured notification type plus the recipient
// and message: POST /sms with {"type","to","message"}. The type is what maps a
// send to a template and sender on Pingram's side, so it must match a category
// created in the Pingram dashboard.
package pingram

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// ErrDisabled means no API key is configured.
var ErrDisabled = errors.New("sms delivery is not configured")

type Options struct {
	APIKey           string
	BaseURL          string
	NotificationType string
	Sender           string
}

type Client struct {
	apiKey           string
	baseURL          string
	notificationType string
	sender           string
	http             *http.Client
}

func New(opts Options) *Client {
	base := strings.TrimRight(strings.TrimSpace(opts.BaseURL), "/")
	if base == "" {
		base = "https://api.pingram.io"
	}
	kind := strings.TrimSpace(opts.NotificationType)
	if kind == "" {
		kind = "otp"
	}
	return &Client{
		apiKey:           strings.TrimSpace(opts.APIKey),
		baseURL:          base,
		notificationType: kind,
		sender:           strings.TrimSpace(opts.Sender),
		http:             &http.Client{Timeout: 12 * time.Second},
	}
}

func (c *Client) Enabled() bool {
	return c != nil && c.apiKey != ""
}

// Send delivers one SMS. The response body never contains the API key, so it
// is safe to include a short excerpt in an error.
func (c *Client) Send(ctx context.Context, to, message string) error {
	if !c.Enabled() {
		return ErrDisabled
	}
	payload := map[string]string{
		"type":    c.notificationType,
		"to":      to,
		"message": message,
	}
	if c.sender != "" {
		payload["from"] = c.sender
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("pingram payload: %w", err)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/sms", bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("pingram request: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+c.apiKey)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")

	res, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("pingram send: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode >= 200 && res.StatusCode < 300 {
		_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 4096))
		return nil
	}
	excerpt, _ := io.ReadAll(io.LimitReader(res.Body, 200))
	return fmt.Errorf("pingram rejected the message: status %d: %s",
		res.StatusCode, strings.TrimSpace(string(excerpt)))
}
