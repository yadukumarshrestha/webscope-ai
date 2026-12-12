"use client";

import { useCallback, useEffect, useState } from "react";
import { Clipboard, Download, History, LoaderCircle, MailPlus, RefreshCw, ShieldCheck, UserMinus, Users } from "lucide-react";

type Props = { workspaceId: string; role: "owner" | "admin" | "analyst" | "viewer" | undefined };
type Member = { user_id: string; email: string; display_name: string | null; role: string; joined_at: string };
type Invitation = { id: string; email: string; role: string; expires_at: string; created_at: string };
type AuditEvent = { id: string; actor_email: string | null; action: string; resource_type: string; resource_id: string | null; metadata_json: string; created_at: string };

const API_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "").trim().replace(/\/$/, "");

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (init.body) headers.set("Content-Type", "application/json");
  const response = await fetch(`${API_BASE}${path}`, {
    ...init, headers, credentials: "include", cache: "no-store"
  });
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try { const body = await response.json() as { message?: string }; message = body.message || message; } catch {}
    throw new Error(message);
  }
  return response.json() as Promise<T>;
}

export function WorkspaceGovernance({ workspaceId, role }: Props) {
  const [members, setMembers] = useState<Member[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [email, setEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"admin" | "analyst" | "viewer">("analyst");
  const [invitationToken, setInvitationToken] = useState("");
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const canView = role === "owner" || role === "admin";
  const isOwner = role === "owner";
  const prefix = `/api/v1/workspaces/${encodeURIComponent(workspaceId)}`;

  const refresh = useCallback(async () => {
    if (!canView || !workspaceId) return;
    setLoading(true);
    setError("");
    try {
      const [directory, audit] = await Promise.all([
        api<{ members: Member[]; invitations: Invitation[] }>(`${prefix}/members`),
        api<{ events: AuditEvent[] }>(`${prefix}/audit-events`)
      ]);
      setMembers(directory.members);
      setInvitations(directory.invitations);
      setEvents(audit.events);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load workspace governance.");
    } finally {
      setLoading(false);
    }
  }, [canView, workspaceId, prefix]);

  useEffect(() => { void refresh(); }, [refresh]);

  const exportWorkspace = async () => {
    setBusyId("export");
    setError("");
    setNotice("");
    try {
      const response = await fetch(`${API_BASE}${prefix}/export.json`, {
        credentials: "include",
        cache: "no-store",
        headers: { Accept: "application/json" }
      });
      if (!response.ok) {
        let message = `Workspace export failed (${response.status})`;
        try { const body = await response.json() as { message?: string }; message = body.message || message; } catch {}
        throw new Error(message);
      }
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = `webscope-workspace-${workspaceId}-export.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(objectUrl);
      setNotice("Workspace data export downloaded. Check the export file's truncated flag and row limits.");
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not export workspace data.");
    } finally {
      setBusyId("");
    }
  };

  const invite = async () => {
    setBusyId("invite");
    setError("");
    setNotice("");
    setInvitationToken("");
    try {
      const result = await api<{ invitation_token: string; invitation: Invitation }>(
        `${prefix}/invitations`,
        { method: "POST", body: JSON.stringify({ email, role: inviteRole }) }
      );
      setInvitationToken(result.invitation_token);
      setEmail("");
      setNotice("Invitation created. Copy the token and send it securely to the invited email address. WebScope does not send email.");
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create invitation.");
    } finally {
      setBusyId("");
    }
  };

  const revoke = async (id: string) => {
    setBusyId(id);
    setError("");
    try {
      await api(`${prefix}/invitations/${encodeURIComponent(id)}/revoke`, { method: "POST", body: JSON.stringify({}) });
      setNotice("Invitation revoked.");
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not revoke invitation.");
    } finally {
      setBusyId("");
    }
  };

  const changeRole = async (member: Member, nextRole: string) => {
    setBusyId(member.user_id);
    setError("");
    try {
      await api(`${prefix}/members/${encodeURIComponent(member.user_id)}/role`, {
        method: "POST", body: JSON.stringify({ role: nextRole })
      });
      setNotice(`Updated ${member.email}'s role to ${nextRole}.`);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not change member role.");
    } finally {
      setBusyId("");
    }
  };

  const removeMember = async (member: Member) => {
    setBusyId(member.user_id);
    setError("");
    try {
      await api(`${prefix}/members/${encodeURIComponent(member.user_id)}/remove`, {
        method: "POST", body: JSON.stringify({})
      });
      setNotice(`Removed ${member.email} from this workspace.`);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not remove workspace member.");
    } finally {
      setBusyId("");
    }
  };

  const copyToken = async () => {
    try {
      await navigator.clipboard.writeText(invitationToken);
      setNotice("One-time invitation token copied.");
    } catch {
      setError("Clipboard access is unavailable. Select and copy the token manually.");
    }
  };

  if (!canView) return null;

  return (
    <section className="governance-panel" id="workspace-governance">
      <div className="governance-heading">
        <div><span className="eyebrow">WORKSPACE SECURITY</span><h2>Members & audit trail</h2><p>Manage access, one-time invitations and workspace security events.</p></div>
        <div className="governance-header-actions">
          <button className="outline-button" disabled={busyId === "export"} onClick={() => void exportWorkspace()}>
            {busyId === "export" ? <LoaderCircle className="spin" size={13}/> : <Download size={13}/>} Export workspace JSON
          </button>
          <button className="outline-button" disabled={loading} onClick={() => void refresh()}>
            {loading ? <LoaderCircle className="spin" size={13}/> : <RefreshCw size={13}/>} Refresh
          </button>
        </div>
      </div>
      {error && <p className="inline-error">{error}</p>}
      {notice && <p className="inline-success"><ShieldCheck size={13}/>{notice}</p>}

      <div className="governance-grid">
        <article className="governance-card">
          <div className="workbench-card-heading"><Users size={16}/><strong>Workspace members ({members.length})</strong></div>
          <div className="governance-members">
            {members.map((member) => (
              <div className="governance-member" key={member.user_id}>
                <div><strong>{member.display_name || member.email}</strong><small>{member.email} · Joined {member.joined_at}</small></div>
                {member.role === "owner" ? <span className="role-pill role-owner">Owner</span> : isOwner ? (
                  <div className="member-controls">
                    <select value={member.role} disabled={busyId === member.user_id} onChange={(event) => void changeRole(member, event.target.value)} aria-label={`Role for ${member.email}`}>
                      <option value="admin">Admin</option><option value="analyst">Analyst</option><option value="viewer">Viewer</option>
                    </select>
                    <button className="icon-button" title={`Remove ${member.email}`} disabled={busyId === member.user_id} onClick={() => void removeMember(member)}><UserMinus size={13}/></button>
                  </div>
                ) : <span className="role-pill">{member.role}</span>}
              </div>
            ))}
            {!members.length && <p className="site-muted">No workspace members found.</p>}
          </div>
          <p className="audit-privacy-note">The workspace owner cannot be removed or demoted using these controls. Only owners can change roles or remove existing members.</p>
        </article>

        <article className="governance-card">
          <div className="workbench-card-heading"><MailPlus size={16}/><strong>Invite a member</strong></div>
          <div className="governance-invite-form">
            <label htmlFor="invite-email">Email address</label>
            <input id="invite-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="person@example.com" maxLength={254}/>
            <label htmlFor="invite-role">Workspace role</label>
            <select id="invite-role" value={inviteRole} onChange={(event) => setInviteRole(event.target.value as "admin" | "analyst" | "viewer")}>
              {isOwner && <option value="admin">Admin</option>}
              <option value="analyst">Analyst</option><option value="viewer">Viewer</option>
            </select>
            <button className="primary-small" disabled={busyId === "invite" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())} onClick={() => void invite()}>
              {busyId === "invite" ? <LoaderCircle className="spin" size={13}/> : <MailPlus size={13}/>} Create invitation
            </button>
          </div>
          {invitationToken && (
            <div className="invitation-token">
              <strong>One-time invitation token</strong>
              <code>{invitationToken}</code>
              <button className="outline-button" onClick={() => void copyToken()}><Clipboard size={13}/> Copy token</button>
            </div>
          )}
          <div className="governance-members">
            <strong className="subheading">Pending invitations</strong>
            {invitations.map((item) => (
              <div className="governance-member" key={item.id}>
                <div><strong>{item.email}</strong><small>{item.role} · Expires {item.expires_at}</small></div>
                <button className="text-link" disabled={busyId === item.id} onClick={() => void revoke(item.id)}>Revoke</button>
              </div>
            ))}
            {!invitations.length && <p className="site-muted">No pending invitations.</p>}
          </div>
          <p className="audit-privacy-note">Invitations expire after seven days and are bound to the exact email address. WebScope provides a copyable token; it does not send email.</p>
        </article>
      </div>

      <article className="governance-card governance-audit-card">
        <div className="workbench-card-heading"><History size={16}/><strong>Security audit events</strong><span className="site-muted">Latest 200 events</span></div>
        <div className="governance-events">
          {events.map((event) => (
            <div className="governance-event" key={event.id}>
              <div><strong>{event.action}</strong><small>{event.actor_email || "Former or removed user"} · {event.resource_type}{event.resource_id ? ` · ${event.resource_id}` : ""}</small></div>
              <time>{event.created_at}</time>
            </div>
          ))}
          {!events.length && <p className="site-muted">No audit events recorded yet.</p>}
        </div>
        <p className="audit-privacy-note">Audit events are append-only in the API. This view shows the latest 200 events; the current retention target is 365 days.</p>
      </article>
    </section>
  );
}
