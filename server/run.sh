#!/usr/bin/env bash
# Sobe a API de ingestão somente no IP do Tailscale.
# Uso: ./run.sh            (API de ingestão, Tailscale HTTPS :8765)
#      ./run.sh dashboard  (painel, http://127.0.0.1:8766)
#      ./run.sh create-device phone-01 America/Sao_Paulo
set -euo pipefail
cd "$(dirname "$0")"
PW=$(grep '^POSTGRES_PASSWORD=' ../db/.env | cut -d= -f2-)
BIND_IP=$(grep '^BIND_IP=' ../db/.env | cut -d= -f2-)
export DATABASE_URL="postgresql://mobilestats:${PW}@${BIND_IP}:5435/mobilestats"
if [ "${1:-}" = "dashboard" ]; then
  # Painel web: só no localhost deste computador, sem autenticação.
  exec ./.venv/bin/uvicorn dashboard:dashboard --host 127.0.0.1 --port 8766
fi
if [ "$#" -gt 0 ]; then
  exec ./.venv/bin/python app.py "$@"
fi
exec ./.venv/bin/uvicorn app:app --host "$BIND_IP" --port 8765 \
  --ssl-certfile certs/server.crt --ssl-keyfile certs/server.key
