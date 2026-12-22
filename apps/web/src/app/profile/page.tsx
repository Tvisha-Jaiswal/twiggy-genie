"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { AddressRequiredBanner } from "@/components/AddressRequiredBanner";
import { Navbar } from "@/components/Navbar";
import { WakingUpNotice } from "@/components/WakingUpNotice";
import {
  DIET_OPTIONS,
  TRACKED_ALLERGENS,
  type Diet,
  type UserProfile,
} from "@/lib/schemas";

const TRACKED_KEYS = new Set<string>(TRACKED_ALLERGENS.map((a) => a.key));

const ALLERGEN_NOTE =
  "We track peanut, tree nut, dairy, gluten, soy, egg and shellfish. For any other allergy we remove dishes with that name, but cannot confirm the rest are free of it. Please check with the restaurant.";

function splitAllergens(list: string[]): { tracked: string[]; custom: string } {
  const tracked: string[] = [];
  const custom: string[] = [];
  for (const item of list) {
    const normalized = item.trim().toLowerCase();
    if (!normalized) continue;
    if (TRACKED_KEYS.has(normalized)) {
      tracked.push(normalized);
    } else {
      custom.push(normalized);
    }
  }
  return { tracked, custom: custom.join(", ") };
}

function mergeAllergens(tracked: string[], customText: string): string[] {
  const result = new Set<string>(tracked);
  for (const part of customText.split(",")) {
    const trimmed = part.trim().toLowerCase();
    if (trimmed.length > 0) {
      result.add(trimmed);
    }
  }
  return [...result];
}

export default function ProfilePage() {
  const router = useRouter();
  const [user, setUser] = useState<UserProfile | null>(null);
  const [city, setCity] = useState("");
  const [address, setAddress] = useState("");
  const [diet, setDiet] = useState<Diet>("nonveg");
  const [selectedAllergens, setSelectedAllergens] = useState<string[]>([]);
  const [customAllergens, setCustomAllergens] = useState("");
  const [budget, setBudget] = useState("");

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [wakingUp, setWakingUp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const busy = loading || saving;

  useEffect(() => {
    if (!busy) {
      setWakingUp(false);
      return;
    }
    const timer = window.setTimeout(() => setWakingUp(true), 2500);
    return () => window.clearTimeout(timer);
  }, [busy]);

  useEffect(() => {
    let active = true;

    async function loadProfile() {
      setLoading(true);
      setError(null);
      try {
        const response = await fetch("/api/profile", { cache: "no-store" });
        if (response.status === 401) {
          router.replace("/login");
          return;
        }

        const data = (await response.json()) as {
          user?: UserProfile;
          error?: { message?: string };
        };

        if (!response.ok || !data.user) {
          if (active) {
            setError(data.error?.message ?? "Could not load your profile.");
          }
          return;
        }

        if (!active) return;
        setUser(data.user);
        setCity(data.user.city);
        setAddress(data.user.address ?? "");
        setDiet(data.user.diet);
        const split = splitAllergens(data.user.allergens);
        setSelectedAllergens(split.tracked);
        setCustomAllergens(split.custom);
        setBudget(data.user.budget !== null ? String(data.user.budget) : "");
      } catch {
        if (active) {
          setError("Could not reach the server. Please try again shortly.");
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }

    void loadProfile();
    return () => {
      active = false;
    };
  }, [router]);

  function toggleAllergen(key: string) {
    setSelectedAllergens((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key],
    );
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setSuccess(null);

    const parsedBudget =
      budget.trim() === "" ? null : Number.parseInt(budget.trim(), 10);
    if (parsedBudget !== null && (Number.isNaN(parsedBudget) || parsedBudget < 0)) {
      setError("Budget must be a non-negative whole number.");
      return;
    }

    setSaving(true);
    try {
      const response = await fetch("/api/profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          city: city.trim(),
          address: address.trim() === "" ? null : address.trim(),
          diet,
          allergens: mergeAllergens(selectedAllergens, customAllergens),
          budget: parsedBudget,
        }),
      });

      if (response.status === 401) {
        router.replace("/login");
        return;
      }

      const data = (await response.json()) as {
        user?: UserProfile;
        error?: { message?: string };
      };

      if (!response.ok || !data.user) {
        setError(data.error?.message ?? "Could not save your profile.");
        return;
      }

      setUser(data.user);
      setSuccess("Profile saved.");
    } catch {
      setError("Could not reach the server. Please try again shortly.");
    } finally {
      setSaving(false);
    }
  }

  const missingAddress = !loading && user !== null && !user.address?.trim();

  return (
    <div className="min-h-screen">
      <Navbar userEmail={user?.email} />
      <main className="mx-auto max-w-2xl px-4 py-10 space-y-5">
        {missingAddress ? <AddressRequiredBanner showProfileLink={false} /> : null}

        <div className="rounded-2xl border border-orange-100 bg-white p-6 shadow-sm sm:p-8">
          <h1 className="text-2xl font-bold text-gray-900">Your profile</h1>
          <p className="mt-1 text-sm text-gray-600">
            Update your delivery city, address, diet, allergens, and default budget.
          </p>

          {loading ? (
            <div className="mt-6 space-y-3">
              <WakingUpNotice visible={wakingUp} />
              <p className="text-sm text-gray-500">Loading your profile...</p>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="mt-6 space-y-5">
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="city" className="block text-sm font-medium text-gray-800">
                    City
                  </label>
                  <input
                    id="city"
                    type="text"
                    required
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-[#fc8019] focus:outline-none focus:ring-2 focus:ring-orange-200"
                  />
                </div>

                <div>
                  <label htmlFor="budget" className="block text-sm font-medium text-gray-800">
                    Default budget (₹)
                  </label>
                  <input
                    id="budget"
                    type="number"
                    min={0}
                    step={1}
                    value={budget}
                    onChange={(e) => setBudget(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-[#fc8019] focus:outline-none focus:ring-2 focus:ring-orange-200"
                    placeholder="No limit"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="address" className="block text-sm font-medium text-gray-800">
                  Delivery address
                </label>
                <input
                  id="address"
                  type="text"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-[#fc8019] focus:outline-none focus:ring-2 focus:ring-orange-200"
                  placeholder="Enter your full delivery address"
                />
              </div>

              <div>
                <label htmlFor="diet" className="block text-sm font-medium text-gray-800">
                  Diet preference
                </label>
                <select
                  id="diet"
                  value={diet}
                  onChange={(e) => setDiet(e.target.value as Diet)}
                  className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-[#fc8019] focus:outline-none focus:ring-2 focus:ring-orange-200"
                >
                  {DIET_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <span className="block text-sm font-medium text-gray-800">Allergens</span>
                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {TRACKED_ALLERGENS.map((allergen) => (
                    <label
                      key={allergen.key}
                      className="flex cursor-pointer items-center gap-2 rounded-lg border border-gray-200 px-3 py-2 text-sm hover:border-orange-300"
                    >
                      <input
                        type="checkbox"
                        checked={selectedAllergens.includes(allergen.key)}
                        onChange={() => toggleAllergen(allergen.key)}
                        className="accent-[#fc8019]"
                      />
                      <span>{allergen.label}</span>
                    </label>
                  ))}
                </div>
                <input
                  type="text"
                  aria-label="Other allergens"
                  value={customAllergens}
                  onChange={(e) => setCustomAllergens(e.target.value)}
                  className="mt-2 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-[#fc8019] focus:outline-none focus:ring-2 focus:ring-orange-200"
                  placeholder="Other allergies (comma-separated, e.g. sesame, mustard)"
                />
                <p className="mt-2 rounded-lg border border-orange-100 bg-orange-50/70 px-3 py-2 text-xs leading-relaxed text-gray-700">
                  {ALLERGEN_NOTE}
                </p>
              </div>

              <WakingUpNotice visible={wakingUp} />

              {error ? (
                <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                  {error}
                </p>
              ) : null}

              {success ? (
                <p role="status" className="rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800">
                  {success}
                </p>
              ) : null}

              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-[#fc8019] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[#e06a0a] disabled:opacity-60"
              >
                {saving ? "Saving..." : "Save profile"}
              </button>
            </form>
          )}
        </div>
      </main>
    </div>
  );
}
