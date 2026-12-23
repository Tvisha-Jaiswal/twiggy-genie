import express from "express";
import {
  changePasswordIpRateLimiter,
  changePasswordUserRateLimiter,
  evalTokenRateLimiter,
  handleChangePassword,
  handleEvalToken,
  handleLogin,
  handleSignup,
  loginRateLimiter,
  requireAuth,
  signupRateLimiter,
} from "./auth.js";
import {
  handleAddCartItem,
  handleCancelOrder,
  handleGetCart,
  handleGetMenu,
  handleGetOrder,
  handleListOrders,
  handlePlaceOrder,
  handlePreviewOrder,
  handleRemoveCartItem,
  handleUpdateCartItem,
} from "./commerce/routes.js";
import { createCorsMiddleware } from "./cors.js";
import { globalErrorHandler } from "./errorHandler.js";
import { createMcpExpressHandler } from "./mcp/index.js";
import { handleGetProfile, handleUpdateProfile } from "./profile.js";
import { handleSearch } from "./search.js";

export interface CreateAppOptions {
  allowedOrigins?: string;
}

export function createApp(options: CreateAppOptions = {}) {
  const app = express();

  // Trust one reverse proxy hop so rate limiting uses the real client IP.
  app.set("trust proxy", 1);
  app.use(createCorsMiddleware(options.allowedOrigins));
  app.use(express.json());

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.post("/api/auth/signup", signupRateLimiter, handleSignup);
  app.post("/api/auth/login", loginRateLimiter, handleLogin);
  app.post(
    "/api/auth/change-password",
    changePasswordIpRateLimiter,
    requireAuth,
    changePasswordUserRateLimiter,
    handleChangePassword,
  );
  app.post("/api/eval/token", evalTokenRateLimiter, handleEvalToken);

  app.get("/api/profile", requireAuth, handleGetProfile);
  app.put("/api/profile", requireAuth, handleUpdateProfile);

  app.get("/search", requireAuth, handleSearch);

  app.get("/api/restaurants/:id/menu", requireAuth, handleGetMenu);
  app.get("/api/cart", requireAuth, handleGetCart);
  app.post("/api/cart/items", requireAuth, handleAddCartItem);
  app.patch("/api/cart/items/:dishId", requireAuth, handleUpdateCartItem);
  app.delete("/api/cart/items/:dishId", requireAuth, handleRemoveCartItem);
  app.post("/api/orders/preview", requireAuth, handlePreviewOrder);
  app.post("/api/orders/place", requireAuth, handlePlaceOrder);
  app.get("/api/orders", requireAuth, handleListOrders);
  app.get("/api/orders/:id", requireAuth, handleGetOrder);
  app.post("/api/orders/:id/cancel", requireAuth, handleCancelOrder);

  app.all("/mcp", requireAuth, createMcpExpressHandler());

  app.use(globalErrorHandler);

  return app;
}
