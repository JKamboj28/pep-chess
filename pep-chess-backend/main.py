"""Private PEP escrow service; only the multiplayer server may operate matches."""
import asyncio
import logging
import os
import secrets
import sqlite3
from contextlib import asynccontextmanager, suppress
from decimal import Decimal
from typing import Literal

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

import escrow
import wallet
from rpc import WalletError

log = logging.getLogger("uvicorn.error")


@asynccontextmanager
async def lifespan(app):
    escrow.initialize()
    async def recover():
        while True:
            try:
                await asyncio.to_thread(escrow.background_tick)
            except Exception:
                log.exception("Escrow reconciliation failed.")
            await asyncio.sleep(20)
    worker = asyncio.create_task(recover())
    try:
        yield
    finally:
        worker.cancel()
        with suppress(asyncio.CancelledError):
            await worker


app = FastAPI(title="PEP Chess escrow", lifespan=lifespan, docs_url=None, redoc_url=None)


def require_service(authorization: str = Header(default="")):
    token = os.getenv("PEP_SERVICE_TOKEN", "")
    if len(token) < 32:
        raise HTTPException(503, "Escrow service credentials are not configured.")
    if not secrets.compare_digest(authorization.encode(), ("Bearer " + token).encode()):
        raise HTTPException(401, "Service authentication required.", headers={"WWW-Authenticate": "Bearer"})


private = [Depends(require_service)]


class CreateMatchRequest(BaseModel):
    external_id: str | None = Field(default=None, min_length=1, max_length=128)
    stake: Decimal = Decimal(0)
    white_address: str = Field(default="", max_length=128)
    black_address: str = Field(default="", max_length=128)


class ReportResultRequest(BaseModel):
    result: Literal["white", "black", "draw"]


@app.exception_handler(escrow.MatchError)
async def room_error(request, exc):
    return JSONResponse(status_code=exc.code, content={"detail": str(exc)})


@app.exception_handler(WalletError)
async def wallet_error(request, exc):
    log.warning("Wallet RPC failed: %s", exc)
    return JSONResponse(status_code=503, content={"detail":
        "The escrow wallet is unavailable or waiting for confirmation. Existing payments remain recorded."})


@app.exception_handler(sqlite3.OperationalError)
async def storage_error(request, exc):
    log.warning("Escrow storage unavailable: %s", exc)
    return JSONResponse(status_code=503, content={"detail": "Escrow storage is busy or unavailable. Retry this request."})


@app.get("/health")
def health(authorization: str = Header(default="")):
    if authorization:
        require_service(authorization)
    base = {"confirmations": wallet.confirmations()}
    try:
        low, high = wallet.stake_limits()
        bps, _ = wallet.platform_fee()
        base.update({"minStake": wallet.coins(low), "maxStake": wallet.coins(high), "platformFeeBps": bps})
        if len(os.getenv("PEP_SERVICE_TOKEN", "")) < 32:
            raise WalletError("Escrow service credentials are not configured.")
        chain = wallet.check_wallet()
        return {"ok": True, "chain": chain, **base}
    except WalletError as exc:
        # The reason is for the operator (it is only visible with the service
        # token or in the service log), never wallet credentials.
        log.warning("Escrow unavailable: %s", exc)
        detail = str(exc) if authorization else "PEP wallet unavailable."
        return JSONResponse(status_code=503, content={"ok": False, **base, "detail": detail})


class AddressRequest(BaseModel):
    address: str = Field(min_length=1, max_length=128)


@app.post("/api/validate-address", dependencies=private)
def validate_address(req: AddressRequest):
    chain = wallet.check_wallet()
    return {"valid": wallet.external_address(req.address.strip()), "chain": chain}


@app.post("/api/matches", dependencies=private)
def create_match(req: CreateMatchRequest):
    try:
        stake = wallet.units(req.stake)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    if stake:
        low, high = wallet.stake_limits()
        if not low <= stake <= high:
            raise HTTPException(422, f"Stake must be between {wallet.coins(low)} and {wallet.coins(high)} PEP.")
        if stake % wallet.STAKE_STEP:
            raise HTTPException(422, "Stakes use at most two decimal places.")
    if stake and not req.external_id:
        raise HTTPException(422, "A stable game ID is required for a paid match.")
    match_id = escrow.create(req.external_id, stake, req.white_address.strip(), req.black_address.strip())
    return escrow.view(match_id)


@app.get("/api/matches/{match_id}", dependencies=private)
def get_match(match_id: str):
    escrow.reconcile(match_id)
    return {**escrow.view(match_id), **escrow.pending(match_id)}


@app.post("/api/matches/{match_id}/abort", dependencies=private)
def abort_match(match_id: str):
    escrow.request_result(match_id, "aborted")
    escrow.reconcile(match_id)
    return escrow.view(match_id)


@app.post("/api/matches/{match_id}/result", dependencies=private)
def report_result(match_id: str, req: ReportResultRequest):
    escrow.request_result(match_id, req.result)
    escrow.reconcile(match_id)
    return escrow.view(match_id)
