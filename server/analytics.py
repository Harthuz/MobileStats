"""Análises de uso: reconstrução de sessões e rotas de consulta.

As mesmas rotas atendem o painel web (dashboard.py, só no localhost) e o aplicativo
Android (app.py, com token do dispositivo).

Regras:
- Sessões de app vêm de ACTIVITY_RESUMED / ACTIVITY_PAUSED; tempo de tela vem de
  SCREEN_INTERACTIVE / SCREEN_NON_INTERACTIVE. Nada é somado entre sobreposições.
- Dia válido: a faixa analisada já terminou e tem pelo menos 90% de cobertura 'ok'.
  Média e frequência usam só dias válidos; dias sem cobertura aparecem como lacunas.
- Faixas que cruzam meia-noite são tratadas explicitamente.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, time, timedelta
from typing import Optional
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from db import _db

MAX_RANGE_DAYS = 400
VALID_MIN_FRACTION = 0.9  # fração da faixa que precisa ter cobertura
RESUME_GRACE_S = 3  # tolerância entre a pausa de uma activity e a retomada da próxima
UNCLASSIFIED = "não classificado"

router = APIRouter(prefix="/api/v1")


# ----------------------------------------------------------------- utilidades

def _tz(name: str) -> ZoneInfo:
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError):
        raise HTTPException(400, f"fuso horário inválido: {name}")


def _range(date_from: str, date_to: str) -> list[date]:
    try:
        d0, d1 = date.fromisoformat(date_from), date.fromisoformat(date_to)
    except ValueError:
        raise HTTPException(400, "datas devem estar no formato AAAA-MM-DD")
    if d1 < d0:
        raise HTTPException(400, "date_to é anterior a date_from")
    if (d1 - d0).days + 1 > MAX_RANGE_DAYS:
        raise HTTPException(400, f"intervalo maior que {MAX_RANGE_DAYS} dias")
    return [d0 + timedelta(days=i) for i in range((d1 - d0).days + 1)]


def _minutes_of_day(value: str) -> int:
    """'HH:MM' -> minutos desde 00:00. Aceita '24:00'."""
    try:
        h, m = value.split(":")
        total = int(h) * 60 + int(m)
    except ValueError:
        raise HTTPException(400, f"horário inválido: {value}")
    if not 0 <= total <= 1440:
        raise HTTPException(400, f"horário fora do intervalo: {value}")
    return total


def _local(dt: datetime, tz: ZoneInfo) -> datetime:
    return dt.astimezone(tz).replace(tzinfo=None)


def _split_days(s: datetime, e: datetime):
    """Divide [s, e) nos dias locais. Yield (dia, ini, fim)."""
    d = s.date()
    while d <= e.date():
        day_start = datetime.combine(d, time())
        ps, pe = max(s, day_start), min(e, day_start + timedelta(days=1))
        if pe > ps:
            yield d, ps, pe
        d += timedelta(days=1)


def _window_pieces(intervals, tf: int, tt: int, weekdays: Optional[set[int]]):
    """Recorta cada intervalo pela faixa [tf, tt) de cada dia.

    Faixas que cruzam meia-noite (tf > tt) são contínuas. A faixa é atribuída ao dia
    em que começa, e o dia da semana usado no filtro é o desse dia.
    Yield (dia, ini, fim, payload).
    """
    length = ((tt - tf) % 1440) or 1440
    out = []
    for s, e, payload in intervals:
        d = s.date() - timedelta(days=1)
        while d <= e.date():
            if weekdays is None or d.weekday() in weekdays:
                ws = datetime.combine(d, time()) + timedelta(minutes=tf)
                we = ws + timedelta(minutes=length)
                ps, pe = max(s, ws), min(e, we)
                if pe > ps:
                    out.append((d, ps, pe, payload))
            d += timedelta(days=1)
    return out


def _hour_split(ps: datetime, pe: datetime):
    """Divide [ps, pe) por hora local. Yield (hora, segundos)."""
    t = ps
    while t < pe:
        nxt = min(pe, t.replace(minute=0, second=0, microsecond=0) + timedelta(hours=1))
        yield t.hour, (nxt - t).total_seconds()
        t = nxt


# ----------------------------------------------------------------- dados

def _reconstruct(rows):
    """Reconstrói sessões a partir dos eventos ordenados.

    rows: (timestamp_utc, package, activity_class, event_type).
    Uma sessão de app termina só quando nenhuma activity desse app continua retomada.
    Assim a navegação interna (pausa de uma activity e retomada de outra do mesmo app)
    não conta como nova abertura. Retorna (sessões de app, sessões de tela).
    """
    fg, scr = [], []
    resumed: list[tuple[str, str]] = []  # activities retomadas, da mais antiga à mais recente
    cur = None  # [pacote, início] da sessão em primeiro plano
    scr_start = None
    last_ts = None

    def fg_pkg():
        return resumed[-1][0] if resumed else None

    pending_none = None  # instante em que nenhuma activity ficou retomada, com sessão aberta

    for ts, pkg, cls, typ in rows:
        last_ts = ts
        # Sem nova activity retomada dentro da janela, a sessão encerra no instante da pausa.
        if pending_none is not None and cur and (ts - pending_none).total_seconds() > RESUME_GRACE_S:
            fg.append((cur[0], cur[1], pending_none, "complete"))
            cur = None
            pending_none = None
        key = (pkg or "", cls or "")
        before = fg_pkg()

        if typ == "ACTIVITY_RESUMED":
            if key in resumed:
                resumed.remove(key)
            resumed.append(key)
        elif typ == "ACTIVITY_PAUSED":
            resumed = [k for k in resumed if k != key]
        elif typ == "SCREEN_INTERACTIVE":
            if scr_start is None:
                scr_start = ts
        elif typ in ("SCREEN_NON_INTERACTIVE", "KEYGUARD_SHOWN"):
            # Tela apagada ou bloqueada: nenhum app está em uso. Ao desbloquear,
            # o sistema envia novo ACTIVITY_RESUMED.
            if cur:
                fg.append((cur[0], cur[1], ts, "complete"))
                cur = None
            resumed = []
            if typ == "SCREEN_NON_INTERACTIVE" and scr_start is not None:
                scr.append((scr_start, ts, "complete"))
                scr_start = None
        elif typ == "DEVICE_SHUTDOWN":
            if cur:
                fg.append((cur[0], cur[1], ts, "incomplete"))
                cur = None
            resumed = []
            if scr_start is not None:
                scr.append((scr_start, ts, "incomplete"))
                scr_start = None
        # ACTIVITY_STOPPED, KEYGUARD_HIDDEN e DEVICE_STARTUP não mudam o estado.

        after = fg_pkg()
        if after is None:
            if cur and pending_none is None:
                pending_none = ts
        elif after != before or cur is None or (cur and cur[0] != after):
            if cur and cur[0] != after:
                fg.append((cur[0], cur[1], ts, "complete"))
                cur = None
            if cur is None:
                cur = [after, ts]
            pending_none = None
        else:
            pending_none = None

    if cur and pending_none is not None:
        fg.append((cur[0], cur[1], pending_none, "complete"))
        cur = None
    # Sessões abertas no fim dos dados: terminam no último evento, marcadas como provisórias.
    if cur and last_ts:
        fg.append((cur[0], cur[1], last_ts, "provisional"))
    if scr_start and last_ts:
        scr.append((scr_start, last_ts, "provisional"))
    return fg, scr


# Sessões reconstruídas por dispositivo; refeitas só quando chegam eventos novos.
_SESSION_CACHE: dict[str, tuple] = {}


class Data:
    """Dados de um dispositivo já convertidos para horário local (datetimes naive)."""

    def __init__(self, device_id: str, tz_name: str):
        tz = _tz(tz_name)
        self.device_id = device_id
        self.tz_name = tz_name
        self.tz = tz
        conn = _db()
        try:
            dev = conn.execute("SELECT 1 FROM devices WHERE id = %s", (device_id,)).fetchone()
            if dev is None:
                raise HTTPException(404, f"dispositivo desconhecido: {device_id}")
            version = conn.execute(
                "SELECT max(id), count(*) FROM usage_events WHERE device_id = %s", (device_id,)).fetchone()
            cached = _SESSION_CACHE.get(device_id)
            if cached is None or cached[0] != version:
                rows = conn.execute(
                    "SELECT timestamp_utc, package_name, activity_class, event_type FROM usage_events "
                    "WHERE device_id = %s ORDER BY timestamp_utc, id", (device_id,)).fetchall()
                cached = (version, _reconstruct(rows))
                _SESSION_CACHE[device_id] = cached
            cov = conn.execute(
                "SELECT start_at, end_at, status FROM collection_coverage WHERE device_id = %s",
                (device_id,)).fetchall()
            cats = conn.execute(
                "SELECT a.package_name, c.name FROM apps a JOIN categories c ON c.id = a.category_id"
            ).fetchall()
            names = conn.execute("SELECT package_name, display_name FROM apps").fetchall()
        finally:
            conn.close()

        fg, scr = cached[1]
        self.fg = [(p, _local(s, tz), _local(e, tz), q) for p, s, e, q in fg]
        self.scr = [(_local(s, tz), _local(e, tz), q) for s, e, q in scr]
        self.cov = [(_local(s, tz), _local(e, tz), st) for s, e, st in cov]
        self.cat = {p: c for p, c in cats}
        self.names = {p: n for p, n in names if n}

    def category(self, pkg: str) -> str:
        return self.cat.get(pkg, UNCLASSIFIED)

    def name(self, pkg: str) -> str:
        return self.names.get(pkg) or pkg

    def valid_days(self, days: list[date], tf: int = 0, tt: int = 1440) -> set[date]:
        """Dias em que a faixa [tf, tt) já terminou e tem cobertura suficiente."""
        now = datetime.now(self.tz).replace(tzinfo=None)
        length = ((tt - tf) % 1440) or 1440
        # Une os períodos: coletas consecutivas se sobrepõem de propósito.
        merged: list[list[datetime]] = []
        for s, e in sorted((s, e) for s, e, st in self.cov if st == "ok"):
            if merged and s <= merged[-1][1]:
                merged[-1][1] = max(merged[-1][1], e)
            else:
                merged.append([s, e])
        secs = defaultdict(float)
        for d, ps, pe, _ in _window_pieces([(s, e, None) for s, e in merged], tf, tt, None):
            secs[d] += (pe - ps).total_seconds()

        def ended(d: date) -> bool:
            return datetime.combine(d, time()) + timedelta(minutes=tf + length) <= now

        return {d for d in days if ended(d) and secs[d] >= VALID_MIN_FRACTION * length * 60}

    def group_intervals(self, scope: str, value: Optional[str]):
        """Intervalos de app (fg) de um grupo: 'all', 'package' ou 'category'."""
        out = []
        for pkg, s, e, q in self.fg:
            if scope == "package" and pkg != value:
                continue
            if scope == "category" and self.category(pkg) != value:
                continue
            out.append((s, e, (pkg, s)))
        return out


def _resolve_device(device_id: Optional[str]) -> str:
    if device_id:
        return device_id
    conn = _db()
    try:
        row = conn.execute("SELECT id FROM devices ORDER BY created_at LIMIT 1").fetchone()
    finally:
        conn.close()
    if row is None:
        raise HTTPException(404, "nenhum dispositivo cadastrado")
    return row[0]


def _data(device_id: Optional[str], timezone: Optional[str]) -> Data:
    dev = _resolve_device(device_id)
    tz_name = timezone
    if not tz_name:
        conn = _db()
        try:
            row = conn.execute("SELECT timezone FROM devices WHERE id = %s", (dev,)).fetchone()
        finally:
            conn.close()
        tz_name = row[0] if row else "America/Sao_Paulo"
    return Data(dev, tz_name)


def _hm(minute_of_day: Optional[float]) -> Optional[str]:
    if minute_of_day is None:
        return None
    m = int(round(minute_of_day))
    return f"{m // 60:02d}:{m % 60:02d}"


# ----------------------------------------------------------------- rotas: dados

class CategoryIn(BaseModel):
    category: str


@router.get("/devices")
def devices(device_id: Optional[str] = None) -> list[dict]:
    conn = _db()
    try:
        rows = conn.execute(
            "SELECT id, timezone, last_sync_at FROM devices "
            "WHERE %(d)s::text IS NULL OR id = %(d)s ORDER BY created_at", {"d": device_id}).fetchall()
    finally:
        conn.close()
    return [{"device_id": r[0], "timezone": r[1],
             "last_sync_at": r[2].isoformat() if r[2] else None} for r in rows]


@router.get("/categories")
def categories() -> list[str]:
    conn = _db()
    try:
        return [r[0] for r in conn.execute("SELECT name FROM categories ORDER BY id").fetchall()]
    finally:
        conn.close()


@router.get("/apps")
def apps() -> list[dict]:
    conn = _db()
    try:
        rows = conn.execute(
            "SELECT a.package_name, a.display_name, c.name FROM apps a "
            "JOIN categories c ON c.id = a.category_id ORDER BY a.package_name").fetchall()
    finally:
        conn.close()
    return [{"package": p, "name": n or p, "category": c} for p, n, c in rows]


@router.patch("/apps/{package}/category")
def set_category(package: str, body: CategoryIn) -> dict:
    conn = _db()
    try:
        with conn.transaction():
            row = conn.execute("SELECT id FROM categories WHERE name = %s", (body.category,)).fetchone()
            if row is None:
                raise HTTPException(400, f"categoria desconhecida: {body.category}")
            conn.execute(
                "INSERT INTO apps (package_name, category_id) VALUES (%s, %s) "
                "ON CONFLICT (package_name) DO UPDATE SET category_id = EXCLUDED.category_id",
                (package, row[0]))
    finally:
        conn.close()
    return {"package": package, "category": body.category}


@router.get("/analytics/overview")
def overview(date_from: str = Query(...), date_to: str = Query(...),
             device_id: Optional[str] = None, timezone: Optional[str] = None) -> dict:
    """Visão geral: tempo de tela por dia, média em dias válidos, comparação com o período anterior,
    ranking de apps e categorias."""
    days = _range(date_from, date_to)
    d = _data(device_id, timezone)
    span = len(days)
    prev_days = [days[0] - timedelta(days=span - i) for i in range(span)]
    valid = d.valid_days(days + prev_days)
    today = datetime.now(d.tz).date()

    full = _window_pieces(d.scr, 0, 1440, None)
    screen_by_day = defaultdict(float)
    for day, ps, pe, _ in full:
        screen_by_day[day] += (pe - ps).total_seconds()

    app_pieces = _window_pieces(d.group_intervals("all", None), 0, 1440, None)
    app_by_day = defaultdict(float)
    opens_by_day = defaultdict(int)
    first_by_day: dict[date, datetime] = {}
    per_app = defaultdict(lambda: {"seconds": 0.0, "opens": 0})
    in_range = set(days)
    cat_by_day = defaultdict(lambda: defaultdict(float))
    for day, ps, pe, (pkg, start) in app_pieces:
        # Ranking e categorias seguem o período filtrado, só com dias válidos.
        if day not in in_range or day not in valid:
            continue
        cat_by_day[day][d.category(pkg)] += (pe - ps).total_seconds()
        app_by_day[day] += (pe - ps).total_seconds()
        per_app[pkg]["seconds"] += (pe - ps).total_seconds()
        if ps == start:
            opens_by_day[day] += 1
            per_app[pkg]["opens"] += 1
        # Só o início real da sessão conta; um recorte à meia-noite não é abertura.
        if ps == start and (day not in first_by_day or ps < first_by_day[day]):
            first_by_day[day] = ps
    days_out = []
    for day in days:
        is_valid = day in valid
        days_out.append({
            "date": day.isoformat(),
            "valid": is_valid,
            "provisional": day == today,
            "screen_seconds": round(screen_by_day[day]) if is_valid else None,
            "partial_seconds": round(screen_by_day[day]) if day == today else None,
            "by_category": {c: round(v) for c, v in cat_by_day[day].items()} if is_valid else None,
            "app_seconds": round(app_by_day[day]) if is_valid else None,
            "opens": opens_by_day[day] if is_valid else None,
            "first_open": first_by_day[day].strftime("%H:%M") if is_valid and day in first_by_day else None,
        })

    def avg(rng: list[date], pool: defaultdict) -> tuple[Optional[float], int]:
        v = [day for day in rng if day in valid]
        if not v:
            return None, 0
        return sum(pool[day] for day in v) / len(v), len(v)

    avg_screen, n_valid = avg(days, screen_by_day)
    prev_avg, _ = avg(prev_days, screen_by_day)
    change = None
    if avg_screen is not None and prev_avg:
        change = round((prev_avg - avg_screen) / prev_avg * 100, 1)

    ranking = sorted(
        ({"package": p, "name": d.name(p), "category": d.category(p),
          "seconds": round(v["seconds"]), "opens": v["opens"]} for p, v in per_app.items()),
        key=lambda x: x["seconds"], reverse=True)
    by_cat = defaultdict(float)
    for row in ranking:
        by_cat[row["category"]] += row["seconds"]

    return {
        "timezone": d.tz_name,
        "device_id": d.device_id,
        "valid_days": n_valid,
        "total_days": span,
        "definition": "Tempo de tela = união dos intervalos com tela interativa (sem soma de sobreposições). "
                      "Tempo por app = soma das sessões em primeiro plano, sem contar multitarefa.",
        "avg_screen_seconds": round(avg_screen) if avg_screen is not None else None,
        "prev_avg_screen_seconds": round(prev_avg) if prev_avg is not None else None,
        "change_pct": change,
        "today_seconds": round(screen_by_day[today]),
        "avg_opens": round(sum(opens_by_day.values()) / n_valid) if n_valid else None,
        "days": days_out,
        "apps": ranking[:30],
        "categories": [{"name": k, "seconds": round(v)} for k, v in sorted(by_cat.items(), key=lambda x: -x[1])],
    }


@router.get("/analytics/app")
def app_detail(package: str, date_from: str = Query(...), date_to: str = Query(...),
               device_id: Optional[str] = None, timezone: Optional[str] = None) -> dict:
    days = _range(date_from, date_to)
    d = _data(device_id, timezone)
    valid = d.valid_days(days)
    pieces = _window_pieces(d.group_intervals("package", package), 0, 1440, None)
    daily = defaultdict(float)
    opens = 0
    hours = [0.0] * 24
    sessions = []
    for day, ps, pe, (pkg, start) in pieces:
        if day not in valid:
            continue
        daily[day] += (pe - ps).total_seconds()
        for h, secs in _hour_split(ps, pe):
            hours[h] += secs
        if ps == start:
            opens += 1
    for s, e, q in [(s, e, q) for p, s, e, q in d.fg if p == package]:
        if s.date() in valid and s.date() in set(days):
            sessions.append({"start": s.isoformat(timespec="minutes"), "end": e.isoformat(timespec="minutes"),
                             "seconds": round((e - s).total_seconds()), "quality": q})
    n = len(valid)
    total = sum(daily.values())
    return {
        "package": package,
        "category": d.category(package),
        "name": d.name(package),
        "valid_days": n,
        "total_days": len(days),
        "avg_seconds_per_valid_day": round(total / n) if n else None,
        "opens": opens,
        "daily": [{"date": day.isoformat(), "valid": day in valid,
                   "seconds": round(daily[day]) if day in valid else None} for day in days],
        "hourly_avg_minutes": [round(hours[h] / 60 / n, 2) if n else None for h in range(24)],
        "sessions": sessions[-300:],
    }


@router.get("/analytics/hourly")
def hourly(date_from: str = Query(...), date_to: str = Query(...),
           scope: str = Query("all", pattern="^(all|package|category)$"),
           value: Optional[str] = None,
           time_from: str = "00:00", time_to: str = "24:00",
           weekdays: str = "0,1,2,3,4,5,6",
           device_id: Optional[str] = None, timezone: Optional[str] = None) -> dict:
    """Média de minutos por hora, frequência de uso na faixa e heatmap dia da semana × hora."""
    days = _range(date_from, date_to)
    d = _data(device_id, timezone)
    if scope != "all" and not value:
        raise HTTPException(400, "informe value para scope=package ou scope=category")
    tf, tt = _minutes_of_day(time_from), _minutes_of_day(time_to)
    wd = {int(x) for x in weekdays.split(",") if x != ""}
    valid = d.valid_days(days, tf, tt)
    full_valid = d.valid_days(days)  # o heatmap usa o dia inteiro
    valid_in_filter = [day for day in days if day in valid and day.weekday() in wd]
    n = len(valid_in_filter)

    intervals = d.group_intervals(scope, value)
    pieces = [p for p in _window_pieces(intervals, tf, tt, wd)
              if p[0] in valid and p[0] in set(days)]
    hour_secs = [0.0] * 24
    cat_hours = defaultdict(lambda: [0.0] * 24)
    used_days = set()
    opens = 0
    daily_min = defaultdict(float)
    for day, ps, pe, (pkg, start) in pieces:
        used_days.add(day)
        daily_min[day] += (pe - ps).total_seconds() / 60
        if ps == start:
            opens += 1
        for h, secs in _hour_split(ps, pe):
            hour_secs[h] += secs
            cat_hours[d.category(pkg)][h] += secs

    # Ranking de apps dentro da faixa (todos os apps, independentemente do escopo do filtro).
    all_pieces = [p for p in _window_pieces(d.group_intervals("all", None), tf, tt, wd)
                  if p[0] in valid and p[0] in set(days)]
    rank = defaultdict(lambda: {"seconds": 0.0, "opens": 0, "days": set()})
    for day, ps, pe, (pkg, start) in all_pieces:
        r_ = rank[pkg]
        r_["seconds"] += (pe - ps).total_seconds()
        r_["days"].add(day)
        if ps == start:
            r_["opens"] += 1
    ranking = sorted(
        ({"package": pkg, "name": d.name(pkg), "category": d.category(pkg),
          "minutes": round(v["seconds"] / 60, 1),
          "avg_minutes": round(v["seconds"] / 60 / n, 2) if n else None,
          "days_used": len(v["days"]),
          "frequency_pct": round(len(v["days"]) / n * 100, 1) if n else None,
          "opens": v["opens"]} for pkg, v in rank.items()),
        key=lambda x: x["minutes"], reverse=True)[:30]

    # Heatmap: dia da semana × hora, sem filtro de faixa, só dias válidos.
    heat_secs = [[0.0] * 24 for _ in range(7)]
    heat_days = [0] * 7
    for day in days:
        if day in full_valid:
            heat_days[day.weekday()] += 1
    for day, ps, pe, _ in _window_pieces(intervals, 0, 1440, None):
        if day in full_valid:
            for h, secs in _hour_split(ps, pe):
                heat_secs[day.weekday()][h] += secs

    return {
        "scope": scope,
        "value": value,
        "timezone": d.tz_name,
        "time_from": time_from,
        "time_to": time_to,
        "valid_days": n,
        "total_days": len(days),
        "frequency_pct": round(len(used_days) / n * 100, 1) if n else None,
        "opens": opens,
        "ranking": ranking,
        "total_minutes": round(sum(hour_secs) / 60, 1),
        "hours": [{"hour": h,
                   "avg_minutes": round(hour_secs[h] / 60 / n, 2) if n else None,
                   "total_minutes": round(hour_secs[h] / 60, 1)} for h in range(24)],
        "by_category": {c: [round(v / 60 / n, 2) if n else None for v in hrs] for c, hrs in cat_hours.items()}
        if scope == "all" else {},
        "heatmap": [[round(heat_secs[w][h] / 60 / heat_days[w], 2) if heat_days[w] else None
                     for h in range(24)] for w in range(7)],
        "daily": [{"date": day.isoformat(), "valid": day in valid,
                   "minutes": round(daily_min[day], 1) if day in valid and day in daily_min else
                   (0.0 if day in valid and day.weekday() in wd else None)}
                  for day in days],
    }


@router.get("/analytics/progress")
def progress(date_from: str = Query(...), date_to: str = Query(...),
             scope: str = Query("category", pattern="^(package|category)$"),
             value: str = "redes sociais",
             time_from: str = "06:00", time_to: str = "12:00",
             goal_minutes: float = 20.0,
             device_id: Optional[str] = None, timezone: Optional[str] = None) -> dict:
    """Progresso em relação a uma meta diária dentro de uma faixa."""
    days = _range(date_from, date_to)
    d = _data(device_id, timezone)
    tf, tt = _minutes_of_day(time_from), _minutes_of_day(time_to)
    valid = d.valid_days(days + [days[0] - timedelta(days=i) for i in range(1, 7)], tf, tt)
    intervals = d.group_intervals(scope, value)
    pieces = _window_pieces(intervals, tf, tt, None)

    minutes = defaultdict(float)
    first_open: dict[date, datetime] = {}
    for day, ps, pe, (pkg, start) in pieces:
        minutes[day] += (pe - ps).total_seconds() / 60
        # Primeira abertura = início real de sessão dentro da faixa; sessões já abertas antes da faixa não contam.
        if ps == start and (day not in first_open or ps.time() < first_open[day].time()):
            first_open[day] = ps

    rows = []
    met_count = 0
    valid_in_range = [day for day in days if day in valid]
    for day in days:
        is_valid = day in valid
        met = (minutes[day] <= goal_minutes) if is_valid else None
        if met:
            met_count += 1
        window = [x for x in (day - timedelta(days=k) for k in range(7)) if x in valid]
        ma = (sum(minutes[x] for x in window) / len(window)) if (is_valid and window) else None
        rows.append({
            "date": day.isoformat(),
            "valid": is_valid,
            "minutes": round(minutes[day], 1) if is_valid else None,
            "met": met,
            "moving_avg_7": round(ma, 1) if ma is not None else None,
            "first_open": _hm(first_open[day].hour * 60 + first_open[day].minute)
            if is_valid and day in first_open else None,
        })

    # Semanas completas (segunda a domingo), médias só de dias válidos.
    weeks = []
    for day in days:
        if day.weekday() != 0 or day + timedelta(days=6) > days[-1]:
            continue
        wk = [x for x in (day + timedelta(days=k) for k in range(7)) if x in valid]
        weeks.append({
            "week_start": day.isoformat(),
            "valid_days": len(wk),
            "avg_minutes": round(sum(minutes[x] for x in wk) / len(wk), 1) if wk else None,
        })

    return {
        "scope": scope,
        "value": value,
        "time_from": time_from,
        "time_to": time_to,
        "goal_minutes": goal_minutes,
        "timezone": d.tz_name,
        "valid_days": len(valid_in_range),
        "total_days": len(days),
        "met_pct": round(met_count / len(valid_in_range) * 100, 1) if valid_in_range else None,
        "daily": rows,
        "weeks": weeks,
    }
