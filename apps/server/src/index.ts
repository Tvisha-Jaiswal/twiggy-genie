import express from "express";
import {
  evalTokenRateLimiter,
  handleEvalToken,
  handleLogin,
  handleSignup,
  loginRateLimiter,
  requireAuth,
  signupRateLimiter,
} from "./auth.js";
import { handleGetProfile, handleUpdateProfile } from "./profile.js";
import { handleSearch } from "./search.js";

const app = express();
const port = Number(process.env.PORT) || 4000;

// Trust one reverse proxy hop so rate limiting uses the real client IP.
app.set("trust proxy", 1);
app.use(express.json());

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.post("/api/auth/signup", signupRateLimiter, handleSignup);
app.post("/api/auth/login", loginRateLimiter, handleLogin);
app.post("/api/eval/token", evalTokenRateLimiter, handleEvalToken);

app.get("/api/profile", requireAuth, handleGetProfile);
app.put("/api/profile", requireAuth, handleUpdateProfile);

app.get("/search", requireAuth, handleSearch);

app.listen(port, (error) => {
  if (error) {
    throw error;
  }
  console.log(`Server listening on http://localhost:${port}`);
});
