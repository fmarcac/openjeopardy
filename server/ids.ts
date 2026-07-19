/** The two kinds of identifier the room hands out. */

/** No I, O, 0, or 1 - room codes get read aloud across a noisy room. */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function makeRoomCode(length = 4): string {
  let code = "";
  for (let i = 0; i < length; i += 1) {
    code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return code;
}

let playerCounter = 0;

/**
 * Player ids are never reused within a process: a phone that reconnects with a
 * stale id must fail to find its seat rather than silently inherit someone
 * else's score.
 */
export function makePlayerId(): string {
  playerCounter += 1;
  return `p${playerCounter}-${Math.random().toString(36).slice(2, 8)}`;
}
