package httpapi

import (
	"crypto/rand"
	"encoding/base64"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"golang.org/x/crypto/bcrypt"

	"github.com/skelersecurity/skeler-labs/internal/store"
	"github.com/skelersecurity/skeler-labs/internal/supauth"
)

var pkceChallengePattern = regexp.MustCompile(`^[A-Za-z0-9_-]{43,128}$`)

// handleGoogleStart forwards a browser to Supabase's Google authorize screen.
// Building the URL server-side keeps the Supabase client key out of the static
// site. The callback location is restricted to an allowed app origin at the
// auth-callback path so the endpoint cannot act as an open redirect.
func (a *API) handleGoogleStart(w http.ResponseWriter, r *http.Request) {
	if !a.supa.Enabled() {
		writeError(w, http.StatusServiceUnavailable, "google_unavailable",
			"Google sign-in is not configured.")
		return
	}

	redirectTo := a.googleCallbackTarget(r.URL.Query().Get("redirect"))
	challenge := strings.TrimSpace(r.URL.Query().Get("challenge"))
	if !pkceChallengePattern.MatchString(challenge) {
		challenge = ""
	}

	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Location", a.supa.GoogleAuthorizeURL(redirectTo, challenge))
	w.WriteHeader(http.StatusFound)
}

// googleCallbackTarget validates the callback URL supplied by the login page
// and falls back to the public site's auth-callback page.
func (a *API) googleCallbackTarget(raw string) string {
	fallback := a.cfg.PublicWebURL + "/auth-callback"
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed.Host == "" || (parsed.Scheme != "https" && parsed.Scheme != "http") {
		return fallback
	}
	if parsed.User != nil || parsed.Fragment != "" {
		return fallback
	}
	origin := parsed.Scheme + "://" + parsed.Host
	publicOrigin := ""
	if pub, err := url.Parse(a.cfg.PublicWebURL); err == nil {
		publicOrigin = pub.Scheme + "://" + pub.Host
	}
	if origin != publicOrigin && !originAllowed(origin, a.cfg.AllowedOrigins) {
		return fallback
	}
	if parsed.Path != "/auth-callback" && parsed.Path != "/auth-callback.html" {
		return fallback
	}
	if len(parsed.String()) > 512 {
		return fallback
	}
	return parsed.String()
}

// handleGoogleAuth finishes the Google OAuth flow: it verifies the Supabase
// identity from the PKCE code (or an implicit access token), maps it onto a
// local account by email, and issues a normal local session. New accounts get
// a random unusable password and an already-verified email, since Google has
// proven the address.
func (a *API) handleGoogleAuth(w http.ResponseWriter, r *http.Request) {
	if ok, retry := a.limiter.allow("google:"+clientIP(r), 20, 10*time.Minute); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many Google sign-in attempts. Wait a few minutes.")
		return
	}
	if !a.supa.Enabled() {
		writeError(w, http.StatusServiceUnavailable, "google_unavailable", "Google sign-in is not configured.")
		return
	}

	var body struct {
		Code         string `json:"code"`
		CodeVerifier string `json:"codeVerifier"`
		AccessToken  string `json:"accessToken"`
		Invite       string `json:"invite"`
	}
	if !decodeAuthBody(w, r, &body) {
		return
	}
	body.Code = strings.TrimSpace(body.Code)
	body.CodeVerifier = strings.TrimSpace(body.CodeVerifier)
	body.AccessToken = strings.TrimSpace(body.AccessToken)

	ctx, cancel := a.requestContext(r)
	defer cancel()

	var (
		identity supauth.User
		err      error
	)
	switch {
	case body.Code != "" && body.CodeVerifier != "" && len(body.Code) <= 512 && len(body.CodeVerifier) <= 256:
		identity, err = a.supa.ExchangeCode(ctx, body.Code, body.CodeVerifier)
	case body.AccessToken != "" && len(body.AccessToken) <= 4096:
		identity, err = a.supa.UserByToken(ctx, body.AccessToken)
	default:
		writeError(w, http.StatusUnprocessableEntity, "invalid_request",
			"Google sign-in did not return a verification code. Try again from the sign-in page.")
		return
	}
	if errors.Is(err, supauth.ErrInvalidCredentials) {
		writeError(w, http.StatusUnauthorized, "google_failed",
			"Google sign-in could not be verified. Try again from the sign-in page.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}
	if !identity.IsGoogle || !identity.EmailConfirmed || strings.TrimSpace(identity.Email) == "" {
		writeError(w, http.StatusUnauthorized, "google_failed",
			"Sign in with a Google account whose email is verified.")
		return
	}
	email := store.NormalizeEmail(identity.Email)

	user, _, err := a.store.UserByEmail(ctx, email)
	newAccount := false
	switch {
	case errors.Is(err, store.ErrNotFound):
		if !validEmail(email) {
			writeError(w, http.StatusUnprocessableEntity, "invalid_email",
				"Your Google account does not have a usable email address.")
			return
		}
		if !signupEmailAllowed(email) {
			writeError(w, http.StatusUnprocessableEntity, "email_domain_not_allowed",
				"Sign in with Google using a Gmail, skelersecurity.com, .edu.pk or .edu.in address.")
			return
		}
		// Google-only accounts have no password here; the random hash keeps the
		// column filled while never matching a login until one is set by reset.
		secret := make([]byte, 32)
		if _, err := rand.Read(secret); err != nil {
			a.fail(w, err)
			return
		}
		hash, err := bcrypt.GenerateFromPassword([]byte(base64.RawURLEncoding.EncodeToString(secret)), bcrypt.DefaultCost)
		if err != nil {
			a.fail(w, err)
			return
		}
		created, createErr := a.store.CreateUser(ctx, email, store.HandleFromEmail(email),
			string(hash), "member", browserClientID(r), true)
		if errors.Is(createErr, store.ErrEmailTaken) {
			// Registered through another path between the lookup and insert.
			user, _, err = a.store.UserByEmail(ctx, email)
			if err != nil {
				a.fail(w, err)
				return
			}
		} else if createErr != nil {
			a.fail(w, createErr)
			return
		} else {
			verified, markErr := a.store.MarkEmailVerified(ctx, created.ID)
			if markErr != nil {
				a.fail(w, markErr)
				return
			}
			user = verified
			newAccount = true
		}
	case err != nil:
		a.fail(w, err)
		return
	}

	if user.Status != "active" {
		writeError(w, http.StatusForbidden, "account_suspended", "This account is suspended. Contact an administrator.")
		return
	}

	// Google has confirmed the address, so an existing unverified account can
	// be stamped verified here too.
	if !newAccount && user.EmailVerifiedAt == nil {
		if verified, err := a.store.MarkEmailVerified(ctx, user.ID); err == nil {
			user = verified
		}
	}

	if newAccount {
		if invite := normalizeInvite(body.Invite); invite != "" {
			if err := a.store.AttachInvite(ctx, user.ID, invite); err != nil {
				slog.Error("attach invite", "user", user.ID, "err", err)
			}
			if redeemed, err := a.store.RedeemSquadInvite(ctx, user.ID, invite); err != nil {
				slog.Error("redeem squad invite", "user", user.ID, "err", err)
			} else if redeemed {
				if refreshed, err := a.store.UserByID(ctx, user.ID); err == nil {
					user = refreshed
				}
			}
		}
	} else if local := browserClientID(r); local != "" {
		// Progress earned on this browser before signing in follows the account.
		if err := a.store.MergeClientProgress(ctx, local, user.ClientID); err != nil {
			a.fail(w, err)
			return
		}
	}

	a.store.TouchLogin(ctx, user.ID)
	// A new calendar month gives every account a fresh paid-lab allowance even
	// if the reaper has not swept yet.
	_ = a.store.ResetMonthlyLabUsage(ctx, user.ID)
	now := time.Now().UTC()
	user.LastLoginAt = &now
	a.issueSession(w, r, user, http.StatusOK)
}
