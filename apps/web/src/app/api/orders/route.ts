import { proxyCommerceRequest } from "@/lib/commerce-proxy";

export const maxDuration = 60;

export async function GET(request: Request) {
  return proxyCommerceRequest(request, {
    backendPath: "/api/orders",
    method: "GET",
  });
}
