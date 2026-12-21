# twiggy-genie

## Note for judges

If you sign up as a regular user, please add a delivery address before ordering. Only test users created through POST /api/eval/token get a default TEST ADDRESS (city centre), so automated tests can place orders. Real users never get a default address. ETA is currently estimated from the city centre when no map coordinates are saved.

## Deployment

Deploy the backend on Render as a Web Service:

- **Root Directory:** `apps/server`
- **Build Command:** `npm install --include=dev && npm run build`
- **Start Command:** `npm start`
- **Health Check Path:** `/health`

Set these environment variables in Render (replace placeholders with real values):

- `DATABASE_URL`: `postgresql://USER:PASSWORD@HOST/DATABASE?sslmode=require`
- `ALLOWED_ORIGINS`: `https://your-web-app.example.com` (comma-separated allowed browser origins; never `*`)
- `NODE_VERSION`: `22`

### Database migrations

Do not configure a pre-deploy command or run migrations on server start. Run `npx prisma migrate deploy` manually from a laptop whenever the database schema changes (never `migrate dev` against production).
