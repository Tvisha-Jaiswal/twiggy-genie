"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { AddressRequiredBanner } from "@/components/AddressRequiredBanner";
import { AppShell } from "@/components/AppShell";
import { useCart } from "@/components/CartContext";
import { ChangePasswordCard } from "@/components/ChangePasswordCard";
import { WakingUpNotice } from "@/components/WakingUpNotice";
import { toFriendlyMessage } from "@/lib/friendly-messages";
import { validateLocationNearCity, type Coordinates } from "@/lib/location";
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

function ProfileContent({ onUserLoaded }: { onUserLoaded: (user: UserProfile) => void }) {
  const router = useRouter();
  const { notifyLocationChanged } = useCart();

  const [user, setUser] = useState<UserProfile | null>(null);
  const [cityCentre, setCityCentre] = useState<Coordinates | null>(null);
  const [city, setCity] = useState("");
  const [address, setAddress] = useState("");
  const [diet, setDiet] = useState<Diet>("nonveg");
  const [selectedAllergens, setSelectedAllergens] = useState<string[]>([]);
  const [customAllergens, setCustomAllergens] = useState("");
  const [budget, setBudget] = useState("");

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [locating, setLocating] = useState(false);
  const [wakingUp, setWakingUp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [locationMessage, setLocationMessage] = useState<string | null>(null);
  const [locationError, setLocationError] = useState<string | null>(null);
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
          city_centre?: Coordinates | null;
          error?: { code?: string; message?: string };
        };

        if (!response.ok || !data.user) {
          if (active) {
            setError(toFriendlyMessage(data.error?.message, data.error?.code));
          }
          return;
        }

        if (!active) return;
        setUser(data.user);
        setCityCentre(data.city_centre ?? null);
        onUserLoaded(data.user);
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
  }, [router, onUserLoaded]);

  function toggleAllergen(key: string) {
    setSelectedAllergens((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key],
    );
  }

  async function saveCoordinates(coords: Coordinates | null) {
    setLocating(true);
    setLocationError(null);
    setLocationMessage(null);
    try {
      const response = await fetch("/api/profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          coords ? { lat: coords.lat, lng: coords.lng } : { lat: null, lng: null },
        ),
      });

      if (response.status === 401) {
        router.replace("/login");
        return;
      }

      const data = (await response.json()) as {
        user?: UserProfile;
        error?: { code?: string; message?: string };
      };

      if (!response.ok || !data.user) {
        setLocationError(toFriendlyMessage(data.error?.message, data.error?.code));
        return;
      }

      setUser(data.user);
      onUserLoaded(data.user);
      const hasCoords = data.user.lat !== null && data.user.lng !== null;
      await notifyLocationChanged(hasCoords);
      router.refresh();
      setLocationMessage(
        hasCoords
          ? "Location saved for delivery time estimates."
          : "Location cleared. ETAs will use the city centre estimate.",
      );
    } catch {
      setLocationError("Could not reach the server. Please try again shortly.");
    } finally {
      setLocating(false);
    }
  }

  function handleUseCurrentLocation() {
    setLocationError(null);
    setLocationMessage(null);

    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setLocationError("Your browser does not support location detection.");
      return;
    }

    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const coords: Coordinates = {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
        };

        const check = validateLocationNearCity(
          coords,
          user?.city ?? city,
          cityCentre,
        );

        if (!check.ok) {
          setLocating(false);
          setLocationError(check.message);
          return;
        }

        void saveCoordinates(coords);
      },
      (geoErr) => {
        setLocating(false);
        if (geoErr.code === geoErr.PERMISSION_DENIED) {
          setLocationError(
            "Location permission was denied. You can allow it in your browser settings or keep using the city centre estimate.",
          );
        } else if (geoErr.code === geoErr.TIMEOUT) {
          setLocationError(
            "Getting your location took too long. Please try again.",
          );
        } else {
          setLocationError(
            "Could not determine your location right now. Please try again later.",
          );
        }
      },
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 60_000 },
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
        error?: { code?: string; message?: string };
      };

      if (!response.ok || !data.user) {
        setError(toFriendlyMessage(data.error?.message, data.error?.code));
        return;
      }

      setUser(data.user);
      onUserLoaded(data.user);
      await notifyLocationChanged(data.user.lat !== null && data.user.lng !== null);
      router.refresh();
      setSuccess("Profile saved.");

      // Refresh city_centre in case the user changed their city.
      try {
        const refreshed = await fetch("/api/profile", { cache: "no-store" });
        if (refreshed.ok) {
          const refreshedData = (await refreshed.json()) as {
            city_centre?: Coordinates | null;
          };
          setCityCentre(refreshedData.city_centre ?? null);
        }
      } catch {
        // Ignore secondary refresh error.
      }
    } catch {
      setError("Could not reach the server. Please try again shortly.");
    } finally {
      setSaving(false);
    }
  }

  const missingAddress = !loading && user !== null && !user.address?.trim();
  const hasSavedCoords = user !== null && user.lat !== null && user.lng !== null;

  return (
    <main className="mx-auto w-full max-w-2xl space-y-5 px-3 py-5 pb-[calc(2rem+env(safe-area-inset-bottom))] sm:px-4 sm:py-10">
      {missingAddress ? <AddressRequiredBanner showProfileLink={false} /> : null}

      <div className="min-w-0 rounded-2xl border border-orange-100 bg-white p-4 shadow-sm sm:p-8">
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
                  className="mt-1 min-h-11 w-full rounded-lg border border-gray-300 px-3 py-2.5 text-base focus:border-[#fc8019] focus:outline-none focus:ring-2 focus:ring-orange-200"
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
                  className="mt-1 min-h-11 w-full rounded-lg border border-gray-300 px-3 py-2.5 text-base focus:border-[#fc8019] focus:outline-none focus:ring-2 focus:ring-orange-200"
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
                className="mt-1 min-h-11 w-full rounded-lg border border-gray-300 px-3 py-2.5 text-base focus:border-[#fc8019] focus:outline-none focus:ring-2 focus:ring-orange-200"
                placeholder="Enter your full delivery address"
              />
            </div>

            <div className="min-w-0 space-y-2.5 rounded-xl border border-orange-100 bg-orange-50/40 p-3.5 sm:p-4">
              <p className="text-sm font-medium text-gray-800">Location for delivery ETA</p>
              <p className="break-words text-sm leading-relaxed text-gray-600">
                We only use your map coordinates to calculate more accurate delivery times from restaurants to you. Your browser will ask for permission only when you click the button below.
              </p>
              {hasSavedCoords &&
              cityCentre &&
              !validateLocationNearCity(
                { lat: user.lat!, lng: user.lng! },
                user.city,
                cityCentre,
              ).ok ? (
                <div
                  role="alert"
                  className="space-y-2 break-words rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"
                >
                  <p>
                    {
                      (
                        validateLocationNearCity(
                          { lat: user.lat!, lng: user.lng! },
                          user.city,
                          cityCentre,
                        ) as { ok: false; message: string }
                      ).message
                    }{" "}
                    ETAs currently fall back to the city centre.
                  </p>
                  <button
                    type="button"
                    disabled={locating}
                    onClick={() => void saveCoordinates(null)}
                    className="inline-flex min-h-11 items-center rounded-lg border border-amber-400 bg-white px-4 py-2 text-sm font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-60"
                  >
                    Clear location
                  </button>
                </div>
              ) : null}
              {hasSavedCoords ? (
                <p className="break-words text-sm font-medium text-green-800">
                  Saved coordinates: {user.lat!.toFixed(4)}, {user.lng!.toFixed(4)}
                </p>
              ) : (
                <p className="text-sm text-gray-500">
                  No location saved yet — ETAs are currently estimated from the city centre.
                </p>
              )}
              <div className="flex flex-col gap-2 pt-1 min-[360px]:flex-row min-[360px]:flex-wrap">
                <button
                  type="button"
                  disabled={locating}
                  onClick={handleUseCurrentLocation}
                  className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[#fc8019] bg-white px-4 py-2 text-sm font-semibold text-[#e06a0a] transition hover:bg-orange-50 disabled:opacity-60"
                >
                  {locating ? "Checking location..." : "Use my current location"}
                </button>
                {hasSavedCoords ? (
                  <button
                    type="button"
                    disabled={locating}
                    onClick={() => void saveCoordinates(null)}
                    className="inline-flex min-h-11 items-center justify-center rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-60"
                  >
                    Clear location
                  </button>
                ) : null}
              </div>
              {locationError ? (
                <p role="alert" className="break-words text-sm font-medium text-red-700">
                  {locationError}
                </p>
              ) : null}
              {locationMessage ? (
                <p role="status" className="break-words text-sm font-medium text-green-800">
                  {locationMessage}
                </p>
              ) : null}
            </div>

            <div>
              <label htmlFor="diet" className="block text-sm font-medium text-gray-800">
                Diet preference
              </label>
              <select
                id="diet"
                value={diet}
                onChange={(e) => setDiet(e.target.value as Diet)}
                className="mt-1 min-h-11 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-base focus:border-[#fc8019] focus:outline-none focus:ring-2 focus:ring-orange-200"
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
              <div className="mt-2 grid grid-cols-1 gap-2 min-[360px]:grid-cols-2 sm:grid-cols-3">
                {TRACKED_ALLERGENS.map((allergen) => (
                  <label
                    key={allergen.key}
                    className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-gray-200 px-3 py-2 text-sm hover:border-orange-300"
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
                className="mt-2 min-h-11 w-full rounded-lg border border-gray-300 px-3 py-2.5 text-base focus:border-[#fc8019] focus:outline-none focus:ring-2 focus:ring-orange-200"
                placeholder="Other allergies (comma-separated, e.g. sesame, mustard)"
              />
              <p className="mt-2 break-words rounded-lg border border-orange-100 bg-orange-50/70 px-3 py-2 text-sm leading-relaxed text-gray-700">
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
              className="min-h-11 w-full rounded-lg bg-[#fc8019] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[#e06a0a] disabled:opacity-60 sm:w-auto"
            >
              {saving ? "Saving..." : "Save profile"}
            </button>
          </form>
        )}
      </div>

      {!loading && user && !user.is_test_user ? <ChangePasswordCard /> : null}
    </main>
  );
}

export default function ProfilePage() {
  const [userEmail, setUserEmail] = useState<string | undefined>(undefined);
  const [hasLocation, setHasLocation] = useState(false);

  return (
    <AppShell userEmail={userEmail} hasLocation={hasLocation}>
      <ProfileContent
        onUserLoaded={(u) => {
          setUserEmail(u.email);
          setHasLocation(u.lat !== null && u.lng !== null);
        }}
      />
    </AppShell>
  );
}
