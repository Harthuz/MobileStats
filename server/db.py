"""Conexão com o PostgreSQL, compartilhada pela ingestão e pelas análises."""

import os

import psycopg

DATABASE_URL = os.environ.get("DATABASE_URL", "")


def _db() -> psycopg.Connection:
    if not DATABASE_URL:
        raise RuntimeError("DATABASE_URL não definida")
    return psycopg.connect(DATABASE_URL)
