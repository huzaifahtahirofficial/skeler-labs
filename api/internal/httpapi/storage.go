package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"path/filepath"
	"strings"
	"time"
	"unicode"
)

const (
	// Cloudflare R2 accepts single-part uploads up to 5 GiB. Larger appliances
	// need multipart uploads, which the portal does not implement yet.
	maxPayloadBytes = 5 * 1024 * 1024 * 1024
	// Upload and download links are short-lived on purpose: a leaked URL stops
	// working long before it can be shared around.
	uploadLinkTTL   = 15 * time.Minute
	downloadLinkTTL = 10 * time.Minute
)

// handleAdminStorage reports whether the R2 credentials are present so the
// portal can show a setup hint instead of failing at upload time.
func (a *API) handleAdminStorage(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"configured": a.storage != nil,
		"bucket":     a.storage.Bucket(),
		"maxBytes":   maxPayloadBytes,
	})
}

type presignUploadPayload struct {
	Slug        string `json:"slug"`
	Filename    string `json:"filename"`
	SizeBytes   int64  `json:"sizeBytes"`
	ContentType string `json:"contentType"`
}

// handleAdminPresignUpload mints a one-shot PUT URL. The browser streams the
// file straight to R2; the API only ever sees the key. The lab row keeps the
// key and the download handler later trades it for a presigned GET.
func (a *API) handleAdminPresignUpload(w http.ResponseWriter, r *http.Request) {
	if a.storage == nil {
		writeError(w, http.StatusServiceUnavailable, "storage_disabled",
			"Payload storage is not configured. Set the R2_* environment variables on the API.")
		return
	}

	var p presignUploadPayload
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16*1024))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a valid JSON payload.")
		return
	}

	p.Slug = strings.ToLower(strings.TrimSpace(p.Slug))
	p.Filename = strings.TrimSpace(p.Filename)
	p.ContentType = strings.TrimSpace(p.ContentType)

	switch {
	case !slugPattern.MatchString(p.Slug):
		writeError(w, http.StatusUnprocessableEntity, "invalid_slug", "Save a valid slug before uploading.")
		return
	case p.Filename == "":
		writeError(w, http.StatusUnprocessableEntity, "invalid_file", "Choose a file to upload.")
		return
	case len(p.Filename) > 255:
		writeError(w, http.StatusUnprocessableEntity, "invalid_file", "The file name is too long.")
		return
	case p.SizeBytes <= 0:
		writeError(w, http.StatusUnprocessableEntity, "invalid_file", "The file is empty.")
		return
	case p.SizeBytes > maxPayloadBytes:
		writeError(w, http.StatusUnprocessableEntity, "file_too_large", "Payloads are limited to 5 GB per file.")
		return
	case strings.ContainsAny(p.ContentType, "\r\n"):
		writeError(w, http.StatusUnprocessableEntity, "invalid_file", "Invalid content type.")
		return
	case len(p.ContentType) > 120:
		writeError(w, http.StatusUnprocessableEntity, "invalid_file", "The content type is too long.")
		return
	}

	key := payloadObjectKey(p.Slug, p.Filename)
	uploadURL, expiresAt, err := a.storage.PresignPut(key, p.ContentType, uploadLinkTTL)
	if err != nil {
		slog.Error("presign payload upload", "err", err)
		writeError(w, http.StatusBadGateway, "storage_error", "Could not prepare the upload. Try again.")
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"key":         key,
		"uploadUrl":   uploadURL,
		"method":      "PUT",
		"expiresAt":   expiresAt,
		"maxBytes":    maxPayloadBytes,
		"bucket":      a.storage.Bucket(),
		"contentType": defaultContentType(p.ContentType),
	})
}

// handleAdminPayloadDownload hands an administrator a short-lived GET for the
// private payload already stored on a lab. It skips the subscriber ticket
// flow on purpose: the caller passed requireAdmin, and the portal needs a way
// to verify an upload without publishing the lab first.
func (a *API) handleAdminPayloadDownload(w http.ResponseWriter, r *http.Request) {
	slug := strings.ToLower(strings.TrimSpace(r.PathValue("slug")))
	if !slugPattern.MatchString(slug) {
		writeError(w, http.StatusBadRequest, "invalid_slug", "Invalid lab slug.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	lab, err := a.store.GetLab(ctx, slug, clientID(r), true)
	if err != nil {
		a.fail(w, err)
		return
	}
	key := lab.StoredDownloadKey()
	if key == "" {
		writeError(w, http.StatusNotFound, "no_payload", "This lab has no private payload.")
		return
	}
	if a.storage == nil {
		writeError(w, http.StatusServiceUnavailable, "storage_unavailable", "Payload storage is not configured.")
		return
	}

	target, expiresAt, err := a.presignDownload(key)
	if err != nil {
		slog.Error("presign admin payload", "slug", slug, "err", err)
		writeError(w, http.StatusBadGateway, "storage_error", "Could not prepare the download. Try again.")
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"url":       target,
		"expiresAt": expiresAt,
		"filename":  payloadDisplayName(key),
	})
}

func defaultContentType(v string) string {
	if v == "" {
		return "application/octet-stream"
	}
	return v
}

// payloadObjectKey builds payloads/<slug>/<unix-millis>-<safe-name>. The
// timestamp keeps replacement uploads from colliding in the private bucket.
func payloadObjectKey(slug, filename string) string {
	return fmt.Sprintf("payloads/%s/%d-%s", slug, time.Now().UTC().UnixMilli(), safePayloadFilename(filename))
}

// safePayloadFilename keeps a readable but strictly ASCII name. Query signing,
// logging and Content-Disposition all behave predictably with this subset.
func safePayloadFilename(raw string) string {
	name := filepath.Base(strings.ReplaceAll(strings.TrimSpace(raw), "\\", "/"))

	var b strings.Builder
	b.Grow(len(name))
	lastDash := false
	for _, r := range name {
		switch {
		case r < unicode.MaxASCII && (unicode.IsLetter(r) || unicode.IsDigit(r) || r == '.' || r == '_'):
			b.WriteRune(r)
			lastDash = false
		case r == '-':
			b.WriteByte('-')
			lastDash = true
		default:
			if !lastDash {
				b.WriteByte('-')
				lastDash = true
			}
		}
	}

	out := strings.Trim(b.String(), "-.")
	out = strings.TrimLeftFunc(out, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r)
	})
	if len(out) > 120 {
		out = out[:120]
	}
	if out == "" {
		return "payload.bin"
	}
	return out
}

// payloadDisplayName recovers the uploaded file name from its object key.
func payloadDisplayName(key string) string {
	name := key
	if i := strings.LastIndex(name, "/"); i >= 0 {
		name = name[i+1:]
	}
	if i := strings.Index(name, "-"); i > 0 && i < len(name)-1 {
		prefix := name[:i]
		numeric := true
		for _, r := range prefix {
			if r < '0' || r > '9' {
				numeric = false
				break
			}
		}
		if numeric {
			name = name[i+1:]
		}
	}
	return name
}

// presignDownload turns a stored object key into a short-lived GET URL. It is
// only called after the plan and ticket checks have already passed.
func (a *API) presignDownload(key string) (string, time.Time, error) {
	if a.storage == nil {
		return "", time.Time{}, errors.New("payload storage is not configured")
	}
	return a.storage.PresignGet(key, payloadDisplayName(key), downloadLinkTTL)
}
