/**
 * Production server: serves the built client from `dist/` and runs the room on
 * the same port. Development goes through Vite instead (see vite.config.ts) -
 * this exists so `npm run build && npm run serve` gives you a single process
 * with no build tooling in the room.
 */

import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { createGzip } from "node:zlib";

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

    const type = MIME[extname(candidate)] ?? "application/octet-stream";
    const gzip =
      COMPRESSIBLE.has(extname(candidate)) &&
      /\bgzip\b/.test(String(request.headers["accept-encoding"] ?? ""));

    response.writeHead(200, {
      "content-type": type,
      "cache-control": cacheControl(candidate),
      ...(gzip ? { "content-encoding": "gzip", vary: "accept-encoding" } : {}),
    });

    const file = createReadStream(candidate);
    if (gzip) file.pipe(createGzip()).pipe(response);
    else file.pipe(response);
  });
});

/**
 * What is worth compressing on the way out.
 *
 * The JS and CSS are about a third of their size gzipped - Vite prints both
 * numbers at every build and the server was shipping the larger one. It matters
 * more here than on the open internet: every phone in the room fetches this at
 * once, over the same congested party wifi the buzzers are racing on, and it
 * happens at exactly the moment somebody is trying to join.
 *
 * Fonts, images and audio are already compressed formats; running them through
 * gzip costs CPU and returns nothing.
 */
const COMPRESSIBLE = new Set([".html", ".js", ".css", ".json", ".svg"]);

/**
 * Vite fingerprints everything under `assets/`, so those can be cached forever.
 *
 * `audio/` cannot - the filenames are stable, and replacing a cue should not
 * need a hard refresh. But it is also 600KB that six phones fetch on join, over
 * the same wifi the game runs on, so it is not `no-cache` either. An hour is
 * long enough to cover a game night and short enough to forget by the next one.
 */
function cacheControl(path: string): string {
  if (path.includes("/assets/")) return "public, max-age=31536000, immutable";
  if (path.includes("/audio/")) return "public, max-age=3600";
  return "no-cache";
}

attachGameServer(server, PORT);

server.listen(PORT, "0.0.0.0", () => {
  const url = `http://${lanAddress()}:${PORT}`;
  console.log(`\n  \x1b[1m\x1b[38;5;220mJEOPARDY!\x1b[0m`);
  console.log(`  board    \x1b[36m${url}/\x1b[0m`);
  console.log(`  host     \x1b[36m${url}/host\x1b[0m`);
  console.log(`  players  \x1b[36m${url}/buzz\x1b[0m`);
  console.log(
    `\n  \x1b[2mBuilt files, no watcher. Nothing here restarts on its own.\x1b[0m\n`,
  );
});

/**
 * Shut down on the first Ctrl-C rather than leaving the port bound.
 *
 * A game night that ends with "address already in use" and a hunt for a stray
 * pid is a bad end to a game night.
 */
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    console.log("\n  Stopping.\n");
    server.closeAllConnections();
    server.close(() => process.exit(0));
    // If a socket refuses to die, do not hang the terminal over it.
    setTimeout(() => process.exit(0), 1_500).unref();
  });
}
