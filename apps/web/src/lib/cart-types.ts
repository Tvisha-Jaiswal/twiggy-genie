export interface CartDishItem {
  dish_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  unit_price: number;
  quantity: number;
  line_total: number;
  prep_minutes: number;
  image_url?: string | null;
}

export interface CartRestaurantGroup {
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    open_hours: string;
    is_open: boolean;
  };
  items: CartDishItem[];
  subtotal: number;
}

export interface CartResponse {
  restaurant_count: number;
  restaurants: CartRestaurantGroup[];
  subtotal: number;
  grand_total: number;
  total: number;
}

export function getTotalCartItemCount(cart: CartResponse | null): number {
  if (!cart) return 0;
  let total = 0;
  for (const group of cart.restaurants) {
    for (const item of group.items) {
      total += item.quantity;
    }
  }
  return total;
}

export function getCartDishQuantity(
  cart: CartResponse | null,
  dishId: string,
): number {
  if (!cart) return 0;
  for (const group of cart.restaurants) {
    for (const item of group.items) {
      if (item.dish_id === dishId) {
        return item.quantity;
      }
    }
  }
  return 0;
}
