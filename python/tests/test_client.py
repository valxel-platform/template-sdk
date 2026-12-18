import base64
from collections.abc import Callable

import httpx
import pytest

from example_sdk import Client, NewOrder, OrderList, SignInError
from example_sdk import retry_after as parse_retry_after

Handler = Callable[[httpx.Request], httpx.Response]


class Fake:
    """A fake realm and API: tokens from /token, the API's answers from `api`, every call recorded."""

    def __init__(self, api: Handler, token_status: int = 200, expires_in: int | None = 300) -> None:
        self.calls: list[httpx.Request] = []
        self.sleeps: list[float] = []
        self.issued = 0
        self._api, self._token_status, self._expires_in = api, token_status, expires_in

    def __call__(self, request: httpx.Request) -> httpx.Response:
        request.read()
        self.calls.append(request)
        if request.url.path == "/token":
            self.issued += 1
            body: dict[str, object] = {"access_token": f"t-{self.issued}"}
            if self._expires_in is not None:
                body["expires_in"] = self._expires_in
            return httpx.Response(self._token_status, json=body)
        return self._api(request)

    def client(self, scope: str | None = "public-api") -> Client:
        return Client(
            "https://api.example.com",
            token_url="https://id.example.com/token",
            client_id="acme",
            client_secret="s3cret",
            scope=scope,
            transport=httpx.MockTransport(self),
            sleep=self.sleeps.append,
        )


def test_signs_in_once_with_client_credentials_and_sends_the_token() -> None:
    order = {"id": "o-1", "sku": "s", "quantity": 1, "status": "accepted"}
    fake = Fake(lambda r: httpx.Response(200, json={"orders": [order]}))
    with fake.client() as api:
        orders = OrderList.model_validate(api.get("/v1/orders", params={"limit": 5}).json())
        api.get("/v1/orders/o-1")
    assert orders.orders[0].id == "o-1"
    assert fake.issued == 1
    token = fake.calls[0]
    assert token.headers["authorization"] == "Basic " + base64.b64encode(b"acme:s3cret").decode()
    assert token.content == b"grant_type=client_credentials&scope=public-api"
    assert str(fake.calls[1].url) == "https://api.example.com/v1/orders?limit=5"
    assert fake.calls[1].headers["authorization"] == "Bearer t-1"


def test_signs_in_again_once_when_the_token_is_refused() -> None:
    answers = iter([401, 200])
    fake = Fake(lambda r: httpx.Response(next(answers)))
    with fake.client() as api:
        assert api.get("/v1/orders").status_code == 200
    assert fake.issued == 2
    assert fake.calls[-1].headers["authorization"] == "Bearer t-2"

    always = Fake(lambda r: httpx.Response(401))
    with always.client() as api:
        assert api.get("/v1/orders").status_code == 401  # once, not forever
    assert always.issued == 2


def test_waits_and_retries_what_the_api_refuses_for_load_when_safe_to_repeat() -> None:
    answers = iter([429, 429, 200])
    fake = Fake(lambda r: httpx.Response(next(answers), headers={"retry-after": "2"}))
    with fake.client() as api:
        assert api.get("/v1/orders").status_code == 200
    assert fake.sleeps == [2.0, 2.0]

    posted = iter([503, 202])
    post = Fake(lambda r: httpx.Response(next(posted)))
    order = NewOrder(sku="sku-1", quantity=1)
    with post.client() as api:
        response = api.post("/v1/orders", json=order.model_dump(), headers={"Idempotency-Key": "k-1"})
    assert response.status_code == 202
    assert post.calls[-1].content == b'{"sku":"sku-1","quantity":1}'


def test_gives_up_after_its_retries_and_never_repeats_an_unsafe_call() -> None:
    busy = Fake(lambda r: httpx.Response(429))
    with busy.client() as api:
        assert api.get("/v1/orders").status_code == 429
    assert len(busy.sleeps) == 3

    unsafe = Fake(lambda r: httpx.Response(503))
    with unsafe.client() as api:
        assert api.post("/v1/orders", json={"sku": "x", "quantity": 1}).status_code == 503
    assert unsafe.sleeps == []


def test_says_so_when_it_cant_sign_in() -> None:
    fake = Fake(lambda r: httpx.Response(200), token_status=401)
    with fake.client() as api, pytest.raises(SignInError) as raised:
        api.get("/v1/orders")
    assert raised.value.status == 401
    assert "s3cret" not in str(raised.value)


def test_uses_the_clients_own_scopes_and_a_minutes_token_when_the_realm_doesnt_say() -> None:
    fake = Fake(lambda r: httpx.Response(200), expires_in=None)
    with fake.client(scope=None) as api:
        api.get("/v1/orders")
        api.get("/v1/orders")
    assert fake.calls[0].content == b"grant_type=client_credentials"
    assert fake.issued == 1


def test_retry_after_reads_seconds_or_a_date_capped_at_30_s() -> None:
    assert parse_retry_after(None) == 1.0
    assert parse_retry_after("5") == 5.0
    assert parse_retry_after("120") == 30.0
    assert parse_retry_after("Thu, 01 Jan 2026 00:00:10 GMT", now=1767225600.0) == 10.0
    assert parse_retry_after("soon") == 1.0
