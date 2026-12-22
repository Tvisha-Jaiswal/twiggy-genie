import {
  handleGetProfileRequest,
  handleUpdateProfileRequest,
} from "@/lib/route-handlers";

export const maxDuration = 60;

export async function GET(request: Request) {
  return handleGetProfileRequest(request);
}

export async function PUT(request: Request) {
  return handleUpdateProfileRequest(request);
}
