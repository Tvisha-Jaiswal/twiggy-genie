import dotenv from "dotenv";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

dotenv.config();
if (!process.env.DATABASE_URL) {
  dotenv.config({ path: path.resolve(__dirname, "../../.env") });
}

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is not set in .env");
}

interface RestaurantSeed {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

interface DishSeed {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

const adapter = new PrismaPg({ connectionString });
const prisma = new PrismaClient({ adapter });

async function main() {
  const dataDir = path.resolve(__dirname, "../../../data");

  const restaurantsRaw = await readFile(
    path.join(dataDir, "restaurants.json"),
    "utf-8",
  );
  const dishesRaw = await readFile(path.join(dataDir, "dishes.json"), "utf-8");

  const restaurants: RestaurantSeed[] = JSON.parse(restaurantsRaw);
  const dishes: DishSeed[] = JSON.parse(dishesRaw);

  await prisma.restaurant.createMany({
    data: restaurants.map((r) => ({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.description,
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      open_hours: r.open_hours,
      is_open: r.is_open,
      price_band: r.price_band,
    })),
    skipDuplicates: true,
  });

  await prisma.dish.createMany({
    data: dishes.map((d) => ({
      id: d.id,
      restaurant_id: d.restaurant_id,
      name: d.name,
      veg_type: d.veg_type,
      jain_friendly: d.jain_friendly,
      spice_level: d.spice_level,
      allergens: d.allergens,
      price: d.price,
      prep_minutes: d.prep_minutes,
      rating: d.rating,
    })),
    skipDuplicates: true,
  });

  const [restaurantCount, dishCount, closedRestaurantCount] = await Promise.all(
    [
      prisma.restaurant.count(),
      prisma.dish.count(),
      prisma.restaurant.count({ where: { is_open: false } }),
    ],
  );

  console.log(`Restaurants: ${restaurantCount}`);
  console.log(`Dishes: ${dishCount}`);
  console.log(`Closed restaurants: ${closedRestaurantCount}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
