"""API de ingestão do Monitor de uso do Android.

O APK envia lotes de eventos em POST /api/v1/usage/events com um token do
dispositivo. A API grava no PostgreSQL de forma idempotente: reenviar o mesmo
lote não duplica registros.

Variáveis de ambiente:
  DATABASE_URL  string de conexão do PostgreSQL (obrigatória)

Comandos:
  python app.py create-device <device_id> <timezone>   cria o dispositivo e imprime o token (uma vez)
  python app.py rotate-token <device_id>               gera novo token para um dispositivo existente
"""

from __future__ import annotations

import hashlib
import secrets
import sys
from datetime import datetime, timedelta, timezone as dt_timezone
from typing import Literal, Optional
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field, field_validator

from analytics import router as analytics_router
from db import _db

MAX_BATCH = 500
EVENT_TYPES = {
    "ACTIVITY_RESUMED", "ACTIVITY_PAUSED", "ACTIVITY_STOPPED",
    "SCREEN_INTERACTIVE", "SCREEN_NON_INTERACTIVE",
    "KEYGUARD_SHOWN", "KEYGUARD_HIDDEN",
    "DEVICE_SHUTDOWN", "DEVICE_STARTUP",
}
COVERAGE_STATUS = {"ok", "no_permission", "failure", "gap"}

app = FastAPI(title="MobileStats API", version="1.0.0")


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _parse_utc(value: str) -> datetime:
    """Aceita apenas timestamps ISO 8601 com fuso explícito (ex.: 2027-01-01T10:15:00Z)."""
    text = value.replace("Z", "+00:00") if value.endswith("Z") else value
    dt = datetime.fromisoformat(text)
    if dt.tzinfo is None:
        raise ValueError("timestamp sem fuso horário")
    return dt.astimezone(dt_timezone.utc)


def _check_timezone(name: str) -> str:
    try:
        ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError):
        raise ValueError(f"fuso horário inválido: {name}")
    return name


class EventIn(BaseModel):
    event_id: str = Field(min_length=1, max_length=200)
    package_name: str = Field(min_length=1, max_length=200)
    activity_class: Optional[str] = Field(default=None, max_length=300)
    event_type: str = Field(min_length=1, max_length=40)
    timestamp_utc: str = Field(min_length=1, max_length=40)


class EventBatch(BaseModel):
    device_id: str = Field(min_length=1, max_length=100)
    timezone: str = Field(min_length=1, max_length=64)
    events: list[EventIn] = Field(max_length=MAX_BATCH)

    @field_validator("timezone")
    @classmethod
    def _tz(cls, v: str) -> str:
        return _check_timezone(v)


class CoverageIn(BaseModel):
    start_at: str
    end_at: str
    status: Literal["ok", "no_permission", "failure", "gap"]


class CoverageBatch(BaseModel):
    device_id: str = Field(min_length=1, max_length=100)
    periods: list[CoverageIn] = Field(max_length=MAX_BATCH)


def require_device(authorization: Optional[str] = Header(default=None)) -> str:
    """Valida o token Bearer e devolve o device_id dono do token."""
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="token ausente")
    token = authorization[len("Bearer "):].strip()
    with _db() as conn:
        row = conn.execute(
            "SELECT id FROM devices WHERE token_hash = %s", (_hash_token(token),)
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=401, detail="token inválido")
    return row[0]


def require_own_device(device_id: str, auth_device: str = Depends(require_device)) -> None:
    """Nas análises, o aplicativo só consulta os dados do próprio dispositivo."""
    if device_id != auth_device:
        raise HTTPException(status_code=403, detail="device_id não corresponde ao token")


app.include_router(analytics_router, dependencies=[Depends(require_own_device)])


@app.get("/api/v1/health")
def health() -> dict:
    with _db() as conn:
        conn.execute("SELECT 1").fetchone()
    return {"status": "ok"}


@app.post("/api/v1/usage/events")
def ingest_events(batch: EventBatch, auth_device: str = Depends(require_device)) -> dict:
    if batch.device_id != auth_device:
        raise HTTPException(status_code=403, detail="device_id não corresponde ao token")

    now_limit = datetime.now(dt_timezone.utc) + timedelta(days=1)
    min_limit = datetime.now(dt_timezone.utc) - timedelta(days=366 * 5)
    accepted: list[str] = []
    duplicate: list[str] = []
    rejected: list[dict] = []

    with _db() as conn:
        with conn.transaction():
            conn.execute(
                "UPDATE devices SET timezone = %s, last_sync_at = now() WHERE id = %s",
                (batch.timezone, batch.device_id),
            )
            for ev in batch.events:
                if ev.event_type not in EVENT_TYPES:
                    rejected.append({"event_id": ev.event_id, "reason": "event_type desconhecido"})
                    continue
                try:
                    ts = _parse_utc(ev.timestamp_utc)
                except ValueError:
                    rejected.append({"event_id": ev.event_id, "reason": "timestamp inválido"})
                    continue
                if ts > now_limit or ts < min_limit:
                    rejected.append({"event_id": ev.event_id, "reason": "timestamp fora do intervalo aceito"})
                    continue

                conn.execute(
                    "INSERT INTO apps (package_name) VALUES (%s) ON CONFLICT DO NOTHING",
                    (ev.package_name,),
                )
                row = conn.execute(
                    """
                    INSERT INTO usage_events
                        (device_id, event_id, package_name, activity_class, event_type, timestamp_utc, timezone)
                    VALUES (%s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT (device_id, event_id) DO NOTHING
                    RETURNING event_id
                    """,
                    (batch.device_id, ev.event_id, ev.package_name, ev.activity_class,
                     ev.event_type, ts, batch.timezone),
                ).fetchone()
                (accepted if row else duplicate).append(ev.event_id)

    return {"accepted": accepted, "duplicate": duplicate, "rejected": rejected}


@app.post("/api/v1/usage/coverage")
def ingest_coverage(batch: CoverageBatch, auth_device: str = Depends(require_device)) -> dict:
    if batch.device_id != auth_device:
        raise HTTPException(status_code=403, detail="device_id não corresponde ao token")

    inserted = 0
    rejected: list[dict] = []
    with _db() as conn:
        with conn.transaction():
            for idx, p in enumerate(batch.periods):
                try:
                    start, end = _parse_utc(p.start_at), _parse_utc(p.end_at)
                except ValueError:
                    rejected.append({"index": idx, "reason": "timestamp inválido"})
                    continue
                if end < start:
                    rejected.append({"index": idx, "reason": "end_at anterior a start_at"})
                    continue
                conn.execute(
                    "INSERT INTO collection_coverage (device_id, start_at, end_at, status) VALUES (%s, %s, %s, %s)",
                    (batch.device_id, start, end, p.status),
                )
                inserted += 1
    return {"inserted": inserted, "rejected": rejected}


# ---------------------------------------------------------------- administração

def _cli(argv: list[str]) -> int:
    if len(argv) == 4 and argv[1] == "create-device":
        device_id, tz = argv[2], argv[3]
        _check_timezone(tz)
        token = secrets.token_urlsafe(32)
        with _db() as conn:
            conn.execute(
                "INSERT INTO devices (id, timezone, token_hash) VALUES (%s, %s, %s)",
                (device_id, tz, _hash_token(token)),
            )
        print(f"Dispositivo '{device_id}' criado. Token (guarde agora; não é exibido de novo):")
        print(token)
        return 0
    if len(argv) == 3 and argv[1] == "rotate-token":
        token = secrets.token_urlsafe(32)
        with _db() as conn:
            cur = conn.execute(
                "UPDATE devices SET token_hash = %s WHERE id = %s", (_hash_token(token), argv[2])
            )
            if cur.rowcount == 0:
                print("dispositivo não encontrado", file=sys.stderr)
                return 1
        print(f"Novo token para '{argv[2]}' (o anterior deixa de funcionar):")
        print(token)
        return 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(_cli(sys.argv))
