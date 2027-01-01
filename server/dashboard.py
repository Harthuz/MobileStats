"""Painel web. Escuta só em 127.0.0.1 (ver run.sh), por isso não pede login."""

from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from analytics import router

WEB = Path(__file__).parent / "dashboard"

dashboard = FastAPI(title="MobileStats dashboard", version="2.0.0")
dashboard.include_router(router)
dashboard.mount("/static", StaticFiles(directory=WEB / "static"), name="static")


@dashboard.get("/api/v1/health")
def health() -> dict:
    return {"status": "ok"}


@dashboard.get("/", include_in_schema=False)
def index() -> FileResponse:
    return FileResponse(WEB / "index.html")
