# Architecture

## Web app notes

- The Next.js web app (`apps/web`) never exposes the backend Bearer token to browser JavaScript. All auth and profile calls go through Next.js Route Handlers, which store the token in an `httpOnly`, `sameSite=lax` cookie (`secure` in production).
- **Logout behavior:** `POST /api/auth/logout` only clears the session cookie in the browser because the backend (`apps/server`) does not have a logout/revocation endpoint. Issued tokens remain valid on the backend until they expire (30 days).

## Genie chat flow & confirmation gate

- `POST /api/chat` reads the `twiggy_session` `httpOnly` cookie (`401` if missing), connects to `BACKEND_URL + "/mcp"` over Streamable HTTP with `Authorization: Bearer <token>`, loads the 8 MCP tools, and runs Vercel AI SDK `streamText` with Google Gemini (`GEMINI_MODEL`, required with no hardcoded default; `GEMINI_API_KEY`) capped at 6 steps (`maxDuration = 60`). The Bearer token is never sent to the model, sent to the browser, or logged.
- Every tool result is trimmed in `src/lib/trim-tool-result.ts` before it reaches Gemini: `search_restaurants` is capped at 8 compact dishes with warnings, `preview_order` keeps `confirmation_id`, items, subtotals, ETAs, total, address, warnings, and flags, errors keep only `{ code, message, next_step }`, and any `description` field is stripped.
- `place_order` is protected in code by `src/lib/confirmation-gate.ts`: it executes only when (1) the latest user message is an explicit yes (`yes`, `yeah`, `yep`, `yes please`, `confirm`, `confirmed`, `place it`, `order it`, `place the order`, `go ahead`, `haan`, `ha` — rejecting `ok`/`okay`/`sure`/`fine`, `?`, and `but`/`wait`/`change`/`instead`/`no`/`don't`), (2) a `preview_order` result came strictly before that user message, (3) `confirmation_id` matches that latest preview, and (4) `confirm_high_value` / `acknowledge_unverified_allergens` are only `true` if the assistant message right before the yes mentioned that issue. Otherwise the gate blocks the call and returns `"Ask the user to confirm first."`.
- On Gemini `429` rate limits, `POST /api/chat` retries once and then shows `"Genie is busy, try again in a moment"`.
