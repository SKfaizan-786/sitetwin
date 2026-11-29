import { isIP } from "node:net";

/** @param {string | undefined | null} value */
export function clientAddress(value) {
  const address = value?.trim();
  if (!address || address.includes("%")) return undefined;
  if (isIP(address) === 4) return address;
  if (isIP(address) !== 6) return undefined;
  const normalized = new URL("http://[" + address + "]").hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(normalized);
  if (!mapped) return normalized;
  const high = Number.parseInt(mapped[1], 16);
  const low = Number.parseInt(mapped[2], 16);
  return [high >> 8, high & 255, low >> 8, low & 255].join(".");
}

/** @param {string | undefined | null} forwarded @param {string | undefined | null} real */
export function forwardedAddress(forwarded, real) {
  return forwarded?.split(",").map(clientAddress).find(Boolean) ?? clientAddress(real);
}

/** @param {import("node:http").IncomingMessage} request @param {Set<string>} trusted */
export function sanitizeClientAddress(request, trusted) {
  const peer = clientAddress(request.socket.remoteAddress);
  const forwarded = request.headers["x-forwarded-for"];
  const real = request.headers["x-real-ip"];
  const address = peer && trusted.has(peer)
    ? forwardedAddress(Array.isArray(forwarded) ? forwarded.join(",") : forwarded,
        typeof real === "string" ? real : undefined) ?? peer
    : peer;
  delete request.headers["x-forwarded-for"];
  delete request.headers["x-real-ip"];
  if (address) request.headers["x-forwarded-for"] = address;
}
