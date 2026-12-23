import { redirect } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { OrdersClient } from "@/components/OrdersClient";
import { callBackend } from "@/lib/backend";
import { sanitizeUser } from "@/lib/schemas";
import { getSessionTokenFromCookies } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function OrdersPage() {
  const token = await getSessionTokenFromCookies();
  if (!token) {
    redirect("/login");
  }

  const profileResult = await callBackend<{ user?: unknown }>("/api/profile", {
    method: "GET",
    token,
  });

  if (!profileResult.ok && profileResult.status === 401) {
    redirect("/login");
  }

  const user = profileResult.ok ? sanitizeUser(profileResult.data.user) : null;
  const hasLocation = Boolean(user && user.lat !== null && user.lng !== null);

  return (
    <AppShell userEmail={user?.email ?? "Signed in"} hasLocation={hasLocation}>
      <OrdersClient />
    </AppShell>
  );
}
