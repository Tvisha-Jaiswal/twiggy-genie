import { proxyCommerceRequest } from "@/lib/commerce-proxy";

export const maxDuration = 60;

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  return proxyCommerceRequest(request, {
    backendPath: `/api/orders/${encodeURIComponent(id)}/cancel`,
    method: "POST",
  });
}
