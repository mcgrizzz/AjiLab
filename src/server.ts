import { Hono } from "hono";
import { cors } from "hono/cors";
import { etag } from "hono/etag";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { applySchema } from "./db.ts";
import { loadBar } from "./recipe-store.ts";
import api from "./routes.ts";

const app = new Hono();
const PORT = parseInt(process.env.PORT || "3000");

app.use("*", cors());
app.route("/api", api);

// The app's own files (HTML, JS, CSS) must never be stale after a deploy:
// "no-cache" makes the browser check with the server every time, and the
// ETag lets an unchanged file come back as a quick 304 instead of a re-download.
app.use("/*", async (c, next) => {
  await next();
  if (c.req.path.startsWith("/api/")) return;
  const type = c.res.headers.get("content-type") || "";
  if (/text\/html|javascript|text\/css/.test(type)) c.res.headers.set("Cache-Control", "no-cache");
});
const assetEtag = etag();
app.use("/*", async (c, next) => (c.req.path.startsWith("/api/") ? next() : assetEtag(c, next)));
app.use("/*", serveStatic({ root: "./public" }));
// Page routes fall back to the SPA; a missing file (anything with an
// asset extension, e.g. an old /css/app.css) is a real 404, not the HTML
// page. Version URLs like /versions/v1.1-beta.1 still reach the SPA.
app.get("*", async (c, next) => (/\.(?:css|m?js|map|json|webmanifest|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|txt)$/i.test(c.req.path) ? c.notFound() : next()));
app.get("*", serveStatic({ path: "./public/index.html" }));

await applySchema();
await loadBar();

console.log(`\n🍳 AjiLab running at http://localhost:${PORT}\n`);
serve({ fetch: app.fetch, port: PORT });
