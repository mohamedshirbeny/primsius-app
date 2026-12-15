"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Pairing = require("../pairing.js");

function temporaryStore(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "primsius-pairing-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return path.join(directory, "pairings.json");
}

test("pairing code is single-use and sessions persist only as token hashes and can be revoked", (t) => {
  const storePath = temporaryStore(t);
  let now = 1_000;
  const manager = Pairing.createPairingManager({ storePath, now: () => now });
  const { code } = manager.createCode();
  const claimed = manager.claim({ code, deviceName: "My phone", ip: "192.168.1.5" });
  assert.match(claimed.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(claimed.session.name, "My phone");
  assert.deepEqual(manager.authenticate(claimed.token), { id: claimed.session.id, name: "My phone" });
  assert.throws(() => manager.claim({ code, ip: "192.168.1.5" }), { status: 403 });

  const saved = fs.readFileSync(storePath, "utf8");
  assert.equal(saved.includes(claimed.token), false);
  assert.equal((fs.statSync(storePath).mode & 0o777), 0o600);
  const restarted = Pairing.createPairingManager({ storePath, now: () => now });
  assert.deepEqual(restarted.authenticate(claimed.token), { id: claimed.session.id, name: "My phone" });
  assert.equal(restarted.listSessions(claimed.session.id)[0].current, true);
  assert.equal(restarted.revoke(claimed.session.id), true);
  assert.equal(restarted.authenticate(claimed.token), null);
  assert.equal(restarted.revoke(claimed.session.id), false);
});

test("expired pairing codes and sessions cannot be used", (t) => {
  const storePath = temporaryStore(t);
  let now = 10_000;
  const manager = Pairing.createPairingManager({ storePath, codeLifetimeMs: 100, sessionLifetimeMs: 200, now: () => now });
  const code = manager.createCode().code;
  now += 101;
  assert.throws(() => manager.claim({ code, ip: "192.168.1.5" }), { status: 403 });

  const activeCode = manager.createCode().code;
  const claimed = manager.claim({ code: activeCode, ip: "192.168.1.5" });
  now += 201;
  assert.equal(manager.authenticate(claimed.token), null);
  assert.deepEqual(manager.listSessions(), []);
});

test("pairing rejects malformed codes and limits failed attempts per source", (t) => {
  const storePath = temporaryStore(t);
  const manager = Pairing.createPairingManager({ storePath });
  const valid = manager.createCode().code;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.throws(() => manager.claim({ code: "NOPE", ip: "192.168.1.9" }), { status: 403 });
  }
  assert.throws(() => manager.claim({ code: valid, ip: "192.168.1.9" }), { status: 429 });
  assert.throws(() => manager.claim({ code: "NOPE", ip: "192.168.1.10" }), { status: 403 });
});
