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
