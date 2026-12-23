import crypto from "node:crypto";
import { hashToken, type PublicUser } from "../auth.js";
import {
  averageCoordinates,
  calculateEtaMinutes,
  resolveEffectiveUserCoords,
} from "../geo.js";
import { isWithinOpenHours } from "../hours.js";
import {
  buildUnverifiedAllergenWarning,
  classifyAllergens,
  hasBlockedAllergen,
  matchesDiet,
} from "../safety/index.js";
import { CommerceError } from "./errors.js";
import { sanitizeImageUrl } from "./image.js";
import { prismaCommerceStore } from "./store.js";
import { canCancelOrderStatus, computeOrderStatus } from "./status.js";
import type {
  CommerceCartItem,
  CommerceDish,
  CommerceOrderRecord,
  CommerceRestaurant,
  CommerceStore,
} from "./types.js";

export const MIN_QUANTITY = 1;
export const MAX_QUANTITY = 50;
export const MAX_CART_RESTAURANTS = 5;
export const CONFIRMATION_TTL_MS = 5 * 60 * 1000;
export const HIGH_VALUE_THRESHOLD = 2000;

export interface CommerceOptions {
  store?: CommerceStore;
  now?: () => Date;
}

interface ResolvedDeliveryAddress {
  delivery_address: string;
  delivery_lat: number | null;
  delivery_lng: number | null;
  is_test_default_address: boolean;
  address_note: string | null;
}

interface CartRestaurantGroup {
  restaurant: CommerceRestaurant;
  items: CommerceCartItem[];
}

function assertValidQuantity(quantity: number): void {
  if (!Number.isInteger(quantity) || quantity < MIN_QUANTITY || quantity > MAX_QUANTITY) {
    throw new CommerceError(
      400,
      "INVALID_QUANTITY",
      `Quantity must be a whole number from ${MIN_QUANTITY} to ${MAX_QUANTITY}. Adjust the quantity and try again.`,
    );
  }
}

function assertRestaurantOpen(restaurant: CommerceRestaurant, now: Date): void {
  if (!restaurant.is_open) {
    throw new CommerceError(
      409,
      "RESTAURANT_CLOSED",
      `${restaurant.name} is currently closed. Remove items from this restaurant or try another restaurant.`,
    );
  }
  if (!isWithinOpenHours(restaurant.open_hours, now)) {
    throw new CommerceError(
      409,
      "RESTAURANT_CLOSED",
      `${restaurant.name} is outside its open hours (${restaurant.open_hours}, Asia/Kolkata). Order during open hours or choose another restaurant.`,
    );
  }
}

function checkDishSafety(
  dish: CommerceDish,
  user: Pick<PublicUser, "diet" | "allergens">,
): { allowed: boolean; reasons: string[] } {
  const reasons: string[] = [];

  if (!matchesDiet(dish, user.diet)) {
    reasons.push(`Does not match your ${user.diet} diet preference.`);
  }

  const classified = classifyAllergens(user.allergens);
  if (hasBlockedAllergen(dish, classified)) {
    reasons.push(
      "Contains an allergen excluded by your profile (or matches an unverified allergen name).",
    );
  }

  return { allowed: reasons.length === 0, reasons };
}

function assertDishAllowed(
  dish: CommerceDish,
  user: Pick<PublicUser, "diet" | "allergens">,
): void {
  const safety = checkDishSafety(dish, user);
  if (!safety.allowed) {
    throw new CommerceError(
      409,
      "SAFETY_CONFLICT",
      `"${dish.name}" cannot be ordered with your profile settings (${safety.reasons.join(" ")}). Remove this item or choose a different dish.`,
      { dish_id: dish.id, reasons: safety.reasons },
    );
  }
}

function groupCartByRestaurant(items: CommerceCartItem[]): CartRestaurantGroup[] {
  const map = new Map<string, CartRestaurantGroup>();

  for (const item of items) {
    const rid = item.dish.restaurant_id;
    let group = map.get(rid);
    if (!group) {
      group = { restaurant: item.dish.restaurant, items: [] };
      map.set(rid, group);
    }
    group.items.push(item);
  }

  return [...map.values()]
    .sort((a, b) => a.restaurant.id.localeCompare(b.restaurant.id))
    .map((group) => ({
      restaurant: group.restaurant,
      items: [...group.items].sort((a, b) => a.dish_id.localeCompare(b.dish_id)),
    }));
}

async function resolveDeliveryAddress(
  user: PublicUser,
  store: CommerceStore,
): Promise<ResolvedDeliveryAddress> {
  const savedAddress = user.address?.trim();
  if (savedAddress) {
    return {
      delivery_address: savedAddress,
      delivery_lat: user.lat,
      delivery_lng: user.lng,
      is_test_default_address: false,
      address_note: null,
    };
  }

  if (!user.is_test_user) {
    throw new CommerceError(
      400,
      "ADDRESS_REQUIRED",
      "A delivery address is required before previewing or placing an order. Add your address via PUT /api/profile, then try again.",
    );
  }

  const cityCoords = await store.getCityRestaurantCoordinates(user.city);
  const avg = averageCoordinates(cityCoords);
  const savedCoords =
    user.lat !== null && user.lng !== null
      ? { lat: user.lat, lng: user.lng }
      : null;
  const effectiveCoords = resolveEffectiveUserCoords(savedCoords, avg);

  return {
    delivery_address: `TEST ADDRESS - City centre, ${user.city}`,
    delivery_lat: effectiveCoords?.lat ?? null,
    delivery_lng: effectiveCoords?.lng ?? null,
    is_test_default_address: true,
    address_note: "Test-only default address (city centre) applied for an eval test user.",
  };
}

function buildSnapshotHash(data: {
  groups: Array<{
    restaurant_id: string;
    subtotal: number;
    items: Array<{ dish_id: string; unit_price: number; quantity: number }>;
  }>;
  grand_total: number;
  delivery_address: string;
  delivery_lat: number | null;
  delivery_lng: number | null;
  unverified_allergens: string[];
}): string {
  const canonical = {
    groups: [...data.groups]
      .sort((a, b) => a.restaurant_id.localeCompare(b.restaurant_id))
      .map((group) => ({
        restaurant_id: group.restaurant_id,
        subtotal: group.subtotal,
        items: [...group.items]
          .sort((a, b) => a.dish_id.localeCompare(b.dish_id))
          .map((item) => ({
            dish_id: item.dish_id,
            unit_price: item.unit_price,
            quantity: item.quantity,
          })),
      })),
    grand_total: data.grand_total,
    delivery_address: data.delivery_address,
    delivery_lat: data.delivery_lat,
    delivery_lng: data.delivery_lng,
    unverified_allergens: [...data.unverified_allergens].sort(),
  };

  return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

function generateConfirmationId(): string {
  return crypto.randomBytes(24).toString("base64url");
}

function formatCart(items: CommerceCartItem[]) {
  const groups = groupCartByRestaurant(items);

  const restaurants = groups.map((group) => {
    const formattedItems = group.items.map((item) => ({
      dish_id: item.dish.id,
      name: item.dish.name,
      veg_type: item.dish.veg_type,
      jain_friendly: item.dish.jain_friendly,
      spice_level: item.dish.spice_level,
      allergens: item.dish.allergens,
      unit_price: item.dish.price,
      quantity: item.quantity,
      line_total: item.dish.price * item.quantity,
      prep_minutes: item.dish.prep_minutes,
      image_url: sanitizeImageUrl(item.dish.image_url),
    }));

    const subtotal = formattedItems.reduce((sum, item) => sum + item.line_total, 0);

    return {
      restaurant: {
        id: group.restaurant.id,
        name: group.restaurant.name,
        city: group.restaurant.city,
        cuisine: group.restaurant.cuisine,
        open_hours: group.restaurant.open_hours,
        is_open: group.restaurant.is_open,
      },
      items: formattedItems,
      subtotal,
    };
  });

  const grandTotal = restaurants.reduce((sum, group) => sum + group.subtotal, 0);

  return {
    restaurant_count: restaurants.length,
    restaurants,
    subtotal: grandTotal,
    grand_total: grandTotal,
    total: grandTotal,
  };
}

function formatOrder(order: CommerceOrderRecord, now: Date) {
  const status = computeOrderStatus(order, now);
  return {
    order_id: order.id,
    checkout_id: order.checkout_id,
    restaurant_id: order.restaurant_id,
    restaurant_name: order.restaurant_name,
    status,
    can_cancel: canCancelOrderStatus(status),
    delivery_address: order.delivery_address,
    delivery_lat: order.delivery_lat,
    delivery_lng: order.delivery_lng,
    total: order.total,
    eta_minutes: order.eta_minutes,
    unverified_allergens: order.unverified_allergens,
    allergens_acknowledged: order.allergens_acknowledged,
    high_value_confirmed: order.high_value_confirmed,
    placed_at: order.placed_at,
    cancelled_at: order.cancelled_at,
    items: order.items.map((item) => ({
      ...item,
      image_url: sanitizeImageUrl(item.image_url),
    })),
  };
}

async function computeEtaForGroup(
  items: CommerceCartItem[],
  restaurant: CommerceRestaurant,
  delivery: ResolvedDeliveryAddress,
  store: CommerceStore,
  cityCoordsCache: Map<string, Array<{ lat: number; lng: number }>>,
): Promise<number> {
  const maxPrepMinutes = Math.max(...items.map((item) => item.dish.prep_minutes));

  const cityKey = restaurant.city.toLowerCase();
  let coords = cityCoordsCache.get(cityKey);
  if (!coords) {
    coords = await store.getCityRestaurantCoordinates(restaurant.city);
    cityCoordsCache.set(cityKey, coords);
  }
  const cityCentre = averageCoordinates(coords);

  const savedCoords =
    delivery.delivery_lat !== null && delivery.delivery_lng !== null
      ? { lat: delivery.delivery_lat, lng: delivery.delivery_lng }
      : null;

  const userCoords = resolveEffectiveUserCoords(savedCoords, cityCentre);

  if (!userCoords) {
    return maxPrepMinutes;
  }

  return calculateEtaMinutes(maxPrepMinutes, userCoords, {
    lat: restaurant.lat,
    lng: restaurant.lng,
  });
}

async function validateCartForOrder(
  user: PublicUser,
  store: CommerceStore,
  now: Date,
) {
  const delivery = await resolveDeliveryAddress(user, store);
  const cartItems = await store.getCartItems(user.id);

  if (cartItems.length === 0) {
    throw new CommerceError(
      400,
      "EMPTY_CART",
      "Your cart is empty. Add at least one dish before previewing or placing an order.",
    );
  }

  const groups = groupCartByRestaurant(cartItems);
  if (groups.length > MAX_CART_RESTAURANTS) {
    throw new CommerceError(
      409,
      "TOO_MANY_RESTAURANTS",
      `Your cart can hold dishes from at most ${MAX_CART_RESTAURANTS} restaurants. Remove all items from one restaurant before ordering.`,
    );
  }

  for (const item of cartItems) {
    assertValidQuantity(item.quantity);
  }

  for (const group of groups) {
    assertRestaurantOpen(group.restaurant, now);
    for (const item of group.items) {
      assertDishAllowed(item.dish, user);
    }
  }

  const classifiedAllergens = classifyAllergens(user.allergens);
  const cityCoordsCache = new Map<string, Array<{ lat: number; lng: number }>>();

  const validatedGroups: Array<{
    restaurant: CommerceRestaurant;
    orderItems: Array<{
      dish_id: string;
      name: string;
      unit_price: number;
      quantity: number;
      line_total: number;
    }>;
    subtotal: number;
    etaMinutes: number;
  }> = [];

  for (const group of groups) {
    const orderItems = group.items.map((item) => ({
      dish_id: item.dish.id,
      name: item.dish.name,
      unit_price: item.dish.price,
      quantity: item.quantity,
      line_total: item.dish.price * item.quantity,
      image_url: sanitizeImageUrl(item.dish.image_url),
    }));
    const subtotal = orderItems.reduce((sum, item) => sum + item.line_total, 0);
    const etaMinutes = await computeEtaForGroup(
      group.items,
      group.restaurant,
      delivery,
      store,
      cityCoordsCache,
    );

    validatedGroups.push({
      restaurant: group.restaurant,
      orderItems,
      subtotal,
      etaMinutes,
    });
  }

  const grandTotal = validatedGroups.reduce((sum, group) => sum + group.subtotal, 0);

  const snapshotHash = buildSnapshotHash({
    groups: validatedGroups.map((group) => ({
      restaurant_id: group.restaurant.id,
      subtotal: group.subtotal,
      items: group.orderItems,
    })),
    grand_total: grandTotal,
    delivery_address: delivery.delivery_address,
    delivery_lat: delivery.delivery_lat,
    delivery_lng: delivery.delivery_lng,
    unverified_allergens: classifiedAllergens.unverified,
  });

  return {
    delivery,
    groups: validatedGroups,
    grandTotal,
    unverifiedAllergens: classifiedAllergens.unverified,
    snapshotHash,
  };
}

export async function getMenu(
  user: PublicUser,
  restaurantId: string,
  options: CommerceOptions = {},
) {
  const store = options.store ?? prismaCommerceStore;
  const now = (options.now ?? (() => new Date()))();

  const found = await store.getRestaurantWithDishes(restaurantId);
  if (!found) {
    throw new CommerceError(
      404,
      "RESTAURANT_NOT_FOUND",
      `Restaurant "${restaurantId}" was not found. Check the restaurant id and try again.`,
    );
  }

  const { restaurant, dishes } = found;
  const classifiedAllergens = classifyAllergens(user.allergens);

  return {
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      rating: restaurant.rating,
      price_band: restaurant.price_band,
      open_hours: restaurant.open_hours,
      is_open: restaurant.is_open,
      is_open_now: restaurant.is_open && isWithinOpenHours(restaurant.open_hours, now),
    },
    unverified_allergens: classifiedAllergens.unverified,
    allergen_warning: buildUnverifiedAllergenWarning(classifiedAllergens.unverified),
    dishes: dishes.map((dish) => {
      const safety = checkDishSafety(dish, user);
      return {
        dish_id: dish.id,
        restaurant_id: dish.restaurant_id,
        name: dish.name,
        veg_type: dish.veg_type,
        jain_friendly: dish.jain_friendly,
        spice_level: dish.spice_level,
        allergens: dish.allergens,
        price: dish.price,
        prep_minutes: dish.prep_minutes,
        rating: dish.rating,
        image_url: sanitizeImageUrl(dish.image_url),
        allowed_for_profile: safety.allowed,
        safety_reasons: safety.reasons,
      };
    }),
  };
}

export async function getCart(user: PublicUser, options: CommerceOptions = {}) {
  const store = options.store ?? prismaCommerceStore;
  const items = await store.getCartItems(user.id);
  return formatCart(items);
}

export async function addCartItem(
  user: PublicUser,
  input: { dish_id: string; quantity: number },
  options: CommerceOptions = {},
) {
  const store = options.store ?? prismaCommerceStore;
  const now = (options.now ?? (() => new Date()))();

  assertValidQuantity(input.quantity);

  const dish = await store.getDishById(input.dish_id);
  if (!dish) {
    throw new CommerceError(
      404,
      "DISH_NOT_FOUND",
      `Dish "${input.dish_id}" was not found. Check the dish id and try again.`,
    );
  }

  assertRestaurantOpen(dish.restaurant, now);
  assertDishAllowed(dish, user);

  const existingItems = await store.getCartItems(user.id);
  const existingRestaurantIds = new Set(existingItems.map((item) => item.dish.restaurant_id));
  if (
    !existingRestaurantIds.has(dish.restaurant_id) &&
    existingRestaurantIds.size >= MAX_CART_RESTAURANTS
  ) {
    throw new CommerceError(
      409,
      "TOO_MANY_RESTAURANTS",
      `Your cart already has dishes from ${MAX_CART_RESTAURANTS} restaurants (the maximum). Remove all items from one existing restaurant before adding dishes from ${dish.restaurant.name}.`,
    );
  }

  const existing = existingItems.find((item) => item.dish_id === dish.id);
  const nextQuantity = (existing?.quantity ?? 0) + input.quantity;
  if (nextQuantity > MAX_QUANTITY) {
    throw new CommerceError(
      400,
      "INVALID_QUANTITY",
      `You can order at most ${MAX_QUANTITY} of "${dish.name}". You currently have ${existing?.quantity ?? 0} in your cart; reduce the quantity or update the cart item.`,
    );
  }

  await store.upsertCartItem(user.id, dish.id, nextQuantity);
  const updatedItems = await store.getCartItems(user.id);
  return formatCart(updatedItems);
}

export async function updateCartItem(
  user: PublicUser,
  dishId: string,
  input: { quantity: number },
  options: CommerceOptions = {},
) {
  const store = options.store ?? prismaCommerceStore;
  assertValidQuantity(input.quantity);

  const existingItems = await store.getCartItems(user.id);
  const existing = existingItems.find((item) => item.dish_id === dishId);
  if (!existing) {
    throw new CommerceError(
      404,
      "CART_ITEM_NOT_FOUND",
      `Dish "${dishId}" is not in your cart. Add it first before updating its quantity.`,
    );
  }

  await store.upsertCartItem(user.id, dishId, input.quantity);
  const updatedItems = await store.getCartItems(user.id);
  return formatCart(updatedItems);
}

export async function removeCartItem(
  user: PublicUser,
  dishId: string,
  options: CommerceOptions = {},
) {
  const store = options.store ?? prismaCommerceStore;
  const deleted = await store.deleteCartItem(user.id, dishId);
  if (!deleted) {
    throw new CommerceError(
      404,
      "CART_ITEM_NOT_FOUND",
      `Dish "${dishId}" is not in your cart.`,
    );
  }

  const updatedItems = await store.getCartItems(user.id);
  return formatCart(updatedItems);
}

export async function previewOrder(
  user: PublicUser,
  options: CommerceOptions = {},
) {
  const store = options.store ?? prismaCommerceStore;
  const now = (options.now ?? (() => new Date()))();

  const validated = await validateCartForOrder(user, store, now);

  const confirmationId = generateConfirmationId();
  const expiresAt = new Date(now.getTime() + CONFIRMATION_TTL_MS);

  await store.createConfirmation({
    token_hash: hashToken(confirmationId),
    user_id: user.id,
    snapshot_hash: validated.snapshotHash,
    total: validated.grandTotal,
    unverified_allergens: validated.unverifiedAllergens,
    expires_at: expiresAt,
  });

  const budgetWarning =
    user.budget !== null && validated.grandTotal > user.budget
      ? `Grand total (${validated.grandTotal}) exceeds your saved budget (${user.budget}). Remove items or update your budget if you want to stay under it.`
      : null;

  const requiresHighValueConfirmation = validated.grandTotal > HIGH_VALUE_THRESHOLD;
  const highValueWarning = requiresHighValueConfirmation
    ? `Grand total (${validated.grandTotal}) is above ${HIGH_VALUE_THRESHOLD}. Set confirm_high_value to true when placing this order.`
    : null;

  const allergenWarning = buildUnverifiedAllergenWarning(validated.unverifiedAllergens);
  const requiresAllergenAcknowledgement = validated.unverifiedAllergens.length > 0;

  return {
    confirmation_id: confirmationId,
    expires_at: expiresAt,
    restaurant_count: validated.groups.length,
    restaurants: validated.groups.map((group) => ({
      restaurant: {
        id: group.restaurant.id,
        name: group.restaurant.name,
        city: group.restaurant.city,
        cuisine: group.restaurant.cuisine,
        open_hours: group.restaurant.open_hours,
      },
      items: group.orderItems,
      subtotal: group.subtotal,
      eta_minutes: group.etaMinutes,
    })),
    subtotal: validated.grandTotal,
    grand_total: validated.grandTotal,
    total: validated.grandTotal,
    delivery_address: validated.delivery.delivery_address,
    delivery_lat: validated.delivery.delivery_lat,
    delivery_lng: validated.delivery.delivery_lng,
    is_test_default_address: validated.delivery.is_test_default_address,
    address_note: validated.delivery.address_note,
    budget_warning: budgetWarning,
    requires_high_value_confirmation: requiresHighValueConfirmation,
    high_value_warning: highValueWarning,
    unverified_allergens: validated.unverifiedAllergens,
    requires_allergen_acknowledgement: requiresAllergenAcknowledgement,
    allergen_warning: allergenWarning,
  };
}

export async function placeOrder(
  user: PublicUser,
  input: {
    confirmation_id: string;
    confirm_high_value?: boolean;
    acknowledge_unverified_allergens?: boolean;
  },
  options: CommerceOptions = {},
) {
  const rootStore = options.store ?? prismaCommerceStore;
  const now = (options.now ?? (() => new Date()))();
  const tokenHash = hashToken(input.confirmation_id);

  return rootStore.runInTransaction(async (tx) => {
    await resolveDeliveryAddress(user, tx);

    const confirmation = await tx.findConfirmationByHash(tokenHash);
    if (!confirmation || confirmation.user_id !== user.id) {
      throw new CommerceError(
        400,
        "INVALID_CONFIRMATION",
        "Invalid confirmation_id. Call preview to get a new confirmation_id before placing the order.",
      );
    }

    if (confirmation.used_at !== null) {
      throw new CommerceError(
        409,
        "CONFIRMATION_ALREADY_USED",
        "This confirmation_id has already been used. Check your orders or call preview again to start a new order.",
      );
    }

    if (confirmation.expires_at.getTime() <= now.getTime()) {
      throw new CommerceError(
        409,
        "CONFIRMATION_EXPIRED",
        "This confirmation_id has expired (5-minute limit). Call preview again to get a fresh confirmation_id.",
      );
    }

    const validated = await validateCartForOrder(user, tx, now);

    if (validated.snapshotHash !== confirmation.snapshot_hash) {
      throw new CommerceError(
        409,
        "CONFIRMATION_MISMATCH",
        "Your cart, item prices, or delivery address changed after preview. Call preview again to review the updated order and get a new confirmation_id.",
      );
    }

    if (
      validated.unverifiedAllergens.length > 0 &&
      input.acknowledge_unverified_allergens !== true
    ) {
      throw new CommerceError(
        400,
        "ALLERGEN_ACKNOWLEDGEMENT_REQUIRED",
        `We cannot confirm these dishes are free of: ${validated.unverifiedAllergens.join(", ")}. Resend with acknowledge_unverified_allergens set to true to proceed, or remove items from your cart.`,
        { unverified_allergens: validated.unverifiedAllergens },
      );
    }

    if (validated.grandTotal > HIGH_VALUE_THRESHOLD && input.confirm_high_value !== true) {
      throw new CommerceError(
        400,
        "HIGH_VALUE_CONFIRMATION_REQUIRED",
        `Grand total (${validated.grandTotal}) is above ${HIGH_VALUE_THRESHOLD}. Resend with confirm_high_value set to true to place this order.`,
        { grand_total: validated.grandTotal, threshold: HIGH_VALUE_THRESHOLD },
      );
    }

    // Consume atomically inside the transaction so concurrent duplicate requests cannot create duplicate orders.
    const consumed = await tx.consumeConfirmation(tokenHash, user.id, now);
    if (!consumed) {
      throw new CommerceError(
        409,
        "CONFIRMATION_ALREADY_USED",
        "This confirmation_id has already been used or expired. Check your orders before retrying.",
      );
    }

    const checkoutId = crypto.randomUUID();
    const createdOrders = await tx.createOrders(
      validated.groups.map((group) => ({
        checkout_id: checkoutId,
        user_id: user.id,
        restaurant_id: group.restaurant.id,
        delivery_address: validated.delivery.delivery_address,
        delivery_lat: validated.delivery.delivery_lat,
        delivery_lng: validated.delivery.delivery_lng,
        total: group.subtotal,
        eta_minutes: group.etaMinutes,
        unverified_allergens: validated.unverifiedAllergens,
        allergens_acknowledged: validated.unverifiedAllergens.length > 0,
        high_value_confirmed: validated.grandTotal > HIGH_VALUE_THRESHOLD,
        placed_at: now,
        items: group.orderItems,
      })),
    );

    await tx.clearCart(user.id);

    return {
      checkout_id: checkoutId,
      grand_total: validated.grandTotal,
      orders: createdOrders.map((order) => formatOrder(order, now)),
    };
  });
}

export async function listOrders(user: PublicUser, options: CommerceOptions = {}) {
  const store = options.store ?? prismaCommerceStore;
  const now = (options.now ?? (() => new Date()))();
  const orders = await store.listOrders(user.id);
  return {
    orders: orders.map((order) => formatOrder(order, now)),
  };
}

export async function getLatestCheckoutOrders(
  user: PublicUser,
  options: CommerceOptions = {},
) {
  const store = options.store ?? prismaCommerceStore;
  const now = (options.now ?? (() => new Date()))();
  const orders = await store.listOrders(user.id);

  if (orders.length === 0) {
    throw new CommerceError(
      404,
      "ORDER_NOT_FOUND",
      "You do not have any orders yet. Place an order first before tracking or cancelling.",
    );
  }

  const latest = orders[0];
  const group =
    latest.checkout_id === null
      ? [latest]
      : orders
          .filter((order) => order.checkout_id === latest.checkout_id)
          .sort((a, b) => a.restaurant_id.localeCompare(b.restaurant_id));

  return {
    checkout_id: latest.checkout_id,
    orders: group.map((order) => formatOrder(order, now)),
  };
}

export async function getOrder(
  user: PublicUser,
  orderId: string,
  options: CommerceOptions = {},
) {
  const store = options.store ?? prismaCommerceStore;
  const now = (options.now ?? (() => new Date()))();
  const order = await store.getOrderById(user.id, orderId);
  if (!order) {
    throw new CommerceError(
      404,
      "ORDER_NOT_FOUND",
      `Order "${orderId}" was not found. Check your orders list and try again.`,
    );
  }
  return formatOrder(order, now);
}

export async function cancelOrder(
  user: PublicUser,
  orderId: string,
  options: CommerceOptions = {},
) {
  const rootStore = options.store ?? prismaCommerceStore;
  const now = (options.now ?? (() => new Date()))();

  return rootStore.runInTransaction(async (tx) => {
    const order = await tx.getOrderById(user.id, orderId);
    if (!order) {
      throw new CommerceError(
        404,
        "ORDER_NOT_FOUND",
        `Order "${orderId}" was not found. Check your orders list and try again.`,
      );
    }

    const status = computeOrderStatus(order, now);
    if (status === "CANCELLED") {
      throw new CommerceError(
        409,
        "ALREADY_CANCELLED",
        "This order has already been cancelled. No further action is needed.",
      );
    }

    if (!canCancelOrderStatus(status)) {
      throw new CommerceError(
        409,
        "CANNOT_CANCEL",
        `This order is already ${status} and can no longer be cancelled. Orders can only be cancelled before PREPARING.`,
      );
    }

    const updated = await tx.markOrderCancelled(user.id, orderId, now);
    return formatOrder(updated, now);
  });
}
