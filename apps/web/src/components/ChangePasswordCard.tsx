"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { toFriendlyMessage } from "@/lib/friendly-messages";
import { PasswordInput } from "./PasswordInput";
import { WakingUpNotice } from "./WakingUpNotice";

export function ChangePasswordCard() {
  const router = useRouter();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [wakingUp, setWakingUp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (!saving) {
      setWakingUp(false);
      return;
    }
    const timer = window.setTimeout(() => setWakingUp(true), 2500);
    return () => window.clearTimeout(timer);
  }, [saving]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setSuccess(null);

    if (newPassword.length < 8) {
      setError("New password must be at least 8 characters.");
      return;
    }

    if (newPassword !== confirmPassword) {
      setError("New password and confirm password do not match.");
      return;
    }

    if (newPassword === currentPassword) {
      setError("New password must be different from your current password.");
      return;
    }

    setSaving(true);
    try {
      const response = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword,
        }),
      });

      if (response.status === 401) {
        router.replace("/login");
        return;
      }

      const data = (await response.json()) as {
        ok?: boolean;
        revoked_other_tokens?: number;
        error?: { code?: string; message?: string };
      };

      if (!response.ok || !data.ok) {
        setError(
          toFriendlyMessage(
            data.error?.message ?? "Could not change your password. Please try again.",
            data.error?.code,
          ),
        );
        return;
      }

      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      const revoked = data.revoked_other_tokens ?? 0;
      setSuccess(
        revoked > 0
          ? `Password updated. Signed out ${revoked} other session${revoked === 1 ? "" : "s"}.`
          : "Password updated.",
      );
    } catch {
      setError("Could not reach the server. Please try again shortly.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mt-6 min-w-0 rounded-2xl border border-orange-100 bg-white p-4 shadow-sm sm:p-8">
      <h2 className="text-lg font-bold text-gray-900">Change password</h2>
      <p className="mt-1 text-sm text-gray-600">
        Update your password. Other devices signed into your account will be logged out.
      </p>

      <form onSubmit={handleSubmit} className="mt-5 space-y-4">
        <div>
          <label
            htmlFor="current-password"
            className="block text-sm font-medium text-gray-800"
          >
            Current password
          </label>
          <PasswordInput
            id="current-password"
            required
            autoComplete="current-password"
            value={currentPassword}
            onChange={setCurrentPassword}
            disabled={saving}
            placeholder="Enter your current password"
          />
        </div>

        <div>
          <label
            htmlFor="new-password"
            className="block text-sm font-medium text-gray-800"
          >
            New password
          </label>
          <PasswordInput
            id="new-password"
            required
            minLength={8}
            autoComplete="new-password"
            value={newPassword}
            onChange={setNewPassword}
            disabled={saving}
            placeholder="At least 8 characters"
          />
        </div>

        <div>
          <label
            htmlFor="confirm-password"
            className="block text-sm font-medium text-gray-800"
          >
            Confirm new password
          </label>
          <PasswordInput
            id="confirm-password"
            required
            minLength={8}
            autoComplete="new-password"
            value={confirmPassword}
            onChange={setConfirmPassword}
            disabled={saving}
            placeholder="Re-enter your new password"
          />
        </div>

        <WakingUpNotice visible={wakingUp} />

        {error ? (
          <p
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
          >
            {error}
          </p>
        ) : null}

        {success ? (
          <p
            role="status"
            className="rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800"
          >
            {success}
          </p>
        ) : null}

        <button
          type="submit"
          disabled={saving}
          className="min-h-11 w-full rounded-lg bg-[#fc8019] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[#e06a0a] disabled:opacity-60 sm:w-auto"
        >
          {saving ? "Updating password..." : "Update password"}
        </button>
      </form>
    </div>
  );
}
