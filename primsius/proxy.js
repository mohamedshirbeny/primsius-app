"use strict";

// Public gateway for the hosted copy of Primsius.
//
// The app itself only trusts 127.0.0.1 (local mode) or a private LAN address
// with its own certificate. A hosting platform terminates TLS and forwards to a
// wildcard port, so this gateway listens on that port, requires the access
// token, and rewrites Host/Origin to the loopback address the app expects.

const http = require("node:http");
const { spawn } = require("node:child_process");

const PUBLIC_PORT = Number.parseInt(process.env.PORT || "8080", 10);
const APP_PORT = 5116;
const APP_HOST = "127.0.0.1";
const TOKEN = String(process.env.PRIMSIUS_ACCESS_TOKEN || "");
const COOKIE = "primsius_gate";

const app = spawn(process.execPath, ["primsius/server.js"], {
  stdio: "inherit",
  env: { ...process.env, HOST: APP_HOST, PORT: String(APP_PORT), PRIMSIUS_REMOTE_ACCESS: "0" },
});
app.on("exit", (code) => process.exit(code === null ? 1 : code));

function cookiesOf(req) {
  return String(req.headers.cookie || "").split(/;\s*/);
}

function hasGate(req) {
  if (!TOKEN) return true;
  return cookiesOf(req).includes(`${COOKIE}=${TOKEN}`);
}

function stripToken(search) {
  const params = new URLSearchParams(search || "");
  params.delete("k");
  const rest = params.toString();
  return rest ? `?${rest}` : "";
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://gateway.invalid");
  if (!hasGate(req)) {
    if (url.searchParams.get("k") === TOKEN && TOKEN) {
      res.writeHead(302, {
        "set-cookie": `${COOKIE}=${TOKEN}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000`,
        location: `${url.pathname}${stripToken(url.search)}`,
        "cache-control": "no-store",
      });
      res.end();
      return;
    }
    res.writeHead(403, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
    res.end("Forbidden");
    return;
  }

  const headers = { ...req.headers };
  headers.host = `${APP_HOST}:${APP_PORT}`;
  if (headers.origin) headers.origin = `http://${APP_HOST}:${APP_PORT}`;
  if (headers.referer) headers.referer = String(headers.referer).replace(/^https?:\/\/[^/]+/, `http://${APP_HOST}:${APP_PORT}`);

  const upstream = http.request(
    { host: APP_HOST, port: APP_PORT, method: req.method, path: req.url, headers },
    (answer) => {
      res.writeHead(answer.statusCode || 502, answer.headers);
      answer.pipe(res);
    },
  );
  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    res.end("upstream unavailable");
  });
  req.pipe(upstream);
});

server.listen(PUBLIC_PORT, "0.0.0.0", () => {
  console.log(`Primsius gateway on ${PUBLIC_PORT}, app on ${APP_HOST}:${APP_PORT}`);
});
