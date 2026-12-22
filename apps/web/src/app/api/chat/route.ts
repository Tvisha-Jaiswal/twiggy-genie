import { handleChatRequest } from "@/lib/chat-handler";

export const maxDuration = 60;

export async function POST(request: Request) {
  return handleChatRequest(request);
}
