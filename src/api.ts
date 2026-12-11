// Minimal GitHub GraphQL client. Only used from the background service worker.

import type { ApiError, ApiErrorKind } from "./types";

const GRAPHQL_URL = "https://api.github.com/graphql";

export class GitHubApiError extends Error {
  constructor(
    readonly kind: ApiErrorKind,
    message: string,
    readonly resetAt?: number,
  ) {
    super(message);
  }

  toApiError(): ApiError {
    return { kind: this.kind, message: this.message, resetAt: this.resetAt };
  }
}

export function toApiError(e: unknown): ApiError {
  if (e instanceof GitHubApiError) return e.toApiError();
  return { kind: "unknown", message: e instanceof Error ? e.message : String(e) };
}

export async function getToken(): Promise<string | null> {
  const { token } = await chrome.storage.local.get("token");
  return typeof token === "string" && token.trim() ? token.trim() : null;
}

export interface GqlError {
  type?: string;
  message: string;
  path?: (string | number)[];
}

export interface GqlResponse<T> {
  data: T;
  /** Partial errors returned alongside data (e.g. one field forbidden). */
  errors: GqlError[];
}

/**
 * Runs a GraphQL query. Throws GitHubApiError for transport/auth/rate-limit
 * failures and when no data came back at all. Partial errors are returned.
 */
export async function graphql<T>(
  token: string,
  query: string,
  variables: Record<string, unknown> = {},
): Promise<GqlResponse<T>> {
  let res: Response;
  try {
    res = await fetch(GRAPHQL_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query, variables }),
    });
  } catch (e) {
    throw new GitHubApiError("network", `Could not reach GitHub (${String(e)}).`);
  }

  const resetHeader = Number(res.headers.get("x-ratelimit-reset"));
  const resetAt = resetHeader ? resetHeader * 1000 : undefined;

  if (res.status === 401) {
    throw new GitHubApiError(
      "bad-token",
      "GitHub rejected the token. It may be mistyped, expired or revoked.",
    );
  }

  if (res.status === 403 || res.status === 429) {
    const body = await safeJson(res);
    const message = typeof body?.message === "string" ? body.message : "";
    const retryAfter = Number(res.headers.get("retry-after"));
    if (
      res.status === 429 ||
      res.headers.get("x-ratelimit-remaining") === "0" ||
      retryAfter ||
      /rate limit/i.test(message)
    ) {
      throw new GitHubApiError(
        "rate-limited",
        "GitHub API rate limit reached.",
        retryAfter ? Date.now() + retryAfter * 1000 : resetAt,
      );
    }
    throw new GitHubApiError(
      "no-access",
      message || "The token is not allowed to make this request.",
    );
  }

  if (!res.ok) {
    throw new GitHubApiError("unknown", `GitHub API returned HTTP ${res.status}.`);
  }

  const body = (await safeJson(res)) as { data?: T | null; errors?: GqlError[] } | null;
  const errors = body?.errors ?? [];

  if (errors.some((e) => e.type === "RATE_LIMITED")) {
    throw new GitHubApiError("rate-limited", "GitHub API rate limit reached.", resetAt);
  }
  if (!body?.data) {
    const first = errors[0];
    throw new GitHubApiError(
      first ? classify(first) : "unknown",
      first?.message ?? "GitHub returned an empty response.",
    );
  }
  return { data: body.data, errors };
}

export function classify(e: GqlError): ApiErrorKind {
  if (e.type === "NOT_FOUND" || e.type === "FORBIDDEN") return "no-access";
  return "unknown";
}

async function safeJson(res: Response): Promise<Record<string, unknown> | null> {
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}
