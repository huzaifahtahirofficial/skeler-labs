// Package httpapi exposes the Skeler Labs JSON API.
package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/config"
	"github.com/skelersecurity/skeler-labs/internal/fly"
	"github.com/skelersecurity/skeler-labs/internal/mailer"
	"github.com/skelersecurity/skeler-labs/internal/northflank"
	"github.com/skelersecurity/skeler-labs/internal/pingram"
	"github.com/skelersecurity/skeler-labs/internal/storage"
	"github.com/skelersecurity/skeler-labs/internal/store"
	"github.com/skelersecurity/skeler-labs/internal/supauth"
	"github.com/skelersecurity/skeler-labs/internal/vpnhub"
)

// API wires the store and configuration into HTTP handlers.
type API struct {
	store     *store.Store
	cfg       config.Config
	limiter   *limiter
	ticketKey []byte
	mailer    *mailer.Sender
	// storage is nil when the R2 credentials are absent. Downloads then fall
	// back to download_url entries only.
	storage *storage.R2
	// fly is the Machines API client for the personal org that hosts free
	// browser Web labs. FlyLabsEnabled is the gate.
	fly *fly.Client
	// flyPaid is the Machines API client for the SkelerSecurity org. VPN labs
	// run here; FlyPaidLabsEnabled is the gate.
	flyPaid *fly.Client
	// northflank is the legacy paid deployment-service client. New sessions
	// never route here; it stays so pre-cutover sessions can be torn down.
	northflank *northflank.Client
	// vpnHub is the control client for the shared WireGuard hub in the
	// SkelerSecurity org. Lab launches fail closed when it is disabled.
	vpnHub *vpnhub.Client
	// pingram delivers phone one-time codes. It is disabled without an API key.
	pingram *pingram.Client
	// supa stores and verifies account credentials in Supabase Auth when the
	// URL and keys are configured; otherwise local bcrypt remains the only check.
	supa *supauth.Client

	// mailDrain is single-flight so concurrent payment submissions do not all
	// run their own delivery pass; mailDrainAgain requests one more pass when a
	// message was queued while the worker was busy.
	mailDrain      atomic.Bool
	mailDrainAgain atomic.Bool

	// labWake nudges the lab worker when a queued session may be promoted.
	labWake chan struct{}
	// labStore overrides the store used by the Fly launch path in tests.
	labStore labLaunchStore

	// vpnDiagMu guards vpnDiagAt, the per-session rate limit for network
	// identity diagnostics.
	vpnDiagMu sync.Mutex
	vpnDiagAt map[string]time.Time
}

// New builds the full middleware chain around the router.
func New(st *store.Store, cfg config.Config) http.Handler {
	payloads, err := storage.NewR2(storage.Config{
		AccountID:       cfg.R2AccountID,
		AccessKeyID:     cfg.R2AccessKeyID,
		SecretAccessKey: cfg.R2SecretAccessKey,
		Bucket:          cfg.R2Bucket,
		Jurisdiction:    cfg.R2Jurisdiction,
	})
	if err != nil {
		slog.Error("payload storage disabled", "err", err)
	}
	if payloads != nil {
		slog.Info("payload storage enabled", "bucket", payloads.Bucket())
	}

	a := &API{
		store:     st,
		cfg:       cfg,
		limiter:   newLimiter(),
		ticketKey: newTicketKey(),
		storage:   payloads,
		labWake:   make(chan struct{}, 1),
		fly:       fly.New(fly.Options{Token: cfg.FlyAPIToken, BaseURL: cfg.FlyAPIBaseURL}),
		flyPaid:   fly.New(fly.Options{Token: cfg.FlyPaidAPIToken, BaseURL: cfg.FlyPaidAPIBaseURL}),
		northflank: northflank.New(northflank.Options{
			APIKey:    cfg.NorthflankAPIKey,
			BaseURL:   cfg.NorthflankAPIBaseURL,
			ProjectID: cfg.NorthflankProjectID,
		}),
		vpnHub: vpnhub.New(vpnhub.Options{
			BaseURL: cfg.VPNHubURL,
			Token:   cfg.VPNHubControlToken,
		}),
		pingram: pingram.New(pingram.Options{
			APIKey:           cfg.PingramAPIKey,
			BaseURL:          cfg.PingramAPIBaseURL,
			NotificationType: cfg.PingramOTPType,
			Sender:           cfg.PingramSender,
		}),
		supa: supauth.New(supauth.Options{
			URL:            cfg.SupabaseURL,
			AnonKey:        cfg.SupabaseAnonKey,
			ServiceRoleKey: cfg.SupabaseServiceRoleKey,
		}),
		mailer: mailer.New(mailer.Options{
			From:        cfg.MailFrom,
			RelayURL:    cfg.MailRelayURL,
			RelaySecret: cfg.MailRelaySecret,
			SMTPHost:    cfg.SMTPHost,
			SMTPPort:    cfg.SMTPPort,
			SMTPUser:    cfg.SMTPUser,
			SMTPPass:    cfg.SMTPPass,
		}),
	}

	if a.supa.Enabled() {
		slog.Info("supabase auth enabled", "url", cfg.SupabaseURL)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /", a.handleRoot)
	mux.HandleFunc("GET /api/ping", a.handlePing)
	mux.HandleFunc("GET /api/health", a.handleHealth)
	mux.HandleFunc("GET /api/stats", a.handleStats)
	mux.HandleFunc("GET /api/labs", a.handleLabs)
	mux.HandleFunc("GET /api/labs/{slug}", a.handleLab)
	mux.HandleFunc("GET /api/labs/{slug}/download", a.handleDownload)
	mux.HandleFunc("POST /api/labs/{slug}/download-ticket", a.requireAuth(a.handleDownloadTicket))
	mux.HandleFunc("POST /api/labs/{slug}/submit", a.requireAuth(a.handleSubmit))
	mux.HandleFunc("POST /api/labs/{slug}/complete", a.requireAuth(a.handleComplete))
	mux.HandleFunc("POST /api/labs/{slug}/rate", a.requireAuth(a.handleRateLab))
	mux.HandleFunc("POST /api/labs/{slug}/session", a.requireAuth(a.handleCreateLabSession))
	// Lab sessions live under their own prefix. "/api/labs/sessions/{id}"
	// overlaps "/api/labs/{slug}/download" (both match
	// "/api/labs/sessions/download"), and net/http panics on ambiguous patterns.
	mux.HandleFunc("GET /api/lab-sessions/{id}", a.requireAuth(a.handleGetLabSession))
	mux.HandleFunc("DELETE /api/lab-sessions/{id}", a.requireAuth(a.handleStopLabSession))
	mux.HandleFunc("GET /api/vpn/profiles", a.requireAuth(a.handleVPNProfiles))
	mux.HandleFunc("GET /api/tracks", a.handleTracks)
	mux.HandleFunc("POST /api/tracks/{slug}/like", a.handleLikeTrack)
	mux.HandleFunc("POST /api/tracks/{slug}/enroll", a.handleEnrollTrack)
	mux.HandleFunc("GET /api/paths", a.handlePaths)
	mux.HandleFunc("POST /api/paths/{slug}/like", a.handleLikePath)
	mux.HandleFunc("POST /api/paths/{slug}/enroll", a.handleEnrollPath)
	mux.HandleFunc("GET /api/recommended", a.handleRecommended)
	mux.HandleFunc("GET /api/months", a.handleMonths)
	mux.HandleFunc("GET /api/roadmap", a.handleRoadmap)
	mux.HandleFunc("GET /api/u/{handle}", a.handlePublicProfile)
	mux.HandleFunc("GET /api/plans", a.handlePlans)
	mux.HandleFunc("GET /api/avatars", a.handleAvatars)
	mux.HandleFunc("GET /api/onboarding", a.handleOnboarding)
	mux.HandleFunc("GET /api/community", a.handleCommunity)
	mux.HandleFunc("GET /api/universities", a.handleUniversities)
	mux.HandleFunc("POST /api/universities/apply", a.handleUniversityApply)
	mux.HandleFunc("GET /api/classes", a.requireAuth(a.handleClassesDashboard))
	mux.HandleFunc("GET /api/classes/orgs", a.requireAuth(a.handleClassesOrganizations))
	mux.HandleFunc("GET /api/classes/leaderboard", a.requireAuth(a.handleClassesLeaderboard))
	mux.HandleFunc("POST /api/classes", a.requireAuth(a.handleCreateClass))
	mux.HandleFunc("POST /api/classes/join", a.requireAuth(a.handleJoinClass))
	mux.HandleFunc("GET /api/classes/{id}", a.requireAuth(a.handleClassDetail))
	mux.HandleFunc("PUT /api/classes/{id}", a.requireAuth(a.handleUpdateClass))
	mux.HandleFunc("DELETE /api/classes/{id}", a.requireAuth(a.handleDeleteClass))
	mux.HandleFunc("POST /api/classes/{id}/code", a.requireAuth(a.handleRotateClassCode))
	mux.HandleFunc("POST /api/classes/{id}/members", a.requireAuth(a.handleAddClassMember))
	mux.HandleFunc("DELETE /api/classes/{id}/members/{userId}", a.requireAuth(a.handleRemoveClassMember))
	mux.HandleFunc("POST /api/classes/{id}/labs", a.requireAuth(a.handleAddClassLab))
	mux.HandleFunc("DELETE /api/classes/{id}/labs/{slug}", a.requireAuth(a.handleRemoveClassLab))
	mux.HandleFunc("POST /api/classes/{id}/leave", a.requireAuth(a.handleLeaveClass))
	mux.HandleFunc("GET /api/org/staff", a.requireAuth(a.handleOrgStaffList))
	mux.HandleFunc("GET /api/org/accounts", a.requireAuth(a.handleOrgAccounts))
	mux.HandleFunc("POST /api/org/staff", a.requireAuth(a.handleGrantOrgStaff))
	mux.HandleFunc("DELETE /api/org/staff/{userId}", a.requireAuth(a.handleRevokeOrgStaff))
	mux.HandleFunc("GET /api/hunts", a.handleHunts)
	mux.HandleFunc("GET /api/hunts/certificate/{code}", a.handleHuntCertificate)
	mux.HandleFunc("GET /api/hunts/seats", a.requireAuth(a.handleMyHuntSeats))
	mux.HandleFunc("POST /api/hunts/events/{id}/seats", a.requireAuth(a.handleCreateHuntSeat))
	mux.HandleFunc("POST /api/trust/apply", a.requireAuth(a.handleTrustApply))
	mux.HandleFunc("GET /api/trust/application", a.requireAuth(a.handleMyTrustApplication))
	mux.HandleFunc("POST /api/upgrade/discount", a.handleQuoteDiscount)
	mux.HandleFunc("POST /api/upgrade/voucher", a.requireAuth(a.handleRedeemVoucher))
	mux.HandleFunc("POST /api/upgrade/payment", a.requireAuth(a.handleCreatePayment))
	mux.HandleFunc("GET /api/upgrade/payments", a.requireAuth(a.handleUserPayments))
	mux.HandleFunc("POST /api/subscription/request-upgrade", a.requireAuth(a.handleRequestUpgrade))
	mux.HandleFunc("GET /api/subscription/requests", a.requireAuth(a.handleMyUpgradeRequests))
	mux.HandleFunc("GET /api/subscription/squad-invites", a.requireAuth(a.handleSquadInvites))
	mux.HandleFunc("GET /api/profile", a.requireAuth(a.handleProfile))
	mux.HandleFunc("GET /api/leaderboard", a.handleLeaderboard)
	mux.HandleFunc("GET /api/ranks", a.handleRanks)

	mux.HandleFunc("GET /api/exams", a.handleExams)
	mux.HandleFunc("POST /api/exams/voucher", a.requireAuth(a.handleRedeemExamVoucher))
	mux.HandleFunc("POST /api/exams/{slug}/enroll", a.requireAuth(a.handleCreateExamEnrollment))
	mux.HandleFunc("GET /api/exams/enrollments", a.requireAuth(a.handleMyExamEnrollments))
	mux.HandleFunc("POST /api/exams/enrollments/{id}/start", a.requireAuth(a.handleStartExamEnrollment))
	mux.HandleFunc("POST /api/exams/enrollments/{id}/machines/{machineId}/start", a.requireAuth(a.handleStartExamMachine))
	mux.HandleFunc("POST /api/exams/enrollments/{id}/machines/{machineId}/stop", a.requireAuth(a.handleStopExamMachine))
	mux.HandleFunc("POST /api/exams/enrollments/{id}/flags", a.requireAuth(a.handleSubmitExamFlags))
	mux.HandleFunc("POST /api/exams/enrollments/{id}/report", a.requireAuth(a.handleSubmitExamReport))
	mux.HandleFunc("GET /api/exams/enrollments/{id}/report", a.requireAuth(a.handleDownloadExamReport))

	mux.HandleFunc("POST /api/auth/register", a.handleRegister)
	mux.HandleFunc("POST /api/auth/login", a.handleLogin)
	mux.HandleFunc("GET /api/auth/google/start", a.handleGoogleStart)
	mux.HandleFunc("POST /api/auth/google", a.handleGoogleAuth)
	mux.HandleFunc("POST /api/auth/logout", a.handleLogout)
	mux.HandleFunc("GET /api/auth/me", a.handleMe)
	mux.HandleFunc("POST /api/auth/send-otp", a.requireAuth(a.handleSendOTP))
	mux.HandleFunc("POST /api/auth/verify-otp", a.requireAuth(a.handleVerifyOTP))
	mux.HandleFunc("PATCH /api/auth/profile", a.requireAuth(a.handleUpdateProfile))
	mux.HandleFunc("PATCH /api/auth/profile/avatar", a.requireAuth(a.handleUpdateAvatar))
	mux.HandleFunc("POST /api/auth/password", a.requireAuth(a.handleChangePassword))
	mux.HandleFunc("POST /api/auth/password/forgot", a.handleForgotPassword)
	mux.HandleFunc("POST /api/auth/password/reset", a.handleResetPassword)
	mux.HandleFunc("POST /api/auth/verify-email", a.handleVerifyEmail)
	mux.HandleFunc("POST /api/auth/verification/resend", a.requireAuth(a.handleResendVerification))

	mux.HandleFunc("GET /api/admin/session", a.requireAdmin(a.handleAdminSession))
	mux.HandleFunc("GET /api/admin/settings", a.requireAdmin(a.handleAdminSettings))
	mux.HandleFunc("POST /api/admin/settings/event-override", a.requireAdmin(a.handleAdminEventOverride))
	mux.HandleFunc("GET /api/admin/labs", a.requireAdmin(a.handleAdminLabs))
	mux.HandleFunc("POST /api/admin/labs", a.requireAdmin(a.handleAdminCreateLab))
	mux.HandleFunc("PUT /api/admin/labs/{id}", a.requireAdmin(a.handleAdminUpdateLab))
	mux.HandleFunc("DELETE /api/admin/labs/{id}", a.requireAdmin(a.handleAdminDeleteLab))
	mux.HandleFunc("GET /api/admin/users", a.requireAdmin(a.handleAdminUsers))
	mux.HandleFunc("PATCH /api/admin/users/{id}", a.requireAdmin(a.handleAdminUpdateUser))

	mux.HandleFunc("GET /api/admin/plans", a.requireAdmin(a.handleAdminPlans))
	mux.HandleFunc("PUT /api/admin/plans/{slug}", a.requireAdmin(a.handleAdminUpdatePlan))
	mux.HandleFunc("GET /api/admin/subscriptions", a.requireAdmin(a.handleAdminSubscriptions))
	mux.HandleFunc("POST /api/admin/subscriptions", a.requireAdmin(a.handleAdminGrantSubscription))
	mux.HandleFunc("DELETE /api/admin/subscriptions/{id}", a.requireAdmin(a.handleAdminRevokeSubscription))

	mux.HandleFunc("GET /api/admin/vouchers", a.requireAdmin(a.handleAdminVouchers))
	mux.HandleFunc("POST /api/admin/vouchers", a.requireAdmin(a.handleAdminCreateVoucher))
	mux.HandleFunc("PATCH /api/admin/vouchers/{id}", a.requireAdmin(a.handleAdminUpdateVoucher))
	mux.HandleFunc("DELETE /api/admin/vouchers/{id}", a.requireAdmin(a.handleAdminDeleteVoucher))

	mux.HandleFunc("GET /api/admin/discounts", a.requireAdmin(a.handleAdminDiscounts))
	mux.HandleFunc("POST /api/admin/discounts", a.requireAdmin(a.handleAdminCreateDiscount))
	mux.HandleFunc("PATCH /api/admin/discounts/{id}", a.requireAdmin(a.handleAdminUpdateDiscount))
	mux.HandleFunc("DELETE /api/admin/discounts/{id}", a.requireAdmin(a.handleAdminDeleteDiscount))

	mux.HandleFunc("GET /api/admin/payments", a.requireAdmin(a.handleAdminPayments))
	mux.HandleFunc("POST /api/admin/payments/purge", a.requireMaintenance(a.handleAdminPurgePayments))
	mux.HandleFunc("POST /api/admin/mail/drain", a.requireMaintenance(a.handleAdminMailDrain))
	mux.HandleFunc("GET /api/admin/payments/{id}/image", a.requireAdmin(a.handleAdminPaymentImage))
	mux.HandleFunc("POST /api/admin/payments/{id}/approve", a.requireAdmin(a.handleAdminApprovePayment))
	mux.HandleFunc("POST /api/admin/payments/{id}/reject", a.requireAdmin(a.handleAdminRejectPayment))

	mux.HandleFunc("GET /api/admin/subscription-requests", a.requireAdmin(a.handleAdminSubscriptionRequests))
	mux.HandleFunc("GET /api/admin/subscription-requests/{id}/image", a.requireAdmin(a.handleAdminSubscriptionImage))
	mux.HandleFunc("POST /api/admin/approve-upgrade", a.requireAdmin(a.handleAdminApproveUpgrade))
	mux.HandleFunc("POST /api/admin/subscription-requests/{id}/reject", a.requireAdmin(a.handleAdminRejectUpgrade))

	mux.HandleFunc("GET /api/admin/avatars", a.requireAdmin(a.handleAdminAvatars))
	mux.HandleFunc("POST /api/admin/avatars", a.requireAdmin(a.handleAdminCreateAvatar))
	mux.HandleFunc("PUT /api/admin/avatars/{id}", a.requireAdmin(a.handleAdminUpdateAvatar))
	mux.HandleFunc("DELETE /api/admin/avatars/{id}", a.requireAdmin(a.handleAdminDeleteAvatar))

	mux.HandleFunc("GET /api/admin/ranks", a.requireAdmin(a.handleRanks))
	mux.HandleFunc("PUT /api/admin/ranks/{rank}", a.requireAdmin(a.handleAdminSetRankIcon))
	mux.HandleFunc("DELETE /api/admin/ranks/{rank}", a.requireAdmin(a.handleAdminClearRankIcon))

	mux.HandleFunc("GET /api/admin/storage", a.requireAdmin(a.handleAdminStorage))
	mux.HandleFunc("POST /api/admin/storage/presign", a.requireAdmin(a.handleAdminPresignUpload))
	mux.HandleFunc("GET /api/admin/labs/{slug}/payload", a.requireAdmin(a.handleAdminPayloadDownload))

	mux.HandleFunc("GET /api/admin/onboarding", a.requireAdmin(a.handleAdminOnboarding))
	mux.HandleFunc("POST /api/admin/onboarding", a.requireAdmin(a.handleAdminCreateOnboarding))
	mux.HandleFunc("PUT /api/admin/onboarding/{id}", a.requireAdmin(a.handleAdminUpdateOnboarding))
	mux.HandleFunc("DELETE /api/admin/onboarding/{id}", a.requireAdmin(a.handleAdminDeleteOnboarding))
	mux.HandleFunc("POST /api/admin/onboarding/{id}/move", a.requireAdmin(a.handleAdminMoveOnboarding))

	mux.HandleFunc("GET /api/admin/community", a.requireAdmin(a.handleAdminCommunity))
	mux.HandleFunc("PUT /api/admin/community", a.requireAdmin(a.handleAdminCommunityUpdate))

	mux.HandleFunc("GET /api/admin/organizations", a.requireAdmin(a.handleAdminOrganizations))
	mux.HandleFunc("POST /api/admin/organizations", a.requireAdmin(a.handleAdminCreateOrganization))
	mux.HandleFunc("PUT /api/admin/organizations/{id}", a.requireAdmin(a.handleAdminUpdateOrganization))
	mux.HandleFunc("DELETE /api/admin/organizations/{id}", a.requireAdmin(a.handleAdminDeleteOrganization))
	mux.HandleFunc("GET /api/admin/organizations/{id}/staff", a.requireAdmin(a.handleAdminOrgStaffList))
	mux.HandleFunc("POST /api/admin/organizations/{id}/staff", a.requireAdmin(a.handleAdminGrantOrgStaff))
	mux.HandleFunc("DELETE /api/admin/organizations/{id}/staff/{userId}", a.requireAdmin(a.handleAdminRevokeOrgStaff))
	mux.HandleFunc("GET /api/admin/organization-applications", a.requireAdmin(a.handleAdminOrganizationApplications))
	mux.HandleFunc("PATCH /api/admin/organization-applications/{id}", a.requireAdmin(a.handleAdminOrganizationApplicationStatus))
	mux.HandleFunc("POST /api/admin/organization-applications/{id}/approve", a.requireAdmin(a.handleAdminApproveOrganizationApplication))
	mux.HandleFunc("DELETE /api/admin/organization-applications/{id}", a.requireAdmin(a.handleAdminDeleteOrganizationApplication))

	mux.HandleFunc("GET /api/admin/hunts", a.requireAdmin(a.handleAdminHunts))
	mux.HandleFunc("POST /api/admin/hunts", a.requireAdmin(a.handleAdminCreateHunt))
	mux.HandleFunc("PUT /api/admin/hunts/{id}", a.requireAdmin(a.handleAdminUpdateHunt))
	mux.HandleFunc("DELETE /api/admin/hunts/{id}", a.requireAdmin(a.handleAdminDeleteHunt))
	mux.HandleFunc("GET /api/admin/hunt-seats", a.requireAdmin(a.handleAdminHuntSeats))
	mux.HandleFunc("POST /api/admin/hunt-seats/purge", a.requireMaintenance(a.handleAdminPurgeHuntSeats))
	mux.HandleFunc("GET /api/admin/hunt-seats/{id}/receipt", a.requireAdmin(a.handleAdminHuntReceipt))
	mux.HandleFunc("POST /api/admin/hunt-seats/{id}/approve", a.requireAdmin(a.handleAdminApproveHuntSeat))
	mux.HandleFunc("POST /api/admin/hunt-seats/{id}/reject", a.requireAdmin(a.handleAdminRejectHuntSeat))

	mux.HandleFunc("GET /api/admin/trust-applications", a.requireAdmin(a.handleAdminTrustApplications))
	mux.HandleFunc("POST /api/admin/trust-applications/{id}/approve", a.requireAdmin(a.handleAdminApproveTrustApplication))
	mux.HandleFunc("POST /api/admin/trust-applications/{id}/reject", a.requireAdmin(a.handleAdminRejectTrustApplication))

	mux.HandleFunc("GET /api/admin/tracks", a.requireAdmin(a.handleAdminTracks))
	mux.HandleFunc("POST /api/admin/tracks", a.requireAdmin(a.handleAdminCreateTrack))
	mux.HandleFunc("PUT /api/admin/tracks/{id}", a.requireAdmin(a.handleAdminUpdateTrack))
	mux.HandleFunc("DELETE /api/admin/tracks/{id}", a.requireAdmin(a.handleAdminDeleteTrack))

	mux.HandleFunc("GET /api/admin/paths", a.requireAdmin(a.handleAdminPaths))
	mux.HandleFunc("POST /api/admin/paths", a.requireAdmin(a.handleAdminCreatePath))
	mux.HandleFunc("PUT /api/admin/paths/{id}", a.requireAdmin(a.handleAdminUpdatePath))
	mux.HandleFunc("DELETE /api/admin/paths/{id}", a.requireAdmin(a.handleAdminDeletePath))

	mux.HandleFunc("GET /api/admin/recommended", a.requireAdmin(a.handleAdminRecommended))
	mux.HandleFunc("POST /api/admin/recommended", a.requireAdmin(a.handleAdminCreateRecommended))
	mux.HandleFunc("PUT /api/admin/recommended/{id}", a.requireAdmin(a.handleAdminUpdateRecommended))
	mux.HandleFunc("DELETE /api/admin/recommended/{id}", a.requireAdmin(a.handleAdminDeleteRecommended))

	mux.HandleFunc("GET /api/admin/exams", a.requireAdmin(a.handleAdminExams))
	mux.HandleFunc("POST /api/admin/exams", a.requireAdmin(a.handleAdminCreateExam))
	mux.HandleFunc("POST /api/admin/exams/purge", a.requireMaintenance(a.handleAdminPurgeExams))
	mux.HandleFunc("PUT /api/admin/exams/{id}", a.requireAdmin(a.handleAdminUpdateExam))
	mux.HandleFunc("DELETE /api/admin/exams/{id}", a.requireAdmin(a.handleAdminDeleteExam))
	mux.HandleFunc("POST /api/admin/exams/{id}/machines", a.requireAdmin(a.handleAdminAddExamMachine))
	mux.HandleFunc("DELETE /api/admin/exams/{id}/machines/{machineId}", a.requireAdmin(a.handleAdminRemoveExamMachine))
	mux.HandleFunc("POST /api/admin/exams/{id}/machines/{machineId}/start", a.requireAdmin(a.handleAdminStartExamMachineTest))
	mux.HandleFunc("POST /api/admin/exams/{id}/machines/{machineId}/stop", a.requireAdmin(a.handleAdminStopExamMachineTest))
	mux.HandleFunc("GET /api/admin/vpn/profile", a.requireAdmin(a.handleAdminVPNProfile))
	mux.HandleFunc("GET /api/admin/exam-labs", a.requireAdmin(a.handleAdminExamLabs))
	mux.HandleFunc("GET /api/admin/exam-paths", a.requireAdmin(a.handleAdminExamPaths))
	mux.HandleFunc("GET /api/admin/exam-vouchers", a.requireAdmin(a.handleAdminExamVouchers))
	mux.HandleFunc("POST /api/admin/exam-vouchers", a.requireAdmin(a.handleAdminCreateExamVoucher))
	mux.HandleFunc("PATCH /api/admin/exam-vouchers/{id}", a.requireAdmin(a.handleAdminUpdateExamVoucher))
	mux.HandleFunc("DELETE /api/admin/exam-vouchers/{id}", a.requireAdmin(a.handleAdminDeleteExamVoucher))
	mux.HandleFunc("GET /api/admin/exam-enrollments", a.requireAdmin(a.handleAdminExamEnrollments))
	mux.HandleFunc("GET /api/admin/exam-enrollments/{id}/receipt", a.requireAdmin(a.handleAdminExamReceipt))
	mux.HandleFunc("GET /api/admin/exam-enrollments/{id}/report", a.requireAdmin(a.handleAdminExamReport))
	mux.HandleFunc("POST /api/admin/exam-enrollments/{id}/approve", a.requireAdmin(a.handleAdminApproveExamEnrollment))
	mux.HandleFunc("POST /api/admin/exam-enrollments/{id}/reject", a.requireAdmin(a.handleAdminRejectExamEnrollment))
	mux.HandleFunc("POST /api/admin/exam-enrollments/{id}/machines/{machineId}/start", a.requireAdmin(a.handleAdminStartExamMachine))
	mux.HandleFunc("POST /api/admin/exam-enrollments/{id}/machines/{machineId}/stop", a.requireAdmin(a.handleAdminStopExamMachine))

	// Flush payment mail left over from a previous process before new requests
	// arrive; the worker is a no-op when the outbox is empty.
	go a.drainMailQueue(context.Background())

	flyLabs := cfg.FlyLabsEnabled() && a.fly.Enabled()
	flyPaidLabs := cfg.FlyPaidLabsEnabled() && a.flyPaid.Enabled()
	northflankLabs := cfg.NorthflankLabsEnabled() && a.northflank.Enabled()
	if flyLabs || flyPaidLabs || northflankLabs {
		slog.Info("lab hosting enabled",
			"fly_slots", cfg.FlyLabSlots, "fly_region", cfg.FlyLabRegion,
			"fly_ttl", cfg.FlyLabTTL.String(), "fly_image", cfg.FlyLabImage,
			"fly_memory_mb", cfg.FlyLabMemoryMB,
			"fly_paid_slots", cfg.FlyPaidLabSlots, "fly_paid_region", cfg.FlyPaidLabRegion,
			"fly_paid_ttl", cfg.FlyPaidLabTTL.String(), "fly_paid_image", cfg.FlyPaidImage(),
			"fly_paid_memory_mb", cfg.FlyPaidLabMemoryMB,
			"northflank_legacy", cfg.NorthflankProjectID,
			"vpn_hub", cfg.VPNHubEnabled() && a.vpnHub.Enabled(),
			"monthly_lab_quota", time.Duration(cfg.MonthlyLabQuotaSeconds)*time.Second)
		go a.runLabWorkers(context.Background())
	} else if cfg.FlyAPIToken != "" || cfg.FlyLabImage != "" || len(cfg.FlyLabSlots) > 0 ||
		cfg.FlyPaidAPIToken != "" || cfg.FlyPaidLabImage != "" || len(cfg.FlyPaidLabSlots) > 0 ||
		cfg.NorthflankAPIKey != "" || cfg.NorthflankProjectID != "" {
		slog.Warn("lab hosting disabled: configure the free Fly pool (FLY_API_TOKEN, FLY_LAB_IMAGE, FLY_LAB_SLOTS) and/or the paid Fly pool (FLY_PAID_API_TOKEN, FLY_PAID_LAB_IMAGE, FLY_PAID_LAB_SLOTS)")
	}

	return a.recoverer(a.logger(cors(cfg.AllowedOrigins, a.withAuth(mux))))
}

var (
	clientIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{8,64}$`)
	slugPattern     = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,80}$`)
	monthPattern    = regexp.MustCompile(`^\d{4}-(0[1-9]|1[0-2])$`)
)

var (
	validTypes = map[string]bool{"download": true, "hosted": true, "challenge": true}
	validDiffs = map[string]bool{"easy": true, "medium": true, "hard": true}
	validOS    = map[string]bool{"web": true, "linux": true, "windows": true, "android": true, "network": true, "multi": true}
	validSort  = map[string]bool{"newest": true, "points": true, "rating": true, "az": true}
)

// canonicalCategory maps input onto the fixed lab category list. The second
// return is false when the value is not a known category.
func canonicalCategory(raw string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "web":
		return "Web", true
	case "network":
		return "Network", true
	case "linux":
		return "Linux", true
	case "windows":
		return "Windows", true
	case "advance", "advance labs", "advance-labs":
		return "Advance Labs", true
	case "enterprise", "enterprise environments", "enterprise-environments":
		return "Enterprise Environments", true
	case "exam", "exams", "exam labs", "exam-labs":
		return "Exam Labs", true
	default:
		return "", false
	}
}

func (a *API) handleRoot(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" {
		writeError(w, http.StatusNotFound, "not_found", "Unknown endpoint.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"service": "Skeler Labs API",
		"version": a.cfg.Version,
		"status":  "operational",
		"endpoints": []string{
			"GET /api/ping",
			"GET /api/health",
			"GET /api/stats",
			"GET /api/labs",
			"GET /api/labs/{slug}",
			"GET /api/labs/{slug}/download",
			"POST /api/labs/{slug}/download-ticket (bearer)",
			"GET /api/tracks",
			"POST /api/tracks/{slug}/like (client)",
			"POST /api/tracks/{slug}/enroll (client)",
			"GET /api/paths",
			"POST /api/paths/{slug}/like (client)",
			"POST /api/paths/{slug}/enroll (client)",
			"GET /api/recommended",
			"GET /api/months",
			"GET /api/roadmap",
			"GET /api/u/{handle}",
			"GET /api/plans",
			"GET /api/avatars",
			"GET /api/onboarding",
			"POST /api/upgrade/discount",
			"POST /api/upgrade/voucher (bearer)",
			"POST /api/upgrade/payment (bearer, multipart)",
			"GET /api/upgrade/payments (bearer)",
			"POST /api/auth/register",
			"POST /api/auth/login",
			"GET /api/auth/google/start (google oauth)",
			"POST /api/auth/google",
			"POST /api/auth/logout",
			"GET /api/auth/me",
			"PATCH /api/auth/profile (bearer)",
			"PATCH /api/auth/profile/avatar (bearer)",
			"POST /api/auth/password (bearer)",
			"POST /api/auth/verify-email",
			"POST /api/auth/verification/resend (bearer)",
			"POST /api/auth/send-otp (bearer)",
			"POST /api/auth/verify-otp (bearer)",
			"POST /api/subscription/request-upgrade (bearer)",
			"GET /api/subscription/requests (bearer)",
			"GET /api/subscription/squad-invites (bearer)",
			"GET /api/profile (bearer)",
			"GET /api/leaderboard",
			"GET /api/ranks",
			"GET /api/exams",
			"POST /api/exams/voucher (bearer)",
			"POST /api/exams/{slug}/enroll (bearer)",
			"GET /api/exams/enrollments (bearer)",
			"POST /api/exams/enrollments/{id}/start (bearer)",
			"POST /api/exams/enrollments/{id}/machines/{machineId}/start (bearer)",
			"POST /api/exams/enrollments/{id}/machines/{machineId}/stop (bearer)",
			"POST /api/exams/enrollments/{id}/flags (bearer)",
			"POST /api/exams/enrollments/{id}/report (bearer)",
			"GET /api/exams/enrollments/{id}/report (bearer)",
			"POST /api/labs/{slug}/submit (bearer)",
			"POST /api/labs/{slug}/complete (bearer)",
			"POST /api/labs/{slug}/rate (bearer)",
			"POST /api/labs/{slug}/session (bearer)",
			"GET /api/lab-sessions/{id} (bearer)",
			"DELETE /api/lab-sessions/{id} (bearer)",
			"GET /api/community",
			"GET /api/universities",
			"POST /api/universities/apply",
			"GET /api/classes (bearer)",
			"GET /api/classes/orgs (bearer)",
			"GET /api/classes/leaderboard (bearer)",
			"POST /api/classes (bearer)",
			"POST /api/classes/join (bearer)",
			"GET /api/classes/{id} (bearer)",
			"PUT /api/classes/{id} (bearer)",
			"DELETE /api/classes/{id} (bearer)",
			"POST /api/classes/{id}/code (bearer)",
			"POST /api/classes/{id}/members (bearer)",
			"DELETE /api/classes/{id}/members/{userId} (bearer)",
			"POST /api/classes/{id}/labs (bearer)",
			"DELETE /api/classes/{id}/labs/{slug} (bearer)",
			"POST /api/classes/{id}/leave (bearer)",
			"GET /api/org/staff (bearer)",
			"GET /api/org/accounts (bearer)",
			"POST /api/org/staff (bearer)",
			"DELETE /api/org/staff/{userId} (bearer)",
			"GET /api/admin/users (admin)",
			"PATCH /api/admin/users/{id} (admin)",
			"GET /api/admin/session (bearer)",
			"GET /api/admin/settings (bearer)",
			"POST /api/admin/settings (bearer)",
			"GET /api/admin/labs (bearer)",
			"POST /api/admin/labs (bearer)",
			"PUT /api/admin/labs/{id} (bearer)",
			"DELETE /api/admin/labs/{id} (bearer)",
			"GET /api/admin/plans (bearer)",
			"PUT /api/admin/plans/{slug} (bearer)",
			"GET /api/admin/subscriptions (bearer)",
			"POST /api/admin/subscriptions (bearer)",
			"DELETE /api/admin/subscriptions/{id} (bearer)",
			"GET /api/admin/vouchers (bearer)",
			"POST /api/admin/vouchers (bearer)",
			"PATCH /api/admin/vouchers/{id} (bearer)",
			"DELETE /api/admin/vouchers/{id} (bearer)",
			"GET /api/admin/discounts (bearer)",
			"POST /api/admin/discounts (bearer)",
			"PATCH /api/admin/discounts/{id} (bearer)",
			"DELETE /api/admin/discounts/{id} (bearer)",
			"GET /api/admin/payments (bearer)",
			"POST /api/admin/payments/purge (bearer)",
			"POST /api/admin/mail/drain (bearer)",
			"GET /api/admin/payments/{id}/image (bearer)",
			"POST /api/admin/payments/{id}/approve (bearer)",
			"POST /api/admin/payments/{id}/reject (bearer)",
			"GET /api/admin/subscription-requests (bearer)",
			"GET /api/admin/subscription-requests/{id}/image (bearer)",
			"POST /api/admin/approve-upgrade (bearer)",
			"POST /api/admin/subscription-requests/{id}/reject (bearer)",
			"GET /api/admin/avatars (bearer)",
			"POST /api/admin/avatars (bearer)",
			"PUT /api/admin/avatars/{id} (bearer)",
			"DELETE /api/admin/avatars/{id} (bearer)",
			"GET /api/admin/ranks (bearer)",
			"PUT /api/admin/ranks/{rank} (bearer)",
			"DELETE /api/admin/ranks/{rank} (bearer)",
			"GET /api/admin/storage (bearer)",
			"POST /api/admin/storage/presign (bearer)",
			"GET /api/admin/labs/{slug}/payload (bearer)",
			"GET /api/admin/onboarding (bearer)",
			"POST /api/admin/onboarding (bearer)",
			"PUT /api/admin/onboarding/{id} (bearer)",
			"DELETE /api/admin/onboarding/{id} (bearer)",
			"POST /api/admin/onboarding/{id}/move (bearer)",
			"GET /api/admin/community (bearer)",
			"PUT /api/admin/community (bearer)",
			"GET /api/admin/organizations (bearer)",
			"POST /api/admin/organizations (bearer)",
			"PUT /api/admin/organizations/{id} (bearer)",
			"DELETE /api/admin/organizations/{id} (bearer)",
			"GET /api/admin/organizations/{id}/staff (bearer)",
			"POST /api/admin/organizations/{id}/staff (bearer)",
			"DELETE /api/admin/organizations/{id}/staff/{userId} (bearer)",
			"GET /api/admin/organization-applications (bearer)",
			"PATCH /api/admin/organization-applications/{id} (bearer)",
			"POST /api/admin/organization-applications/{id}/approve (bearer)",
			"DELETE /api/admin/organization-applications/{id} (bearer)",
			"GET /api/admin/tracks (bearer)",
			"POST /api/admin/tracks (bearer)",
			"PUT /api/admin/tracks/{id} (bearer)",
			"DELETE /api/admin/tracks/{id} (bearer)",
			"GET /api/admin/paths (bearer)",
			"POST /api/admin/paths (bearer)",
			"PUT /api/admin/paths/{id} (bearer)",
			"DELETE /api/admin/paths/{id} (bearer)",
			"GET /api/admin/recommended (bearer)",
			"POST /api/admin/recommended (bearer)",
			"PUT /api/admin/recommended/{id} (bearer)",
			"DELETE /api/admin/recommended/{id} (bearer)",
			"GET /api/admin/exams (bearer)",
			"POST /api/admin/exams (bearer)",
			"POST /api/admin/exams/purge (maintenance)",
			"PUT /api/admin/exams/{id} (bearer)",
			"DELETE /api/admin/exams/{id} (bearer)",
			"POST /api/admin/exams/{id}/machines (bearer)",
			"DELETE /api/admin/exams/{id}/machines/{machineId} (bearer)",
			"POST /api/admin/exams/{id}/machines/{machineId}/start (bearer)",
			"POST /api/admin/exams/{id}/machines/{machineId}/stop (bearer)",
			"GET /api/admin/vpn/profile (bearer)",
			"GET /api/admin/exam-labs (bearer)",
			"GET /api/admin/exam-paths (bearer)",
			"GET /api/admin/exam-vouchers (bearer)",
			"POST /api/admin/exam-vouchers (bearer)",
			"PATCH /api/admin/exam-vouchers/{id} (bearer)",
			"DELETE /api/admin/exam-vouchers/{id} (bearer)",
			"GET /api/admin/exam-enrollments (bearer)",
			"GET /api/admin/exam-enrollments/{id}/receipt (bearer)",
			"GET /api/admin/exam-enrollments/{id}/report (bearer)",
			"POST /api/admin/exam-enrollments/{id}/approve (bearer)",
			"POST /api/admin/exam-enrollments/{id}/reject (bearer)",
		},
	})
}

// handlePing is a dependency-free liveness probe. Render health checks and the
// keep-alive schedule use it so an idle deployment stays warm without waking
// the Postgres compute every few seconds.
func (a *API) handlePing(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"status":  "ok",
		"version": a.cfg.Version,
		"time":    time.Now().UTC().Format(time.RFC3339),
	})
}

func (a *API) handleHealth(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()

	dbStatus := "up"
	status := http.StatusOK
	if err := a.store.Ping(ctx); err != nil {
		dbStatus = "down"
		status = http.StatusServiceUnavailable
		slog.Error("health check failed", "err", err)
	}

	writeJSON(w, status, map[string]any{
		"status":      strings.ToLower(http.StatusText(status)),
		"database":    dbStatus,
		"version":     a.cfg.Version,
		"environment": a.cfg.Environment,
		"time":        time.Now().UTC().Format(time.RFC3339),
	})
}

func (a *API) handleStats(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	_, admin := viewerAccess(r)
	stats, err := a.store.Stats(ctx, admin)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, stats)
}

func (a *API) handleLabs(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	q := r.URL.Query()
	plan, admin := viewerAccess(r)
	seatSlugs := a.activeHuntSeatSlugs(ctx, r)
	filter := store.LabFilter{
		Type:       strings.ToLower(strings.TrimSpace(q.Get("type"))),
		Difficulty: strings.ToLower(strings.TrimSpace(q.Get("difficulty"))),
		OS:         strings.ToLower(strings.TrimSpace(q.Get("os"))),
		Category:   strings.TrimSpace(q.Get("category")),
		Query:      strings.TrimSpace(q.Get("q")),
		Track:      strings.TrimSpace(q.Get("track")),
		Month:      strings.TrimSpace(q.Get("month")),
		Sort:       strings.ToLower(strings.TrimSpace(q.Get("sort"))),
		Limit:      clampInt(q.Get("limit"), 50, 1, 100),
		Offset:     clampInt(q.Get("offset"), 0, 0, 100000),
		ClientID:   clientID(r),
		Admin:      admin,
	}

	if filter.Category != "" {
		canonical, ok := canonicalCategory(filter.Category)
		if !ok {
			writeError(w, http.StatusBadRequest, "invalid_category",
				"category must be Web, Network, Linux, Windows, Advance Labs or Enterprise Environments.")
			return
		}
		filter.Category = canonical
	}

	switch {
	case filter.Type != "" && !validTypes[filter.Type]:
		writeError(w, http.StatusBadRequest, "invalid_type", "type must be download, hosted or challenge.")
		return
	case filter.Difficulty != "" && !validDiffs[filter.Difficulty]:
		writeError(w, http.StatusBadRequest, "invalid_difficulty", "Unknown difficulty.")
		return
	case filter.OS != "" && !validOS[filter.OS]:
		writeError(w, http.StatusBadRequest, "invalid_os", "Unknown operating system.")
		return
	case filter.Sort != "" && !validSort[filter.Sort]:
		writeError(w, http.StatusBadRequest, "invalid_sort", "sort must be newest, points, rating or az.")
		return
	case len(filter.Query) > 80:
		writeError(w, http.StatusBadRequest, "query_too_long", "Search query is too long.")
		return
	case filter.Track != "" && !slugPattern.MatchString(filter.Track):
		writeError(w, http.StatusBadRequest, "invalid_track", "Invalid track slug.")
		return
	case filter.Month != "" && !monthPattern.MatchString(filter.Month):
		writeError(w, http.StatusBadRequest, "invalid_month", "Month must use the YYYY-MM format.")
		return
	}

	labs, total, err := a.store.ListLabs(ctx, filter)
	if err != nil {
		a.fail(w, err)
		return
	}
	now := time.Now().UTC()
	for i := range labs {
		if seatSlugs[labs[i].Slug] {
			labs[i].ApplyAccess(now, "advance", true)
			continue
		}
		labs[i].ApplyAccess(now, plan, admin)
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"items":  labs,
		"total":  total,
		"limit":  filter.Limit,
		"offset": filter.Offset,
	})
}

func (a *API) handleLab(w http.ResponseWriter, r *http.Request) {
	slug := r.PathValue("slug")
	if !slugPattern.MatchString(slug) {
		writeError(w, http.StatusBadRequest, "invalid_slug", "Invalid lab slug.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	plan, admin := viewerAccess(r)
	lab, err := a.store.GetLab(ctx, slug, clientID(r), admin)
	if err != nil {
		a.fail(w, err)
		return
	}
	now := time.Now().UTC()
	if _, ok := a.hasActiveHuntSeat(ctx, r, slug); ok {
		lab.ApplyAccess(now, "advance", true)
	} else {
		lab.ApplyAccess(now, plan, admin)
	}
	writeJSON(w, http.StatusOK, lab)
}

// handleDownload either redirects to a real artifact URL or serves a small
// placeholder manifest for seeded demo labs. Placeholder manifests are clearly
// labelled so nobody mistakes them for the actual appliance.
func (a *API) handleDownload(w http.ResponseWriter, r *http.Request) {
	slug := r.PathValue("slug")
	if !slugPattern.MatchString(slug) {
		writeError(w, http.StatusBadRequest, "invalid_slug", "Invalid lab slug.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	plan, admin := viewerAccess(r)
	lab, err := a.store.GetLab(ctx, slug, clientID(r), admin)
	if err != nil {
		a.fail(w, err)
		return
	}
	now := time.Now().UTC()

	// A lab that is not open to free viewers requires a signed ticket, because
	// a plain link cannot carry credentials. Free labs that have left their
	// early window stay directly downloadable and shareable. Premium labs always
	// take this branch, so their payload is never handed to anonymous visitors.
	if !lab.PubliclyOpen(now) {
		claim, ok := a.readDownloadTicket(slug, r.URL.Query().Get("ticket"))
		if !ok {
			writeError(w, http.StatusForbidden, "ticket_required",
				"This download is reserved for subscribers. Request a link from the lab page.")
			return
		}
		// The navigation carries no bearer token. Trust the plan captured when
		// the ticket was issued (it was checked against the account then), so
		// premium subscribers are not mistaken for anonymous free visitors.
		plan, admin = claim.Plan, claim.Admin
	}
	if _, ok := a.hasActiveHuntSeat(ctx, r, slug); ok {
		lab.ApplyAccess(now, "advance", true)
	} else {
		lab.ApplyAccess(now, plan, admin)
	}
	if lab.Access == nil || lab.Access.State != "open" {
		writeError(w, http.StatusForbidden, "lab_locked", "This download is not available on your current plan.")
		return
	}
	if lab.LabType != "download" || lab.Download == nil {
		writeError(w, http.StatusBadRequest, "not_downloadable", "This lab is not distributed as a download.")
		return
	}

	// Private R2 payload: the access checks above already passed, so trade the
	// stored object key for a short-lived presigned GET. The bucket itself stays
	// private and never accepts anonymous reads.
	if key := lab.StoredDownloadKey(); key != "" {
		if a.storage == nil {
			writeError(w, http.StatusServiceUnavailable, "storage_unavailable",
				"This payload is hosted in private storage that is not configured on the API.")
			return
		}
		target, _, err := a.presignDownload(key)
		if err != nil {
			slog.Error("presign download", "slug", slug, "err", err)
			writeError(w, http.StatusBadGateway, "storage_error", "Could not prepare the download. Try again.")
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		http.Redirect(w, r, target, http.StatusFound)
		return
	}

	if u := lab.Download.URL; strings.HasPrefix(u, "https://") || strings.HasPrefix(u, "http://") {
		w.Header().Set("Cache-Control", "no-store")
		http.Redirect(w, r, u, http.StatusFound)
		return
	}

	body := fmt.Sprintf(`SKELER LABS — DEMO ARTIFACT MANIFEST
====================================

Lab:        %s (%s)
Delivery:   %s
Size:       %d MB (placeholder)
Generated:  %s

STATUS: PLACEHOLDER

You are looking at a demo download. The seeded catalog does not ship a real
appliance, so the API generated this manifest instead of a %s file. Everything
else on the platform — catalog, tracks, flags, XP and leaderboard — is live.

To publish the real artifact:

1. Upload the file to object storage, a release asset, or your download host.
2. Update the lab in Postgres:

   update labs
      set download_url    = 'https://your-host.example/skelera-vm.ova',
          download_size_mb = 2140,
          download_sha256  = '<sha256 of the artifact>',
          is_demo          = false
    where slug = 'skelera-vm';

3. The same button now redirects to the real file. No redeploy required.

Skeler Security · Train on your own terms.
`, lab.Title, lab.Slug, lab.Download.Format, lab.Download.SizeMB,
		time.Now().UTC().Format(time.RFC3339), lab.Download.Format)

	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s-demo-manifest.txt"`, lab.Slug))
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(body))
}

func (a *API) handleSubmit(w http.ResponseWriter, r *http.Request) {
	slug := r.PathValue("slug")
	if !slugPattern.MatchString(slug) {
		writeError(w, http.StatusBadRequest, "invalid_slug", "Invalid lab slug.")
		return
	}

	cid := clientID(r)
	if cid == "" {
		writeError(w, http.StatusBadRequest, "missing_client", "A valid X-Client-Id header is required.")
		return
	}

	ok, retry := a.limiter.allow("submit:"+cid, 8, time.Minute)
	if !ok {
		w.Header().Set("Retry-After", strconv.Itoa(int(retry.Seconds())+1))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many flag attempts. Wait a moment.")
		return
	}

	var body struct {
		Flag  string `json:"flag"`
		Stage string `json:"stage"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	if err := dec.Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a JSON body with a flag field.")
		return
	}
	body.Flag = strings.TrimSpace(body.Flag)
	body.Stage = strings.ToLower(strings.TrimSpace(body.Stage))
	if body.Flag == "" || len(body.Flag) > 200 {
		writeError(w, http.StatusBadRequest, "invalid_flag", "Flag is empty or too long.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	if err := a.requireOpenLab(ctx, slug, r); err != nil {
		a.accessError(w, err)
		return
	}

	result, err := a.store.SubmitFlag(ctx, slug, cid, body.Flag, body.Stage)
	if errors.Is(err, store.ErrFlagsMissing) {
		writeError(w, http.StatusConflict, "flags_missing", "This lab's flags have not been configured yet.")
		return
	}
	if errors.Is(err, store.ErrSessionNotRunning) {
		writeError(w, http.StatusConflict, "session_not_running",
			"Start this lab before submitting its flag. The proof is generated per live session.")
		return
	}
	if errors.Is(err, store.ErrUserFlagFirst) {
		writeError(w, http.StatusConflict, "user_flag_required", "Submit the user flag before the root flag.")
		return
	}
	if errors.Is(err, store.ErrInvalidStage) {
		writeError(w, http.StatusBadRequest, "invalid_stage", "Send stage \"user\" or \"root\".")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}

	if !result.Correct {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
			"correct": false,
			"stage":   result.Stage,
			"message": "Flag rejected. Check the format and try again.",
		})
		return
	}

	message := "Flag accepted. Vault cracked."
	switch {
	case result.Stage == "user":
		message = "User flag accepted. Keep going for the root flag."
		if result.Already {
			message = "User flag already recorded. Submit the root flag to finish."
		}
	case result.Stage == "root":
		message = "Root flag accepted. Lab cleared."
	}
	if result.Completed && result.Already {
		message = "Flag accepted. Lab already solved — no additional XP awarded."
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"correct":       true,
		"stage":         result.Stage,
		"completed":     result.Completed,
		"already":       result.Already,
		"message":       message,
		"pointsAwarded": result.PointsAwarded,
		"xp":            result.XP,
	})
}

func (a *API) handleComplete(w http.ResponseWriter, r *http.Request) {
	writeError(w, http.StatusBadRequest, "flag_required",
		"Every lab is completed by submitting its flag. Self-marking is no longer available.")
}

func (a *API) handleTracks(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	tracks, err := a.store.Tracks(ctx, clientID(r))
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": tracks})
}

func (a *API) handlePaths(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	paths, err := a.store.Paths(ctx, clientID(r))
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": paths})
}

func (a *API) handleProfile(w http.ResponseWriter, r *http.Request) {
	cid := clientID(r)
	if cid == "" {
		writeError(w, http.StatusBadRequest, "missing_client", "A valid X-Client-Id header is required.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	profile, err := a.store.Profile(ctx, cid)
	if err != nil {
		a.fail(w, err)
		return
	}
	if user := userFrom(r); user != nil {
		profile.Handle = user.Handle
		profile.AvatarID = user.AvatarID
		profile.AvatarName = user.AvatarName
		profile.AvatarURL = user.AvatarURL
		if code, invites, err := a.store.InviteInfo(ctx, user.ClientID); err != nil {
			slog.Error("profile invite info", "user", user.ID, "err", err)
		} else {
			profile.InviteCode = code
			profile.Invites = invites
		}
	}
	writeJSON(w, http.StatusOK, profile)
}

func (a *API) handleLeaderboard(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	lb, err := a.store.Leaderboard(ctx, clientID(r))
	if err != nil {
		a.fail(w, err)
		return
	}
	if user := userFrom(r); user != nil && lb.You != nil {
		lb.You.Handle = user.Handle
	}
	writeJSON(w, http.StatusOK, lb)
}

// --------------------------------------------------------------------------
// helpers

func (a *API) requestContext(r *http.Request) (context.Context, context.CancelFunc) {
	return context.WithTimeout(r.Context(), 8*time.Second)
}

func (a *API) fail(w http.ResponseWriter, err error) {
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "Lab not found.")
		return
	}
	slog.Error("request failed", "err", err)
	writeError(w, http.StatusInternalServerError, "internal_error", "Something went wrong on our side.")
}

func clientID(r *http.Request) string {
	if user := userFrom(r); user != nil {
		return user.ClientID
	}
	return browserClientID(r)
}

// browserClientID reads the anonymous progress key from the request. It is
// also used before authentication (register/login) so local progress can be
// adopted by a new account or merged into an existing one.
func browserClientID(r *http.Request) string {
	id := strings.TrimSpace(r.Header.Get("X-Client-Id"))
	if id == "" {
		id = strings.TrimSpace(r.URL.Query().Get("clientId"))
	}
	if clientIDPattern.MatchString(id) {
		return id
	}
	return ""
}

// viewerAccess resolves the caller's effective plan and admin status. Paid
// access ends automatically when plan_expires_at passes.
func viewerAccess(r *http.Request) (plan string, admin bool) {
	user := userFrom(r)
	if user == nil {
		return "free", false
	}
	return planFor(user, time.Now().UTC()), user.Role == "admin"
}

// planFor resolves the viewer's effective plan (free, pro, squad or advance)
// for the access evaluator. Paid access ends automatically when the
// subscription expires.
func planFor(user *store.User, now time.Time) string {
	if user == nil {
		return "free"
	}
	return user.Tier(now)
}

var errLabLocked = errors.New("lab is not open to this account")

// requireOpenLab is the server-side gate for flag submissions and completion
// reports. It re-reads the lab so a stale client cannot assert access.
func (a *API) requireOpenLab(ctx context.Context, slug string, r *http.Request) error {
	plan, admin := viewerAccess(r)
	lab, err := a.store.GetLab(ctx, slug, clientID(r), admin)
	if err != nil {
		return err
	}
	now := time.Now().UTC()
	if _, ok := a.hasActiveHuntSeat(ctx, r, slug); ok {
		lab.ApplyAccess(now, "advance", true)
	} else {
		lab.ApplyAccess(now, plan, admin)
	}
	if lab.Access == nil || lab.Access.State != "open" {
		return errLabLocked
	}
	return nil
}

// hasActiveHuntSeat reports whether the signed-in account holds an approved
// Machine Hunt seat that opens this lab. Admins and anonymous callers never
// need the override.
func (a *API) hasActiveHuntSeat(ctx context.Context, r *http.Request, slug string) (store.HuntSeat, bool) {
	user := userFrom(r)
	if user == nil || user.Role == "admin" || a.store == nil {
		return store.HuntSeat{}, false
	}
	seat, ok, err := a.store.ActiveHuntSeatForLab(ctx, user.ID, slug)
	if err != nil {
		slog.Error("read active hunt seat", "user", user.ID, "slug", slug, "err", err)
		return store.HuntSeat{}, false
	}
	return seat, ok
}

// activeHuntSeatSlugs lists the labs a signed-in viewer can open through an
// approved hunt seat, so the catalogue shows the hunt lab as open.
func (a *API) activeHuntSeatSlugs(ctx context.Context, r *http.Request) map[string]bool {
	user := userFrom(r)
	if user == nil || user.Role == "admin" || a.store == nil {
		return nil
	}
	slugs, err := a.store.ActiveHuntSeatSlugs(ctx, user.ID)
	if err != nil {
		slog.Error("read active hunt seat slugs", "user", user.ID, "err", err)
		return nil
	}
	return slugs
}

func (a *API) accessError(w http.ResponseWriter, err error) {
	if errors.Is(err, errLabLocked) {
		writeError(w, http.StatusForbidden, "lab_locked",
			"This lab is not available on your current plan. Upgrade to continue.")
		return
	}
	a.fail(w, err)
}

func clampInt(raw string, fallback, min, max int) int {
	if raw == "" {
		return fallback
	}
	n, err := strconv.Atoi(raw)
	if err != nil {
		return fallback
	}
	if n < min {
		return min
	}
	if n > max {
		return max
	}
	return n
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]string{
		"error":   code,
		"message": message,
	})
}

// --------------------------------------------------------------------------
// middleware

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (s *statusRecorder) WriteHeader(code int) {
	s.status = code
	s.ResponseWriter.WriteHeader(code)
}

func (a *API) logger(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)
		slog.Info("request",
			"method", r.Method,
			"path", r.URL.Path,
			"status", rec.status,
			"duration_ms", time.Since(start).Milliseconds(),
			"ip", clientIP(r),
		)
	})
}

func (a *API) recoverer(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if err := recover(); err != nil {
				slog.Error("panic recovered", "err", err, "path", r.URL.Path)
				writeError(w, http.StatusInternalServerError, "internal_error", "Something went wrong on our side.")
			}
		}()
		next.ServeHTTP(w, r)
	})
}

// cors allows exact origins plus simple wildcard patterns such as
// https://*.vercel.app, which keeps preview deployments working.
func cors(allowed []string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https" {
			w.Header().Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
		}
		origin := r.Header.Get("Origin")
		if origin != "" && originAllowed(origin, allowed) {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-Client-Id, Authorization")
			w.Header().Set("Access-Control-Max-Age", "86400")
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func originAllowed(origin string, allowed []string) bool {
	for _, pattern := range allowed {
		if pattern == "*" || pattern == origin {
			return true
		}
		if star := strings.Index(pattern, "*"); star >= 0 {
			prefix, suffix := pattern[:star], pattern[star+1:]
			if strings.HasPrefix(origin, prefix) && strings.HasSuffix(origin, suffix) {
				return true
			}
		}
	}
	return false
}

func clientIP(r *http.Request) string {
	// The edge proxy appends the address it actually saw, so the last
	// forwarded hop is the only entry a client cannot choose. Taking the first
	// entry let a caller rotate rate-limit buckets with a spoofed header.
	if forwarded := r.Header.Get("X-Forwarded-For"); forwarded != "" {
		parts := strings.Split(forwarded, ",")
		last := strings.TrimSpace(parts[len(parts)-1])
		if net.ParseIP(last) != nil {
			return last
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// --------------------------------------------------------------------------
// rate limiting

type limiter struct {
	mu      sync.Mutex
	buckets map[string]*bucket
}

type bucket struct {
	count int
	reset time.Time
}

func newLimiter() *limiter {
	return &limiter{buckets: make(map[string]*bucket, 128)}
}

func (l *limiter) allow(key string, limit int, window time.Duration) (bool, time.Duration) {
	now := time.Now()

	l.mu.Lock()
	defer l.mu.Unlock()

	if len(l.buckets) > 10000 {
		for k, b := range l.buckets {
			if now.After(b.reset) {
				delete(l.buckets, k)
			}
		}
	}

	b, ok := l.buckets[key]
	if !ok || now.After(b.reset) {
		l.buckets[key] = &bucket{count: 1, reset: now.Add(window)}
		return true, window
	}
	if b.count >= limit {
		return false, time.Until(b.reset)
	}
	b.count++
	return true, time.Until(b.reset)
}
