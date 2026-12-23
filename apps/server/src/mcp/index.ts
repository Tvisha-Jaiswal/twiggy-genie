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
  getLatestCheckoutOrders,
  getMenu,
  getOrder,
  MAX_CART_RESTAURANTS,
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
      image_url: z.string().nullable(),
      match_type: z.enum(["dish", "cuisine", "restaurant"]),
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
      image_url: z.string().nullable(),
      allowed_for_profile: z.boolean(),
      safety_reasons: z.array(z.string()),
    }),
  ),
});

const cartOutputSchema = z.object({
  restaurant_count: z.number().int().min(0),
  restaurants: z.array(
    z.object({
      restaurant: z.object({
        id: z.string(),
        name: z.string(),
        city: z.string(),
        cuisine: z.string(),
        open_hours: z.string(),
        is_open: z.boolean(),
      }),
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
          image_url: z.string().nullable(),
        }),
      ),
      subtotal: z.number(),
    }),
  ),
  subtotal: z.number(),
  grand_total: z.number(),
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

const orderItemSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  unit_price: z.number(),
  quantity: z.number().int(),
  line_total: z.number(),
  image_url: z.string().nullable(),
});

const previewOrderOutputSchema = z.object({
  confirmation_id: z.string(),
  expires_at: z.string(),
  restaurant_count: z.number().int().min(1),
  restaurants: z.array(
    z.object({
      restaurant: z.object({
        id: z.string(),
        name: z.string(),
        city: z.string(),
        cuisine: z.string(),
        open_hours: z.string(),
      }),
      items: z.array(orderItemSchema),
      subtotal: z.number(),
      eta_minutes: z.number(),
    }),
  ),
  subtotal: z.number(),
  grand_total: z.number(),
  total: z.number(),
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
    .describe(
      "Required (true) only when the grand total is above 2000. Ask the user for confirmation before setting this flag.",
    ),
  acknowledge_unverified_allergens: z
    .boolean()
    .optional()
    .describe(
      "Required (true) only when preview_order reports unverified_allergens. Ask the user to acknowledge before setting this flag.",
    ),
});

const orderOutputSchema = z.object({
  order_id: z.string(),
  checkout_id: z.string().nullable(),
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
  items: z.array(orderItemSchema),
});

const placeOrderOutputSchema = z.object({
  checkout_id: z.string(),
  grand_total: z.number(),
  orders: z.array(orderOutputSchema),
});

const trackOrderOutputSchema = z.object({
  checkout_id: z.string().nullable(),
  orders: z.array(orderOutputSchema),
});

const optionalOrderIdInputSchema = z.object({
  order_id: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "Optional order ID. On track_order, omitting it returns all orders from the latest checkout. On cancel_order, omitting it works only if the latest checkout has one order; otherwise you will be asked which order_id to cancel.",
    ),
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
      return "Ask the user to explicitly confirm the high-value grand total (above 2000) before calling place_order again with confirm_high_value: true.";
    case "ALLERGEN_ACKNOWLEDGEMENT_REQUIRED":
      return "Ask the user to explicitly acknowledge that the data cannot confirm the dishes are free of the unverified allergens before calling place_order again with acknowledge_unverified_allergens: true, or remove items from the cart.";
    case "ADDRESS_REQUIRED":
      return "Ask the user to add a delivery address via PUT /api/profile, then retry preview_order.";
    case "TOO_MANY_RESTAURANTS":
      return `Remove all items from one existing restaurant using add_to_cart with mode "set" and quantity 0 before adding from another restaurant (max ${MAX_CART_RESTAURANTS}).`;
    case "ORDER_SELECTION_REQUIRED":
      return "Ask the user which order_id to cancel from the listed orders, then call cancel_order with that order_id.";
    case "CONFIRMATION_EXPIRED":
    case "CONFIRMATION_MISMATCH":
    case "INVALID_CONFIRMATION":
      return "Call preview_order to get a fresh confirmation_id, then retry place_order.";
    case "CONFIRMATION_ALREADY_USED":
      return "Call track_order to check the existing orders, or call preview_order to start a new order.";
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
      return 'Provide a whole-number quantity from 1 to 50 for mode "add", or 0 to 50 for mode "set" (0 removes the item).';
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
              ...(error.details !== undefined ? { details: error.details } : {}),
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
      description: `Add, change, or remove a dish in your cart. mode "add" (default) adds quantity (1-50) to any existing amount. mode "set" changes the item quantity (1-50), and mode "set" with quantity 0 removes the item from the cart. Carts can hold dishes from up to ${MAX_CART_RESTAURANTS} restaurants, and diet, allergen, and open-hours rules are checked.`,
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
      description: `View your current cart grouped by restaurant (up to ${MAX_CART_RESTAURANTS} restaurants), with per-restaurant subtotals and the server-calculated grand total.`,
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
        "Preview your whole cart with server-calculated prices, each restaurant's items, subtotal, and separate ETA, the grand total, and your profile delivery address (test users without an address receive a test-only city-centre default). Returns one single-use confirmation_id valid for 5 minutes, plus budget, high-value (>2000 grand total), and unverified-allergen warnings.",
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
        "Place orders for your whole cart using the confirmation_id from preview_order, creating one order per restaurant atomically (all or nothing). If the grand total is above 2000 or unverified allergens are present, ask the user before setting confirm_high_value or acknowledge_unverified_allergens to true.",
      inputSchema: placeOrderInputSchema,
      outputSchema: placeOrderOutputSchema,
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
        return toToolSuccess({
          checkout_id: result.checkout_id,
          grand_total: result.grand_total,
          orders: result.orders.map(serializeDates),
        });
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  server.registerTool(
    "track_order",
    {
      description:
        "Track order status (PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY, DELIVERED, or CANCELLED). If order_id is omitted, returns all orders from your latest checkout (or the latest legacy order if it has no checkout_id).",
      inputSchema: optionalOrderIdInputSchema,
      outputSchema: trackOrderOutputSchema,
    },
    async ({ order_id }) => {
      try {
        if (order_id) {
          const order = await getOrder(user, order_id, commerceOptions);
          return toToolSuccess({
            checkout_id: order.checkout_id,
            orders: [serializeDates(order)],
          });
        }

        const latest = await getLatestCheckoutOrders(user, commerceOptions);
        return toToolSuccess({
          checkout_id: latest.checkout_id,
          orders: latest.orders.map(serializeDates),
        });
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  server.registerTool(
    "cancel_order",
    {
      description:
        "Cancel one order before it reaches PREPARING status. If order_id is omitted and the latest checkout has multiple orders, returns an error listing them and asking which order_id to cancel.",
      inputSchema: optionalOrderIdInputSchema,
      outputSchema: orderOutputSchema,
    },
    async ({ order_id }) => {
      try {
        let targetOrderId = order_id;
        if (!targetOrderId) {
          const latest = await getLatestCheckoutOrders(user, commerceOptions);
          if (latest.orders.length > 1) {
            const summary = latest.orders
              .map(
                (o) =>
                  `${o.order_id} (${o.restaurant_name}, total ${o.total}, status ${o.status})`,
              )
              .join("; ");
            throw new CommerceError(
              409,
              "ORDER_SELECTION_REQUIRED",
              `Your latest checkout has ${latest.orders.length} orders: ${summary}. Please ask the user which order_id to cancel.`,
              {
                orders: latest.orders.map((o) => ({
                  order_id: o.order_id,
                  restaurant_id: o.restaurant_id,
                  restaurant_name: o.restaurant_name,
                  total: o.total,
                  status: o.status,
                })),
              },
            );
          }
          targetOrderId = latest.orders[0].order_id;
        }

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
