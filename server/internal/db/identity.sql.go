//version: sqlc v1.31.1

package db

import (
	"context"

	"github.com/jackc/pgx/v5/pgtype"
)

const bindSession = `-- name: BindSession :one
SELECT id::uuid, email::text, display_name::text, elevated::boolean
FROM screen_track.bind_session($1::bytea) AS a
`

type bindSessionRow struct {
	ID          pgtype.UUID `json:"id"`
	Email       string      `json:"email"`
	DisplayName string      `json:"display_name"`
	Elevated    bool        `json:"elevated"`
}

func (q *Queries) BindSession(ctx context.Context, tokenHash []byte) (BindSessionRow, error) {
	row := q.db.QueryRow(ctx, bindSession, tokenHash)
	var i BindSessionRow
	err := row.Scan(
		&i.ID,
		&i.Email,
		&i.DisplayName,
		&i.Elevated,
	)
	return i, err
}

const consumeRateLimit = `-- name: ConsumeRateLimit :one
INSERT INTO screen_track.rate_limits (bucket, hits, expires_at)
VALUES ($1::bytea, 1, statement_timestamp() + $2::integer * interval '1 second')
ON CONFLICT (bucket) DO UPDATE
SET hits = CASE WHEN rate_limits.expires_at <= statement_timestamp() THEN 1
				ELSE least(rate_limits.hits + 1, $3::integer + 1) END,
	expires_at = CASE WHEN rate_limits.expires_at <= statement_timestamp() THEN EXCLUDED.expires_at
						ELSE rate_limts.expires_at END
RETURNING hits, expires_at
`

type ConsumeRateLimitParams struct {
	Bucket        []byte `json:"bucket"`
	WindowSeconds int32  `json:"window_seconds"`
	MaxHits       int32  `json:"max_hits"`
}

type ConsumeRateLimitRow struct {
	Hits      int32              `json:"hits"`
	ExpiresAt pgtype.Timestamptz `json:"expires_at"`
}

func (q *Queries) ConsumeRateLimit(ctx context.Context, arg ConsumeRateLimitParams) (ConsumeRateLimitRow, error) {
	row := q.db.QueryRow(ctx, consumeRateLimit, arg.Bucket, arg.WindowSeconds, arg.MaxHits)
	var i ConsumeRateLimitRow
	err := row.Scan(&i.Hits, &i.ExpiresAt)
	return i, err
}

const issueSession = `-- name: IssueSession :one
SELECT screen_track.issue_session($1::uuid, $2::bytea, $3::bytea,
	$4::integer, $5::integer)::timestamptz AS expires_at
`

type IssueSessionParams struct {
	AccountID       pgtype.UUID `json:"account_id"`
	TokenHash       []byte      `json:"token_hash"`
	PriorHash       []byte      `json:"prior_hash"`
	TtlSeconds      int32       `json:"ttl_seconds"`
	ElevatedSeconds int32       `json:"elevated_seconds"`
}

func (q *Queries) IssueSession(ctx context.Context, arg IssueSessionParams) (pgtype.Timestamptz, error) {
	row := q.db.QueryRow(ctx, issueSession,
		arg.AccountID,
		arg.TokenHash,
		arg.PriorHash,
		arg.TtlSeconds,
		arg.ElevatedSeconds,
	)
	var expires_at pgtype.Timestamptz
	err := row.Scan(&expires_at)
	return expires_at, err
}

const provisionAccount = `-- name: ProvisionAccount :one
SELECT screen_track.provision_account(
	$1::text, $2::text, $3::text,
	$4::text, $5::integer)::uuid
`

type ProvisionAccountParams struct {
	Issuer         string `json:"issuer"`
	Subject        string `json:"subject"`
	Email          string `json:"email"`
	DisplayName    string `json:"display_name"`
	AdmissionLimit int32  `json:"admission_limit"`
}

func (q *Queries) ProvisionAccount(ctx context.Context, arg ProvisionAccountParams) (pgtype.UUID, error) {
	row := q.db.QueryRow(ctx, provisionAccount,
		arg.Issuer,
		arg.Subject,
		arg.Email,
		arg.DisplayName,
		arg.AdmissionLimit,
	)
	var column_1 pgtype.UUID
	err := row.Scan(&column_1)
	return column_1, err
}

const purgeAuthState = `-- name: PurgeAuthState :exec
SELECT screen_track.purge_auth_state(500)
`

func (q *Queries) PurgeAuthState(ctx context.Context) error {
	_, err := q.db.Exec(ctx, purgeAuthState)
	return err
}

const putLoginFlow = `-- name: PutLoginFlow :exec
INSERT INTO screen_track.login_flows (state_hash, browser_hash, prior_session_hash, expires_at)
VALUES ($1, $2, $3, clock_timestamp() + $4::integer * interval '1 second')
`

type PutLoginFlowParams struct {
	StateHash        []byte `json:"state_hash"`
	BrowserHash      []byte `json:"browser_hash"`
	PriorSessionHash []byte `json:"prior_session_hash"`
	TtlSeconds       int32  `json:"ttl_seconds"`
}

func (q *Queries) PutLoginFlow(ctx context.Context, arg PutLoginFlowParams) error {
	_, err := q.db.Exec(ctx, putLoginFlow,
		arg.StateHash,
		arg.BrowserHash,
		arg.PriorSessionHash,
		arg.TtlSeconds,
	)
	return err
}

const revokeSession = `-- name: RevokeSession :exec
SELECT screen_track.revoke_session($1::bytea)
`

func (q *Queries) RevokeSession(ctx context.Context, tokenHash []byte) error {
	_, err := q.db.Exec(ctx, revokeSession, tokenHash)
	return err
}

const sessionActor = `-- name: SessionActor :one
SELECT id::uuid, email::text, display_name::text, elevated::boolean
FROM screen_track.session_actor($1::bytea) AS a
`

type SessionActorRow struct {
	ID          pgtype.UUID `json:"id"`
	Email       string      `json:"email"`
	DisplayName string      `json:"display_name"`
	Elevated    bool        `json:"elevated"`
}

func (q *Queries) SessionActor(ctx context.Context, tokenHash []byte) (SessionActorRow, error) {
	row := q.db.QueryRow(ctx, sessionActor, tokenHash)
	var i SessionActorRow
	err := row.Scan(
		&i.ID,
		&i.Email,
		&i.DisplayName,
		&i.Elevated,
	)
	return i, err
}

const takeLoginFlow = `-- name: TakeLoginFlow :one
DELETE FROM screen_track.login_flows
WHERE state_hash = $1 AND browser_hash = $2 AND expires_at > clock_timestamp()
RETURNING prior_session_hash, created_at
`

type TakeLoginFlowParams struct {
	StateHash   []byte `json:"state_hash"`
	BrowserHash []byte `json:"browser_hash"`
}

type TakeLoginFlow struct {
	PriorSessionHash []byte             `json:"prior_session_hash"`
	CreatedAt        pgtype.Timestamptz `json:"created_at"`
}

func (q *Queries) TakeLoginFlow(ctx context.Context, arg TakeLoginFlowParams) (TakeLoginFlowRow, error) {
	row := q.db.QueryRow(ctx, takeLoginFlow, arg.StateHash, arg.BrowserHash)
	var i TakeLoginFlow
	err := row.Scan(&i.PriorSessionHash, &i.CreatedAt)
	return i, err
}
