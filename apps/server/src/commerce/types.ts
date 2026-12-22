export interface CommerceRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface CommerceDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
  image_url?: string | null;
  restaurant: CommerceRestaurant;
}

export interface CommerceCartItem {
  dish_id: string;
  quantity: number;
  dish: CommerceDish;
}

export interface CommerceConfirmationRecord {
  id: string;
  token_hash: string;
  user_id: string;
  snapshot_hash: string;
  total: number;
  unverified_allergens: string[];
  expires_at: Date;
  used_at: Date | null;
}

export interface CommerceOrderItemRecord {
  dish_id: string;
  name: string;
  unit_price: number;
  quantity: number;
  line_total: number;
  image_url?: string | null;
}

export interface CommerceOrderRecord {
  id: string;
  checkout_id: string | null;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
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
  items: CommerceOrderItemRecord[];
}

export interface CreateOrderInput {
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
  items: CommerceOrderItemRecord[];
}

export interface CommerceStore {
  getRestaurantWithDishes(
    restaurantId: string,
  ): Promise<{ restaurant: CommerceRestaurant; dishes: CommerceDish[] } | null>;
  getCityRestaurantCoordinates(city: string): Promise<Array<{ lat: number; lng: number }>>;
  getDishById(dishId: string): Promise<CommerceDish | null>;
  getCartItems(userId: string): Promise<CommerceCartItem[]>;
  upsertCartItem(userId: string, dishId: string, quantity: number): Promise<void>;
  deleteCartItem(userId: string, dishId: string): Promise<boolean>;
  clearCart(userId: string): Promise<void>;
  createConfirmation(data: {
    token_hash: string;
    user_id: string;
    snapshot_hash: string;
    total: number;
    unverified_allergens: string[];
    expires_at: Date;
  }): Promise<void>;
  findConfirmationByHash(tokenHash: string): Promise<CommerceConfirmationRecord | null>;
  consumeConfirmation(tokenHash: string, userId: string, now: Date): Promise<boolean>;
  createOrder(data: CreateOrderInput): Promise<CommerceOrderRecord>;
  createOrders(data: CreateOrderInput[]): Promise<CommerceOrderRecord[]>;
  listOrders(userId: string): Promise<CommerceOrderRecord[]>;
  getOrderById(userId: string, orderId: string): Promise<CommerceOrderRecord | null>;
  markOrderCancelled(userId: string, orderId: string, cancelledAt: Date): Promise<CommerceOrderRecord>;
  runInTransaction<T>(fn: (tx: CommerceStore) => Promise<T>): Promise<T>;
}
