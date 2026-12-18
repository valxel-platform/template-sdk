/**
 * The product's public API, typed from api/openapi.yaml (src/schema.d.ts, generated on every build).
 *
 *   const api = createClient({ baseUrl, tokenUrl, clientId, clientSecret });
 *   const { data, error } = await api.GET("/v1/orders", { params: { query: { limit: 10 } } });
 *
 * It signs in as the partner with OAuth client credentials, keeps the token until shortly before it
 * expires, and signs in again once if the API says the token is no longer good (401). Calls the API
 * refuses for load (429, 503) are retried after the time it asks for (Retry-After), when the call is
 * safe to repeat: GET, HEAD, PUT and DELETE, or a POST with an Idempotency-Key.
 */
import createFetchClient, { type Client } from "openapi-fetch";
import type { paths } from "./schema.js";

export type { paths, components } from "./schema.js";

export interface Options {
  /** The public API, e.g. https://api.example.com */
  baseUrl: string;
  /** The realm's token endpoint, from the partner's onboarding */
  tokenUrl: string;
  clientId: string;
  /** Keep it in a secret store; it is never logged or sent anywhere but tokenUrl. */
  clientSecret: string;
  /** Scopes to ask for; empty: the client's defaults. */
  scope?: string;
  /** Retries after 429 or 503, each after its Retry-After (at most 30 s). Default 3. */
  maxRetries?: number;
  /** For tests, or another fetch. */
  fetch?: typeof fetch;
  /** For tests. */
  sleep?: (ms: number) => Promise<void>;
}

/** Couldn't sign in: the client's ID or secret, or the token endpoint. */
export class SignInError extends Error {
  constructor(readonly status: number) {
    super(`signing in to the API failed (${status})`);
    this.name = "SignInError";
  }
}

const REPEATABLE = new Set(["GET", "HEAD", "PUT", "DELETE"]);

export function createClient(options: Options): Client<paths> {
  const send = options.fetch ?? globalThis.fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxRetries = options.maxRetries ?? 3;
  let token: { value: string; until: number } | undefined;

  async function accessToken(): Promise<string> {
    if (token && Date.now() < token.until) return token.value;
    const body = new URLSearchParams({ grant_type: "client_credentials" });
    if (options.scope) body.set("scope", options.scope);
    const res = await send(options.tokenUrl, {
      method: "POST",
      headers: {
        authorization:
          "Basic " +
          btoa(`${encodeURIComponent(options.clientId)}:${encodeURIComponent(options.clientSecret)}`),
        "content-type": "application/x-www-form-urlencoded",
      },
      body,
    });
    if (!res.ok) throw new SignInError(res.status);
    const json = (await res.json()) as { access_token: string; expires_in?: number };
    // Renew 30 s early, so a token never expires on its way.
    token = {
      value: json.access_token,
      until: Date.now() + Math.max((json.expires_in ?? 60) - 30, 0) * 1000,
    };
    return token.value;
  }

  async function authorizedFetch(request: Request): Promise<Response> {
    const repeatable = REPEATABLE.has(request.method) || request.headers.has("idempotency-key");
    let signedInAgain = false;
    for (let attempt = 0; ; attempt++) {
      const req = request.clone();
      req.headers.set("authorization", `Bearer ${await accessToken()}`);
      const res = await send(req);
      if (res.status === 401 && !signedInAgain) {
        signedInAgain = true; // the token was revoked or rotated: sign in again, once
        token = undefined;
        attempt--;
        continue;
      }
      if ((res.status === 429 || res.status === 503) && repeatable && attempt < maxRetries) {
        await sleep(retryAfter(res.headers.get("retry-after")));
        continue;
      }
      return res;
    }
  }

  return createFetchClient<paths>({ baseUrl: options.baseUrl, fetch: authorizedFetch });
}

/** Retry-After in seconds (or an HTTP date), capped at 30 s; 1 s if it's missing. */
export function retryAfter(header: string | null, now = Date.now()): number {
  if (!header) return 1000;
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - now;
  return Math.min(Math.max(Number.isFinite(ms) ? ms : 1000, 0), 30_000);
}
