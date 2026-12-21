import express from "express";
import { handleSearch } from "./search.js";

const app = express();
const port = Number(process.env.PORT) || 4000;

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.get("/search", handleSearch);

app.listen(port, (error) => {
  if (error) {
    throw error;
  }
  console.log(`Server listening on http://localhost:${port}`);
});
