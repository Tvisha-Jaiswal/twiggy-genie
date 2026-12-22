# Architecture

## Web app notes

- The Next.js web app (`apps/web`) never exposes the backend Bearer token to browser JavaScript. All auth and profile calls go through Next.js Route Handlers, which store the token in an `httpOnly`, `sameSite=lax` cookie (`secure` in production).
- **Logout behavior:** `POST /api/auth/logout` only clears the session cookie in the browser because the backend (`apps/server`) does not have a logout/revocation endpoint. Issued tokens remain valid on the backend until they expire (30 days).
