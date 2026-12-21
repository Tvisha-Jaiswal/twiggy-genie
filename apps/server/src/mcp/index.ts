import { toNodeHandler } from "@modelcontextprotocol/node";
import {
  createMcpHandler,
  McpServer,
  type AuthInfo,
} from "@modelcontextprotocol/server";
import type { Response } from "express";
import { z } from "zod";
import type { AuthenticatedRequest, PublicUser } from "../auth.js";
import { CommerceError } from "../commerce/errors.js";
import {
  addCartItem,
  cancelOrder,
  getCart,
  getMenu,
  getOrder,
  listOrders,
  MAX_QUANTITY,
  placeOrder,
  previewOrder,
  removeCartItem,
  updateCartItem,
  type CommerceOptions,
} from "../commerce/index.js";
import { searchDishes, type SearchOptions, type SearchQuery } from "../search.js";

const ORDER_STATUS_SCHEMA = z.enum([
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
]);

const searchRestaurantsInputSchema = z.object({
  q: z.string().trim().min(1).optional().describe("Optional dish or restaurant name filter."),
  cuisine: z.string().trim().min(1).optional().describe("Optional cuisine filter."),
  diet: z
    .enum(["veg", "jain", "eggetarian", "nonveg"])
    .optional()
    .describe("Optional stricter diet filter. Can never loosen your saved profile diet."),
  allergens: z
    .array(z.string().trim().min(1))
    .optional()
    .describe("Optional extra allergens to exclude. Can never drop your saved profile allergens."),
  maxPrice: z
    .number()
    .finite()
    .min(0)
    .optional()
    .describe("Optional max dish price in rupees. Defaults to your saved profile budget if omitted."),
  minRating: z.number().finite().min(0).max(5).optional().describe("Optional minimum dish rating (0-5)."),
  minSpice: z.number().int().min(0).max(5).optional().describe("Optional minimum spice level (0-5)."),
  maxEta: z.number().finite().min(0).optional().describe("Optional maximum delivery ETA in minutes."),
});

const searchRestaurantsOutputSchema = z.object({
  count: z.number().int().min(0),
  unverified_allergens: z.array(z.string()),
  warning: z.string().nullable(),
  results: z.array(
    z.object({
      dish_id: z.string(),
      restaurant_id: z.string(),
      name: z.string(),
      restaurant_name: z.string(),
      city: z.string(),
      cuisine: z.string(),
      veg_type: z.string(),
      jain_friendly: z.boolean(),
      spice_level: z.number(),
      allergens: z.array(z.string()),
      price: z.number(),
      prep_minutes: z.number(),
      rating: z.number(),
      restaurant_rating: z.number(),
      price_band: z.number(),
      open_hours: z.string(),
      distance_km: z.number(),
      eta_minutes: z.number(),
    }),
  ),
});

const getMenuInputSchema = z.object({
  restaurant_id: z.string().trim().min(1).describe("Restaurant ID (for example R001)."),
});

const getMenuOutputSchema = z.object({
  restaurant: z.object({
    id: z.string(),
    name: z.string(),
    city: z.string(),
    cuisine: z.string(),
    rating: z.number(),
    price_band: z.number(),
    open_hours: z.string(),
    is_open: z.boolean(),
    is_open_now: z.boolean(),
  }),
  unverified_allergens: z.array(z.string()),
  allergen_warning: z.string().nullable(),
  dishes: z.array(
    z.object({
      dish_id: z.string(),
      restaurant_id: z.string(),
      name: z.string(),
      veg_type: z.string(),
      jain_friendly: z.boolean(),
      spice_level: z.number(),
      allergens: z.array(z.string()),
      price: z.number(),
      prep_minutes: z.number(),
      rating: z.number(),
      allowed_for_profile: z.boolean(),
      safety_reasons: z.array(z.string()),
    }),
  ),
});

const cartOutputSchema = z.object({
  restaurant: z
    .object({
      id: z.string(),
      name: z.string(),
      city: z.string(),
      cuisine: z.string(),
      open_hours: z.string(),
      is_open: z.boolean(),
    })
    .nullable(),
  items: z.array(
    z.object({
      dish_id: z.string(),
      name: z.string(),
      veg_type: z.string(),
      jain_friendly: z.boolean(),
      spice_level: z.number(),
      allergens: z.array(z.string()),
      unit_price: z.number(),
      quantity: z.number().int(),
      line_total: z.number(),
      prep_minutes: z.number(),
    }),
  ),
  subtotal: z.number(),
  total: z.number(),
});

const addToCartInputSchema = z.object({
  dish_id: z.string().trim().min(1).describe("Dish ID (for example D0001)."),
  quantity: z
    .number()
    .int()
    .min(0)
    .max(MAX_QUANTITY)
    .default(1)
    .describe(
      'Quantity (default 1). With mode "add", must be 1 to 50. With mode "set", 1 to 50 replaces the item quantity and 0 removes the item from the cart.',
    ),
  mode: z
    .enum(["add", "set"])
    .default("add")
    .describe(
      '"add" (default) adds quantity to the existing cart item. "set" replaces the quantity, and quantity 0 removes the item.',
    ),
});

const previewOrderOutputSchema = z.object({
  confirmation_id: z.string(),
  expires_at: z.string(),
  restaurant: z.object({
    id: z.string(),
    name: z.string(),
    city: z.string(),
    cuisine: z.string(),
    open_hours: z.string(),
  }),
  items: z.array(
    z.object({
      dish_id: z.string(),
      name: z.string(),
      unit_price: z.number(),
      quantity: z.number().int(),
      line_total: z.number(),
    }),
  ),
  subtotal: z.number(),
  total: z.number(),
  eta_minutes: z.number(),
  delivery_address: z.string(),
  delivery_lat: z.number().nullable(),
  delivery_lng: z.number().nullable(),
  is_test_default_address: z.boolean(),
  address_note: z.string().nullable(),
  budget_warning: z.string().nullable(),
  requires_high_value_confirmation: z.boolean(),
  high_value_warning: z.string().nullable(),
  unverified_allergens: z.array(z.string()),
  requires_allergen_acknowledgement: z.boolean(),
  allergen_warning: z.string().nullable(),
});

const placeOrderInputSchema = z.object({
  confirmation_id: z
    .string()
    .trim()
    .min(1)
    .describe("Single-use confirmation_id returned by preview_order (expires in 5 minutes)."),
  confirm_high_value: z
    .boolean()
    .optional()
    .describe("Required (true) only for orders above 2000. Ask the user for confirmation before setting this flag."),
  acknowledge_unverified_allergens: z
    .boolean()
    .optional()
    .describe(
      "Required (true) only when preview_order reports unverified_allergens. Ask the user to acknowledge before setting this flag.",
    ),
});

const orderOutputSchema = z.object({
  order_id: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  status: ORDER_STATUS_SCHEMA,
  can_cancel: z.boolean(),
  delivery_address: z.string(),
  delivery_lat: z.number().nullable(),
  delivery_lng: z.number().nullable(),
  total: z.number(),
  eta_minutes: z.number(),
  unverified_allergens: z.array(z.string()),
  allergens_acknowledged: z.boolean(),
  high_value_confirmed: z.boolean(),
  placed_at: z.string(),
  cancelled_at: z.string().nullable(),
  items: z.array(
    z.object({
      dish_id: z.string(),
      name: z.string(),
      unit_price: z.number(),
      quantity: z.number().int(),
      line_total: z.number(),
    }),
  ),
});

const optionalOrderIdInputSchema = z.object({
  order_id: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Optional order ID. If omitted, uses your latest order."),
});

function serializeDates<T extends { expires_at?: Date; placed_at?: Date; cancelled_at?: Date | null }>(
  obj: T,
) {
  return {
    ...obj,
    ...(obj.expires_at instanceof Date ? { expires_at: obj.expires_at.toISOString() } : {}),
    ...(obj.placed_at instanceof Date ? { placed_at: obj.placed_at.toISOString() } : {}),
    ...(obj.cancelled_at instanceof Date
      ? { cancelled_at: obj.cancelled_at.toISOString() }
      : obj.cancelled_at === null
        ? { cancelled_at: null }
        : {}),
  };
}

function getNextStepForError(code: string): string {
  switch (code) {
    case "HIGH_VALUE_CONFIRMATION_REQUIRED":
      return "Ask the user to explicitly confirm the high-value order total (above 2000) before calling place_order again with confirm_high_value: true.";
    case "ALLERGEN_ACKNOWLEDGEMENT_REQUIRED":
      return "Ask the user to explicitly acknowledge that the data cannot confirm the dishes are free of the unverified allergens before calling place_order again with acknowledge_unverified_allergens: true, or remove items from the cart.";
    case "ADDRESS_REQUIRED":
      return "Ask the user to add a delivery address via PUT /api/profile, then retry preview_order.";
    case "DIFFERENT_RESTAURANT":
      return "Remove existing items from the cart using add_to_cart with mode \"set\" and quantity 0 before adding from another restaurant.";
    case "CONFIRMATION_EXPIRED":
    case "CONFIRMATION_MISMATCH":
    case "INVALID_CONFIRMATION":
      return "Call preview_order to get a fresh confirmation_id, then retry place_order.";
    case "CONFIRMATION_ALREADY_USED":
      return "Call track_order to check the existing order, or call preview_order to start a new order.";
    case "CANNOT_CANCEL":
      return "Orders can only be cancelled before PREPARING. Call track_order to check the current status.";
    case "RESTAURANT_CLOSED":
      return "Choose an open restaurant or try again during the restaurant's open hours.";
    case "SAFETY_CONFLICT":
      return "Choose a dish that matches your diet and allergen settings, or remove the conflicting item from your cart.";
    case "EMPTY_CART":
      return "Call add_to_cart to add at least one dish before previewing or placing an order.";
    case "ORDER_NOT_FOUND":
      return "Verify the order_id or place an order first.";
    case "INVALID_QUANTITY":
      return "Provide a whole-number quantity from 1 to 50 for mode \"add\", or 0 to 50 for mode \"set\" (0 removes the item).";
    default:
      return "Check the input and try again.";
  }
}

function toToolSuccess<T extends Record<string, unknown>>(data: T) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

function toToolError(error: unknown) {
  if (error instanceof CommerceError) {
    const nextStep = getNextStepForError(error.code);
    const message =
      error.code === "HIGH_VALUE_CONFIRMATION_REQUIRED" ||
      error.code === "ALLERGEN_ACKNOWLEDGEMENT_REQUIRED"
        ? `${error.message} ${nextStep}`
        : error.message;

    return {
      isError: true as const,
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: {
              code: error.code,
              message,
              next_step: nextStep,
            },
          }),
        },
      ],
    };
  }

  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({
          error: {
            code: "INTERNAL_ERROR",
            message: "The request could not be completed.",
            next_step: "Please try again shortly.",
          },
        }),
      },
    ],
  };
}

export interface McpDependencies {
  searchFn?: (
    user: PublicUser,
    query: SearchQuery,
    options?: SearchOptions,
  ) => ReturnType<typeof searchDishes>;
  searchOptions?: SearchOptions;
  commerceOptions?: CommerceOptions;
}

async function resolveTargetOrderId(
  user: PublicUser,
  orderId: string | undefined,
  commerceOptions?: CommerceOptions,
): Promise<string> {
  if (orderId) {
    return orderId;
  }

  const { orders } = await listOrders(user, commerceOptions);
  if (orders.length === 0) {
    throw new CommerceError(
      404,
      "ORDER_NOT_FOUND",
      "You do not have any orders yet.",
    );
  }

  return orders[0].order_id;
}

export function createTwiggyMcpServer(
  user: PublicUser,
  deps: McpDependencies = {},
): McpServer {
  const searchFn = deps.searchFn ?? searchDishes;
  const commerceOptions = deps.commerceOptions;
  const searchOptions = deps.searchOptions;

  const server = new McpServer({
    name: "twiggy-genie-mcp",
    version: "1.0.0",
  });

  server.registerTool(
    "search_restaurants",
    {
      description:
        "Search open dishes and restaurants in your saved profile city using your saved profile diet, allergens, location, and default budget. Request filters can only make diet and allergen rules stricter. Restaurant descriptions are never returned.",
      inputSchema: searchRestaurantsInputSchema,
      outputSchema: searchRestaurantsOutputSchema,
    },
    async (args) => {
      try {
        const result = await searchFn(
          user,
          {
            q: args.q,
            cuisine: args.cuisine,
            diet: args.diet,
            allergens: args.allergens ?? [],
            maxPrice: args.maxPrice,
            minRating: args.minRating,
            minSpice: args.minSpice,
            maxEta: args.maxEta,
          },
          searchOptions,
        );
        return toToolSuccess(result);
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  server.registerTool(
    "get_menu",
    {
      description:
        "Get a restaurant's menu (without restaurant description), open status in Asia/Kolkata, and per-dish diet/allergen eligibility for your profile.",
      inputSchema: getMenuInputSchema,
      outputSchema: getMenuOutputSchema,
    },
    async ({ restaurant_id }) => {
      try {
        const result = await getMenu(user, restaurant_id, commerceOptions);
        return toToolSuccess(result);
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  server.registerTool(
    "add_to_cart",
    {
      description:
        'Add, change, or remove a dish in your cart. mode "add" (default) adds quantity (1-50) to any existing amount. mode "set" changes the item quantity (1-50), and mode "set" with quantity 0 removes the item from the cart. Carts hold one restaurant at a time, and diet, allergen, and open-hours rules are checked.',
      inputSchema: addToCartInputSchema,
      outputSchema: cartOutputSchema,
    },
    async ({ dish_id, quantity, mode }) => {
      try {
        if (mode === "set") {
          const result =
            quantity === 0
              ? await removeCartItem(user, dish_id, commerceOptions)
              : await updateCartItem(user, dish_id, { quantity }, commerceOptions);
          return toToolSuccess(result);
        }

        const result = await addCartItem(
          user,
          { dish_id, quantity },
          commerceOptions,
        );
        return toToolSuccess(result);
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  server.registerTool(
    "view_cart",
    {
      description: "View your current cart items, restaurant, subtotal, and server-calculated total.",
      inputSchema: z.object({}),
      outputSchema: cartOutputSchema,
    },
    async () => {
      try {
        const result = await getCart(user, commerceOptions);
        return toToolSuccess(result);
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  server.registerTool(
    "preview_order",
    {
      description:
        "Preview your order using server-calculated prices and your profile delivery address (test users without an address receive a test-only city-centre default). Returns a single-use confirmation_id valid for 5 minutes, plus any budget, high-value (>2000), or unverified-allergen warnings.",
      inputSchema: z.object({}),
      outputSchema: previewOrderOutputSchema,
    },
    async () => {
      try {
        const result = await previewOrder(user, commerceOptions);
        return toToolSuccess(serializeDates(result));
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  server.registerTool(
    "place_order",
    {
      description:
        "Place an order using the confirmation_id from preview_order. If the total is above 2000 or unverified allergens are present, ask the user before setting confirm_high_value or acknowledge_unverified_allergens to true.",
      inputSchema: placeOrderInputSchema,
      outputSchema: orderOutputSchema,
    },
    async ({ confirmation_id, confirm_high_value, acknowledge_unverified_allergens }) => {
      try {
        const result = await placeOrder(
          user,
          {
            confirmation_id,
            confirm_high_value,
            acknowledge_unverified_allergens,
          },
          commerceOptions,
        );
        return toToolSuccess(serializeDates(result));
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  server.registerTool(
    "track_order",
    {
      description:
        "Track an order's current time-based status (PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY, DELIVERED, or CANCELLED). If order_id is omitted, returns your latest order.",
      inputSchema: optionalOrderIdInputSchema,
      outputSchema: orderOutputSchema,
    },
    async ({ order_id }) => {
      try {
        const targetOrderId = await resolveTargetOrderId(
          user,
          order_id,
          commerceOptions,
        );
        const result = await getOrder(user, targetOrderId, commerceOptions);
        return toToolSuccess(serializeDates(result));
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  server.registerTool(
    "cancel_order",
    {
      description:
        "Cancel an order before it reaches PREPARING status. If order_id is omitted, cancels your latest order.",
      inputSchema: optionalOrderIdInputSchema,
      outputSchema: orderOutputSchema,
    },
    async ({ order_id }) => {
      try {
        const targetOrderId = await resolveTargetOrderId(
          user,
          order_id,
          commerceOptions,
        );
        const result = await cancelOrder(user, targetOrderId, commerceOptions);
        return toToolSuccess(serializeDates(result));
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  return server;
}

export function createMcpExpressHandler(deps: McpDependencies = {}) {
  const mcpHandler = createMcpHandler(
    ({ authInfo }) => {
      const user = (authInfo?.extra as { user?: PublicUser } | undefined)?.user;
      if (!user) {
        throw new Error("Authenticated user is missing");
      }
      return createTwiggyMcpServer(user, deps);
    },
    {
      // Stateless mode serves both 2026-07-28 and 2025-era Streamable HTTP clients.
      legacy: "stateless",
    },
  );

  const nodeHandler = toNodeHandler(mcpHandler);

  return async (
    req: AuthenticatedRequest & { auth?: AuthInfo },
    res: Response,
  ): Promise<void> => {
    if (!req.user) {
      res.status(401).json({ error: "Missing or invalid Authorization header" });
      return;
    }

    req.auth = {
      token: "verified",
      clientId: req.user.id,
      scopes: [],
      extra: { user: req.user },
    };

    await nodeHandler(req, res, req.body);
  };
}
