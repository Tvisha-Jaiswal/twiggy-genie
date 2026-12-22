"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Navbar } from "@/components/Navbar";
import { WakingUpNotice } from "@/components/WakingUpNotice";
import { DIET_OPTIONS, TRACKED_ALLERGENS, type Diet } from "@/lib/schemas";

const ALLERGEN_NOTE =
  "We track peanut, tree nut, dairy, gluten, soy, egg and shellfish. For any other allergy we remove dishes with that name, but cannot confirm the rest are free of it. Please check with the restaurant.";

function buildAllergenList(selected: string[], customText: string): string[] {
  const result = new Set<string>(selected);
  for (const part of customText.split(",")) {
    const trimmed = part.trim().toLowerCase();
    if (trimmed.length > 0) {
      result.add(trimmed);
    }
  }
  return [...result];
}

export default function SignupPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [city, setCity] = useState("");
  const [address, setAddress] = useState("");
  const [diet, setDiet] = useState<Diet>("nonveg");
  const [selectedAllergens, setSelectedAllergens] = useState<string[]>([]);
  const [customAllergens, setCustomAllergens] = useState("");
  const [budget, setBudget] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [wakingUp, setWakingUp] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!submitting) {
      setWakingUp(false);
      return;
    }
    const timer = window.setTimeout(() => setWakingUp(true), 2500);
    return () => window.clearTimeout(timer);
  }, [submitting]);

  function toggleAllergen(key: string) {
    setSelectedAllergens((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key],
    );
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);

    const parsedBudget =
      budget.trim() === "" ? null : Number.parseInt(budget.trim(), 10);
    if (parsedBudget !== null && (Number.isNaN(parsedBudget) || parsedBudget < 0)) {
      setError("Budget must be a non-negative whole number.");
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          password,
          city,
          address: address.trim() === "" ? null : address.trim(),
          diet,
          allergens: buildAllergenList(selectedAllergens, customAllergens),
          budget: parsedBudget,
        }),
      });

      const data = (await response.json()) as {
        error?: { message?: string };
      };

      if (!response.ok) {
        setError(data.error?.message ?? "Could not create your account. Please try again.");
        return;
      }

      router.push(address.trim() === "" ? "/profile" : "/");
      router.refresh();
    } catch {
      setError("Could not reach the server. Please try again shortly.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen">
      <Navbar />
      <main className="mx-auto max-w-lg px-4 py-10">
        <div className="rounded-2xl border border-orange-100 bg-white p-6 shadow-sm sm:p-8">
          <h1 className="text-2xl font-bold text-gray-900">Create your account</h1>
          <p className="mt-1 text-sm text-gray-600">
            Save your city, diet, and allergens once so every search respects them.
          </p>

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label htmlFor="email" className="block text-sm font-medium text-gray-800">
                  Email
                </label>
                <input
                  id="email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-[#fc8019] focus:outline-none focus:ring-2 focus:ring-orange-200"
                  placeholder="you@example.com"
                />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="password" className="block text-sm font-medium text-gray-800">
                  Password
                </label>
                <input
                  id="password"
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-[#fc8019] focus:outline-none focus:ring-2 focus:ring-orange-200"
                  placeholder="At least 8 characters"
                />
              </div>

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
                  placeholder="Bengaluru"
                />
              </div>

              <div>
                <label htmlFor="budget" className="block text-sm font-medium text-gray-800">
                  Default budget (₹, optional)
                </label>
                <input
                  id="budget"
                  type="number"
                  min={0}
                  step={1}
                  value={budget}
                  onChange={(e) => setBudget(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-[#fc8019] focus:outline-none focus:ring-2 focus:ring-orange-200"
                  placeholder="400"
                />
              </div>
            </div>

            <div>
              <label htmlFor="address" className="block text-sm font-medium text-gray-800">
                Delivery address (optional now, required to order)
              </label>
              <input
                id="address"
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-[#fc8019] focus:outline-none focus:ring-2 focus:ring-orange-200"
                placeholder="12 MG Road, Bengaluru"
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
              <p className="mt-2 text-xs leading-relaxed text-gray-600">{ALLERGEN_NOTE}</p>
            </div>

            <WakingUpNotice visible={wakingUp} />

            {error ? (
              <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                {error}
              </p>
            ) : null}

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-lg bg-[#fc8019] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#e06a0a] disabled:opacity-60"
            >
              {submitting ? "Creating account..." : "Sign up"}
            </button>
          </form>

          <p className="mt-6 text-center text-sm text-gray-600">
            Already have an account?{" "}
            <Link href="/login" className="font-semibold text-orange-600 hover:underline">
              Log in
            </Link>
          </p>
        </div>
      </main>
    </div>
  );
}
