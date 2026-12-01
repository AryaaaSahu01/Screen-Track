//source : sqlc v1.31.1

package db

import (
	"context"

	"github.com/jackc/pgx/v5/pgtype"
)

const acceptInvitation = `-- name: AcceptInvitation :one
SELECT screen_track.accept_invitation($1::bytea, $2::integer)::uuid
`

type AcceptInvitationParams struct {
	TokenHash   []byte `json:"token_hash"`
	MemberLimit int32  `json:"member_limit"`
}

func (q *Queries) AcceptInvitation(ctx context.Context, arg AcceptInvitationParams) (pgtype.UUID, error) {
	row := q.db.QueryRow(ctx, acceptInvitation, arg.TokenHash, arg.MemberLimit)
	var column_1 pgtype.UUID
	err := row.Scan(&column_1)
	return column_1, err
}

const acceptTransfer = `-- name: AcceptTransfer :exec
SELECT screen_track.accept_transfer($1::uuid, $2::uuid, $3::integer)
`

type AcceptTransferParams struct {
	WorkspaceID    pgtype.UUID `json:"workspace_id"`
	TransferID     pgtype.UUID `json:"transfer_id"`
	WorkspaceLimit int32       `json:"workspace_limit"`
}

func (q *Queries) AcceptTransfer(ctx context.Context, arg AcceptTransferParams) error {
	_, err := q.db.Exec(ctx, acceptTransfer, arg.WorkspaceID, arg.TransferID, arg.WorkspaceLimit)
	return err
}

const accountWorkspaceRole = `-- name: AccountWorkspaceRole :one
SELECT coalesce(screen_track.role_of_actor($1::uuid), '')::text AS role
`

func (q *Queries) AccountWorkspaceRole(ctx context.Context, workspaceID pgtype.UUID) (string, error) {
	row := q.db.QueryRow(ctx, accountWorkspaceRole, workspaceID)
	var role string
	err := row.Scan(&role)
	return role, err
}

const appendAuditEvent = `-- name: AppendAuditEvent :exec
INSERT INTO screen_track.audit_events (workspace_id, actor_id, action, target_id)
VALUES ($1, screen_track.actor_id(), $2, $3::uuid)
`

type AppendAuditEventParams struct {
	WorkspaceID pgtype.UUID `json:"workspace_id"`
	Action      string      `json:"action"`
	TargetID    pgtype.UUID `json:"target_id"`
}

func (q *Queries) AppendAuditEvent(ctx context.Context, arg AppendAuditEventParams) error {
	_, err := q.db.Exec(ctx, appendAuditEvent, arg.WorkspaceID, arg.Action, arg.TargetID)
	return err
}

const appendReviewAuditEvent = `-- name: AppendReviewAuditEvent :exec
INSERT INTO screen_track.audit_events (workspace_id, actor_id, action, target_id, subject_id)
VALUES ($1, screen_track.actor_id(), $2, $3, $4)
`

type AppendReviewAuditEventParams struct {
	WorkspaceID pgtype.UUID `json:"workspace_id"`
	Action      string      `json:"action"`
	TargetID    pgtype.UUID `json:"target_id"`
	SubjectID   pgtype.UUID `json:"subject_id"`
}

func (q *Queries) AppendReviewAuditEvent(ctx context.Context, arg AppendReviewAuditEventParams) error {
	_, err := q.db.Exec(ctx, appendReviewAuditEvent,
		arg.WorkspaceID,
		arg.Action,
		arg.TargetID,
		arg.SubjectID,
	)
	return err
}

const archiveBusiness = `-- name: ArchiveBusiness :exec
SELECT screen_track.archive_business($1::uuid)
`

func (q *Queries) ArchiveBusiness(ctx context.Context, workspaceID pgtype.UUID) error {
	_, err := q.db.Exec(ctx, archiveBusiness, workspaceID)
	return err
}

const cancelTransfer = `-- name: CancelTransfer :execrows
DELETE FROM screen_track.ownership_transfers WHERE workspace_id = $1 AND id = $2
`

type CancelTransferParams struct {
	WorkspaceID pgtype.UUID `json:"workspace_id"`
	ID          pgtype.UUID `json:"id"`
}

func (q *Queries) CancelTransfer(ctx context.Context, arg CancelTransferParams) (int64, error) {
	result, err := q.db.Exec(ctx, cancelTransfer, arg.WorkspaceID, arg.ID)
	if err != nil {
		return 0, err
	}
	return result.RowsAffected(), nil
}

const createBusiness = `-- name: CreateBusiness :one
SELECT screen_track.create_business($1::uuid, $2::text, $3::text, $4::integer)::uuid
`

type CreateBusinessParams struct {
	RequestID      pgtype.UUID `json:"request_id"`
	Name           string      `json:"name"`
	TimeZone       string      `json:"time_zone"`
	WorkspaceLimit int32       `json:"workspace_limit"`
}

func (q *Queries) CreateBusiness(ctx context.Context, arg CreateBusinessParams) (pgtype.UUID, error) {
	row := q.db.QueryRow(ctx, createBusiness,
		arg.RequestID,
		arg.Name,
		arg.TimeZone,
		arg.WorkspaceLimit,
	)
	var column_1 pgtype.UUID
	err := row.Scan(&column_1)
	return column_1, err
}

const deleteReviewerAssignments = `-- name: DeleteReviewerAssignments :exec
DELETE FROM screen_track.reviewer_assignments WHERE workspace_id = $1 AND reviewer_id = $2
`

type DeleteReviewerAssignmentsParams struct {
	WorkspaceID pgtype.UUID `json:"workspace_id"`
	ReviewerID  pgtype.UUID `json:"reviewer_id"`
}

func (q *Queries) DeleteReviewerAssignments(ctx context.Context, arg DeleteReviewerAssignments) error {
	_, err := q.db.Exec(ctx, deleteReviewerAssignments, arg.WorkspaceID, arg.ReviewerID)
	return err
}

const getMembership = `-- name: GetMembership :one
SELECT account_id, role, active FROM screen_track.memberships WHERE workspace_id = $1 AND account_id = $2
`

type GetMembershipParams struct {
	WorkspaceID pgtype.UUID `json:"workspace_id"`
	AccountID   pgtype.UUID `json:"account_id"`
}

type GetMembershipRow struct {
	AccountID pgtype.UUID `json:"account_id"`
	Role      string      `json:"role"`
	Active    bool        `json:"active"`
}

func (q *Queries) GetMembership(ctx context.Context, arg GetMembershipParams) (GetMembershipRow, error) {
	row := q.db.QueryRow(ctx, getMembership, arg.WorkspaceID, arg.AccountID)
	var i GetMembershipRow
	err := row.Scan(&i.AccountID, &i.Role, &i.Active)
	return i, err
}

const getTransfer = `-- name: GetTransfer :one 
SELECT id, from_account_id, to_account_id, created_at, expires_at FROM screen_track.ownership_transfers
WHERE workspace_id = $1 AND expires_at > statement_timestamp()
`

type GetTransferRow struct {
	ID            pgtype.UUID        `json:"id"`
	FromAccountID pgtype.UUID        `json:"from_account_id"`
	ToAccountID   pgtype.UUID        `json:"to_account_id"`
	CreatedAt     pgtype.Timestamptz `json:"created_at"`
	ExpiresAt     pgtype.Timestamptz `json:"expires_at"`
}

func (q *Queries) GetTransfer(ctx context.Context, workspaceID pgtype.UUID) (GetTransferRow, error) {
	row := q.db.QueryRow(ctx, getTransfer, workspaceID)
	var i GetTransferRow
	err := row.Scan(
		&i.ID,
		&i.FromAccountID,
		&i.ToAccountID,
		&i.CreatedAt,
		&i.ExpiresAt,
	)
	return i, err
}

const getWorkspace = `-- name: GetWorkspace :one
SELECT w.id, w.kind, w.name, w.time_zone, w.owner_id, w.created_at,
		coalesce(screen_track.role_of_actor(w.id), '')::text AS role
FROM screen_track.workspaces w WHERE w.id = $1
`

type GetWorkspaceRow struct {
	ID        pgtype.UUID        `json:"id"`
	Kind      string             `json:"kind"`
	Name      string             `json:"name"`
	TimeZone  string             `json:"time_zone"`
	OwnerID   pgtype.UUID        `json:"owner_id"`
	CreatedAt pgtype.Timestamptz `json:"created_at"`
	Role      string             `json:"role"`
}

func (q *Queries) GetWorkspace(ctx context.Context, id pgtype.UUID) (GetWorkspaceRow, error) {
	row := q.db.QueryRow(ctx, getWorkspace, id)
	var i GetWorkspaceRow
	err := row.Scan(
		&i.ID,
		&i.Kind,
		&i.Name,
		&i.Timezone,
		&i.OwnerID,
		&i.CreatedAt,
		&i.Role,
	)
	return i, err
}

const listAssignments = `-- name: ListAssignments :many
SELECT reviewer_id, subject_id, created_at FROM screen_track.reviewer_assignments
WHERE workspace_id = $1 AND 
	($2::uuid IS NULL OR
	 (reviewer_id, subject_id) > ($2::uuid, $3::uuid))
ORDER BY reviewer_id, subject_id LIMIT $4::integer
`

type ListAssignmentsParams struct {
	WorkspaceID   pgtype.UUID `json:"workspace_id"`
	AfterReviewer pgtype.UUID `json:"after_reviewer"`
	AfterSubject  pgtype.UUID `json:"after_sbuject"`
	PageSize      int32       `json:"page_size"`
}

type ListAssignmentsRow struct {
	ReviewerID pgtype.UUID        `json:"reviewer_id"`
	SubjectID  pgtype.UUID        `json:"subject_id"`
	CreatedAt  pgtype.Timestamptz `json:"created_at"`
}

func (q *Queries) ListAssignments(ctx context.Context, arg ListAssignmentsParams) ([]ListAssignmentsRow, error) {
	rows, err := q.db.Query(ctx, listAssignments,
		arg.WorkspaceID,
		arg.AfterReviewer,
		arg.AfterSubject,
		arg.PageSize,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []ListAssignmentsRow{}
	for rows.Next() {
		var i ListAssignmentsRow
		if err := rows.Scan(&i.ReviewerID, &i.SubjectID, &i.CreatedAt); err != nil {
			return nil, err
		}
		items = append(items, i)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return items, nil
}
