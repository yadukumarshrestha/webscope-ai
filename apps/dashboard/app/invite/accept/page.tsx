"use client";

import { useEffect, useState, type FormEvent } from "react";
import { CheckCircle2, LoaderCircle, LockKeyhole, ShieldCheck } from "lucide-react";

const API_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "").trim().replace(/\/$/, "");

export default function AcceptWorkspaceInvitationPage() {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const fromHash = window.location.hash.startsWith("#token=")
      ? decodeURIComponent(window.location.hash.slice(7))
      : "";
    if (fromHash) {
      setToken(fromHash);
      window.history.replaceState({}, "", window.location.pathname + window.location.search);
    }
  }, []);

  const accept = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`${API_BASE}/api/v1/invitations/accept`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        credentials: "include",
        cache: "no-store",
        body: JSON.stringify({ token: token.trim() })
      });
      const payload = await response.json() as { accepted?: boolean; workspace_id?: string; role?: string; message?: string };
      if (!response.ok) throw new Error(payload.message || `Invitation acceptance failed (${response.status}).`);
      setToken("");
      setNotice(`Invitation accepted. Your workspace role is ${payload.role}. Return to the WebScope dashboard and refresh your workspace list.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not accept this invitation.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="invite-accept-shell">
      <section className="invite-accept-card">
        <div className="invite-accept-mark"><ShieldCheck size={24}/></div>
        <span className="eyebrow">WEBSCOPE AI · WORKSPACE ACCESS</span>
        <h1>Accept a workspace invitation</h1>
        <p>Sign in to the WebScope API using the exact email address that received the invitation, then paste the one-time token supplied by your workspace owner or admin.</p>
        {error && <div className="notice notice-error">{error}</div>}
        {notice && <div className="invite-accept-success"><CheckCircle2 size={17}/>{notice}</div>}
        <form onSubmit={accept}>
          <label htmlFor="workspace-invite-token">Invitation token</label>
          <textarea
            id="workspace-invite-token"
            rows={3}
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder="Paste your one-time invitation token"
            maxLength={256}
            required
          />
          <button className="primary-button" type="submit" disabled={busy || token.trim().length < 20}>
            {busy ? <LoaderCircle className="spin" size={15}/> : <LockKeyhole size={15}/>} Accept invitation
          </button>
        </form>
        <p className="audit-privacy-note">Tokens expire after seven days, can be used once, and are bound to the signed-in email address. If your invitation expired, ask the workspace owner/admin to create a new one.</p>
        <a href="/" className="invite-back-link">Back to WebScope dashboard</a>
      </section>
    </main>
  );
}
