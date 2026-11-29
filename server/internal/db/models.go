// version : sqlc v1.31.1

package db

import (
	"github.com/jackc/pgx/v5/pgtype"
)

type ScreenTrackAccount struct {
	ID          pgtype.UUID        `json:"id"`
	Issuer      string             `json:"issuer"`
	Subject     string             `json:"subject"`
	Email       string             `json:"email"`
	DisplayName string             `json:"display_name"`
	CreatedAt   pgtype.Timestamptz `json:"created_at"`
	DisabledAt  pgtype.Timestamptz `json:"disabled_at"`
}

type ScreenTrackAuditEvent struct {
	ID          int64              `json:"id"`
	WorkspaceID pgtype.UUID        `json:"workspace_id"`
	ActorID     pgtype.UUID        `json:"actor_id"`
	Action      string             `json:"action"`
	TargetID    pgtype.UUID        `json:"target_id"`
	SubjectID   pgtype.UUID        `json:"subject_id"`
	HappenedAt  pgtype.Timestamptz `json:"happened_at"`
}

type ScreenTrackBusinessCreation struct {
	AccountID   pgtype.UUID `json:"account_id"`
	RequestID   pgtype.UUID `json:"request_id"`
	WorkspaceID pgtype.UUID `json:"workspace_id"`
	Name        string      `json:"name"`
	TimeZone    string      `json:"time_zone"`
}

type ScreenTrackingInvitation struct {
	ID          pgtype.UUID        `json:"id"`
	WorkspaceID pgtype.UUID        `json:"workspace_id"`
	InviterID   pgtype.UUID        `json:"inviter_id"`
	Email       string             `json:"email"`
	Role        string             `json:"role"`
	TokenHash   []byte             `json:"token_hash"`
	CreatedAt   pgtype.Timestamptz `json:"created_at"`
	ExpiresAt   pgtype.Timestamptz `json:"expires_at"`
	AcceptedBy  pgtype.UUID        `json:"accepted_by"`
	AcceptedAt  pgtype.Timestamptz `json:"accepted_at"`
	RevokedAt   pgtype.Timestamptz `json:"revoked_at"`
}

type ScreenTrackLoginFlow struct {
	StateHash        []byte             `json:"state_hash"`
	BrowserHash      []byte             `json:"browser_hash"`
	PriorSessionHash []byte             `json:"prior_session_hash"`
	CreatedAt        pgtype.Timestamptz `json:"created_at"`
	ExpiresAt        pgtype.Timestamptz `json:"expires_at"`
}

type ScreenTrackingMembership struct {
	WorkspaceID pgtype.UUID        `json:"workspace_id"`
	AccountID   pgtype.UUID        `json:"account_id"`
	Role        string             `json:"role"`
	Active      bool               `json:"active"`
	JoinedAt    pgtype.Timestamptz `json:"joined_at"`
	RevokedAt   pgtype.Timestamptz `json:"revoked_at"`
}

type ScreenTrackOwnershipTransfer struct {
	WorkspaceID   pgtype.UUID        `json:"workspace_id"`
	ID            pgtype.UUID        `json:"id"`
	FromAccountID pgtype.UUID        `json:"from_account_id"`
	ToAccountID   pgtype.UUID        `json:"to_account_id"`
	CreatedAt     pgtype.Timestamptz `json:"created_at"`
	ExpiresAt     pgtype.Timestamptz `json:"expires_at"`
}

type ScreenTrackRateLimit struct {
	Bucket    []byte             `json:"bucket"`
	Hits      int32              `json:"hits"`
	ExpiresAt pgtype.Timestamptz `json:"expires_at"`
}

type ScreenTrackRecording struct {
	WorkspaceID   pgtype.UUID        `json:"workspace_id"`
	ID            pgtype.UUID        `json:"id"`
	AccountID     pgtype.UUID        `json:"account_id"`
	CaptureID     pgtype.UUID        `json:"capture_id"`
	Mode          string             `json:"mode"`
	Status        string             `json:"status"`
	StartedAt     pgtype.Timestamptz `json:"started_at"`
	ReservedUntil pgtype.Timestamptz `json:"reserved_until"`
	MaxActiveMs   int64              `json:"max_active_ms"`
	ActiveMs      pgtype.Int8        `json:"active_ms"`
	ClosedAt      pgtype.Timestamptz `json:"closed_at"`
}

type ScreenTrackRecordingLease struct {
	AccountID   pgtype.UUID        `json:"account_id"`
	WorkspaceID pgtype.UUID        `json:"workspace_id"`
	RecordingID pgtype.UUID        `json:"recording_id"`
	CaptureID   pgtype.UUID        `json:"capture_id"`
	ExpiresAt   pgtype.Timestamptz `json:"expires_at"`
}

type ScreenTrackReviewerAssignment struct {
	WorkspaceID pgtype.UUID        `json:"workspace_id"`
	ReviewerID  pgtype.UUID        `json:"reviewer_id"`
	SubjectID   pgtype.UUID        `json:"subject_id"`
	CreatedAt   pgtype.Timestamptz `json:"created_at"`
}

type ScreenTrackSession struct {
	TokenHash     []byte             `json:"token_hash"`
	AccountID     pgtype.UUID        `json:"account_id"`
	CreatedAt     pgtype.Timestamptz `json:"created_at"`
	ExpiresAt     pgtype.Timestamptz `json:"expires_at"`
	ElevatedUntil pgtype.Timestamptz `json:"elevated_until"`
}

type ScreenTrackWorkspace struct {
	ID          pgtype.UUID        `json:"id"`
	Kind        string             `json:"kind"`
	Name        string             `json:"name"`
	TimeZone    string             `json:"time_zone"`
	OwnerID     pgtype.UUID        `json:"owner_id"`
	OwnerActive bool               `json:"owner_active"`
	CreatedAt   pgtype.Timestamptz `json:"created_at"`
	ArchivedAt  pgtype.Timestamptz `json:"archived_at"`
}
