package httpapi

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/store"
)

// adminLabPayload is the JSON shape the admin portal posts. Flag is plaintext
// on the wire (over TLS in production) and is hashed before it reaches the
// database; the hash is never returned to the client.
type adminLabPayload struct {
	Slug        string  `json:"slug"`
	Title       string  `json:"title"`
	Tagline     string  `json:"tagline"`
	Description string  `json:"description"`
	Narrative   string  `json:"narrative"`
	Objective   string  `json:"objective"`
	Thumbnail   string  `json:"thumbnail"`
	LabType     string  `json:"labType"`
	Difficulty  string  `json:"difficulty"`
	OS          string  `json:"os"`
	Category    string  `json:"category"`
	Points      int     `json:"points"`
	Rating      float64 `json:"rating"`
	Badge       string  `json:"badge"`
	ReleaseDate string  `json:"releaseDate"`
	ReleaseAt   string  `json:"releaseAt"`
	AccessTier  string  `json:"accessTier"`
	SeasonID    string  `json:"seasonId"`
	Featured    bool    `json:"featured"`
	IsActive    bool    `json:"isActive"`
	IsDemo      bool    `json:"isDemo"`
	PublicOpen  bool    `json:"publicOpen"`

	DownloadURL    string `json:"downloadUrl"`
	DownloadFormat string `json:"downloadFormat"`
	DownloadSizeMB int    `json:"downloadSizeMb"`
	DownloadSHA256 string `json:"downloadSha256"`
	DownloadKey    string `json:"downloadKey"`

	HostedURL      string `json:"hostedUrl"`
	HostedProvider string `json:"hostedProvider"`

	Flag     string   `json:"flag"`
	UserFlag string   `json:"userFlag"`
	RootFlag string   `json:"rootFlag"`
	Hints    []string `json:"hints"`
	Tracks   []string `json:"tracks"`
}

var (
	uuidPattern    = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	adminMaxHints  = 12
	adminMaxTracks = 24

	// payloadKeyPattern mirrors the keys minted by handleAdminPresignUpload:
	// payloads/<lab-slug>/<unix-millis>-<safe-filename>.
	payloadKeyPattern = regexp.MustCompile(`^payloads/[a-z0-9][a-z0-9-]{1,80}/[0-9]{10,16}-[A-Za-z0-9][A-Za-z0-9._-]{0,119}$`)
)

// requireAdmin gates an admin handler. Any signed-in account with the admin
// role passes. The legacy shared ADMIN_TOKEN is still accepted so existing
// automation keeps working; when neither credential is valid the request is
// rejected.
func (a *API) requireAdmin(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if user := userFrom(r); user != nil {
			if user.Role == "admin" {
				next(w, r)
				return
			}
			writeError(w, http.StatusForbidden, "admin_required", "This account does not have administrator access.")
			return
		}

		if a.tokenMatches(bearerToken(r), a.cfg.AdminToken) {
			next(w, r)
			return
		}

		w.Header().Set("WWW-Authenticate", `Bearer realm="skeler-admin"`)
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in with an administrator account to continue.")
	}
}

// requireMaintenance gates the two scheduled endpoints (receipt purge and mail
// drain). It accepts the same credentials as requireAdmin plus the narrower
// MAINTENANCE_TOKEN, which is valid nowhere else: if that token leaks, the
// blast radius is deleting expired receipts and flushing a retry queue.
func (a *API) requireMaintenance(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if user := userFrom(r); user != nil {
			if user.Role == "admin" {
				next(w, r)
				return
			}
			writeError(w, http.StatusForbidden, "admin_required", "This account does not have administrator access.")
			return
		}

		token := bearerToken(r)
		if a.tokenMatches(token, a.cfg.AdminToken) || a.tokenMatches(token, a.cfg.MaintenanceToken) {
			next(w, r)
			return
		}

		w.Header().Set("WWW-Authenticate", `Bearer realm="skeler-admin"`)
		writeError(w, http.StatusUnauthorized, "unauthorized", "A maintenance or administrator token is required.")
	}
}

// tokenMatches compares a presented bearer token with a configured secret in
// constant time and treats an empty configured value as "not enabled".
func (a *API) tokenMatches(presented, configured string) bool {
	if configured == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(presented), []byte(configured)) == 1
}

func bearerToken(r *http.Request) string {
	header := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(header) > 7 && strings.EqualFold(header[:7], "bearer ") {
		return strings.TrimSpace(header[7:])
	}
	return ""
}

func (a *API) handleAdminSession(w http.ResponseWriter, r *http.Request) {
	payload := map[string]any{
		"ok":          true,
		"version":     a.cfg.Version,
		"environment": a.cfg.Environment,
		"mode":        "token",
	}
	if user := userFrom(r); user != nil {
		payload["mode"] = "account"
		payload["user"] = user
	}
	writeJSON(w, http.StatusOK, payload)
}

func (a *API) handleAdminLabs(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	labs, err := a.store.AdminLabs(ctx)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	tracks, err := a.store.AdminTracks(ctx)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	overview, err := a.store.AdminOverview(ctx)
	if err != nil {
		a.adminFail(w, err)
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"items":    labs,
		"tracks":   tracks,
		"overview": overview,
	})
}

func (a *API) handleAdminCreateLab(w http.ResponseWriter, r *http.Request) {
	payload, ok := decodeAdminPayload(w, r)
	if !ok {
		return
	}
	input, msg := buildAdminInput(payload, true)
	if msg != "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_lab", msg)
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	lab, err := a.store.AdminCreateLab(ctx, input)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, lab)
}

func (a *API) handleAdminUpdateLab(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid lab identifier.")
		return
	}

	payload, ok := decodeAdminPayload(w, r)
	if !ok {
		return
	}
	input, msg := buildAdminInput(payload, false)
	if msg != "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_lab", msg)
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	lab, err := a.store.AdminUpdateLab(ctx, id, input)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, lab)
}

func (a *API) handleAdminDeleteLab(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid lab identifier.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	if err := a.store.AdminDeleteLab(ctx, id); err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

func decodeAdminPayload(w http.ResponseWriter, r *http.Request) (adminLabPayload, bool) {
	var payload adminLabPayload
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128*1024))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&payload); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a valid JSON payload.")
		return payload, false
	}
	return payload, true
}

// buildAdminInput validates and normalises a payload. It returns a human
// readable message on failure.
func buildAdminInput(p adminLabPayload, isCreate bool) (store.AdminLabInput, string) {
	p.Slug = strings.ToLower(strings.TrimSpace(p.Slug))
	p.Title = strings.TrimSpace(p.Title)
	p.Tagline = strings.TrimSpace(p.Tagline)
	p.Description = strings.TrimSpace(p.Description)
	p.Narrative = strings.TrimSpace(p.Narrative)
	p.Objective = strings.TrimSpace(p.Objective)
	p.Thumbnail = strings.TrimSpace(p.Thumbnail)
	p.LabType = strings.ToLower(strings.TrimSpace(p.LabType))
	p.Difficulty = strings.ToLower(strings.TrimSpace(p.Difficulty))
	p.OS = strings.ToLower(strings.TrimSpace(p.OS))
	p.Category = strings.TrimSpace(p.Category)
	p.Badge = strings.TrimSpace(p.Badge)
	p.ReleaseDate = strings.TrimSpace(p.ReleaseDate)
	p.ReleaseAt = strings.TrimSpace(p.ReleaseAt)
	p.AccessTier = strings.ToLower(strings.TrimSpace(p.AccessTier))
	p.SeasonID = strings.TrimSpace(p.SeasonID)
	p.DownloadURL = strings.TrimSpace(p.DownloadURL)
	p.DownloadFormat = strings.TrimSpace(p.DownloadFormat)
	p.DownloadSHA256 = strings.ToLower(strings.TrimSpace(p.DownloadSHA256))
	p.DownloadKey = strings.TrimSpace(p.DownloadKey)
	p.HostedURL = strings.TrimSpace(p.HostedURL)
	p.HostedProvider = strings.TrimSpace(p.HostedProvider)
	p.Flag = strings.TrimSpace(p.Flag)

	switch {
	case !slugPattern.MatchString(p.Slug):
		return store.AdminLabInput{}, "Slug must be 2–81 lowercase letters, digits or hyphens and start with a letter or digit."
	case p.Title == "":
		return store.AdminLabInput{}, "Title is required."
	case len(p.Title) > 140:
		return store.AdminLabInput{}, "Title must be 140 characters or fewer."
	case len(p.Tagline) > 240:
		return store.AdminLabInput{}, "Tagline must be 240 characters or fewer."
	case len(p.Description) > 20000:
		return store.AdminLabInput{}, "Description is too long."
	case len(p.Narrative) > 4000:
		return store.AdminLabInput{}, "Narrative must be 4000 characters or fewer."
	case len(p.Objective) > 800:
		return store.AdminLabInput{}, "Objective must be 800 characters or fewer."
	case len(p.Thumbnail) > 2048:
		return store.AdminLabInput{}, "Thumbnail URL must be 2048 characters or fewer."
	case p.Thumbnail != "" && !isThumbnailURL(p.Thumbnail):
		return store.AdminLabInput{}, "Thumbnail must be an http(s) URL or a site path starting with /."
	case !validTypes[p.LabType]:
		return store.AdminLabInput{}, "Delivery must be download, hosted or challenge."
	case !validDiffs[p.Difficulty]:
		return store.AdminLabInput{}, "Choose a valid difficulty."
	case !validOS[p.OS]:
		return store.AdminLabInput{}, "Choose a valid platform."
	case len(p.Category) > 80:
		return store.AdminLabInput{}, "Category must be 80 characters or fewer."
	case p.Points < 0 || p.Points > 100000:
		return store.AdminLabInput{}, "Points must be between 0 and 100000."
	case p.Rating < 0 || p.Rating > 5:
		return store.AdminLabInput{}, "Rating must be between 0 and 5."
	case len(p.Badge) > 40:
		return store.AdminLabInput{}, "Badge must be 40 characters or fewer."
	case p.AccessTier != "" && p.AccessTier != "free" && p.AccessTier != "premium":
		return store.AdminLabInput{}, "Access must be free or premium."
	case p.SeasonID != "" && !uuidPattern.MatchString(p.SeasonID):
		return store.AdminLabInput{}, "Choose a valid season."
	case p.DownloadSizeMB < 0 || p.DownloadSizeMB > 1048576:
		return store.AdminLabInput{}, "Download size is out of range."
	case len(p.DownloadSHA256) > 128:
		return store.AdminLabInput{}, "Checksum is too long."
	case p.DownloadKey != "" && !payloadKeyPattern.MatchString(p.DownloadKey):
		return store.AdminLabInput{}, "The uploaded payload reference is invalid. Upload the file again."
	case p.DownloadKey != "" && p.DownloadURL != "":
		return store.AdminLabInput{}, "Choose either an uploaded payload or an external download URL, not both."
	case p.Flag != "" && len(p.Flag) > 200:
		return store.AdminLabInput{}, "Flag must be 200 characters or fewer."
	case p.UserFlag != "" && len(p.UserFlag) > 200:
		return store.AdminLabInput{}, "User flag must be 200 characters or fewer."
	case p.RootFlag != "" && len(p.RootFlag) > 200:
		return store.AdminLabInput{}, "Root flag must be 200 characters or fewer."
	}

	if p.AccessTier == "" {
		p.AccessTier = "free"
	}

	if p.ReleaseDate == "" {
		p.ReleaseDate = time.Now().UTC().Format("2006-01-02")
	}
	if _, err := time.Parse("2006-01-02", p.ReleaseDate); err != nil {
		return store.AdminLabInput{}, "Release date must use the YYYY-MM-DD format."
	}

	// releaseAt is the authoritative timestamp: paid subscribers get access
	// from this moment, free accounts after the season's early window. Accept
	// RFC3339 from the browser and a naive YYYY-MM-DDTHH:MM as a fallback.
	releaseAt := time.Time{}
	if p.ReleaseAt != "" {
		parsed, err := time.Parse(time.RFC3339, p.ReleaseAt)
		if err != nil {
			parsed, err = time.Parse("2006-01-02T15:04", p.ReleaseAt)
		}
		if err != nil {
			return store.AdminLabInput{}, "Release time must be an RFC3339 timestamp."
		}
		releaseAt = parsed.UTC()
	} else {
		parsed, _ := time.Parse("2006-01-02", p.ReleaseDate)
		releaseAt = parsed.UTC()
	}
	p.ReleaseDate = releaseAt.Format("2006-01-02")

	// category was free text historically; the standard fixes it to four
	// canonical domains so the catalog filters stay meaningful.
	switch strings.ToLower(p.Category) {
	case "":
		p.Category = "Web"
	case "web":
		p.Category = "Web"
	case "network":
		p.Category = "Network"
	case "linux":
		p.Category = "Linux"
	case "windows":
		p.Category = "Windows"
	default:
		return store.AdminLabInput{}, "Category must be Web, Network, Linux or Windows."
	}

	switch p.LabType {
	case "download":
		if p.DownloadFormat == "" {
			return store.AdminLabInput{}, "Download format is required (for example OVA or Docker Compose)."
		}
		if isCreate && (p.UserFlag == "" || p.RootFlag == "") {
			return store.AdminLabInput{}, "Download labs need both a user flag and a root flag."
		}
		p.HostedURL, p.HostedProvider = "", ""
		p.Flag = ""
	case "hosted":
		// fly and northflank are session runtimes: the API builds a container
		// per operator, so there is no fixed launch URL and no static flags.
		if !sessionHosted(p.LabType, p.HostedProvider) && !isHTTPURL(p.HostedURL) {
			return store.AdminLabInput{}, "Hosted labs need an http(s) launch URL unless the provider is fly or northflank."
		}
		if isCreate && !sessionHosted(p.LabType, p.HostedProvider) && (p.UserFlag == "" || p.RootFlag == "") {
			return store.AdminLabInput{}, "Hosted labs need both a user flag and a root flag."
		}
		p.DownloadURL, p.DownloadFormat, p.DownloadSizeMB, p.DownloadSHA256 = "", "", 0, ""
		p.DownloadKey = ""
		p.Flag = ""
	case "challenge":
		if isCreate && p.Flag == "" {
			return store.AdminLabInput{}, "A challenge needs a flag on creation."
		}
		p.DownloadURL, p.DownloadFormat, p.DownloadSizeMB, p.DownloadSHA256 = "", "", 0, ""
		p.DownloadKey = ""
		p.HostedURL, p.HostedProvider = "", ""
		p.UserFlag, p.RootFlag = "", ""
	}

	hints := make([]string, 0, len(p.Hints))
	for _, hint := range p.Hints {
		hint = strings.TrimSpace(hint)
		if hint == "" {
			continue
		}
		if len(hint) > 600 {
			return store.AdminLabInput{}, "Each hint must be 600 characters or fewer."
		}
		hints = append(hints, hint)
	}
	if len(hints) > adminMaxHints {
		return store.AdminLabInput{}, "A lab can carry at most 12 hints."
	}

	tracks := make([]string, 0, len(p.Tracks))
	seen := map[string]bool{}
	for _, slug := range p.Tracks {
		slug = strings.TrimSpace(slug)
		if slug == "" || seen[slug] {
			continue
		}
		if !slugPattern.MatchString(slug) {
			return store.AdminLabInput{}, "Invalid track slug."
		}
		seen[slug] = true
		tracks = append(tracks, slug)
	}
	if len(tracks) > adminMaxTracks {
		return store.AdminLabInput{}, "A lab can belong to at most 24 tracks."
	}

	input := store.AdminLabInput{
		Slug:           p.Slug,
		Title:          p.Title,
		Tagline:        p.Tagline,
		Description:    p.Description,
		Narrative:      p.Narrative,
		Objective:      p.Objective,
		Thumbnail:      p.Thumbnail,
		LabType:        p.LabType,
		Difficulty:     p.Difficulty,
		OS:             p.OS,
		Category:       p.Category,
		Points:         p.Points,
		Rating:         p.Rating,
		Badge:          p.Badge,
		ReleaseDate:    p.ReleaseDate,
		ReleaseAt:      releaseAt,
		AccessTier:     p.AccessTier,
		SeasonID:       p.SeasonID,
		Featured:       p.Featured,
		IsActive:       p.IsActive,
		IsDemo:         p.IsDemo,
		PublicOpen:     p.PublicOpen,
		DownloadURL:    p.DownloadURL,
		DownloadFormat: p.DownloadFormat,
		DownloadSizeMB: p.DownloadSizeMB,
		DownloadSHA256: p.DownloadSHA256,
		DownloadKey:    p.DownloadKey,
		HostedURL:      p.HostedURL,
		HostedProvider: p.HostedProvider,
		Hints:          hints,
		Tracks:         tracks,
	}
	if p.Flag != "" {
		input.FlagHash = store.HashFlag(p.Flag)
	}
	if p.UserFlag != "" {
		input.UserFlagHash = store.HashFlag(p.UserFlag)
	}
	if p.RootFlag != "" {
		input.RootFlagHash = store.HashFlag(p.RootFlag)
	}
	return input, ""
}

func isHTTPURL(raw string) bool {
	return strings.HasPrefix(raw, "https://") || strings.HasPrefix(raw, "http://")
}

// sessionHosted reports whether a hosted lab is served by the session
// orchestrator rather than a fixed external URL.
func sessionHosted(labType, provider string) bool {
	return labType == "hosted" && (provider == "fly" || provider == "northflank")
}

// isThumbnailURL accepts an absolute http(s) image link or a site-relative
// path such as /assets/img/bone-vault.webp. Protocol-relative //host and
// traversal paths are rejected.
func isThumbnailURL(raw string) bool {
	if isHTTPURL(raw) {
		return true
	}
	if !strings.HasPrefix(raw, "/") || strings.HasPrefix(raw, "//") {
		return false
	}
	return !strings.Contains(raw, "..")
}

func (a *API) adminFail(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "Lab not found.")
	case errors.Is(err, store.ErrSlugTaken):
		writeError(w, http.StatusConflict, "slug_taken", "That slug is already in use. Pick another.")
	case errors.Is(err, store.ErrFlagRequired):
		writeError(w, http.StatusUnprocessableEntity, "flag_required", "A challenge must have a flag. Enter one to continue.")
	case errors.Is(err, store.ErrFlagsRequired):
		writeError(w, http.StatusUnprocessableEntity, "flags_required", "Hosted and download labs need both a user flag and a root flag.")
	case errors.Is(err, store.ErrInvalidTrack):
		writeError(w, http.StatusUnprocessableEntity, "invalid_track", "One of the selected tracks no longer exists.")
	case errors.Is(err, store.ErrSeasonSlugTaken):
		writeError(w, http.StatusConflict, "season_exists", "That season slug is already in use.")
	default:
		a.fail(w, err)
	}
}
