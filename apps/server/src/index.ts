import { createApp } from "./app.js";

const app = createApp();
const port = Number(process.env.PORT) || 4000;
const host = "0.0.0.0";

app.listen(port, host, (error) => {
  if (error) {
    throw error;
  }
  console.log(`Server listening on http://${host}:${port}`);
});
