import { createServer } from "node:http";
import { parseArgs } from "node:util";
import next from "next";
import { clientAddress, sanitizeClientAddress } from "./lib/client-address.mjs";

const { values } = parseArgs({options: {
  dev: {type: "boolean"},
  port: {type: "string", short: "p"},
  hostname: {type: "string", short: "H"},
}});
const port = Number(values.port ?? process.env.PORT ?? 3000);
const hostname = values.hostname ?? "0.0.0.0";
const app = next({dev: values.dev ?? false, hostname, port});
await app.prepare();

const trusted = new Set();
for (const entry of (process.env.WEB_FORWARDED_ALLOW_IPS ?? "").split(",")) {
  if (!entry.trim()) continue;
  const address = clientAddress(entry);
  if (!address) throw new Error("WEB_FORWARDED_ALLOW_IPS must contain literal IP addresses");
  trusted.add(address);
}
// Route handlers have no socket address. Only enable forwarding behind this ingress.
process.env.SITETWIN_SANITIZED_INGRESS = "1";
const handle = app.getRequestHandler();
const server = createServer((request, response) => {
  sanitizeClientAddress(request, trusted);
  void handle(request, response);
});
server.on("upgrade", app.getUpgradeHandler());
server.listen(port, hostname, () => console.log("SiteTwin web listening on " + hostname + ":" + port));
