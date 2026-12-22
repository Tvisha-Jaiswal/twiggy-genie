import { prisma } from "../db.js";
import type { Prisma } from "../generated/prisma/client.js";
import { sanitizeImageUrl } from "./image.js";
import type {
  CommerceOrderRecord,
  CommerceStore,
} from "./types.js";

const restaurantSelect = {
  id: true,
  name: true,
  city: true,
  cuisine: true,
  lat: true,
  lng: true,
  rating: true,
  open_hours: true,
  is_open: true,
  price_band: true,
} as const;

const dishSelect = {
  id: true,
  restaurant_id: true,
  name: true,
  veg_type: true,
  jain_friendly: true,
  spice_level: true,
  allergens: true,
  price: true,
  prep_minutes: true,
  rating: true,
  image_url: true,
  restaurant: {
    select: restaurantSelect,
  },
} as const;

const orderSelect = {
  id: true,
  checkout_id: true,
  user_id: true,
  restaurant_id: true,
  delivery_address: true,
  delivery_lat: true,
  delivery_lng: true,
  total: true,
  eta_minutes: true,
  unverified_allergens: true,
  allergens_acknowledged: true,
  high_value_confirmed: true,
  placed_at: true,
  cancelled_at: true,
  restaurant: {
    select: { name: true },
  },
  items: {
    select: {
      dish_id: true,
      name: true,
      unit_price: true,
      quantity: true,
      line_total: true,
      dish: {
        select: { image_url: true },
      },
    },
    orderBy: { dish_id: "asc" as const },
  },
} as const;

function mapOrderRow(row: {
  id: string;
  checkout_id: string | null;
  user_id: string;
  restaurant_id: string;
  delivery_address: string;
  delivery_lat: number | null;
  delivery_lng: number | null;
  total: number;
  eta_minutes: number;
  unverified_allergens: string[];
  allergens_acknowledged: boolean;
  high_value_confirmed: boolean;
  placed_at: Date;
  cancelled_at: Date | null;
  restaurant: { name: string };
  items: Array<{
    dish_id: string;
    name: string;
    unit_price: number;
    quantity: number;
    line_total: number;
    dish?: { image_url: string | null } | null;
  }>;
}): CommerceOrderRecord {
  return {
    id: row.id,
    checkout_id: row.checkout_id,
    user_id: row.user_id,
    restaurant_id: row.restaurant_id,
    restaurant_name: row.restaurant.name,
    delivery_address: row.delivery_address,
    delivery_lat: row.delivery_lat,
    delivery_lng: row.delivery_lng,
    total: row.total,
    eta_minutes: row.eta_minutes,
    unverified_allergens: row.unverified_allergens,
    allergens_acknowledged: row.allergens_acknowledged,
    high_value_confirmed: row.high_value_confirmed,
    placed_at: row.placed_at,
    cancelled_at: row.cancelled_at,
    items: row.items.map((item) => ({
      dish_id: item.dish_id,
      name: item.name,
      unit_price: item.unit_price,
      quantity: item.quantity,
      line_total: item.line_total,
      image_url: sanitizeImageUrl(item.dish?.image_url),
    })),
  };
}

function buildStore(client: Prisma.TransactionClient | typeof prisma): CommerceStore {
  const store: CommerceStore = {
    async getRestaurantWithDishes(restaurantId) {
      const restaurant = await client.restaurant.findUnique({
        where: { id: restaurantId },
        select: restaurantSelect,
      });
      if (!restaurant) {
        return null;
      }

      const dishes = await client.dish.findMany({
        where: { restaurant_id: restaurantId },
        select: dishSelect,
        orderBy: { id: "asc" },
      });

      return { restaurant, dishes };
    },

    async getCityRestaurantCoordinates(city) {
      return client.restaurant.findMany({
        where: { city: { equals: city, mode: "insensitive" } },
        select: { lat: true, lng: true },
      });
    },

    async getDishById(dishId) {
      return client.dish.findUnique({
        where: { id: dishId },
        select: dishSelect,
      });
    },

    async getCartItems(userId) {
      return client.cartItem.findMany({
        where: { user_id: userId },
        select: {
          dish_id: true,
          quantity: true,
          dish: { select: dishSelect },
        },
        orderBy: { dish_id: "asc" },
      });
    },

    async upsertCartItem(userId, dishId, quantity) {
      await client.cartItem.upsert({
        where: {
          user_id_dish_id: {
            user_id: userId,
            dish_id: dishId,
          },
        },
        create: {
          user_id: userId,
          dish_id: dishId,
          quantity,
        },
        update: {
          quantity,
        },
      });
    },

    async deleteCartItem(userId, dishId) {
      const result = await client.cartItem.deleteMany({
        where: {
          user_id: userId,
          dish_id: dishId,
        },
      });
      return result.count > 0;
    },

    async clearCart(userId) {
      await client.cartItem.deleteMany({
        where: { user_id: userId },
      });
    },

    async createConfirmation(data) {
      await client.orderConfirmation.create({ data });
    },

    async findConfirmationByHash(tokenHash) {
      return client.orderConfirmation.findUnique({
        where: { token_hash: tokenHash },
        select: {
          id: true,
          token_hash: true,
          user_id: true,
          snapshot_hash: true,
          total: true,
          unverified_allergens: true,
          expires_at: true,
          used_at: true,
        },
      });
    },

    async consumeConfirmation(tokenHash, userId, now) {
      const result = await client.orderConfirmation.updateMany({
        where: {
          token_hash: tokenHash,
          user_id: userId,
          used_at: null,
          expires_at: { gt: now },
        },
        data: {
          used_at: now,
        },
      });
      return result.count === 1;
    },

    async createOrder(data) {
      const row = await client.order.create({
        data: {
          checkout_id: data.checkout_id,
          user_id: data.user_id,
          restaurant_id: data.restaurant_id,
          delivery_address: data.delivery_address,
          delivery_lat: data.delivery_lat,
          delivery_lng: data.delivery_lng,
          total: data.total,
          eta_minutes: data.eta_minutes,
          unverified_allergens: data.unverified_allergens,
          allergens_acknowledged: data.allergens_acknowledged,
          high_value_confirmed: data.high_value_confirmed,
          placed_at: data.placed_at,
          items: {
            create: data.items.map((item) => ({
              dish_id: item.dish_id,
              name: item.name,
              unit_price: item.unit_price,
              quantity: item.quantity,
              line_total: item.line_total,
            })),
          },
        },
        select: orderSelect,
      });

      return mapOrderRow(row);
    },

    async createOrders(dataList) {
      const created: CommerceOrderRecord[] = [];
      for (const data of dataList) {
        created.push(await store.createOrder(data));
      }
      return created;
    },

    async listOrders(userId) {
      const rows = await client.order.findMany({
        where: { user_id: userId },
        select: orderSelect,
        orderBy: [{ placed_at: "desc" }, { restaurant_id: "asc" }],
      });
      return rows.map(mapOrderRow);
    },

    async getOrderById(userId, orderId) {
      const row = await client.order.findFirst({
        where: { id: orderId, user_id: userId },
        select: orderSelect,
      });
      return row ? mapOrderRow(row) : null;
    },

    async markOrderCancelled(userId, orderId, cancelledAt) {
      const row = await client.order.update({
        where: { id: orderId },
        data: { cancelled_at: cancelledAt },
        select: orderSelect,
      });
      if (row.user_id !== userId) {
        throw new Error("Order ownership mismatch");
      }
      return mapOrderRow(row);
    },

    async runInTransaction<T>(fn: (tx: CommerceStore) => Promise<T>): Promise<T> {
      return prisma.$transaction(async (tx) => fn(buildStore(tx)));
    },
  };

  return store;
}

export const prismaCommerceStore: CommerceStore = buildStore(prisma);
