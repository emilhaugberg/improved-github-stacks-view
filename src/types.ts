// Shared types for messages between the content script, options page and
// background service worker.

export type CiState = "SUCCESS" | "FAILURE" | "ERROR" | "PENDING" | "EXPECTED";
export type ReviewDecision = "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED";
export type PrState = "OPEN" | "CLOSED" | "MERGED";
export type Mergeable = "MERGEABLE" | "CONFLICTING" | "UNKNOWN";

export type CheckBucket = "passed" | "failed" | "pending" | "skipped";

export interface CheckItem {
  name: string;
  bucket: CheckBucket;
  url: string | null;
}

export interface CheckSummary {
  total: number;
  counts: Record<CheckBucket, number>;
  /** Only failed and pending checks, failed first. May be incomplete past 100 checks. */
  items: CheckItem[];
}

export interface Reviewer {
  name: string;
  isTeam: boolean;
  /** A review state (APPROVED, CHANGES_REQUESTED, …) or REQUESTED if not reviewed yet. */
  state: string;
}

export interface StackEntry {
  /** 1 is the bottom of the stack (merges first). */
  position: number;
  number: number;
  title: string;
  url: string;
  state: PrState;
  isDraft: boolean;
  headRefName: string;
  baseRefName: string;
  review: ReviewDecision | null;
  ci: CiState | null;
  checks: CheckSummary | null;
  reviewers: Reviewer[];
  mergeable: Mergeable;
  queue: { position: number; state: string } | null;
  /**
   * Commits on the PR's base branch that its head branch doesn't have.
   * > 0 means the PR needs a rebase. null when not checked or unavailable.
   */
  behindBy: number | null;
}

export interface StackData {
  owner: string;
  repo: string;
  stackNumber: number;
  size: number;
  baseRefName: string;
  /** Ordered bottom (position 1) to top. */
  entries: StackEntry[];
  /** True if the stack had more entries than one page returned. */
  truncated: boolean;
  /**
   * "ok": behindBy was checked for every open PR.
   * "unavailable": the check failed, usually because the token lacks Contents: read.
   */
  rebaseCheck: "ok" | "unavailable";
  fetchedAt: number;
}

export type ApiErrorKind =
  | "no-token"
  | "bad-token"
  | "rate-limited"
  | "no-access"
  | "network"
  | "unknown";

export interface ApiError {
  kind: ApiErrorKind;
  message: string;
  /** Epoch ms when the rate limit resets, if known. */
  resetAt?: number;
}

/** stack is null when the PR is not part of a stack. */
export type StackResult =
  | { ok: true; stack: StackData | null }
  | { ok: false; error: ApiError };

export type TestTokenResult =
  | { ok: true; login: string; remaining: number }
  | { ok: false; error: ApiError };

export type Request =
  | { type: "getStack"; owner: string; repo: string; number: number; force?: boolean }
  | { type: "testToken"; token?: string }
  | { type: "openOptions" };
