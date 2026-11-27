package httpapi

import (
	"context"
	"net/http"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/db"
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
	rows, err := q.ListWorkSpaces(r.Context(), dbb.ListWorkSpacesParams{AfterID: after, PageSize: size + 1})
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
		return response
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
	}]
}
