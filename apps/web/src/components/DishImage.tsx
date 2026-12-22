import { getDishPlaceholder, sanitizeHttpsImageUrl } from "@/lib/dish-placeholder";

export function DishImage({
  name,
  cuisine,
  imageUrl,
  size = "card",
}: {
  name: string;
  cuisine?: string | null;
  imageUrl?: string | null;
  size?: "card" | "thumb";
}) {
  const safeUrl = sanitizeHttpsImageUrl(imageUrl);
  const placeholder = getDishPlaceholder(name, cuisine);
  const sizeClass = size === "thumb" ? "h-12 w-12 rounded-lg text-2xl" : "h-28 w-full rounded-xl text-4xl";

  if (safeUrl) {
    return (
      <img
        src={safeUrl}
        alt={name}
        className={`${sizeClass} object-cover`}
        loading="lazy"
        referrerPolicy="no-referrer"
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      className={`${sizeClass} flex items-center justify-center bg-gradient-to-br ${placeholder.gradientClass} select-none`}
    >
      <span>{placeholder.emoji}</span>
    </div>
  );
}
