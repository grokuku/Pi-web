import { useState } from "react";
import { HolafIcon } from "../icons/HolafIcon";
import { ModalDialog } from "../common/ModalDialog";
import { useTranslation } from "../../i18n";

interface Props {
  project: Project;
  onClose: () => void;
  onConfigured: () => void;
}

import type { Project } from "../../types";

export function GitIdentityModal({ project, onClose, onConfigured }: Props) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const handleSave = async () => {
    if (!name.trim() || !email.trim()) {
      setError(t("git.identity.nameEmailRequired"));
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/projects/${project.id}/git/identity`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), email: email.trim() }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || t("git.identity.saveFailed"));
      }
      onConfigured();
    } catch (err: any) {
      setError(err.message);
      setLoading(false);
    }
  };

  return (
    <ModalDialog id="git-identity" onClose={onClose}>
        {/* Header */}
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <HolafIcon name="user" size={16} className="text-hacker-warn" />
            <span className="text-hacker-warn font-bold text-sm tracking-wider">
              {t("git.identity.title")}
            </span>
          </div>
          <button onClick={onClose} className="text-hacker-text-dim hover:text-hacker-text">
            <HolafIcon name="x" size={16} />
          </button>
        </div>

        <div className="text-hacker-text-dim text-xs mb-4 bg-hacker-bg/30 border border-hacker-border p-2">
          {t("git.identity.intro")}
        </div>

        {error && (
          <div className="text-hacker-error text-xs mb-3 border border-hacker-error/30 p-2 flex items-center gap-1.5">
            <span>⚠</span>
            {error}
          </div>
        )}

        <div className="space-y-3">
          <div>
            <label className="text-hacker-text-dim text-[10px] block mb-1 flex items-center gap-1.5">
              <HolafIcon name="user" size={10} />
              {t("git.identity.nameLabel")}
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="input-hacker w-full text-xs"
              placeholder="John Doe"
              autoFocus
              onKeyDown={(e) => { if (e.key === "Enter") handleSave(); }}
            />
          </div>

          <div>
            <label className="text-hacker-text-dim text-[10px] block mb-1 flex items-center gap-1.5">
              <HolafIcon name="mail" size={10} />
              {t("git.identity.emailLabel")}
            </label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="input-hacker w-full text-xs"
              placeholder="john@example.com"
              onKeyDown={(e) => { if (e.key === "Enter") handleSave(); }}
            />
          </div>
        </div>

        <div className="flex gap-2 justify-end pt-4">
          <button onClick={onClose} className="btn-hacker text-xs" disabled={loading}>
            {t("git.auth.cancel")}
          </button>
          <button
            onClick={handleSave}
            className="btn-hacker text-xs flex items-center gap-1.5"
            disabled={loading || !name.trim() || !email.trim()}
          >
            {loading ? (
              <HolafIcon name="refresh" size={12} className="animate-spin" />
            ) : (
              <HolafIcon name="user" size={12} />
            )}
            {loading ? t("git.auth.saving") : t("git.identity.save")}
          </button>
        </div>
    </ModalDialog>
  );
}