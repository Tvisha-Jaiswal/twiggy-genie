import Link from "next/link";
import { redirect } from "next/navigation";
import { AddressRequiredBanner } from "@/components/AddressRequiredBanner";
import { Navbar } from "@/components/Navbar";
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
      <div className="min-h-screen">
        <Navbar userEmail="Signed in" />
        <main className="mx-auto max-w-3xl px-4 py-12">
          <div className="rounded-2xl border border-orange-200 bg-white p-6 shadow-sm sm:p-8">
            <h1 className="text-xl font-bold text-gray-900">Server is waking up</h1>
            <p className="mt-2 text-sm text-gray-600">
              {profileResult.error.message} Refresh this page in a moment.
            </p>
          </div>
        </main>
      </div>
    );
  }

  const user = sanitizeUser(profileResult.data.user);
  if (!user) {
    redirect("/login");
  }

  return (
    <div className="min-h-screen">
      <Navbar userEmail={user.email} />
      <main className="mx-auto max-w-3xl px-4 py-10 space-y-5">
        {!user.address?.trim() ? <AddressRequiredBanner /> : null}

        <section className="rounded-2xl border border-orange-100 bg-white p-6 shadow-sm sm:p-10">
          <div className="inline-flex rounded-full bg-orange-100 px-3 py-1 text-xs font-semibold text-orange-800">
            Coming next
          </div>
          <h1 className="mt-4 text-3xl font-bold tracking-tight text-gray-900">
            Twiggy Genie Chat
          </h1>
          <p className="mt-2 max-w-xl text-sm leading-relaxed text-gray-600">
            You are signed in as <span className="font-medium text-gray-900">{user.email}</span>.
            The ordering chat will live right here, using your saved city ({user.city}), diet (
            {user.diet}), and allergen preferences.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Link
              href="/profile"
              className="rounded-lg bg-[#fc8019] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[#e06a0a]"
            >
              Review profile
            </Link>
          </div>
        </section>
      </main>
    </div>
  );
}
