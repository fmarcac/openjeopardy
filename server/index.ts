/**
 * Production server: serves the built client from `dist/` and runs the room on
 * the same port. Development goes through Vite instead (see vite.config.ts) -
 * this exists so `npm run build && npm run serve` gives you a single process
 * with no build tooling in the room.
 */

import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";

import { attachGameServer, lanAddress, rewritePrettyUrls } from "./attach.js";

const PORT = Number(process.env.PORT ?? 3000);
const DIST = resolve(import.meta.dirname, "..", "dist");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
};

if (!existsSync(DIST)) {
  console.error(
    "No dist/ found. Run `npm run build` first, or use `npm run dev`.",
  );
  process.exit(1);
}

const server = createServer((request, response) => {
  rewritePrettyUrls(request, response, () => {
    const requested = decodeURIComponent(
      (request.url ?? "/").split("?")[0] ?? "/",
    );
    // Resolve inside dist/ and verify it stayed there - `../` in a URL must not
    // be able to read the filesystem.
    const candidate = join(
      DIST,
      normalize(requested === "/" ? "/index.html" : requested),
    );
    if (
      !candidate.startsWith(DIST) ||
      !existsSync(candidate) ||
      !statSync(candidate).isFile()
    ) {
      response.writeHead(404, { "content-type": "text/plain" });
      return response.end("Not found");
    }

    response.writeHead(200, {
      "content-type": MIME[extname(candidate)] ?? "application/octet-stream",
      "cache-control": candidate.includes("/assets/")
        ? "public, max-age=31536000, immutable"
        : "no-cache",
    });
    createReadStream(candidate).pipe(response);
  });
});

attachGameServer(server, PORT);

server.listen(PORT, "0.0.0.0", () => {
  const url = `http://${lanAddress()}:${PORT}`;
  console.log(`\n  \x1b[1m\x1b[38;5;220mJEOPARDY!\x1b[0m`);
  console.log(`  board    \x1b[36m${url}/\x1b[0m`);
  console.log(`  host     \x1b[36m${url}/host\x1b[0m`);
  console.log(`  players  \x1b[36m${url}/buzz\x1b[0m\n`);
});
