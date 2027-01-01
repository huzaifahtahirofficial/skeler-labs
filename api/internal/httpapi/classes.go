package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/skelersecurity/skeler-labs/internal/store"
)

type classPayload struct {
	Name        string  `json:"name"`
	Description string  `json:"description"`
	IsActive    *bool   `json:"isActive"`
	AutoRoster  *bool   `json:"autoRoster"`
	TeacherID   *string `json:"teacherId"`
}

type classJoinPayload struct {
	Code string `json:"code"`
}

type classMemberPayload struct {
	Email string `json:"email"`
}

type classLabPayload struct {
	Slug string `json:"slug"`
}

type staffPayload struct {
	Email string `json:"email"`
	Role  string `json:"role"`
}

/* ------------------------------------------------------- classes: dashboards */

func queryOrgKind(r *http.Request) string {
	kind := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("kind")))
	if kind != "company" && kind != "university" {
		return ""
	}
	return kind
}

func queryOrgSlug(r *http.Request) (string, bool) {
	slug := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("org")))
	if slug == "" {
		return "", true
	}
	if !slugPattern.MatchString(slug) {
		return "", false
	}
	return slug, true
}

// handleClassesOrganizations lists the organizations allotted to the signed-in
// account as picker cards. An optional ?kind=company or ?kind=university lets
// the corporate and university launchers show only their own organizations.
func (a *API) handleClassesOrganizations(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	ctx, cancel := a.requestContext(r)
	defer cancel()

	orgs, err := a.store.AccountOrgs(ctx, user.ID, user.Role == "admin", queryOrgKind(r))
	if err != nil {
		a.classFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"orgs": orgs, "total": len(orgs)})
}

// handleClassesDashboard returns the signed-in account's staff and student
// views. Progress is derived from real solves, not stored by hand. An optional
// ?org=<slug> scopes the payload to one allotted organization.
func (a *API) handleClassesDashboard(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	orgSlug, ok := queryOrgSlug(r)
	if !ok {
		writeError(w, http.StatusNotFound, "organization_not_found", "That organization no longer exists.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	dash, err := a.store.ClassDashboard(ctx, user.ID, user.ClientID, user.Role == "admin", orgSlug)
	if err != nil {
		a.classFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, dash)
}

// handleClassesLeaderboard returns members ranked by validated points across
// the classes the signed-in account can see. An optional ?kind=company or
// ?kind=university limits the ranking to batches of that organization kind,
// and ?org=<slug> narrows it to one allotted organization.
func (a *API) handleClassesLeaderboard(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	orgSlug, ok := queryOrgSlug(r)
	if !ok {
		writeError(w, http.StatusNotFound, "organization_not_found", "That organization no longer exists.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	board, err := a.store.ClassLeaderboard(ctx, user.ID, user.Role == "admin", queryOrgKind(r), orgSlug)
	if err != nil {
		a.classFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, board)
}

/* ---------------------------------------------------------- classes: student */

func (a *API) handleJoinClass(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if ok, retry := a.limiter.allow("class-join:"+user.ID, 12, 10*time.Minute); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many join attempts. Try again in a few minutes.")
		return
	}
	var p classJoinPayload
	if !decodeClassBody(w, r, &p) {
		return
	}
	p.Code = strings.TrimSpace(p.Code)
	if p.Code == "" {
		writeError(w, http.StatusUnprocessableEntity, "join_code_required", "Enter the join code your teacher shared.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	class, already, err := a.store.JoinClassByCode(ctx, user.ID, user.ClientID, p.Code)
	if err != nil {
		a.classFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"class":   class,
		"already": already,
		"message": classJoinedMessage(already),
	})
}

func classJoinedMessage(already bool) string {
	if already {
		return "You are already in this batch."
	}
	return "You joined the batch. Your progress updates as you solve assigned labs."
}

func (a *API) handleLeaveClass(w http.ResponseWriter, r *http.Request) {
	access, user, ok := a.classAccess(w, r)
	if !ok {
		return
	}
	if !access.IsMember {
		writeError(w, http.StatusNotFound, "member_not_found", "You are not in this batch.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	if err := a.store.LeaveClass(ctx, access.ClassID, user.ID); err != nil {
		a.classFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"left": true})
}

/* ------------------------------------------------------------ classes: staff */

func (a *API) handleCreateClass(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	var p classPayload
	if !decodeClassBody(w, r, &p) {
		return
	}
	name, description, msg := normalizeClassText(p.Name, p.Description)
	if msg != "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_class", msg)
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	staff, err := a.store.StaffByUser(ctx, user.ID)
	if err != nil {
		a.fail(w, err)
		return
	}
	if staff == nil {
		writeError(w, http.StatusForbidden, "university_staff_required",
			"Only university admins and teachers can create batches.")
		return
	}

	teacherID := user.ID
	if staff.Role == "admin" && p.TeacherID != nil {
		candidate := strings.TrimSpace(*p.TeacherID)
		if candidate != "" && candidate != user.ID {
			if !uuidPattern.MatchString(candidate) {
				writeError(w, http.StatusUnprocessableEntity, "invalid_teacher", "Choose a university teacher or admin as the batch teacher.")
				return
			}
			role, err := a.store.OrgStaffRole(ctx, staff.OrgID, candidate)
			if err != nil {
				a.fail(w, err)
				return
			}
			if role == "" {
				writeError(w, http.StatusUnprocessableEntity, "invalid_teacher", "Choose a university teacher or admin as the batch teacher.")
				return
			}
			teacherID = candidate
		}
	}

	autoRoster := p.AutoRoster != nil && *p.AutoRoster
	summary, err := a.store.CreateClass(ctx, staff.OrgID, user.ID, teacherID, name, description, autoRoster)
	if err != nil {
		a.classFail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, summary)
}

func (a *API) handleUpdateClass(w http.ResponseWriter, r *http.Request) {
	access, user, ok := a.classAccess(w, r)
	if !ok {
		return
	}
	platformAdmin := user.Role == "admin"
	if !access.CanManage(platformAdmin) {
		a.classDenied(w)
		return
	}
	var p classPayload
	if !decodeClassBody(w, r, &p) {
		return
	}
	name, description, msg := normalizeClassText(p.Name, p.Description)
	if msg != "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_class", msg)
		return
	}
	active := access.ClassActive
	if p.IsActive != nil {
		active = *p.IsActive
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	canAssign := platformAdmin || access.IsOrgAdmin
	var teacherID *string
	if p.TeacherID != nil {
		candidate := strings.TrimSpace(*p.TeacherID)
		if candidate != access.TeacherID {
			if !canAssign {
				writeError(w, http.StatusForbidden, "university_admin_required",
					"Only university admins can reassign a batch teacher.")
				return
			}
			if candidate != "" {
				if !uuidPattern.MatchString(candidate) {
					writeError(w, http.StatusUnprocessableEntity, "invalid_teacher", "Choose a university teacher or admin as the batch teacher.")
					return
				}
				role, err := a.store.OrgStaffRole(ctx, access.OrgID, candidate)
				if err != nil {
					a.fail(w, err)
					return
				}
				if role == "" {
					writeError(w, http.StatusUnprocessableEntity, "invalid_teacher", "Choose a university teacher or admin as the batch teacher.")
					return
				}
			}
			teacherID = &candidate
		}
	}

	summary, err := a.store.UpdateClass(ctx, access.ClassID, name, description, active, teacherID, p.AutoRoster)
	if err != nil {
		a.classFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, summary)
}

func (a *API) handleDeleteClass(w http.ResponseWriter, r *http.Request) {
	access, user, ok := a.classAccess(w, r)
	if !ok {
		return
	}
	if !access.CanManage(user.Role == "admin") {
		a.classDenied(w)
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	if err := a.store.DeleteClass(ctx, access.ClassID); err != nil {
		a.classFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

func (a *API) handleRotateClassCode(w http.ResponseWriter, r *http.Request) {
	access, user, ok := a.classAccess(w, r)
	if !ok {
		return
	}
	if !access.CanManage(user.Role == "admin") {
		a.classDenied(w)
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	summary, err := a.store.RotateJoinCode(ctx, access.ClassID)
	if err != nil {
		a.classFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, summary)
}

func (a *API) handleClassDetail(w http.ResponseWriter, r *http.Request) {
	access, user, ok := a.classAccess(w, r)
	if !ok {
		return
	}
	if !access.CanManage(user.Role == "admin") {
		a.classDenied(w)
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	detail, err := a.store.ClassDetail(ctx, access.ClassID)
	if err != nil {
		a.classFail(w, err)
		return
	}
	if access.IsOrgAdmin || user.Role == "admin" {
		detail.Class.MyRole = "admin"
	} else {
		detail.Class.MyRole = "teacher"
	}
	writeJSON(w, http.StatusOK, detail)
}

func (a *API) handleAddClassMember(w http.ResponseWriter, r *http.Request) {
	access, user, ok := a.classAccess(w, r)
	if !ok {
		return
	}
	if !access.CanManage(user.Role == "admin") {
		a.classDenied(w)
		return
	}
	var p classMemberPayload
	if !decodeClassBody(w, r, &p) {
		return
	}
	email := strings.ToLower(strings.TrimSpace(p.Email))
	if !validEmail(email) {
		writeError(w, http.StatusUnprocessableEntity, "invalid_email", "Enter the university email address of the student.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	if err := a.store.AddClassMemberByEmail(ctx, access.ClassID, access.OrgID, email, user.ID); err != nil {
		a.classFail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"added":   true,
		"message": "Student added. Their progress is validated automatically from solved labs.",
	})
}

func (a *API) handleRemoveClassMember(w http.ResponseWriter, r *http.Request) {
	access, user, ok := a.classAccess(w, r)
	if !ok {
		return
	}
	if !access.CanManage(user.Role == "admin") {
		a.classDenied(w)
		return
	}
	memberID := strings.TrimSpace(r.PathValue("userId"))
	if !uuidPattern.MatchString(memberID) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid identifier.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	if err := a.store.RemoveClassMember(ctx, access.ClassID, memberID); err != nil {
		a.classFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"removed": true})
}

func (a *API) handleAddClassLab(w http.ResponseWriter, r *http.Request) {
	access, user, ok := a.classAccess(w, r)
	if !ok {
		return
	}
	if !access.CanManage(user.Role == "admin") {
		a.classDenied(w)
		return
	}
	var p classLabPayload
	if !decodeClassBody(w, r, &p) {
		return
	}
	p.Slug = strings.TrimSpace(p.Slug)
	if p.Slug == "" || len(p.Slug) > 80 {
		writeError(w, http.StatusUnprocessableEntity, "invalid_lab", "Choose a lab to assign.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	if err := a.store.AddClassLab(ctx, access.ClassID, p.Slug); err != nil {
		a.classFail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"added": true})
}

func (a *API) handleRemoveClassLab(w http.ResponseWriter, r *http.Request) {
	access, user, ok := a.classAccess(w, r)
	if !ok {
		return
	}
	if !access.CanManage(user.Role == "admin") {
		a.classDenied(w)
		return
	}
	slug := strings.TrimSpace(r.PathValue("slug"))
	if slug == "" || len(slug) > 80 {
		writeError(w, http.StatusBadRequest, "invalid_slug", "Invalid lab slug.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	if err := a.store.RemoveClassLab(ctx, access.ClassID, slug); err != nil {
		a.classFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"removed": true})
}

/* --------------------------------------------------- organization staff view */

// requireOrgStaff resolves the signed-in account's staff attribute.
func (a *API) orgStaffFrom(w http.ResponseWriter, r *http.Request) (*store.OrgStaff, *store.User, bool) {
	user := userFrom(r)
	ctx, cancel := a.requestContext(r)
	defer cancel()

	staff, err := a.store.StaffByUser(ctx, user.ID)
	if err != nil {
		a.fail(w, err)
		return nil, user, false
	}
	if staff == nil {
		writeError(w, http.StatusForbidden, "university_staff_required",
			"Only university staff can use this panel.")
		return nil, user, false
	}
	return staff, user, true
}

func (a *API) handleOrgStaffList(w http.ResponseWriter, r *http.Request) {
	staff, _, ok := a.orgStaffFrom(w, r)
	if !ok {
		return
	}
	if staff.Role != "admin" {
		writeError(w, http.StatusForbidden, "university_admin_required",
			"Only a university admin can manage staff.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	items, err := a.store.OrgStaffList(ctx, staff.OrgID)
	if err != nil {
		a.classFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "total": len(items)})
}

// handleOrgAccounts searches active accounts on the university's domains by
// email or handle so staff can add students to a class roster.
func (a *API) handleOrgAccounts(w http.ResponseWriter, r *http.Request) {
	staff, _, ok := a.orgStaffFrom(w, r)
	if !ok {
		return
	}
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if utf8.RuneCountInString(query) < 2 {
		writeError(w, http.StatusUnprocessableEntity, "query_too_short",
			"Type at least 2 characters to search university accounts.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	items, err := a.store.OrgAccounts(ctx, staff.OrgID, query, 20)
	if err != nil {
		a.classFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "total": len(items)})
}

func (a *API) handleGrantOrgStaff(w http.ResponseWriter, r *http.Request) {
	staff, user, ok := a.orgStaffFrom(w, r)
	if !ok {
		return
	}
	if staff.Role != "admin" {
		writeError(w, http.StatusForbidden, "university_admin_required",
			"Only a university admin can assign teacher access.")
		return
	}
	var p staffPayload
	if !decodeClassBody(w, r, &p) {
		return
	}
	email := strings.ToLower(strings.TrimSpace(p.Email))
	role := strings.ToLower(strings.TrimSpace(p.Role))
	if role == "" {
		role = "teacher"
	}
	if !validEmail(email) {
		writeError(w, http.StatusUnprocessableEntity, "invalid_email", "Enter the university email address of the account.")
		return
	}
	if role != "teacher" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_role", "University admins can only grant the teacher attribute.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	account, err := a.store.OrgAccountByEmail(ctx, staff.OrgID, email)
	if err != nil {
		a.classFail(w, err)
		return
	}
	member, err := a.store.AddOrgStaff(ctx, staff.OrgID, account.UserID, role, user.ID)
	if err != nil {
		a.classFail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, member)
}

func (a *API) handleRevokeOrgStaff(w http.ResponseWriter, r *http.Request) {
	staff, user, ok := a.orgStaffFrom(w, r)
	if !ok {
		return
	}
	if staff.Role != "admin" {
		writeError(w, http.StatusForbidden, "university_admin_required",
			"Only a university admin can revoke staff access.")
		return
	}
	targetID := strings.TrimSpace(r.PathValue("userId"))
	if !uuidPattern.MatchString(targetID) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid identifier.")
		return
	}
	if targetID == user.ID {
		writeError(w, http.StatusForbidden, "self_removal", "You cannot remove your own admin access.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	targetRole, err := a.store.OrgStaffRole(ctx, staff.OrgID, targetID)
	if err != nil {
		a.classFail(w, err)
		return
	}
	if targetRole == "" {
		writeError(w, http.StatusNotFound, "staff_not_found", "That staff account no longer exists.")
		return
	}
	if targetRole == "admin" {
		writeError(w, http.StatusForbidden, "admin_required",
			"Only the platform team can remove a university admin.")
		return
	}
	if err := a.store.RemoveOrgStaff(ctx, staff.OrgID, targetID, user.ID, false); err != nil {
		a.classFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"removed": true})
}

/* ----------------------------------------------------- admin: org staff mgmt */

func (a *API) handleAdminOrgStaffList(w http.ResponseWriter, r *http.Request) {
	orgID := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(orgID) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid identifier.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	exists, err := a.store.OrganizationExists(ctx, orgID)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	if !exists {
		writeError(w, http.StatusNotFound, "not_found", "That organization no longer exists.")
		return
	}
	items, err := a.store.OrgStaffList(ctx, orgID)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "total": len(items)})
}

func (a *API) handleAdminGrantOrgStaff(w http.ResponseWriter, r *http.Request) {
	orgID := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(orgID) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid identifier.")
		return
	}
	var p staffPayload
	if !decodeClassBody(w, r, &p) {
		return
	}
	email := strings.ToLower(strings.TrimSpace(p.Email))
	role := strings.ToLower(strings.TrimSpace(p.Role))
	if role == "" {
		role = "admin"
	}
	if !validEmail(email) {
		writeError(w, http.StatusUnprocessableEntity, "invalid_email", "Enter the university email address of the account.")
		return
	}
	if role != "admin" && role != "teacher" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_role", "Role must be admin or teacher.")
		return
	}

	grantedBy := ""
	if actor := userFrom(r); actor != nil {
		grantedBy = actor.ID
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	account, err := a.store.OrgAccountByEmail(ctx, orgID, email)
	if err != nil {
		if errors.Is(err, store.ErrNotOrgAccount) {
			writeError(w, http.StatusUnprocessableEntity, "not_university_account",
				"That email is not an active account on this organization's domains.")
			return
		}
		a.adminFail(w, err)
		return
	}
	member, err := a.store.AddOrgStaff(ctx, orgID, account.UserID, role, grantedBy)
	if err != nil {
		if errors.Is(err, store.ErrNotOrgAccount) {
			writeError(w, http.StatusUnprocessableEntity, "not_university_account",
				"That email is not an active account on this organization's domains.")
			return
		}
		if errors.Is(err, store.ErrStaffTaken) {
			writeError(w, http.StatusConflict, "staff_taken",
				"That account already holds a staff role at another organization.")
			return
		}
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, member)
}

func (a *API) handleAdminRevokeOrgStaff(w http.ResponseWriter, r *http.Request) {
	orgID := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(orgID) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid identifier.")
		return
	}
	targetID := strings.TrimSpace(r.PathValue("userId"))
	if !uuidPattern.MatchString(targetID) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid identifier.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	if err := a.store.RemoveOrgStaff(ctx, orgID, targetID, "", true); err != nil {
		if errors.Is(err, store.ErrStaffNotFound) {
			writeError(w, http.StatusNotFound, "staff_not_found", "That staff account no longer exists.")
			return
		}
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"removed": true})
}

/* ------------------------------------------------------------------ helpers */

// classAccess validates the class id path value and loads caller permissions.
func (a *API) classAccess(w http.ResponseWriter, r *http.Request) (store.ClassAccess, *store.User, bool) {
	user := userFrom(r)
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid identifier.")
		return store.ClassAccess{}, user, false
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	access, err := a.store.ClassAccessFor(ctx, id, user.ID)
	if err != nil {
		a.classFail(w, err)
		return store.ClassAccess{}, user, false
	}
	return access, user, true
}

func (a *API) classDenied(w http.ResponseWriter) {
	writeError(w, http.StatusForbidden, "forbidden",
		"You do not have access to manage this batch.")
}

func (a *API) classFail(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, store.ErrClassNotFound):
		writeError(w, http.StatusNotFound, "class_not_found", "That batch no longer exists.")
	case errors.Is(err, store.ErrClassJoinCode):
		writeError(w, http.StatusNotFound, "invalid_join_code", "That join code is not valid. Check the code from your teacher.")
	case errors.Is(err, store.ErrNotOrgAccount):
		writeError(w, http.StatusForbidden, "not_university_account", "This action needs an active account on the university's email domain.")
	case errors.Is(err, store.ErrClassMemberTaken):
		writeError(w, http.StatusConflict, "already_in_class", "That account is already in this batch.")
	case errors.Is(err, store.ErrClassMemberGone):
		writeError(w, http.StatusNotFound, "member_not_found", "That account is not in this batch.")
	case errors.Is(err, store.ErrStaffNotFound):
		writeError(w, http.StatusNotFound, "staff_not_found", "That staff account no longer exists.")
	case errors.Is(err, store.ErrStaffTaken):
		writeError(w, http.StatusConflict, "staff_taken", "That account already holds a staff role at another organization.")
	case errors.Is(err, store.ErrStaffLastAdmin):
		writeError(w, http.StatusConflict, "last_admin", "A university needs at least one admin account.")
	case errors.Is(err, store.ErrClassLabNotFound):
		writeError(w, http.StatusNotFound, "lab_not_found", "That lab is not available for batches.")
	case errors.Is(err, store.ErrClassForbidden):
		writeError(w, http.StatusForbidden, "forbidden", "You do not have access to this batch.")
	case errors.Is(err, store.ErrOrgNotFound):
		writeError(w, http.StatusNotFound, "organization_not_found", "That organization no longer exists.")
	case errors.Is(err, store.ErrOrgForbidden):
		writeError(w, http.StatusForbidden, "organization_forbidden", "That organization is not allotted to your account.")
	default:
		a.fail(w, err)
	}
}

func decodeClassBody(w http.ResponseWriter, r *http.Request, dst any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16*1024))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a valid JSON payload.")
		return false
	}
	return true
}

func normalizeClassText(name, description string) (string, string, string) {
	name = strings.TrimSpace(name)
	description = strings.TrimSpace(description)
	switch {
	case utf8.RuneCountInString(name) < 2 || utf8.RuneCountInString(name) > 120:
		return "", "", "Batch name must be between 2 and 120 characters."
	case utf8.RuneCountInString(description) > 1000:
		return "", "", "Description is limited to 1000 characters."
	}
	return name, description, ""
}
