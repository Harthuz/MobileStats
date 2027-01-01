-- Esquema do Monitor pessoal de uso do Android.
-- Executado automaticamente na primeira inicialização do container.

CREATE TABLE categories (
    id         SMALLSERIAL PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE
);

INSERT INTO categories (name) VALUES
    ('redes sociais'),
    ('mensagens'),
    ('entretenimento'),
    ('estudos'),
    ('produtividade'),
    ('jogos'),
    ('outros'),
    ('não classificado');

CREATE TABLE devices (
    id           TEXT PRIMARY KEY,            -- identificador pseudônimo, ex.: phone-01
    timezone     TEXT NOT NULL,               -- fuso observado, ex.: America/Sao_Paulo
    token_hash   TEXT NOT NULL,               -- SHA-256 do token; o token em si nunca fica no banco
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_sync_at TIMESTAMPTZ
);

CREATE TABLE apps (
    package_name  TEXT PRIMARY KEY,
    display_name  TEXT,
    category_id   SMALLINT NOT NULL DEFAULT 8 REFERENCES categories(id)  -- 8 = não classificado
);

-- Eventos brutos. Guardados para permitir reprocessamento.
CREATE TABLE usage_events (
    id              BIGSERIAL PRIMARY KEY,
    device_id       TEXT NOT NULL REFERENCES devices(id),
    event_id        TEXT NOT NULL,            -- estável, gerado no APK para deduplicação
    package_name    TEXT NOT NULL,
    activity_class  TEXT,
    event_type      TEXT NOT NULL,
    timestamp_utc   TIMESTAMPTZ NOT NULL,
    timezone        TEXT NOT NULL,
    received_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT usage_events_device_event_uk UNIQUE (device_id, event_id)
);
CREATE INDEX usage_events_device_ts_idx ON usage_events (device_id, timestamp_utc);
CREATE INDEX usage_events_device_pkg_ts_idx ON usage_events (device_id, package_name, timestamp_utc);

-- Sessões reconstruídas (preenchidas pelo processamento).
CREATE TABLE usage_sessions (
    id             BIGSERIAL PRIMARY KEY,
    device_id      TEXT NOT NULL REFERENCES devices(id),
    package_name   TEXT NOT NULL,
    start_at       TIMESTAMPTZ NOT NULL,
    end_at         TIMESTAMPTZ,
    quality_status TEXT NOT NULL DEFAULT 'provisional'  -- provisional | complete | incomplete
);
CREATE INDEX usage_sessions_device_pkg_start_idx ON usage_sessions (device_id, package_name, start_at);

CREATE TABLE screen_sessions (
    id             BIGSERIAL PRIMARY KEY,
    device_id      TEXT NOT NULL REFERENCES devices(id),
    start_at       TIMESTAMPTZ NOT NULL,
    end_at         TIMESTAMPTZ,
    quality_status TEXT NOT NULL DEFAULT 'provisional'
);
CREATE INDEX screen_sessions_device_start_idx ON screen_sessions (device_id, start_at);

-- Cobertura de coleta: períodos com dados, sem permissão, com falha ou lacunas.
CREATE TABLE collection_coverage (
    id          BIGSERIAL PRIMARY KEY,
    device_id   TEXT NOT NULL REFERENCES devices(id),
    start_at    TIMESTAMPTZ NOT NULL,
    end_at      TIMESTAMPTZ NOT NULL,
    status      TEXT NOT NULL CHECK (status IN ('ok', 'no_permission', 'failure', 'gap')),
    received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (end_at >= start_at)
);
CREATE INDEX collection_coverage_device_start_idx ON collection_coverage (device_id, start_at, end_at);

CREATE TABLE goals (
    id                   SERIAL PRIMARY KEY,
    category_id          SMALLINT REFERENCES categories(id),
    start_local_time     TIME NOT NULL,
    end_local_time       TIME NOT NULL,
    daily_limit_seconds  INTEGER NOT NULL CHECK (daily_limit_seconds >= 0)
);
