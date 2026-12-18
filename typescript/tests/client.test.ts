import { createClient, retryAfter, SignInError } from "../src/index";

type Handler = (req: Request) => Response | Promise<Response>;

/** A fake realm and API: tokens from /token, the API's answers from `api`, every call recorded. */
function fake(api: Handler, tokenStatus = 200) {
  const calls: Request[] = [];
  let issued = 0;
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    calls.push(req.clone());
    if (req.url.endsWith("/token")) {
      issued++;
      return new Response(JSON.stringify({ access_token: `t-${issued}`, expires_in: 300 }), {
        status: tokenStatus,
      });
    }
    return api(req);
  }) as typeof globalThis.fetch;
  const sleeps: number[] = [];
  const client = createClient({
    baseUrl: "https://api.example.com",
    tokenUrl: "https://id.example.com/token",
    clientId: "acme",
    clientSecret: "s3cret",
    scope: "public-api",
    fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  return { client, calls, sleeps, issued: () => issued };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

describe("the client", () => {
  it("signs in once with client credentials and sends the token", async () => {
    const f = fake(() => json({ orders: [] }));
    const first = await f.client.GET("/v1/orders", { params: { query: { limit: 5 } } });
    await f.client.GET("/v1/orders/{id}", { params: { path: { id: "o-1" } } });
    expect(first.data).toEqual({ orders: [] });
    expect(f.issued()).toBe(1);
    const token = f.calls[0]!;
    expect(token.headers.get("authorization")).toBe("Basic " + btoa("acme:s3cret"));
    expect(await token.text()).toBe("grant_type=client_credentials&scope=public-api");
    expect(f.calls[1]!.url).toBe("https://api.example.com/v1/orders?limit=5");
    expect(f.calls[1]!.headers.get("authorization")).toBe("Bearer t-1");
    expect(f.calls[2]!.url).toBe("https://api.example.com/v1/orders/o-1");
  });

  it("signs in again once when the token is refused", async () => {
    let n = 0;
    const f = fake((req) => (n++ === 0 ? new Response(null, { status: 401 }) : json({ orders: [] })));
    const res = await f.client.GET("/v1/orders");
    expect(res.response.status).toBe(200);
    expect(f.issued()).toBe(2);
    const always = fake(() => new Response(null, { status: 401 }));
    expect((await always.client.GET("/v1/orders")).response.status).toBe(401); // once, not forever
    expect(always.issued()).toBe(2);
  });

  it("waits and retries calls the API refuses for load, when they're safe to repeat", async () => {
    let n = 0;
    const f = fake(() =>
      n++ < 2 ? new Response(null, { status: 429, headers: { "retry-after": "2" } }) : json({ orders: [] }),
    );
    expect((await f.client.GET("/v1/orders")).response.status).toBe(200);
    expect(f.sleeps).toEqual([2000, 2000]);

    let m = 0;
    const post = fake(() => (m++ === 0 ? new Response(null, { status: 503 }) : json({ id: "o-1" }, 202)));
    const placed = await post.client.POST("/v1/orders", {
      params: { header: { "Idempotency-Key": "k-1" } },
      body: { sku: "sku-1", quantity: 1 },
    });
    expect(placed.response.status).toBe(202);
    expect(await post.calls.at(-1)!.text()).toBe('{"sku":"sku-1","quantity":1}');
  });

  it("gives up after its retries, and never repeats an unsafe call", async () => {
    const busy = fake(() => new Response(null, { status: 429 }));
    expect((await busy.client.GET("/v1/orders")).response.status).toBe(429);
    expect(busy.sleeps).toHaveLength(3);
    const unsafe = fake(() => new Response(null, { status: 503 }));
    await unsafe.client.POST("/v1/orders", {
      params: { header: {} as { "Idempotency-Key": string } },
      body: { sku: "x", quantity: 1 },
    });
    expect(unsafe.sleeps).toHaveLength(0);
  });

  it("says so when it can't sign in", async () => {
    const f = fake(() => json({}), 401);
    await expect(f.client.GET("/v1/orders")).rejects.toBeInstanceOf(SignInError);
  });
});

describe("retryAfter", () => {
  it("reads seconds or a date, capped at 30 s", () => {
    expect(retryAfter(null)).toBe(1000);
    expect(retryAfter("5")).toBe(5000);
    expect(retryAfter("120")).toBe(30_000);
    expect(retryAfter("Thu, 01 Jan 2026 00:00:10 GMT", Date.parse("2026-01-01T00:00:00Z"))).toBe(10_000);
    expect(retryAfter("soon")).toBe(1000);
  });
});

describe("defaults", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("uses the global fetch, the client's own scopes and a minute's token when the realm doesn't say", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      seen.push(req.url.endsWith("/token") ? await req.text() : req.headers.get("authorization")!);
      return req.url.endsWith("/token")
        ? new Response(JSON.stringify({ access_token: "t" }))
        : new Response(JSON.stringify({ orders: [] }), { headers: { "content-type": "application/json" } });
    });
    const api = createClient({
      baseUrl: "https://api.example.com",
      tokenUrl: "https://id.example.com/token",
      clientId: "acme",
      clientSecret: "s",
    });
    await api.GET("/v1/orders");
    await api.GET("/v1/orders");
    expect(seen).toEqual(["grant_type=client_credentials", "Bearer t", "Bearer t"]);
  });
});
