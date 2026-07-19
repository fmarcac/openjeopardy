import { resolve } from "node:path";

import { defineConfig, type PluginOption } from "vite";

import {
  attachGameServer,
  lanAddress,
  rewritePrettyUrls,
} from "./server/attach.js";

const PORT = Number(process.env.PORT ?? 3000);

/**
 * Runs the game server inside Vite's own HTTP server. One process, one port -
 * which matters because a phone gets one URL, and it has to serve the page and
 * the socket both.
 */
function gameServer(): PluginOption {
  return {
    name: "jep-game-server",
    configureServer(server) {
      server.middlewares.use(rewritePrettyUrls);
      const room = server.httpServer
        ? attachGameServer(server.httpServer, PORT)
        : null;

      /*
       * Say so, loudly, when the room stops matching the source.
       *
       * Vite hot-reloads the three browser surfaces. It does not - and cannot -
       * reload this: the game server is imported when the config is first read
       * and lives for the life of the process. So editing a rule, a timing
       * constant or a message name leaves every phone on the new code and the
       * room on whatever was on disk when `npm run dev` started.
       *
       * That failure is silent and it is vicious. It presents as fixes that
       * "did not land", and it has already cost an evening of debugging code
       * that was correct: a renamed client message the old server did not
       * recognise, so "Lock it in" simply did nothing.
       *
       * The terminal gets a banner, and so does the cockpit - because the
       * person is at the host screen, not watching a scrollback.
       */
      server.watcher.on("change", (file) => {
        const path = file.replaceAll("\\", "/");
        const serverSide =
          path.includes("/server/") || path.includes("/src/shared/");
        if (!serverSide) return;
        room?.markStale();
        console.log(
          `\n  \x1b[41m\x1b[97m STALE \x1b[0m server code changed: \x1b[1m${path.split("/").slice(-2).join("/")}\x1b[0m`,
        );
        console.log(
          `  The browser has it; \x1b[1mthe room does not\x1b[0m. Restart to pick it up.\n`,
        );
      });

      server.httpServer?.once("listening", () => {
        setTimeout(() => {
          const url = `http://${lanAddress()}:${PORT}`;
          console.log(`\n  \x1b[1m\x1b[38;5;220mJEOPARDY!\x1b[0m`);
          console.log(`  board    \x1b[36m${url}/\x1b[0m`);
          console.log(`  host     \x1b[36m${url}/host\x1b[0m`);
          console.log(
            `  players  \x1b[36m${url}/buzz\x1b[0m  (scan the QR on the board)\n`,
          );
        }, 80);
      });
    },
  };
}

export default defineConfig({
  plugins: [gameServer()],
  server: {
    port: PORT,
    // Bind every interface so phones on the wifi can actually reach it.
    host: true,
  },
  /**
   * `node:sqlite` is newer than some bundled Vite builtin lists, which try to
   * resolve it as a file and fail. Only server code imports it, and it goes
   * through `createRequire` in `server/bank-db.ts` for the same reason - this
   * covers the SSR path as well.
   */
  ssr: { external: ["node:sqlite"] },
  build: {
    rollupOptions: {
      input: {
        board: resolve(import.meta.dirname, "index.html"),
        host: resolve(import.meta.dirname, "host.html"),
        buzz: resolve(import.meta.dirname, "buzz.html"),
      },
    },
  },
});
