"""Pepecoin Core 1.1 JSON-RPC. Keep credentials and wallet errors off the wire."""
import base64
import json
import os
from decimal import Decimal
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener


class WalletError(Exception):
    def __init__(self, message, code=None):
        super().__init__(message)
        self.code = code


class NoRedirect(HTTPRedirectHandler):
    # Wallet Basic credentials belong to the configured endpoint only.
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def pep_rpc(method, params=None):
    cookie = os.getenv("PEP_RPC_COOKIE")
    if cookie:
        try:
            credentials = Path(cookie).read_text().strip()
        except OSError as exc:
            raise WalletError("Wallet cookie unavailable.") from exc
    else:
        user, password = os.getenv("PEP_RPC_USER"), os.getenv("PEP_RPC_PASSWORD")
        if not user or not password:
            raise WalletError("Wallet credentials are not configured.")
        credentials = user + ":" + password
    url = os.getenv("PEP_RPC_URL", "http://127.0.0.1:18332")
    auth = base64.b64encode(credentials.encode()).decode()
    request = Request(url, json.dumps({"id": "pep-chess", "method": method,
                        "params": params or []}).encode(), headers={
        "Content-Type": "application/json", "Authorization": "Basic " + auth})
    try:
        with build_opener(NoRedirect()).open(request, timeout=5) as response:
            data = json.load(response, parse_float=Decimal)
    except HTTPError as exc:
        try:
            with exc:
                data = json.load(exc, parse_float=Decimal)
        except (OSError, ValueError) as parse_error:
            raise WalletError("Wallet rejected the RPC request.") from parse_error
    except (OSError, URLError, ValueError) as exc:
        raise WalletError("Wallet connection unavailable.") from exc
    if not isinstance(data, dict) or ("result" not in data and not data.get("error")):
        raise WalletError("Invalid wallet response.")
    if data.get("error"):
        error = data["error"]
        raise WalletError(error.get("message", "Wallet request failed."), error.get("code"))
    return data["result"]
