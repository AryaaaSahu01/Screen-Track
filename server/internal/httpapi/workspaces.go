package httpapi

import (
	"context"
	"net/http"
	"strconv"
	"strings"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/db"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/identity"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/store"
	"github.com/jackc/pgx/v5/pgtype"
)

type workspaceInput struct {
	Name     string `json:"name"`
	TimeZone string `json:"time_zone"`
}

func isBusiness(w db.GetWorkspaceRow) error {
	if w.Kind != "business" {
		return notFound()
	}
	return nil
}

func isAdmin(w db.GetWorkspaceRow) error {
	if err := isBusiness(w); err != nil {
		return err
	}
	if w.Role != "owner" && w.Role != "coordinator" {
		return forbidden()
	}
	return nil
}

func isBusinessOwner(w db.GetWorkspaceRow) error {
	if err := isBusiness(w); err != nil {
		return err
	}
	if w.Role != "owner" {
		return forbidden()
	}
	return nil
}

func isElevatedOwner(w db.GetWorkspaceRow, a db.BindSessionRow) error {
	if err := isBusinessOwner(w); err != nil {
		return err
	}
	return needElevation(a)
}

func isMemberRole(role string) bool {
	return role == "member" || role == "coordinator" || role == "reviewer"
}

func audit(ctx context.Context, q *db.Queries, workspace pgtype.UUID, action string, target pgtype.UUID) error {
	return q.AppendAuditEvent(ctx, db.AppendAuditEventParams{WorkspaceID: workspace, Action: action, TargetID: target})
}

func listWorkSpaces(r *http.Request, q *db.Queries, _ db.BindSessionRow) (response, error) {
	size, after, err := readIDCursor(r)
	if err != nil {
		return response{}, err
	}
	rows, err := q.ListWorkSpaces(r.Context(), db.ListWorkSpacesParams{AfterID: after, PageSize: size + 1})
	if err != nil {
		return response{}, err
	}
	return jsonResponse(http.StatusOK, makePage(rows, size, func(row db.ListWorkSpacesRow) string { return row.ID.String() })), nil
}

func getWorkspace(_ *http.Request, _ *db.Queries, _ db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
	return jsonResponse(http.StatusOK, w), nil
}

func (s *Server) createWorkspace(r *http.Request, q *db.Queries, _ db.BindSessionRow) (response, error) {
	body, err := readJSON[struct {
		workspaceInput
		RequestID string `json:"request_id"`
	}](r)
	if err != nil {
		return response{}, err
	}
	requestID, err := parseID(body.RequestID)
	if err != nil {
		return response{}, err
	}
	name, zone, err := workspaceLabel(body.Name, body.TimeZone)
	if err != nil {
		return response{}, err
	}
	ctx := r.Context()
	id, err := q.CreateBusiness(ctx, db.CreateBusinessParams{
		RequestID: requestID, Name: name, Timezone: zone, WorkspaceLimit: s.cfg.BusinessLimit,
	})
	if err != nil {
		return response{}, err
	}
	return workspaceResponse(ctx, q, id, http.StatusCreated)
}

func workspaceResponse(ctx context.Context, q *db.Queries, id pgtype.UUID, status int) (response, error) {
	if err := q.ScopeWorkspace(ctx, id); err != nil {
		return response{}, err
	}
	w, err := q.getWorkspace(ctx, id)
	if err != nil {
		return response{}, err
	}
	return jsonResponse(status, w), nil
}

func updateWorkspace(r *http.Request, q *db.Queries, _ db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
	if w.Role != "owner" {
		return response{}, forbidden()
	}
	body, err := readJSON[workspaceInput](r)
	if err != nil {
		return response{}, err
	}
	name, zone, err := workspaceLabel(body.Name, body.TimeZone)
	if err != nil {
		return response{}, err
	}
	if name != w.Name || zone != w.TimeZone {
		ctx := r.Context()
		if err := q.updateWorkspace(ctx, db.updateWorkspaceParams{ID: w.ID, Name: name, Timezone: zone}); err != nil {
			return response{}, err
		}
		if w.Kind == "business" {
			if err := audit(ctx, q, w.ID, "workspace.settings_updated", w.ID); err != nil {
				return response{}, err
			}
		}
		w.Name, w.TimeZone = name, zone
	}
	return jsonResponse(http.StatusOK, w), nil
}

func archiveWorkspace(r *http.Request, q *db.Queries, a db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
	if err := isElevatedOwner(w, a); err != nil {
		return response{}, err
	}
	return noContent(), q.ArchiveBusiness(r.Context(), w.ID)
}

func listMembers(r *http.Request, q *db.Queries, _ db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
	if err := isAdmin(w); err != nil {
		return response{}, err
	}
	size, after, err := readIDCursor(r)
	if err != nil {
		return response{}, err
	}
	rows, err := q.listMembers(r.Context(), db.ListMembersParams{WorkspaceID: w.ID, AfterID: after, PageSize: size + 1})
	if err != nil {
		return response{}, err
	}
	return jsonResponse(http.StatusOK, makePage(rows, size, func(row db.ListMembersRow) string { return row.AccountID.String() })), nil
}

func setMemberRole(r *http.Request, q *db.Queries, a db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
	if err := isElevatedOwner(w, a); err != nil {
		return response{}, err
	}
	target, err := parseID(r.PathValue("account"))
	if err != nil {
		return response{}, err
	}
	if target == w.OwnerID {
		return response{}, conflict("owner_transfer_required", "Transfer ownership before changing the owner's role.")
	}
	body, err := readJSON[struct {
		Role string `json:"role"`
	}](r)
	if err != nil {
		return response{}, err
	}
	if !isMemberRole(body.Role) {
		return response{}, invalid("Use member, coordinator or reviewer as the role.")
	}
	ctx := r.Context()
	row, err := activeMembership(ctx, q, w.ID, target)
	if err != nil {
		return response{}, err
	}
	if row.Role == body.Role {
		return noContent(), nil
	}
	if row.Role == "reviewer" {
		if err := q.DeleteReviewerAssignments(ctx, db.DeleteReviewerAssignmentsParams{WorkspaceID: w.ID, AccountID: target, Role: body.Role}); err != nil {
			return response{}, err
		}
	}
	if _, err := q.UpdateMemberRole(ctx, db.UpdateMemberRoleParams{WorkspaceID: w.ID, AccountID: target, Role: body.Role}); err != nil {
		return response{}, err
	}
	return noContent(), audit(ctx, q, w.ID, "membership.role_changed", target)
}

func activeMembership(ctx context.Context, q *db.Queries, workspace, account pgtype.UUID) (db.GetMembershipRow, error) {
	row, err := q.GetMembership(ctx, db.GetMembershipParams{WorkspaceID: workspace, AccountID: account})
	if err == nil && !row.Active {
		err = notFound()
	}
	return row, err
}

func removeMember(r *http.Request, q *db.Queries, a db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
	if err := isAdmin(w); err != nil {
		return response{}, err
	}
	target, err := parseID(r.PathValue("account"))
	if err != nil {
		return response{}, err
	}
	if target == w.OwnerID && w.Role != "owner" {
		return response{}, forbidden()
	}
	if w.Role == "owner" && target != w.OwnerID {
		row, err := q.GetMembership(r.Context(), db.GetMembershipParams{WorkspaceID: w.ID, AccountID: target})
		if err != nil && !store.IsMissing(err) {
			return response{}, err
		}
		if row.Active && row.Role != "member" {
			if err := needElevation(a); err != nil {
				return response{}, err
			}
		}
	}
	return noContent(), offboard(r.Context(), q, w.ID, target)
}

func leaveWorkspace(r *http.Request, q *db.Queries, a db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
	if err := isBusiness(w); err != nil {
		return response{}, err
	}
	return noContent(), offboard(r.Context(), q, w.ID, a.Id)
}

func offboard(ctx context.Context, q *db.Queries, workspace, account pgtype.UUID) error {
	_, err := q.offboardMember(ctx, db.offboardMemberParams{WorkspaceID: workspace, AccountID: account})
	return err
}

func listInvitations(r *http.Request, q *db.Queries, _ db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
	if err := isBusinessOwner(w); err != nil {
		return response{}, err
	}
	size, after, err := readIDCursor(r)
	if err != nil {
		return response{}, err
	}
	rows, err := q.ListInvitations(r.Context(), db.ListInvitationsParams{WorkspaceID: w.ID, AfterID: after, PageSize: size + 1})
	if err != nil {
		return response{}, err
	}
	return jsonResponse(http.StatusOK, makePage(rows, size, func(row db.ListInvitationsRow) string { return row.ID.String() })), nil
}

func createInvitation(r *http.Request, q *db.Queries, a db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
	if err := isElevatedOwner(w, a); err != nil {
		return response{}, err
	}
	body, err := readJSON[struct {
		Email string `json:"email"`
		Role  string `json:"role"`
		Token string `json:"token"`
	}](r)
	if err != nil {
		return response{}, err
	}
	email, valid := identity.NormalizeEmail(body.Email)
	hash := identity.Hashtoken(body.Token)
	if !valid || !isMemberRole(body.Role) || hash == nil {
		return response{}, invalid("Provide a valid email, membership role and 32-byte random invitation token.")
	}
	row, err := q.PutInvitation(r.Context(), db.PutInvitationParams{WorkspaceID: w.ID, Email: email, Role: body.Role, TokenHash: hash})
	if err != nil {
		return response{}, err
	}
	return jsonResponse(http.StatusCreated, row), nil
}

func cancelInvitation(r *http.Request, q *db.Queries, a db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
	if err := isElevatedOwner(w, a); err != nil {
		return response{}, err
	}
	id, err := parseID(r.PathValue("invitation"))
	if err != nil {
		return response{}, err
	}
	ctx := r.Context()
	n, err := q.RevokeInvitation(ctx, db.RevokeInvitationParams{WorkspaceID: w.ID, ID: id})
	if err == nil && n != 0 {
		err = audit(ctx, q, w.ID, "invitation.revoked", id)
	}
	return noContent(), err
}

func (s *Server) acceptInvitation(r *http.Request, q *db.Queries, _ db.BindSessionRow) (response, error) {
	body, err := readJSON[struct {
		Token string `json:"token"`
	}](r)
	if err != nil {
		return response{}, err
	}
	hash := identity.HashToken(body.Token)
	if hash == nil {
		return response{}, notFound()
	}
	ctx := r.Context()
	id, err := q.AcceptInvitation(ctx, db.AcceptInvitationParams{TokenHash: hash, MemberLimit: s.cfg.MemberLimit})
	if err != nil {
		return response{}, err
	}
	return workspaceResponse(ctx, q, id, http.StatusOK)
}

func setAssignment(add bool) tenantEndpoint {
	return func(r *http.Request, q *db.Queries, a db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
		if err := isElevatedOwner(w, a); err != nil {
			return response{}, err
		}
		reviewer, err := parseID(r.PathValue("reviewer"))
		if err != nil {
			return response{}, err
		}
		subject, err := parseID(r.PathValue("member"))
		if err != nil {
			return response{}, err
		}
		if reviewer == w.OwnerID || reviewer == subject {
			return response{}, invalid("Use an active reviewer and a different active member")
		}
		ctx := r.Context()
		var changed int64
		action := "review_scope.removed"
		if add {
			m, err := activeMembership(ctx, q, w.ID, reviewer)
			if err != nil {
				return response{}, err
			}
			if m.Role != "reviewer" {
				return response{}, conflict("reviewer_required", "The account needs the role before it can be assigned.")
			}
			if _, err := activeMembership(ctx, q, w.ID, subject); err != nil {
				return response{}, err
			}
			action = "review_scope.assigned"
			changed, err = q.UpsertAssignment(ctx, db.UpsertAssignmentParams{WorkspaceID: w.ID, ReviewerID: reviewer, SubjectID: subject})
			if err != nil {
				return response{}, err
			}
		} else {
			changed, err = q.RemoveAssignment(ctx, db.RemoveAssignmentParams{WorkspaceID: w.ID, ReviewerID: reviewer, SubjectID: subject})
			if err != nil {
				return response{}, err
			}
		}
		if changed != 0 {
			err = q.AppendReviewAuditEvent(ctx, db.AppendAuditEventParams{
				WorkspaceID: w.ID, Action: action, TargetID: reviewer, SubjectID: subject,
			})
		}
		return noContent(), err
	}
}

func listAssignments(r *http.Request, q *db.Queries, _ db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
	if err := isBusiness(w); err != nil {
		return response{}, err
	}
	if w.Role != "owner" && w.Role != "reviewer" {
		return response{}, forbidden()
	}
	size, err := pageSize(r)
	if err != nil {
		return response{}, err
	}
	params := db.ListAssignmentsParams{WorkspaceID: w.ID, PageSize: size + 1}
	if cursor := r.URL.Query().Get("cursor"); cursor != "" {
		left, right, ok := strings.Cut(cursor, ".")
		if !ok {
			return response{}, invalid("Use a cursor from the preceding page.")
		}
		if params.AfterReviewer, err = parseID(left); err != nil {
			return response{}, err
		}
		if params.AfterSubject, err = parseID(right); err != nil {
			return response{}, err
		}
	}
	rows, err := q.ListAssignments(r.Context(), params)
	if err != nil {
		return response{}, err
	}
	return jsonResponse(http.StatusOK, makePage(rows, size, func(row db.ListAssignmentsRow) string {
		return row.ReviewerID.String() + "." + row.SubjectID.String()
	})), nil
}

func getTransfer(r *http.Request, q *db.Queries, _ db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
	if err := isBusiness(w); err != nil {
		return response{}, err
	}
	transfer, err := q.GetTransfer(r.Context(), w.ID)
	if err != nil {
		return response{}, err
	}
	return jsonResponse(http.StatusOK, transfer), nil
}

func requestTransfer(r *http.Request, q *db.Queries, a db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
	if err := isElevatedOwner(w, a); err != nil {
		return response{}, err
	}
	body, err := readJSON[struct {
		AccountID string `json:"account_id"`
	}](r)
	if err != nil {
		return response{}, err
	}
	target, err := parseID(body.AccountID)
	if err != nil {
		return response{}, err
	}
	if target == a.ID {
		return response{}, invalid("Choose a different active workspacce member.")
	}
	ctx := r.Context()
	if _, err := activeMembership(ctx, q, w.ID, target); err != nil {
		return response{}, err
	}
	existing, err := q.GetTransfer(ctx, w.ID)
	if err == nil {
		if existing.ToAccountID == target {
			return jsonResponse(http.StatusOK, existing), nil
		}
		return response{}, conflict("transfer_pending", "Cancel the pending ownership transfer before choosing another member.")
	}
	if !store.IsMissing(err) {
		return response{}, err
	}
	transfer, err := q.PutTransfer(ctx, db.PutTransferParams{WorkspaceID: w.ID, ToAccountID: target})
	if err != nil {
		return response{}, err
	}
	if err = audit(ctx, q, w.ID, "ownership.requested", target); err != nil {
		return response{}, err
	}
	return jsonResponse(http.StatusCreated, transfer), nil
}

func cancelTransfer(r *http.Request, q *db.Queries, a db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
	if err := isElevatedOwner(w, a); err != nil {
		return response{}, err
	}
	id, err := parseID(r.PathValue("transfer"))
	if err != nil {
		return response{}, err
	}
	ctx := r.Context()
	n, err := q.cancelTransfer(ctx, db.cancelTransferParams{WorkspaceID: w.ID, ID: id})
	if err == nil && n != 0 {
		err = audit(ctx, q, w.ID, "ownership.cancelled", id)
	}
	return noContent(), err
}

func (s *Server) acceptTransfer(r *http.Request, q *db.Queries, a db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
	if err := isBusiness(w); err != nil {
		return response{}, err
	}
	if err := needElevation(a); err != nil {
		return response{}, err
	}
	id, err := parseID(r.PathValue("transfer"))
	if err != nil {
		return response{}, err
	}
	ctx := r.Context()
	if err := q.AcceptTransfer(ctx, db.AcceptTransferParams{WorkspaceID: w.ID, TransferID: id, WorkspaceLimit: s.cfg.BusinessLimit}); err != nil {
		return response{}, err
	}
	return workspaceResponse(ctx, q, w.ID, http.StatusOK)
}

func listAudit(r *http.Request, q *db.Queries, _ db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
	if err := isBusinessOwner(w); err != nil {
		return response{}, err
	}
	size, err := pageSize(r)
	if err != nil {
		return response{}, err
	}
	params := db.ListAuditEventsParams{WorkspaceID: w.ID, PageSize: size + 1}
	if cursor := r.URL.Query().Get("cursor"); cursor != "" {
		n, err := strconv.ParseInt(cursor, 10, 64)
		if err != nil || n < 1 {
			return response{}, invalid("Use a cursor from the preceding page.")
		}
		params.BeforeID = pgtype.Int8{Int64: n, Valid: true}
	}
	rows, err := q.ListAuditEvents(r.Context(), params)
	if err != nil {
		return response{}, err
	}
	return jsonResponse(http.StatusOK, makePage(rows, size, func(row db.ListAuditEventsRow) string {
		return strconv.FormatInt(row.ID, 10)
	})), nil
}
