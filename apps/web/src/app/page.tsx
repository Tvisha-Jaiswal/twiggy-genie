import { redirect } from "next/navigation";
import { AddressRequiredBanner } from "@/components/AddressRequiredBanner";
import { AppShell } from "@/components/AppShell";
import { ChatClient } from "@/components/ChatClient";
import { callBackend } from "@/lib/backend";
import { getClockOffsetMs } from "@/lib/clock";
import { sanitizeUser } from "@/lib/schemas";
import { getSessionTokenFromCookies } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const token = await getSessionTokenFromCookies();
  if (!token) {
    redirect("/login");
  }

  const profileResult = await callBackend<{ user?: unknown }>("/api/profile", {
    method: "GET",
    token,
  });

  if (!profileResult.ok) {
    if (profileResult.status === 401) {
      redirect("/login");
    }

    return (
      <AppShell userEmail="Signed in">
        <main className="mx-auto max-w-3xl px-4 py-12">
          <div className="rounded-2xl border border-orange-200 bg-white p-6 shadow-sm sm:p-8">
            <h1 className="text-xl font-bold text-gray-900">Server is waking up</h1>
            <p className="mt-2 text-sm text-gray-600">
              {profileResult.error.message} Refresh this page in a moment.
            </p>
          </div>
        </main>
      </AppShell>
    );
  }

  const user = sanitizeUser(profileResult.data.user);
  if (!user) {
    redirect("/login");
  }

  const hasLocation = user.lat !== null && user.lng !== null;

  return (
    <AppShell userEmail={user.email} hasLocation={hasLocation} fillViewport>
      <main className="mx-auto flex w-full max-w-4xl flex-1 min-h-0 flex-col gap-2 px-2 py-2 sm:gap-3 sm:px-4 sm:py-4">
        {!user.address?.trim() ? (
          <div className="shrink-0">
            <AddressRequiredBanner />
          </div>
        ) : null}
        <ChatClient
          userId={user.id}
          userCity={user.city}
          clockOffsetMs={getClockOffsetMs()}
        />
      </main>
    </AppShell>
  );
}
