import { proxyCommerceRequest } from "@/lib/commerce-proxy";

export const maxDuration = 60;

export async function POST(request: Request) {
  return proxyCommerceRequest(request, {
    backendPath: "/api/orders/place",
    method: "POST",
    includeBody: true,
  });
}
