# template-sdk

The Valxel template for a product's client libraries: a TypeScript and a Python client for the
product's public API, generated from its contract on every build, so they never drift from it.

| | |
| --- | --- |
| `api/openapi.yaml` | The public API, as partners call it through the API edge (template-api-edge). The example is `/v1/orders`: replace it with the product's own. |
| `typescript/` | `@example/sdk`: typed paths from openapi-typescript, calls through openapi-fetch. Node 20 or later, and browsers. |
| `python/` | `example-sdk`: an httpx client and pydantic models from datamodel-code-generator. Python 3.11 or later. |

## What both clients do

- **Sign in as the partner** with OAuth client credentials (the partner's Keycloak client from
  onboarding). The token is kept until 30 s before it expires and shared by every call; a refused
  token (401) means one new sign-in, then the API's answer.
- **Wait when the API is busy.** A 429 or 503 is retried after its `Retry-After` (at most 30 s,
  three times), but only when the call is safe to repeat: GET, HEAD, PUT, DELETE, or a POST with an
  `Idempotency-Key`. Anything else gets the API's answer.
- **Keep the secret to themselves.** It goes only to the token endpoint, never in an error.

```ts
import { createClient } from "@example/sdk";
const api = createClient({ baseUrl, tokenUrl, clientId, clientSecret: process.env.API_SECRET! });
const { data, error } = await api.GET("/v1/orders", { params: { query: { limit: 10 } } });
```

```python
from example_sdk import Client, OrderList
with Client(base_url, token_url=token_url, client_id=client_id, client_secret=secret) as api:
    orders = OrderList.model_validate(api.get("/v1/orders", params={"limit": 10}).json())
```

The Python client is the httpx client itself (paths and models typed, calls not); the TypeScript
client checks each path, parameter and body against the contract when it compiles.

## Making it the product's

1. Rename the packages: `@example/sdk` in `typescript/package.json`, `example-sdk` and
   `example_sdk` in `python/`.
2. Replace `api/openapi.yaml` with the product's public API (the edge's routes and scopes).
3. To publish: set up trusted publishing for this repository's `release` workflow on npm and PyPI,
   give the `release` environment its required reviewers, set the repository variable
   `PUBLISH_SDK` to `true`, then bump both versions and push a tag `v<version>`. No registry token
   is stored anywhere.

## Changing the contract

Add, don't break: a new field, path or optional parameter is a minor version; a removed or
renamed one is a major version, and partners on the old SDK keep calling the old shape until the
API stops serving it.
