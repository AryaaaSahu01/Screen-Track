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

const listAuditEvents = `-- name: ListAuditEvents :many
SELECT id, actor_id, action, target_id, subject_id, happened_at FROM screen_track.audit_events WHERE workspace_id = $1
	AND ($2::bigint IS NULL OR id < $2::bigint)
ORDER BY id DESC LIMIT $3::integer
`

type ListAuditEventsParams struct {
	WorkspaceID pgtype.UUID `json:"workspace_id"`
	BeforeID    pgtype.Int8 `json:"before_id"`
	PageSize    int32       `json:"page_size"`
}

type ListAuditEventsRow struct {
	ID         int64              `json:"id"`
	ActorID    pgtype.UUID        `json:"actor_id"`
	Action     string             `json:"action"`
	TargetID   pgtype.UUID        `json:"target_id"`
	SubjectID  pgtype.UUID        `json:"subject_id"`
	HappenedAt pgtype.Timestamptz `json:"happened_at"`
}

func (q *Queries) ListAuditEvents(ctx context.Context, arg ListAuditEventsParams) ([]ListAuditEventsRow, error) {
	rows, err := q.db.Query(ctx, listAuditEvents, arg.WorkspaceID, arg.BeforeID, arg.PageSize)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []ListAuditEventsRow{}
	for rows.Next() {
		var i ListAuditEventsRow
		if err := rows.Scan(
			&i.ID,
			&i.ActorID,
			&i.Action,
			&i.TargetID,
			&i.SubjectID,
			&i.HappenedAt,
		); err != nil {
			return nil, err
		}
		items = append(items, i)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return items, nil
}

const listInvitations = `-- name:ListInvitations :many
SELECT id, email, role, created_at, expires_at, accepeted_at, revoked_at
FROM screen_track.invitations WHERE workspace_id = $1
	AND ($2::uuid IS NULL OR id > $2::uuid)
ORDER BY id LIMIT $3::integer
`

type ListInvitationsParams struct {
	WorkspaceID pgtype.UUID `json:"workspace_id"`
	AfterID     pgtype.UUID `json:"after_id"`
	PageSize    int32       `json:"page_size"`
}

type ListInvitationsRow struct {
	ID         pgtype.UUID        `json:"id"`
	Email      string             `json:"email"`
	Role       string             `json:"role"`
	CreatedAt  pgtype.Timestamptz `json:"created_at"`
	ExpiresAt  pgtype.Timestamptz `json:"expires_at"`
	AcceptedAt pgtype.Timestamptz `json:"accepted_at"`
	RevokedAt  pgtype.Timestamptz `json:"revoked_at"`
}

func (q *Queries) ListInvitations(ctx context.Context, arg ListInvitationsParams) ([]ListInvitationsRow, error) {
	rows, err := q.db.Query(ctx, listInvitations, arg.WorkspaceID, arg.AfterID, arg.PageSize)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []ListInvitationsRow{}
	for rows.Next() {
		var i ListInvitationsRow
		if err := rows.Scan(
			&i.ID,
			&i.Email,
			&i.Role,
			&i.CreatedAt,
			&i.ExpiresAt,
			&i.AcceptedAt,
			&i.RevokedAt,
		); err != nil {
			return nil, err
		}
		items = append(items, i)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return items, nil
}

const listMembers = `-- name: ListMembers :many
SELECT account_id::uuid, email::text, display_name::text, role::text,  active::boolean, joined_at::timestamptz
FROM screen_track.member_page($1::uuid, $2::uuid, $3::integer)
`

type ListMembersParams struct {
	WorkspaceID pgtype.UUID `json:"workspace_id"`
	AfterID     pgtype.UUID `json:"after_id"`
	PageSize    int32       `json:"page_size"`
}

type ListMembersRow struct {
	AccountID   pgtype.UUID        `json:"account_id"`
	Email       string             `json:"email"`
	DisplayName string             `json:"display_name"`
	Role        string             `json:"role"`
	Active      bool               `json:"active"`
	JoinedAt    pgtype.Timestamptz `json:"joined_at"`
}

func (q *Queries) ListMembers(ctx context.Context, arg ListMembersParams) ([]ListMembersRow, error) {
	rows, err := q.db.Query(ctx, listMembers, arg.WorkspaceID, arg.AfterID, arg.PageSize)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []ListMembersRow{}
	for rows.Next() {
		var i ListMembersRow
		if err := rows.Scan(
			&i.AccountID,
			&i.Email,
			&i.DisplayName,
			&i.Role,
			&i.Active,
			&i.JoinedAt,
		); err != nil {
			return nil, err
		}
		items = append(items, i)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return items, nil
}

const listWorkspaces = `-- name: ListWorkspaces :many
SELECT w.id, w.kind, w.name, w.time_zone, w.owner_id, w.created_at, 
	   coalesce(screen_track.role_of_actor(w.id), ''):: text AS role
FROM screen_track.workspaces w
WHERE ($1::uuid IS NULL OR w.id > $1::uuid)
ORDER BY w.id LIMIT $2::integer
`

type ListWorkspacesParams struct {
	AfterID  pgtype.UUID `json:"after_id"`
	PageSize int32       `json:"page_size"`
}

type ListWorkspacesRow struct {
	ID        pgtype.UUID        `json:"id"`
	Kind      string             `json:"kind"`
	Name      string             `json:"name"`
	TimeZone  string             `json:"time_zone"`
	OwnerID   pgtype.UUID        `json:"owner_id"`
	CreatedAt pgtype.Timestamptz `json:"created_at"`
	Role      string             `json:"role"`
}

func (q *Queries) ListWorkspaces(ctx context.Context, arg ListWorkspacesParams) ([]ListWorkspacesRow, error) {
	rows, err := q.db.Query(ctx, listWorkspaces, arg.AfterID, arg.PageSize)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []ListWorkspacesRow{}
	for rows.Next() {
		var i ListWorkspacesRow
		if err := rows.Scan(
			&i.ID,
			&i.Kind,
			&i.Name,
			&i.TimeZone,
			&i.OwnerID,
			&i.CreatedAt,
			&i.Role,
		); err != nil {
			return nil, err
		}
		items = append(items, i)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return items, nil
}

const lockAccount = `-- name: LockAccount :exec
SELECT screen_track.lock_account($1::uuid)
`

func (q *Queries) LockAccount(ctx context.Context, accountID pgtype.UUID) error {
	_, err := q.db.Exec(ctx, lockAccount, accountID)
	return err
}

const lockWorkspace = `-- name: LockWorkspace :exec
SELECT screen_track.lock_workspace($1::uuid)
`

func (q *Queries) LockWorkspace(ctx context.Context, workspaceID pgtype.UUID) error {
	_, err := q.db.Exec(ctx, lockWorkspace, workspaceID)
	return err
}

const offboardMember = `-- name: OffboardMember :one
SELECT screen_track.offboard($1::uuid, $2::uuid)::boolean
`

type offboardMemberParams struct {
	WorkspaceID pgtype.UUID `json:"workspace_id"`
	AccountID   pgtype.UUID `json:"account_id"`
}

func (q *Queries) OffboardMember(ctx context.Context, arg offboardMemberParams) (bool, error) {
	row := q.db.QueryRow(ctx, offboardMember, arg.WorkspaceID, arg.AccountID)
	var column_1 bool
	err := row.Scan(&column_1)
	return column_1, err
}

const putInvitation = `-- name: PutInvitation :one
SELECT id::uuid, email::text, role::text, created_at::timestamptz, expires_at::timestamptz,
	accepted_at::timestamptz, revoked_at::timestamptz
FROM screen_track.put_invitation($1::uuid, $2::text,
	$3::text, $4::bytea)
`

type PutInvitationParams struct {
	WorkspaceID pgtype.UUID `json:"workspace_id"`
	Email       string      `json:"email"`
	Role        string      `json:"role"`
	TokenHash   []byte      `json:"token_hash"`
}

type PutInvitationRow struct {
	ID         pgtype.UUID        `json:"id"`
	Email      string             `json:"email"`
	Role       string             `json:"role"`
	CreatedAt  pgtype.Timestamptz `json:"created_at"`
	ExpiresAt  pgtype.Timestamptz `json:"expires_at"`
	AcceptedAt pgtype.Timestamptz `json:"accepted_at"`
	RevokedAt  pgtype.Timestamptz `json:"revoked_at"`
}

func (q *Queries) PutInvitation(ctx context.Context, arg PutInvitationParams) (PutInvitationRow, error) {
	row := q.db.QueryRow(ctx, putInvitation,
		arg.WorkspaceID,
		arg.Email,
		arg.Role,
		arg.TokenHash,
	)
	var i PutInvitationRow
	err := row.Scan(
		&i.ID,
		&i.Email,
		&i.Role,
		&i.CreatedAt,
		&i.ExpiresAt,
		&i.AcceptedAt,
		&i.RevokedAt,
	)
	return i, err
}

const putTransfer = `-- name: PutTransfer :one
INSERT INTO screen_track.ownership_transfers (workspace_id, from_account_id, to_account_id, expires_at)
VALUES ($1, screen_track.actor_id(), $2, clock_timestamp() + interval '1 day')
ON CONFLICT (workspace_id) DO UPDATE SET id = gen_random_uuid(), from_account_id = EXCLUDED.from_account_id,
    to_account_id = EXCLUDED.to_account_id, created_at = EXCLUDED.created_at, expires_at = EXCLUDED.expires_at
RETURNING id, from_account_id, to_account_id, created_at, expires_at
`

type PutTransferParams struct {
	WorkspaceID pgtype.UUID `json:"workspace_id"`
	ToAccountID pgtype.UUID `json:"to_account_id"`
}

type PutTransferRow struct {
	ID            pgtype.UUID        `json:"id"`
	FromAccountID pgtype.UUID        `json:"from_account_id"`
	ToAccountID   pgtype.UUID        `json:"to_account_id"`
	CreatedAt     pgtype.Timestamptz `json:"created_at"`
	ExpiresAt     pgtype.Timestamptz `json:"expires_at"`
}

func (q *Queries) PutTransfer(ctx context.Context, arg PutTransferParams) (PutTransferRow, error) {
	row := q.db.QueryRow(ctx, putTransfer, arg.WorkspaceID, arg.ToAccountID)
	var i PutTransferRow
	err := row.Scan(
		&i.ID,
		&i.FromAccountID,
		&i.ToAccountID,
		&i.CreatedAt,
		&i.ExpiresAt,
	)
	return i, err
}

const removeAssingment = `-- name: RemoveAssginment :execrows
DELETE FROM screen_track.reviewer_assignments WHERE workspace_id = $1 AND reviewer_id = $2 AND subject_id = $3
`

type RemoveAssginmentParams struct {
	WorkspaceID pgtype.UUID `json:"workspace_id"`
	ReviewerID  pgtype.UUID `json:"reviewer_id"`
	SubjectID   pgtype.UUID `json:"subject_id"`
}

func (q *Queries) RemoveAssginment(ctx context.Context, arg RemoveAssginmentParams) (int64, error) {
	result, err := q.db.Exec(ctx, removeAssingment, arg.WorkspaceID, arg.ReviewerID, arg.SubjectID)
	if err != nil {
		return 0, err
	}
	return result.RowsAffected(), nil
}

const revokeInvitation = `-- name: RevokeInvitation :execrows
UPDATE screen_track.invitations SET revoked_at = clock_timestamp()
WHERE workspace_id = $1 AND id = $2 AND accepted_at IS NULL AND revoked_at IS NULL
`

type RevokeInvitationParams struct {
	WorkspaceID pgtype.UUID `json:"workspace_id"`
	ID          pgtype.UUID `json:"id"`
}

func (q *Queries) RevokeInvitation(ctx context.Context, arg RevokeInvitationParams) (int64, error) {
	result, err := q.db.Exec(ctx, revokeInvitation, arg.WorkspaceID, arg.ID)
	if err != nil {
		return 0, err
	}
	return result.RowsAffected(), nil
}

const scopeWorkspace = `-- name: ScopeWorkspace :exec
SELECT set_config('screen_track.workspace', $1::uuid::text, true)
`

func (q *Queries) ScopeWorkspace(ctx context.Context, workspaceID pgtype.UUID) error {
	_, err := q.db.Exec(ctx, scopeWorkspace, workspaceID)
	return err
}

const updateMemberRole = `-- name: UpdateMemberRole :execrows
UPDATE screen_track.memberships SET role = $3 WHERE workspace_id = $1 AND account_id = $2 AND active
`

type UpdateMemberRoleParams struct {
	WorkspaceID pgtype.UUID `json:"workspace_id"`
	AccountID   pgtype.UUID `json:"account_id"`
	Role        string      `json:"role"`
}

func (q *Queries) UpdateMemberRole(ctx context.Context, arg UpdateMemberRoleParams) (int64, error) {
	result, err := q.db.Exec(ctx, updateMemberRole, arg.WorkspaceID, arg.AccountID, arg.Role)
	if err != nil {
		return 0, err
	}
	return result.RowsAffected(), nil
}

const updateWorkspace = `-- name: UpdateWorkspace :exec
UPDATE screen_track.workspaces SET name = $2, time_zone = $3 WHERE id = $1
`

type UpdateWorkspaceParams struct {
	ID       pgtype.UUID `json:"id"`
	Name     string      `json:"name"`
	TimeZone string      `json:"time_zone"`
}

func (q *Queries) UpdateWorkspace(ctx context.Context, arg UpdateWorkspaceParams) error {
	_, err := q.db.Exec(ctx, updateWorkspace, arg.ID, arg.Name, arg.TimeZone)
	return err
}

const upsertAssignment = `-- name: UpsertAssignment :execrows
INSERT INTO screen_track.reviewer_assignments (workspace_id, reviewer_id, subject_id)
VALUES ($1, $2, $3) ON CONFLICT DO NOTHING
`

type UpsertAssignmentParams struct {
	WorkspaceID pgtype.UUID `json:"workspace_id"`
	ReviewerID  pgtype.UUID `json:"reviewer_id"`
	SubjectID   pgtype.UUID `json:"subject_id"`
}

func (q *Queries) UpsertAssignment(ctx context.Context, arg UpsertAssignmentParams) (int64, error) {
	result, err := q.db.Exec(ctx, upsertAssignment, arg.WorkspaceID, arg.ReviewerID, arg.SubjectID)
	if err != nil {
		return 0, err
	}
	return result.RowsAffected(), nil
}
