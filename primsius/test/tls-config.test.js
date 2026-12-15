"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const TlsConfig = require("../tls-config.js");

const hasOpenssl = spawnSync("openssl", ["version"], { encoding: "utf8" }).status === 0;

function makeMaterial(host) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "primsius-tls-"));
  const keyPath = path.join(directory, "server.key");
  const certPath = path.join(directory, "server.crt");
  const result = spawnSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-keyout", keyPath, "-out", certPath,
    "-subj", `/CN=${host}`,
    "-addext", `subjectAltName=IP:${host}`,
  ], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return { directory, keyPath, certPath };
}

test("a certificate that names the host is accepted", { skip: !hasOpenssl && "openssl not installed" }, () => {
  const material = makeMaterial("192.168.1.20");
  const check = TlsConfig.loadMaterial({ certPath: material.certPath, keyPath: material.keyPath, host: "192.168.1.20" });
  assert.equal(check.ok, true, check.problems.join("; "));
  assert.ok(check.certificate.sans.some((entry) => entry.value === "192.168.1.20"));
});

test("a certificate for another address is refused", { skip: !hasOpenssl && "openssl not installed" }, () => {
  const material = makeMaterial("192.168.1.20");
  const check = TlsConfig.loadMaterial({ certPath: material.certPath, keyPath: material.keyPath, host: "10.0.0.7" });
  assert.equal(check.ok, false);
  assert.match(check.problems.join(" "), /لا تغطي 10\.0\.0\.7/);
});

test("an expired certificate is refused even though the file reads fine", { skip: !hasOpenssl && "openssl not installed" }, () => {
  const material = makeMaterial("192.168.1.20");
  const later = new Date(Date.now() + 1000 * 60 * 60 * 24 * 30);
  const check = TlsConfig.loadMaterial({ certPath: material.certPath, keyPath: material.keyPath, host: "192.168.1.20", now: later });
  assert.equal(check.ok, false);
  assert.match(check.problems.join(" "), /منتهية/);
});

test("a missing key is refused", { skip: !hasOpenssl && "openssl not installed" }, () => {
  const material = makeMaterial("192.168.1.20");
  const check = TlsConfig.loadMaterial({ certPath: material.certPath, keyPath: path.join(material.directory, "nope.key"), host: "192.168.1.20" });
  assert.equal(check.ok, false);
  assert.match(check.problems.join(" "), /المفتاح/);
});

test("a missing certificate is refused and the reason names it", () => {
  const check = TlsConfig.loadMaterial({ certPath: "/tmp/does-not-exist-primsius.crt", keyPath: "/tmp/does-not-exist-primsius.key", host: "192.168.1.20" });
  assert.equal(check.ok, false);
  assert.ok(check.problems.some((problem) => /الشهادة/.test(problem)));
});

test("the validator reads SAN entries in both IP and DNS form", () => {
  const certificate = {
    notBefore: new Date(Date.now() - 1000),
    notAfter: new Date(Date.now() + 1000 * 60 * 60),
    sans: [{ type: "ip address", value: "192.168.1.20" }, { type: "dns", value: "primsius.local" }],
  };
  assert.equal(TlsConfig.coversHost(certificate, "192.168.1.20"), true);
  assert.equal(TlsConfig.coversHost(certificate, "primsius.local"), true);
  assert.equal(TlsConfig.coversHost(certificate, "192.168.1.21"), false);
  assert.equal(TlsConfig.validateMaterial({ certificate, keyExists: true, host: "192.168.1.20" }).ok, true);
});
