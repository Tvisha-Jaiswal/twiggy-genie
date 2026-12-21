import type { Response } from "express";
import { z } from "zod";
import type { AuthenticatedRequest } from "../auth.js";
import { CommerceError } from "./errors.js";
import {
  addCartItem,
  cancelOrder,
  getCart,
  getMenu,
  getOrder,
  listOrders,
  MAX_QUANTITY,
  MIN_QUANTITY,
  placeOrder,
  previewOrder,
  removeCartItem,
  updateCartItem,
} from "./index.js";

const quantitySchema = z
  .number({ error: "quantity must be a whole number from 1 to 50" })
  .int("quantity must be a whole number from 1 to 50")
  .min(MIN_QUANTITY, `quantity must be at least ${MIN_QUANTITY}`)
  .max(MAX_QUANTITY, `quantity must be at most ${MAX_QUANTITY}`);

export const addCartItemSchema = z.object({
  dish_id: z.string().trim().min(1, "dish_id is required"),
  quantity: quantitySchema,
});

export const updateCartItemSchema = z.object({
  quantity: quantitySchema,
});

export const placeOrderSchema = z.object({
  confirmation_id: z.string().trim().min(1, "confirmation_id is required"),
  confirm_high_value: z.boolean().optional(),
  acknowledge_unverified_allergens: z.boolean().optional(),
});

function handleCommerceError(res: Response, error: unknown): void {
  if (error instanceof CommerceError) {
    res.status(error.statusCode).json({
      error: error.message,
      code: error.code,
      ...(error.details !== undefined ? { details: error.details } : {}),
    });
    return;
  }
  throw error;
}

function getParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

export async function handleGetMenu(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  if (!req.user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  try {
    const result = await getMenu(req.user, getParam(req.params.id));
    res.json(result);
  } catch (error) {
    handleCommerceError(res, error);
  }
}

export async function handleGetCart(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  if (!req.user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  try {
    const result = await getCart(req.user);
    res.json(result);
  } catch (error) {
    handleCommerceError(res, error);
  }
}

export async function handleAddCartItem(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  if (!req.user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const parsed = addCartItemSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid cart item payload. Provide a valid dish_id and whole-number quantity from 1 to 50.",
      code: "VALIDATION_ERROR",
      details: parsed.error.issues,
    });
    return;
  }

  try {
    const result = await addCartItem(req.user, parsed.data);
    res.status(201).json(result);
  } catch (error) {
    handleCommerceError(res, error);
  }
}

export async function handleUpdateCartItem(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  if (!req.user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const parsed = updateCartItemSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid quantity. Provide a whole number from 1 to 50.",
      code: "VALIDATION_ERROR",
      details: parsed.error.issues,
    });
    return;
  }

  try {
    const result = await updateCartItem(
      req.user,
      getParam(req.params.dishId),
      parsed.data,
    );
    res.json(result);
  } catch (error) {
    handleCommerceError(res, error);
  }
}

export async function handleRemoveCartItem(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  if (!req.user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  try {
    const result = await removeCartItem(req.user, getParam(req.params.dishId));
    res.json(result);
  } catch (error) {
    handleCommerceError(res, error);
  }
}

export async function handlePreviewOrder(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  if (!req.user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  try {
    const result = await previewOrder(req.user);
    res.json(result);
  } catch (error) {
    handleCommerceError(res, error);
  }
}

export async function handlePlaceOrder(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  if (!req.user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const parsed = placeOrderSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid order payload. Provide confirmation_id from preview.",
      code: "VALIDATION_ERROR",
      details: parsed.error.issues,
    });
    return;
  }

  try {
    const result = await placeOrder(req.user, parsed.data);
    res.status(201).json(result);
  } catch (error) {
    handleCommerceError(res, error);
  }
}

export async function handleListOrders(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  if (!req.user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  try {
    const result = await listOrders(req.user);
    res.json(result);
  } catch (error) {
    handleCommerceError(res, error);
  }
}

export async function handleGetOrder(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  if (!req.user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  try {
    const result = await getOrder(req.user, getParam(req.params.id));
    res.json(result);
  } catch (error) {
    handleCommerceError(res, error);
  }
}

export async function handleCancelOrder(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  if (!req.user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  try {
    const result = await cancelOrder(req.user, getParam(req.params.id));
    res.json(result);
  } catch (error) {
    handleCommerceError(res, error);
  }
}
