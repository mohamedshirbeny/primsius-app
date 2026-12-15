#!/usr/bin/env bash
# Make the local certificate the phone will trust.
#
# Nothing here is committed: keys and certificates live outside the project, in
# ~/.primsius/tls by default. Run it again to renew; the phone keeps trusting the
# same authority as long as ca.crt is unchanged.
set -euo pipefail

OUT_DIR="${PRIMSIUS_TLS_DIR:-$HOME/.primsius/tls}"
HOST_IP="${1:-}"
DAYS_CA=3650
DAYS_SERVER=397

if [[ -z "$HOST_IP" ]]; then
  HOST_IP="$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -E '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)' | head -1 || true)"
fi
if [[ -z "$HOST_IP" ]]; then
  echo "لم أجد عنوانًا محليًا. مرّر العنوان صريحًا: scripts/make-cert.sh 192.168.1.20" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
chmod 700 "$OUT_DIR"

if [[ ! -f "$OUT_DIR/ca.key" ]]; then
  openssl req -x509 -newkey rsa:2048 -sha256 -days "$DAYS_CA" -nodes \
    -keyout "$OUT_DIR/ca.key" -out "$OUT_DIR/ca.crt" \
    -subj "/CN=Primsius Local CA" \
    -addext "basicConstraints=critical,CA:TRUE" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" >/dev/null 2>&1
  echo "أنشأت سلطة شهادة محلية: $OUT_DIR/ca.crt"
fi

cat > "$OUT_DIR/server.ext" <<EXT
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=IP:${HOST_IP},DNS:localhost,IP:127.0.0.1
EXT

openssl req -newkey rsa:2048 -sha256 -nodes \
  -keyout "$OUT_DIR/server.key" -out "$OUT_DIR/server.csr" \
  -subj "/CN=${HOST_IP}" >/dev/null 2>&1
openssl x509 -req -in "$OUT_DIR/server.csr" -CA "$OUT_DIR/ca.crt" -CAkey "$OUT_DIR/ca.key" \
  -CAcreateserial -out "$OUT_DIR/server.crt" -days "$DAYS_SERVER" -sha256 \
  -extfile "$OUT_DIR/server.ext" >/dev/null 2>&1
rm -f "$OUT_DIR/server.csr"

chmod 600 "$OUT_DIR/ca.key" "$OUT_DIR/server.key"
chmod 644 "$OUT_DIR/ca.crt" "$OUT_DIR/server.crt"

echo "شهادة الخادم تغطي: IP:${HOST_IP} وDNS:localhost وIP:127.0.0.1"
echo "تنتهي في: $(openssl x509 -in "$OUT_DIR/server.crt" -noout -enddate | cut -d= -f2)"
echo
echo "شغّل Primsius بهذه المتغيرات:"
echo "  export PRIMSIUS_REMOTE_ACCESS=1"
echo "  export HOST=${HOST_IP}"
echo "  export PORT=5116"
echo "  export PRIMSIUS_ALLOWED_HOSTS=${HOST_IP}"
echo "  export PRIMSIUS_TLS_CERT=$OUT_DIR/server.crt"
echo "  export PRIMSIUS_TLS_KEY=$OUT_DIR/server.key"
echo "  export PRIMSIUS_TLS_CA=$OUT_DIR/ca.crt"
echo "  node server.js"
