"use strict";

// TLS material for the phone.
//
// Chrome will not install a web app from a plain-HTTP LAN address: the origin has
// to be secure. So the phone talks to the computer over HTTPS with a certificate
// made on the computer itself, and the certificate has to name the machine's LAN
// IP, or the phone rejects it.
//
// The server refuses to start when that material is missing, expired, or does not
// cover the address it is bound to. It never falls back to HTTP.

const fs = require("node:fs");
const crypto = require("node:crypto");

function parseSans(text) {
  return String(text || "")
    .split(/,\s*/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const index = part.indexOf(":");
      if (index < 0) return { type: "unknown", value: part };
      return { type: part.slice(0, index).trim().toLowerCase(), value: part.slice(index + 1).trim() };
    });
}

function readCertificate(pem) {
  const certificate = new crypto.X509Certificate(pem);
  return {
    subject: certificate.subject,
    issuer: certificate.issuer,
    notBefore: new Date(certificate.validFrom),
    notAfter: new Date(certificate.validTo),
    isCA: Boolean(certificate.ca),
    sans: parseSans(certificate.subjectAltName),
    fingerprint: certificate.fingerprint256,
  };
}

function coversHost(certificate, host) {
  const wanted = String(host || "").toLowerCase();
  return certificate.sans.some((entry) => {
    if (entry.type === "ip address" || entry.type === "ip") return entry.value === host;
    if (entry.type === "dns") return entry.value.toLowerCase() === wanted;
    return false;
  });
}

// Pure check so the rules can be tested without making a certificate.
function validateMaterial({ certificate, keyExists, host, now = new Date() } = {}) {
  const problems = [];
  if (!certificate) problems.push("الشهادة غير موجودة أو لا تُقرأ");
  if (!keyExists) problems.push("المفتاح الخاص غير موجود أو لا يُقرأ");
  if (certificate) {
    if (certificate.notAfter.getTime() <= now.getTime()) {
      problems.push(`الشهادة منتهية في ${certificate.notAfter.toISOString()}`);
    }
    if (certificate.notBefore.getTime() > now.getTime()) {
      problems.push(`الشهادة لم تبدأ بعد: ${certificate.notBefore.toISOString()}`);
    }
    if (host && !coversHost(certificate, host)) {
      const names = certificate.sans.map((entry) => `${entry.type}:${entry.value}`).join("، ") || "لا أسماء";
      problems.push(`الشهادة لا تغطي ${host} (الأسماء فيها: ${names})`);
    }
  }
  return { ok: problems.length === 0, problems };
}

function loadMaterial({ certPath, keyPath, host, now = new Date() } = {}) {
  let certificate = null;
  let readError = null;
  try {
    certificate = readCertificate(fs.readFileSync(certPath));
  } catch (error) {
    readError = error.message;
  }
  let keyExists = false;
  try {
    keyExists = fs.readFileSync(keyPath).length > 0;
  } catch {
    keyExists = false;
  }
  const result = validateMaterial({ certificate, keyExists, host, now });
  if (readError && !result.problems.length) result.problems.push(readError);
  return { ...result, certificate };
}

module.exports = Object.freeze({ readCertificate, parseSans, coversHost, validateMaterial, loadMaterial });
