"""The product's public API.

    with Client(base_url, token_url=..., client_id=..., client_secret=...) as api:
        orders = OrderList.model_validate(api.get("/v1/orders", params={"limit": 10}).json())

It signs in as the partner with OAuth client credentials, keeps the token until shortly before it
expires, and signs in again once if the API says the token is no longer good (401). Calls the API
refuses for load (429, 503) are retried after the time it asks for (Retry-After), when the call is
safe to repeat: GET, HEAD, PUT and DELETE, or a POST with an Idempotency-Key.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable, Generator
from email.utils import parsedate_to_datetime
from typing import Any

import httpx

from .models import NewOrder, Order, OrderList, Problem

__all__ = ["Client", "ClientCredentials", "NewOrder", "Order", "OrderList", "Problem", "SignInError"]

_REPEATABLE = {"GET", "HEAD", "PUT", "DELETE"}


class SignInError(Exception):
    """Couldn't sign in: the client's ID or secret, or the token endpoint."""

    def __init__(self, status: int) -> None:
        super().__init__(f"signing in to the API failed ({status})")
        self.status = status


class ClientCredentials(httpx.Auth):
    """OAuth client credentials: one token shared by every call, renewed 30 s before it expires."""

    requires_response_body = True

    def __init__(self, token_url: str, client_id: str, client_secret: str, scope: str | None = None) -> None:
        self._token_url = token_url
        self._credentials = httpx.BasicAuth(client_id, client_secret)
        self._scope = scope
        self._token: str | None = None
        self._until = 0.0
        self._lock = threading.Lock()

    def auth_flow(self, request: httpx.Request) -> Generator[httpx.Request, httpx.Response, None]:
        with self._lock:
            if self._token is None or time.monotonic() >= self._until:
                self._store((yield self._sign_in()))
            token = self._token
        request.headers["Authorization"] = f"Bearer {token}"
        response = yield request
        if response.status_code == 401:  # revoked or rotated: sign in again, once
            with self._lock:
                if self._token == token:
                    self._store((yield self._sign_in()))
                request.headers["Authorization"] = f"Bearer {self._token}"
            yield request

    def _sign_in(self) -> httpx.Request:
        form = {"grant_type": "client_credentials"} | ({"scope": self._scope} if self._scope else {})
        return next(self._credentials.auth_flow(httpx.Request("POST", self._token_url, data=form)))

    def _store(self, response: httpx.Response) -> None:
        if response.status_code != 200:
            raise SignInError(response.status_code)
        body = response.json()
        self._token = body["access_token"]
        self._until = time.monotonic() + max(int(body.get("expires_in", 60)) - 30, 0)


class Client(httpx.Client):
    """An httpx client for the API: signed in, and retrying what the API refuses for load."""

    def __init__(
        self,
        base_url: str,
        *,
        token_url: str,
        client_id: str,
        client_secret: str,
        scope: str | None = None,
        max_retries: int = 3,
        sleep: Callable[[float], None] = time.sleep,
        **kwargs: Any,
    ) -> None:
        kwargs.setdefault("timeout", 30.0)
        super().__init__(
            base_url=base_url, auth=ClientCredentials(token_url, client_id, client_secret, scope), **kwargs
        )
        self._max_retries = max_retries
        self._sleep = sleep

    def send(self, request: httpx.Request, **kwargs: Any) -> httpx.Response:
        repeatable = request.method in _REPEATABLE or "idempotency-key" in request.headers
        attempt = 0
        while True:
            response = super().send(request, **kwargs)
            if response.status_code not in (429, 503) or not repeatable or attempt == self._max_retries:
                return response
            response.close()
            self._sleep(retry_after(response.headers.get("retry-after")))
            attempt += 1


def retry_after(header: str | None, now: float | None = None) -> float:
    """Retry-After in seconds (or an HTTP date), capped at 30 s; 1 s if it's missing or unreadable."""
    if not header:
        return 1.0
    try:
        seconds = float(header)
    except ValueError:
        try:
            seconds = parsedate_to_datetime(header).timestamp() - (time.time() if now is None else now)
        except (TypeError, ValueError):
            return 1.0
    return min(max(seconds, 0.0), 30.0)
