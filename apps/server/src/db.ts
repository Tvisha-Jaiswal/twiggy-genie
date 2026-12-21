import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let envLoaded = false;
let prismaInstance: PrismaClient | undefined;

function loadEnvIfNeeded(): void {
  if (envLoaded) {
    return;
  }
  envLoaded = true;

  dotenv.config();
  if (!process.env.DATABASE_URL) {
    dotenv.config({ path: path.resolve(__dirname, "../../.env") });
  }
}

export function getPrisma(): PrismaClient {
  if (prismaInstance) {
    return prismaInstance;
  }

  loadEnvIfNeeded();

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not set in .env");
  }

  const adapter = new PrismaPg({ connectionString });
  prismaInstance = new PrismaClient({ adapter });
  return prismaInstance;
}

// Lazy proxy so importing db.ts never connects to Postgres or fails before a query runs.
export const prisma: PrismaClient = new Proxy({} as PrismaClient, {
  get(_target, prop) {
    const client = getPrisma();
    const value = Reflect.get(client, prop, client);
    return typeof value === "function" ? value.bind(client) : value;
  },
});
