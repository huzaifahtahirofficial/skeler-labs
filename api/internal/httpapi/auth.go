package httpapi

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/bcrypt"

	"github.com/skelersecurity/skeler-labs/internal/store"
	"github.com/skelersecurity/skeler-labs/internal/supauth"
)

const (
	sessionCookieDays = 30
	maxAuthBody       = 8 * 1024
)

var (
	emailPattern  = regexp.MustCompile(`^[^@\s]+@[^@\s]+\.[^@\s]{2,}$`)
	handlePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{2,23}$`)

	// Compared against when an email does not exist, so failed logins take a
	// similar amount of time whether or not the account is real.
	dummyPasswordHash, _ = bcrypt.GenerateFromPassword([]byte("skeler-timing-equaliser"), bcrypt.DefaultCost)
)

type authContextKey struct{}

type authContext struct {
	User      store.User
	TokenHash string
}

func userFrom(r *http.Request) *store.User {
	if auth, ok := r.Context().Value(authContextKey{}).(authContext); ok {
		return &auth.User
	}
	return nil
}

func sessionHash(r *http.Request) string {
	if auth, ok := r.Context().Value(authContextKey{}).(authContext); ok {
		return auth.TokenHash
	}
	return ""
}

// withAuth resolves an optional bearer token into the request context. A bad or
// expired token is simply treated as signed out; protected handlers then answer
// 401 with a clear message.
func (a *API) withAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token := bearerToken(r)
		if token == "" {
			next.ServeHTTP(w, r)
			return
		}
		hash := hashToken(token)
		user, err := a.store.UserBySession(r.Context(), hash)
		if err != nil {
			if errors.Is(err, store.ErrAccountSuspended) {
				w.Header().Set("WWW-Authenticate", `Bearer realm="skeler-labs"`)
				writeError(w, http.StatusForbidden, "account_suspended", "This account is suspended.")
				return
			}
			next.ServeHTTP(w, r)
			return
		}
		a.store.TouchSession(r.Context(), hash)
		ctx := context.WithValue(r.Context(), authContextKey{}, authContext{User: user, TokenHash: hash})
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func (a *API) requireAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if userFrom(r) == nil {
			w.Header().Set("WWW-Authenticate", `Bearer realm="skeler-labs"`)
			writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to continue.")
			return
		}
		next(w, r)
	}
}

func hashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func newSessionToken() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

type authUserPayload struct {
	Token     string     `json:"token"`
	ExpiresAt time.Time  `json:"expiresAt"`
	User      store.User `json:"user"`
}

// supabasePassword asks the shared Supabase Auth project to verify the account
// email and password. Any confirmed identity for the same email is accepted.
// Transient GoTrue failures fall through to the local hash. It also reports the
// matched identity id so callers can read the shared account's username.
func (a *API) supabasePassword(ctx context.Context, user store.User, password string) (bool, string) {
	if !a.supa.Enabled() {
		return false, ""
	}
	identity, err := a.supa.SignIn(ctx, user.Email, password)
	switch {
	case err == nil && identity.EmailConfirmed && strings.EqualFold(identity.Email, user.Email):
		return true, identity.ID
	case err != nil && !errors.Is(err, supauth.ErrInvalidCredentials):
		slog.Warn("supabase sign-in", "user", user.ID, "err", err)
	}
	return false, ""
}

// verifyPassword checks a login password. With Supabase Auth configured it is
// asked first; any confirmed identity for the account's email is accepted, so
// accounts merged with an existing shared identity sign in with the Academy
// password. Accounts whose password is not in Supabase yet fall back to the
// local bcrypt hash and are provisioned or merged on a successful check. A
// merge locks the local hash so the Academy password becomes the account's
// only password. The identity id is returned for username adoption.
func (a *API) verifyPassword(ctx context.Context, user store.User, storedHash, password string) (bool, string) {
	if ok, identityID := a.supabasePassword(ctx, user, password); ok {
		return true, identityID
	}
	if bcrypt.CompareHashAndPassword([]byte(storedHash), []byte(password)) != nil {
		return false, ""
	}
	kept, identityID := a.linkSupabaseIdentity(ctx, user.ID, user.Email, password, false)
	if kept {
		a.lockLocalPassword(ctx, user.ID)
	}
	return true, identityID
}

// adoptSharedUsername copies the SkelerSecurity Account username onto the lab
// handle. The shared account is the source of truth for the username across
// SkelerSecurity products, so the lab follows it whenever the username is a
// valid handle and not already held by another local account.
func (a *API) adoptSharedUsername(ctx context.Context, user store.User, identityID string) store.User {
	if !a.supa.Enabled() || identityID == "" {
		return user
	}
	syncCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 6*time.Second)
	defer cancel()
	username, err := a.supa.ProfileUsername(syncCtx, identityID)
	if err != nil {
		slog.Warn("supabase profile username", "user", user.ID, "err", err)
		return user
	}
	if username == "" || !handlePattern.MatchString(username) || username == user.Handle {
		return user
	}
	if a.store == nil {
		return user
	}
	updated, err := a.store.UpdateHandle(syncCtx, user.ID, username)
	if errors.Is(err, store.ErrHandleTaken) {
		return user
	}
	if err != nil {
		slog.Warn("adopt shared username", "user", user.ID, "err", err)
		return user
	}
	return updated
}

// unusablePasswordHash returns a random bcrypt hash no submitted password can
// match. It fills the local hash column for accounts whose password lives only
// in the shared Supabase identity.
func unusablePasswordHash() (string, error) {
	secret := make([]byte, 32)
	if _, err := rand.Read(secret); err != nil {
		return "", err
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(base64.RawURLEncoding.EncodeToString(secret)), bcrypt.DefaultCost)
	if err != nil {
		return "", err
	}
	return string(hash), nil
}

// lockLocalPassword replaces the local bcrypt hash with an unusable one so the
// shared Academy identity's password is the account's only password.
func (a *API) lockLocalPassword(ctx context.Context, userID string) {
	hash, err := unusablePasswordHash()
	if err != nil {
		slog.Warn("lock local password", "user", userID, "err", err)
		return
	}
	if err := a.store.UpdatePassword(ctx, userID, hash); err != nil {
		slog.Warn("lock local password", "user", userID, "err", err)
	}
}

// linkSupabaseIdentity keeps each local account in sync with Supabase Auth
// without changing the database schema. The identity keyed to the local user
// id is updated first. When only the email exists in the shared project (the
// sibling Academy account), that identity becomes the account's identity: an
// implicit merge (registration or first sign-in) keeps its Academy password,
// while an explicit password change or reset (overwriteShared) writes the new
// password to it so both apps stay in sync. A shared identity with no password
// (Google-only) receives the supplied one. Otherwise a new identity is created
// under the local user id. It reports whether an existing shared identity with
// a password was kept untouched, and the id of the identity the account now
// uses so its shared username can be adopted.
func (a *API) linkSupabaseIdentity(ctx context.Context, userID, email, password string, overwriteShared bool) (kept bool, identityID string) {
	if !a.supa.Enabled() {
		return false, ""
	}
	syncCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 12*time.Second)
	defer cancel()

	err := a.supa.UpdatePassword(syncCtx, userID, password)
	if err == nil {
		return false, userID
	}
	if !errors.Is(err, supauth.ErrNotFound) {
		slog.Warn("supabase identity update", "user", userID, "err", err)
		return false, ""
	}

	existing, err := a.supa.UserByEmail(syncCtx, email)
	switch {
	case err == nil:
		if existing.HasPassword && !overwriteShared {
			return true, existing.ID
		}
		if err := a.supa.UpdatePassword(syncCtx, existing.ID, password); err != nil {
			slog.Warn("supabase identity merge", "user", userID, "err", err)
		}
		return false, existing.ID
	case !errors.Is(err, supauth.ErrNotFound):
		slog.Warn("supabase identity lookup", "user", userID, "err", err)
		return false, ""
	}

	err = a.supa.CreateUser(syncCtx, supauth.CreateUserParams{
		ID:           userID,
		Email:        email,
		Password:     password,
		EmailConfirm: true,
	})
	if errors.Is(err, supauth.ErrEmailExists) {
		// Another request created the identity between the lookup and insert;
		// merge into it the same way.
		if raced, findErr := a.supa.UserByEmail(syncCtx, email); findErr == nil {
			if raced.HasPassword && !overwriteShared {
				return true, raced.ID
			}
			if updateErr := a.supa.UpdatePassword(syncCtx, raced.ID, password); updateErr != nil {
				slog.Warn("supabase identity merge", "user", userID, "err", updateErr)
			}
			return false, raced.ID
		}
	}
	if err != nil {
		slog.Warn("supabase identity create", "user", userID, "err", err)
		return false, ""
	}
	return false, userID
}

func (a *API) issueSession(w http.ResponseWriter, r *http.Request, user store.User, status int) {
	raw, err := newSessionToken()
	if err != nil {
		a.fail(w, err)
		return
	}
	expires := time.Now().UTC().AddDate(0, 0, sessionCookieDays)
	if err := a.store.CreateSession(r.Context(), user.ID, hashToken(raw),
		r.UserAgent(), clientIP(r), expires); err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, status, authUserPayload{Token: raw, ExpiresAt: expires, User: user})
}

// --------------------------------------------------------------------------
// handlers

func (a *API) handleRegister(w http.ResponseWriter, r *http.Request) {
	if ok, retry := a.limiter.allow("register:"+clientIP(r), 10, 10*time.Minute); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many sign-up attempts. Try again later.")
		return
	}

	var body struct {
		Email    string `json:"email"`
		Password string `json:"password"`
		Handle   string `json:"handle"`
		Invite   string `json:"invite"`
	}
	if !decodeAuthBody(w, r, &body) {
		return
	}
	body.Email = store.NormalizeEmail(body.Email)
	body.Handle = strings.TrimSpace(body.Handle)

	switch {
	case !validEmail(body.Email):
		writeError(w, http.StatusUnprocessableEntity, "invalid_email", "Enter a valid email address.")
		return
	case !signupEmailAllowed(body.Email):
		writeError(w, http.StatusUnprocessableEntity, "email_domain_not_allowed",
			"Sign up with a Gmail, skelersecurity.com, .edu.pk or .edu.in address.")
		return
	case len(body.Password) < 8:
		writeError(w, http.StatusUnprocessableEntity, "weak_password", "Use at least 8 characters for your password.")
		return
	case len(body.Password) > 72:
		writeError(w, http.StatusUnprocessableEntity, "weak_password", "Password must be 72 bytes or fewer.")
		return
	case body.Handle != "" && !handlePattern.MatchString(body.Handle):
		writeError(w, http.StatusUnprocessableEntity, "invalid_handle",
			"Handles are 3–24 characters: letters, digits, dot, dash or underscore.")
		return
	}

	autoHandle := body.Handle == ""
	if autoHandle {
		body.Handle = store.HandleFromEmail(body.Email)
	}

	hash, err := bcrypt.GenerateFromPassword([]byte(body.Password), bcrypt.DefaultCost)
	if err != nil {
		a.fail(w, err)
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	user, err := a.store.CreateUser(ctx, body.Email, body.Handle, string(hash), "member", browserClientID(r), autoHandle)
	if errors.Is(err, store.ErrEmailTaken) {
		writeError(w, http.StatusConflict, "email_taken", "That email is already registered. Sign in instead.")
		return
	}
	if errors.Is(err, store.ErrHandleTaken) {
		writeError(w, http.StatusConflict, "handle_taken", "That handle is already in use. Pick another one.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}
	// Invite attribution is best-effort: a wrong or stale code never blocks a
	// registration. The code is validated and resolved inside the store. A
	// squad code additionally grants 30 days of Pro access, so the account is
	// re-read before it is returned in the session.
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
	a.store.TouchLogin(ctx, user.ID)
	user.LastLoginAt = timePtr(time.Now().UTC())
	kept, identityID := a.linkSupabaseIdentity(ctx, user.ID, user.Email, body.Password, false)
	if kept {
		// The email already has an Academy identity; its password is the
		// account's password, so the registration password must not log in.
		a.lockLocalPassword(ctx, user.ID)
	}
	user = a.adoptSharedUsername(ctx, user, identityID)

	// The account works immediately; verification only proves the address and
	// unlocks payment mail. A mail failure must never lose the registration.
	if token, err := a.store.CreateEmailVerificationToken(ctx, user.ID); err != nil {
		slog.Error("issue verification token", "user", user.ID, "err", err)
	} else {
		a.sendVerificationEmail(user, token)
	}

	a.issueSession(w, r, user, http.StatusCreated)
}

// handleVerifyEmail consumes the one-time link sent at registration. It works
// signed in or signed out, so a link opened on another device still verifies.
func (a *API) handleVerifyEmail(w http.ResponseWriter, r *http.Request) {
	if ok, retry := a.limiter.allow("verify-email:"+clientIP(r), 20, 10*time.Minute); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many verification attempts. Wait a few minutes.")
		return
	}

	var body struct {
		Token string `json:"token"`
	}
	if !decodeAuthBody(w, r, &body) {
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	user, err := a.store.VerifyEmail(ctx, body.Token)
	if errors.Is(err, store.ErrVerificationInvalid) {
		writeError(w, http.StatusUnprocessableEntity, "invalid_token",
			"This verification link is invalid, expired, or already used. Request a new one from Account → Email verification.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"user":    user,
		"message": "Email verified. Your account is confirmed.",
	})
}

// handleResendVerification issues a fresh link, invalidating older ones.
func (a *API) handleResendVerification(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to verify your email.")
		return
	}
	if user.EmailVerifiedAt != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":              true,
			"alreadyVerified": true,
			"user":            user,
			"message":         "This email is already verified.",
		})
		return
	}
	if !a.mailer.Enabled() {
		writeError(w, http.StatusServiceUnavailable, "email_unavailable",
			"Email delivery is not configured yet. Contact support to verify manually.")
		return
	}
	// A verified account can only be asked once per click, but a scripted caller
	// could otherwise aim the resend at an inbox that is not theirs. The per-IP
	// ceiling bounds that regardless of how many accounts are used.
	if ok, retry := a.limiter.allow("verify-resend-ip:"+clientIP(r), 10, time.Hour); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many verification emails from this network. Try again later.")
		return
	}
	if ok, retry := a.limiter.allow("verify-resend:"+user.ID, 3, 15*time.Minute); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "A link was sent recently. Check your inbox, then try again in a few minutes.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	token, err := a.store.CreateEmailVerificationToken(ctx, user.ID)
	if err != nil {
		a.fail(w, err)
		return
	}
	a.sendVerificationEmail(*user, token)

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"email":          user.Email,
		"expiresInHours": int(store.EmailVerificationTTL.Hours()),
		"message":        "Verification email sent. Check your inbox and spam folder.",
	})
}

func (a *API) handleLogin(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if !decodeAuthBody(w, r, &body) {
		return
	}
	body.Email = store.NormalizeEmail(body.Email)

	limitKey := "login:" + clientIP(r) + ":" + body.Email
	if ok, retry := a.limiter.allow(limitKey, 10, 5*time.Minute); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many sign-in attempts. Wait a few minutes.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	user, hash, err := a.store.UserByEmail(ctx, body.Email)
	switch {
	case errors.Is(err, store.ErrNotFound):
		_ = bcrypt.CompareHashAndPassword(dummyPasswordHash, []byte(body.Password))
		writeError(w, http.StatusUnauthorized, "invalid_credentials", "Email or password is incorrect.")
		return
	case err != nil:
		a.fail(w, err)
		return
	}

	ok, identityID := a.verifyPassword(ctx, user, hash, body.Password)
	if !ok {
		writeError(w, http.StatusUnauthorized, "invalid_credentials", "Email or password is incorrect.")
		return
	}
	if user.Status != "active" {
		writeError(w, http.StatusForbidden, "account_suspended", "This account is suspended. Contact an administrator.")
		return
	}
	user = a.adoptSharedUsername(ctx, user, identityID)

	// Progress earned on this browser before signing in follows the account.
	if local := browserClientID(r); local != "" {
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

func (a *API) handleLogout(w http.ResponseWriter, r *http.Request) {
	hash := sessionHash(r)
	if hash != "" {
		if err := a.store.DeleteSession(r.Context(), hash); err != nil {
			a.fail(w, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (a *API) handleMe(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		w.Header().Set("WWW-Authenticate", `Bearer realm="skeler-labs"`)
		writeError(w, http.StatusUnauthorized, "unauthorized", "Not signed in.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()
	workspace, err := a.store.WorkspaceSummary(ctx, user.ID, user.ClientID)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": user, "workspace": workspace})
}

func (a *API) handleUpdateProfile(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to continue.")
		return
	}

	var body struct {
		Handle  *string `json:"handle"`
		Country *string `json:"country"`
	}
	if !decodeAuthBody(w, r, &body) {
		return
	}
	if body.Handle == nil && body.Country == nil {
		writeError(w, http.StatusUnprocessableEntity, "invalid_profile",
			"Send a handle or country to update.")
		return
	}
	handle := ""
	if body.Handle != nil {
		handle = strings.TrimSpace(*body.Handle)
		if !handlePattern.MatchString(handle) {
			writeError(w, http.StatusUnprocessableEntity, "invalid_handle",
				"Handles are 3–24 characters: letters, digits, dot, dash or underscore.")
			return
		}
	}
	country := ""
	if body.Country != nil {
		country = strings.Join(strings.Fields(*body.Country), " ")
		if len([]rune(country)) > 80 {
			writeError(w, http.StatusUnprocessableEntity, "invalid_country",
				"Country is limited to 80 characters.")
			return
		}
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	updated := *user
	if body.Handle != nil {
		u, err := a.store.UpdateHandle(ctx, user.ID, handle)
		if errors.Is(err, store.ErrHandleTaken) {
			writeError(w, http.StatusConflict, "handle_taken", "That handle is already in use. Pick another one.")
			return
		}
		if err != nil {
			a.fail(w, err)
			return
		}
		updated = u
	}
	if body.Country != nil {
		u, err := a.store.UpdateCountry(ctx, user.ID, country)
		if err != nil {
			a.fail(w, err)
			return
		}
		updated = u
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": updated})
}

func (a *API) handleChangePassword(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to continue.")
		return
	}

	var body struct {
		CurrentPassword string `json:"currentPassword"`
		NewPassword     string `json:"newPassword"`
	}
	if !decodeAuthBody(w, r, &body) {
		return
	}
	switch {
	case body.CurrentPassword == "":
		writeError(w, http.StatusUnprocessableEntity, "invalid_password", "Enter your current password.")
		return
	case len(body.NewPassword) < 8:
		writeError(w, http.StatusUnprocessableEntity, "weak_password", "Use at least 8 characters for the new password.")
		return
	case len(body.NewPassword) > 72:
		writeError(w, http.StatusUnprocessableEntity, "weak_password", "Password must be 72 bytes or fewer.")
		return
	case body.NewPassword == body.CurrentPassword:
		writeError(w, http.StatusUnprocessableEntity, "same_password", "Choose a password you have not used here before.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	account, stored, err := a.store.UserByEmail(ctx, user.Email)
	if err != nil {
		a.fail(w, err)
		return
	}
	verified, _ := a.supabasePassword(ctx, account, body.CurrentPassword)
	if !verified && bcrypt.CompareHashAndPassword([]byte(stored), []byte(body.CurrentPassword)) != nil {
		writeError(w, http.StatusUnauthorized, "invalid_credentials", "Current password is incorrect.")
		return
	}

	hash, err := bcrypt.GenerateFromPassword([]byte(body.NewPassword), bcrypt.DefaultCost)
	if err != nil {
		a.fail(w, err)
		return
	}
	if err := a.store.UpdatePassword(ctx, account.ID, string(hash)); err != nil {
		a.fail(w, err)
		return
	}
	_, _ = a.linkSupabaseIdentity(ctx, account.ID, account.Email, body.NewPassword, true)
	// Keep the current browser signed in; revoke every other session.
	_ = a.store.DeleteOtherSessions(ctx, account.ID, sessionHash(r))

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"message": "Password updated. Other sessions were signed out.",
	})
}

// handleForgotPassword starts a reset without confirming whether the address
// is registered. Unknown, suspended and rate-limited accounts all receive the
// same 200 response, so the endpoint cannot be used to probe for members.
func (a *API) handleForgotPassword(w http.ResponseWriter, r *http.Request) {
	if ok, retry := a.limiter.allow("password-forgot-ip:"+clientIP(r), 8, 15*time.Minute); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many reset requests from this network. Try again later.")
		return
	}

	var body struct {
		Email string `json:"email"`
	}
	if !decodeAuthBody(w, r, &body) {
		return
	}
	body.Email = store.NormalizeEmail(body.Email)
	if !validEmail(body.Email) {
		writeError(w, http.StatusUnprocessableEntity, "invalid_email", "Enter a valid email address.")
		return
	}
	if !a.mailer.Enabled() {
		writeError(w, http.StatusServiceUnavailable, "email_unavailable",
			"Email delivery is not configured yet. Contact support to reset access.")
		return
	}

	accepted := map[string]any{
		"ok":               true,
		"expiresInMinutes": int(store.PasswordResetTTL.Minutes()),
		"message":          "If that address belongs to an account, a reset link is on its way. Check your inbox and spam folder.",
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	user, _, err := a.store.UserByEmail(ctx, body.Email)
	if errors.Is(err, store.ErrNotFound) {
		writeJSON(w, http.StatusOK, accepted)
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}
	if user.Status != "active" {
		writeJSON(w, http.StatusOK, accepted)
		return
	}
	// One mailbox per account, three links per quarter hour. A caller who
	// hammers the form for someone else's address gets the same generic answer
	// instead of a 429 that would confirm the account exists.
	if ok, _ := a.limiter.allow("password-forgot:"+user.ID, 3, 15*time.Minute); !ok {
		writeJSON(w, http.StatusOK, accepted)
		return
	}

	token, err := a.store.CreatePasswordResetToken(ctx, user.ID)
	if err != nil {
		a.fail(w, err)
		return
	}
	a.sendPasswordResetEmail(user, token)
	writeJSON(w, http.StatusOK, accepted)
}

// handleResetPassword consumes an emailed link and signs every device out. It
// works signed in or signed out, so a link opened on another device still works.
func (a *API) handleResetPassword(w http.ResponseWriter, r *http.Request) {
	if ok, retry := a.limiter.allow("password-reset-ip:"+clientIP(r), 10, 15*time.Minute); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many reset attempts. Wait a few minutes.")
		return
	}

	var body struct {
		Token    string `json:"token"`
		Password string `json:"password"`
	}
	if !decodeAuthBody(w, r, &body) {
		return
	}
	body.Token = strings.TrimSpace(body.Token)
	switch {
	case body.Token == "":
		writeError(w, http.StatusUnprocessableEntity, "invalid_token",
			"This reset link is incomplete. Request a new one from the sign-in page.")
		return
	case len(body.Password) < 8:
		writeError(w, http.StatusUnprocessableEntity, "weak_password", "Use at least 8 characters for the new password.")
		return
	case len(body.Password) > 72:
		writeError(w, http.StatusUnprocessableEntity, "weak_password", "Password must be 72 bytes or fewer.")
		return
	}

	hash, err := bcrypt.GenerateFromPassword([]byte(body.Password), bcrypt.DefaultCost)
	if err != nil {
		a.fail(w, err)
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	user, err := a.store.ResetPassword(ctx, body.Token, string(hash))
	if errors.Is(err, store.ErrResetInvalid) {
		writeError(w, http.StatusUnprocessableEntity, "invalid_token",
			"This reset link is invalid, expired, or already used. Request a new one from the sign-in page.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}
	_, _ = a.linkSupabaseIdentity(ctx, user.ID, user.Email, body.Password, true)

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"email":   user.Email,
		"message": "Password updated. Every device was signed out — sign in with the new password.",
	})
}

func (a *API) handleAdminUsers(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	users, err := a.store.AdminUsers(ctx)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": users})
}

func (a *API) handleAdminUpdateUser(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid account identifier.")
		return
	}

	var body struct {
		Role          string `json:"role"`
		Status        string `json:"status"`
		Plan          string `json:"plan"`
		PlanExpiresAt string `json:"planExpiresAt"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	if err := dec.Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a JSON body with role and status.")
		return
	}
	body.Role = strings.ToLower(strings.TrimSpace(body.Role))
	body.Status = strings.ToLower(strings.TrimSpace(body.Status))
	body.Plan = strings.ToLower(strings.TrimSpace(body.Plan))
	body.PlanExpiresAt = strings.TrimSpace(body.PlanExpiresAt)
	if body.Plan == "" {
		body.Plan = "free"
	}
	if body.Role != "admin" && body.Role != "member" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_role", "Role must be admin or member.")
		return
	}
	if body.Status != "active" && body.Status != "suspended" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_status", "Status must be active or suspended.")
		return
	}
	if body.Plan != "free" && body.Plan != "premium" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_plan", "Plan must be free or premium.")
		return
	}

	var planExpires *time.Time
	if body.Plan == "premium" && body.PlanExpiresAt != "" {
		expires, err := time.Parse(time.RFC3339, body.PlanExpiresAt)
		if err != nil {
			expires, err = time.Parse("2006-01-02", body.PlanExpiresAt)
			if err == nil {
				// A plain date covers the whole day.
				expires = expires.Add(24*time.Hour - time.Second)
			}
		}
		if err != nil {
			writeError(w, http.StatusUnprocessableEntity, "invalid_expiry",
				"Plan expiry must be YYYY-MM-DD or an RFC3339 timestamp.")
			return
		}
		utc := expires.UTC()
		planExpires = &utc
	}

	if me := userFrom(r); me != nil && me.ID == id {
		writeError(w, http.StatusUnprocessableEntity, "self_lockout", "You cannot change your own role or status.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	user, err := a.store.AdminUpdateUser(ctx, id, body.Role, body.Status, body.Plan, planExpires)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "Account not found.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, user)
}

// --------------------------------------------------------------------------
// helpers

func decodeAuthBody(w http.ResponseWriter, r *http.Request, dst any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxAuthBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a valid JSON body.")
		return false
	}
	return true
}

func validEmail(email string) bool {
	return len(email) <= 254 && emailPattern.MatchString(email)
}

// signupEmailAllowed keeps new registrations on consumer mail or South Asian
// university addresses. Existing accounts are never re-checked, so turning
// this on cannot lock anyone out.
func signupEmailAllowed(email string) bool {
	at := strings.LastIndexByte(email, '@')
	if at < 0 {
		return false
	}
	domain := email[at+1:]
	switch {
	case domain == "gmail.com", domain == "googlemail.com", domain == "skelersecurity.com":
		return true
	case strings.HasSuffix(domain, ".edu.pk"), strings.HasSuffix(domain, ".edu.in"):
		return true
	}
	return false
}

var invitePattern = regexp.MustCompile(`^[A-Za-z0-9]{6,16}$`)

// normalizeInvite accepts the share code shape and returns it uppercase.
// Anything else is treated as no invite rather than an error.
func normalizeInvite(raw string) string {
	value := strings.ToUpper(strings.TrimSpace(raw))
	if !invitePattern.MatchString(value) {
		return ""
	}
	return value
}

func retrySeconds(d time.Duration) string {
	seconds := int(d.Seconds()) + 1
	if seconds < 1 {
		seconds = 1
	}
	return strconv.Itoa(seconds)
}

func timePtr(t time.Time) *time.Time {
	return &t
}
