import { proxyCommerceRequest } from "@/lib/commerce-proxy";

export const maxDuration = 60;

export async function POST(request: Request) {
  return proxyCommerceRequest(request, {
    backendPath: "/api/cart/items",
    method: "POST",
    includeBody: true,
  });
}
