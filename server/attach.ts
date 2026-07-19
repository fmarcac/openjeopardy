/**
 * Wires the game onto an HTTP server. Shared by the Vite dev server (via the
 * plugin in vite.config.ts) and the production server, so both run the exact
 * same room on the exact same port - the one thing phones need to be true.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { networkInterfaces } from "node:os";
import type { Duplex } from "node:stream";

import { WebSocketServer } from "ws";

import { Room } from "./room.js";

export const WS_PATH = "/ws";

/**
 * The address a phone should be pointed at. `localhost` is useless to anyone
 * not sitting at the host's machine, so prefer a real LAN address.
 */
export function lanAddress(): string {
  const candidates: string[] = [];
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family !== "IPv4" || address.internal) continue;
      candidates.push(address.address);
    }
  }
  // Private ranges first - a public interface is unlikely to be the party wifi.
  const private_ = candidates.find((ip) =>
    /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip),
  );
  return private_ ?? candidates[0] ?? "localhost";
}

/** Pretty routes, so nobody has to type `.html` on a phone. */
const ROUTES: Record<string, string> = {
  "/host": "/host.html",
  "/buzz": "/buzz.html",
  "/board": "/index.html",
};

export function rewritePrettyUrls(
  request: IncomingMessage,
  _response: ServerResponse,
  next: () => void,
): void {
  const path = (request.url ?? "/").split("?")[0] ?? "/";
  const target = ROUTES[path.replace(/\/$/, "")];
  if (target) request.url = target + (request.url?.slice(path.length) ?? "");
  next();
}

/**
 * Just enough of an HTTP server to attach to. Structural rather than concrete
 * because Vite's dev server may hand us an HTTP/2 server, which is not an
 * `http.Server` but upgrades sockets identically.
 */
interface UpgradableServer {
  on(
    event: "upgrade",
    listener: (request: IncomingMessage, socket: Duplex, head: Buffer) => void,
  ): unknown;
  on(event: "listening", listener: () => void): unknown;
  address(): { port: number } | string | null;
}

export function attachGameServer(
  httpServer: UpgradableServer,
  port: number,
): Room {
  const room = new Room(`http://${lanAddress()}:${port}/buzz`);
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on("upgrade", (request, socket, head) => {
    const { pathname } = new URL(request.url ?? "/", "http://localhost");
    // Anything else on this port - notably Vite's own HMR socket - is not ours
    // to answer. Leave it alone rather than destroying the socket.
    if (pathname !== WS_PATH) return;

    wss.handleUpgrade(request, socket, head, (socket_) =>
      room.connect(socket_),
    );
  });

  httpServer.on("listening", () => {
    const address = httpServer.address();
    const actualPort =
      typeof address === "object" && address ? address.port : port;
    room.setJoinUrl(`http://${lanAddress()}:${actualPort}/buzz`);
  });

  return room;
}
