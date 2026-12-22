import { proxyCommerceRequest } from "@/lib/commerce-proxy";

export const maxDuration = 60;

export async function PATCH(
  request: Request,
  context: { params: Promise<{ dishId: string }> },
) {
  const { dishId } = await context.params;
  return proxyCommerceRequest(request, {
    backendPath: `/api/cart/items/${encodeURIComponent(dishId)}`,
    method: "PATCH",
    includeBody: true,
  });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ dishId: string }> },
) {
  const { dishId } = await context.params;
  return proxyCommerceRequest(request, {
    backendPath: `/api/cart/items/${encodeURIComponent(dishId)}`,
    method: "DELETE",
  });
}
