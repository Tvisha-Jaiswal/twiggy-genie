import { handleChangePasswordRequest } from "@/lib/route-handlers";

export const maxDuration = 60;

export async function POST(request: Request) {
  return handleChangePasswordRequest(request);
}
