// Package storage signs short-lived Cloudflare R2 (S3-compatible) URLs.
//
// Payloads live in a private bucket. Nothing is served publicly: the API
// authorises a viewer with the normal plan/ticket checks and only then hands
// out a presigned GET that expires in minutes. Administrators upload directly
// from the browser with a presigned PUT, so multi-gigabyte appliances never
// pass through the API process.
package storage

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"mime"
	"net/url"
	"sort"
	"strings"
	"time"
)

const (
	algorithm     = "AWS4-HMAC-SHA256"
	service       = "s3"
	unsignedHash  = "UNSIGNED-PAYLOAD"
	maxExpiresSec = 7 * 24 * 60 * 60
)

// Config is the R2 credential set. The four core values are required together;
// leaving every field empty simply disables payload storage. Jurisdiction is
// optional and only matters for buckets created in the EU or FedRAMP
// jurisdictions, which Cloudflare exposes on a different hostname.
type Config struct {
	AccountID       string
	AccessKeyID     string
	SecretAccessKey string
	Bucket          string
	Jurisdiction    string
}

// R2 signs requests against one bucket. It never talks to the network, which
// keeps the API dependency-free and makes the signer easy to test.
type R2 struct {
	host      string
	bucket    string
	accessKey string
	secretKey string
	region    string
	clock     func() time.Time
}

// NewR2 validates the configuration. It returns (nil, nil) when storage is not
// configured so callers can treat R2 as an optional integration.
func NewR2(cfg Config) (*R2, error) {
	account := strings.TrimSpace(cfg.AccountID)
	access := strings.TrimSpace(cfg.AccessKeyID)
	secret := strings.TrimSpace(cfg.SecretAccessKey)
	bucket := strings.TrimSpace(cfg.Bucket)
	jurisdiction := strings.ToLower(strings.TrimSpace(cfg.Jurisdiction))

	if account == "" && access == "" && secret == "" && bucket == "" {
		return nil, nil
	}
	if account == "" || access == "" || secret == "" || bucket == "" {
		return nil, errors.New("R2 configuration is incomplete: set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET together")
	}
	if strings.ContainsAny(account, "/. ") {
		return nil, errors.New("R2_ACCOUNT_ID must be the bare account id")
	}
	if len(bucket) < 3 || len(bucket) > 63 {
		return nil, errors.New("R2_BUCKET must be 3–63 characters")
	}
	if jurisdiction != "" && jurisdiction != "eu" && jurisdiction != "fedramp" {
		return nil, errors.New("R2_JURISDICTION must be empty, eu or fedramp")
	}

	host := account + ".r2.cloudflarestorage.com"
	if jurisdiction != "" {
		// EU and FedRAMP buckets answer on a jurisdiction-specific host, and
		// the host is part of the signature, so presigning must use it too.
		host = account + "." + jurisdiction + ".r2.cloudflarestorage.com"
	}

	return &R2{
		host:      host,
		bucket:    bucket,
		accessKey: access,
		secretKey: secret,
		// R2 expects "auto"; it derives the location itself.
		region: "auto",
		clock:  func() time.Time { return time.Now().UTC() },
	}, nil
}

// Bucket returns the configured bucket name (empty when disabled).
func (r *R2) Bucket() string {
	if r == nil {
		return ""
	}
	return r.bucket
}

// PresignPut returns a URL the browser can PUT a file body to. The body is not
// hashed, which is what makes streaming a large appliance from the browser
// possible.
func (r *R2) PresignPut(key, contentType string, ttl time.Duration) (string, time.Time, error) {
	return r.presign("PUT", key, nil, "", ttl)
}

// PresignGet returns a URL that downloads one object. filename, when set, is
// returned as an attachment name with a generic binary content type so the
// browser does not try to render an appliance archive.
func (r *R2) PresignGet(key, filename string, ttl time.Duration) (string, time.Time, error) {
	extra := map[string]string{}
	if filename != "" {
		extra["response-content-disposition"] = mime.FormatMediaType("attachment", map[string]string{"filename": filename})
		extra["response-content-type"] = "application/octet-stream"
	}
	return r.presign("GET", key, extra, "", ttl)
}

func (r *R2) presign(method, key string, extra map[string]string, contentType string, ttl time.Duration) (string, time.Time, error) {
	if r == nil {
		return "", time.Time{}, errors.New("payload storage is not configured")
	}
	key = strings.TrimLeft(strings.TrimSpace(key), "/")
	if key == "" || strings.Contains(key, "..") {
		return "", time.Time{}, errors.New("invalid object key")
	}
	if ttl <= 0 {
		ttl = 10 * time.Minute
	}
	if ttl > maxExpiresSec*time.Second {
		ttl = maxExpiresSec * time.Second
	}

	now := r.clock().UTC()
	amzDate := now.Format("20060102T150405Z")
	dateStamp := now.Format("20060102")
	scope := dateStamp + "/" + r.region + "/" + service + "/aws4_request"

	canonicalURI := "/" + uriEncode(r.bucket, false) + "/" + uriEncode(key, false)
	query := map[string]string{
		"X-Amz-Algorithm":     algorithm,
		"X-Amz-Credential":    r.accessKey + "/" + scope,
		"X-Amz-Date":          amzDate,
		"X-Amz-Expires":       fmt.Sprintf("%d", int(ttl/time.Second)),
		"X-Amz-SignedHeaders": "host",
	}
	for k, v := range extra {
		query[k] = v
	}
	canonicalQuery := canonicalQuery(query)

	canonicalHeaders := "host:" + r.host + "\n"
	signedHeaders := "host"
	headers := []string{method, canonicalURI, canonicalQuery, canonicalHeaders, signedHeaders, unsignedHash}
	canonicalRequest := strings.Join(headers, "\n")

	stringToSign := strings.Join([]string{
		algorithm,
		amzDate,
		scope,
		hexSHA256(canonicalRequest),
	}, "\n")

	signature := hex.EncodeToString(hmacSHA256(signingKey(r.secretKey, dateStamp, r.region, service), stringToSign))

	rawURL := "https://" + r.host + canonicalURI + "?" + canonicalQuery + "&X-Amz-Signature=" + signature
	if _, err := url.Parse(rawURL); err != nil {
		return "", time.Time{}, fmt.Errorf("build presigned url: %w", err)
	}
	return rawURL, now.Add(ttl), nil
}

func canonicalQuery(params map[string]string) string {
	keys := make([]string, 0, len(params))
	for k := range params {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		parts = append(parts, uriEncode(k, true)+"="+uriEncode(params[k], true))
	}
	return strings.Join(parts, "&")
}

func signingKey(secret, date, region, svc string) []byte {
	kDate := hmacSHA256([]byte("AWS4"+secret), date)
	kRegion := hmacSHA256(kDate, region)
	kService := hmacSHA256(kRegion, svc)
	return hmacSHA256(kService, "aws4_request")
}

func hmacSHA256(key []byte, data string) []byte {
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write([]byte(data))
	return mac.Sum(nil)
}

func hexSHA256(data string) string {
	sum := sha256.Sum256([]byte(data))
	return hex.EncodeToString(sum[:])
}

// uriEncode follows the AWS SigV4 rules: unreserved characters stay, every
// other byte is percent-encoded in uppercase. Slashes are preserved for object
// paths and encoded inside query values.
func uriEncode(raw string, encodeSlash bool) string {
	var b strings.Builder
	b.Grow(len(raw))
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		switch {
		case 'A' <= c && c <= 'Z', 'a' <= c && c <= 'z', '0' <= c && c <= '9',
			c == '-', c == '_', c == '.', c == '~':
			b.WriteByte(c)
		case c == '/' && !encodeSlash:
			b.WriteByte(c)
		default:
			b.WriteString("%")
			b.WriteString(strings.ToUpper(hex.EncodeToString([]byte{c})))
		}
	}
	return b.String()
}
