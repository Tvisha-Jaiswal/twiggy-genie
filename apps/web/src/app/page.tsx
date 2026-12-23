import { redirect } from "next/navigation";
import { AddressRequiredBanner } from "@/components/AddressRequiredBanner";
import { AppShell } from "@/components/AppShell";
import { ChatClient } from "@/components/ChatClient";
import { callBackend } from "@/lib/backend";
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
    <AppShell userEmail={user.email} hasLocation={hasLocation}>
      <main className="mx-auto max-w-4xl px-4 py-5 space-y-4">
        {!user.address?.trim() ? <AddressRequiredBanner /> : null}
        <ChatClient userId={user.id} userCity={user.city} />
      </main>
    </AppShell>
  );
}
