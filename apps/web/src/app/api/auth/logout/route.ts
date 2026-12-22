import { handleLogoutRequest } from "@/lib/route-handlers";

export const maxDuration = 60;

export async function POST() {
  return handleLogoutRequest();
}
