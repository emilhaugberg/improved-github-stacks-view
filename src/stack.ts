// Fetches a native stack and the status of each PR in it.
// Call 1: the stack + every PR's status (one GraphQL query).
// Call 2: "behind base" for each open PR, used for "needs rebase".

import { classify, GitHubApiError, graphql, type GqlError } from "./api";
import type {
  CheckBucket,
  CheckItem,
  CheckSummary,
  CiState,
  Mergeable,
  Reviewer,
  PrState,
  ReviewDecision,
  StackData,
  StackEntry,
} from "./types";

const STACK_QUERY = `
query StackForPR($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number
      stack {
        number
        size
        baseRefName
        entries(first: 100) {
          pageInfo { hasNextPage }
          nodes {
            position
            pullRequest {
              number
              title
              url
              state
              isDraft
              headRefName
              baseRefName
              reviewDecision
              mergeable
              mergeQueueEntry { position state }
              latestOpinionatedReviews(first: 20) {
                nodes { state author { login } }
              }
              reviewRequests(first: 20) {
                nodes {
                  requestedReviewer {
                    __typename
                    ... on User { login }
                    ... on Team { name }
                    ... on Bot { login }
                    ... on Mannequin { login }
                  }
                }
              }
              statusCheckRollup {
                state
                contexts(first: 100) {
                  totalCount
                  checkRunCountsByState { state count }
                  statusContextCountsByState { state count }
                  nodes {
                    __typename
                    ... on CheckRun { name status conclusion detailsUrl }
                    ... on StatusContext { context state targetUrl }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}`;

interface RawPr {
  number: number;
  title: string;
  url: string;
  state: PrState;
  isDraft: boolean;
  headRefName: string;
  baseRefName: string;
  reviewDecision: ReviewDecision | null;
  mergeable: Mergeable;
  mergeQueueEntry: { position: number; state: string } | null;
  latestOpinionatedReviews: {
    nodes: ({ state: string; author: { login: string } | null } | null)[];
  } | null;
  reviewRequests: {
    nodes: ({
      requestedReviewer: { __typename: string; login?: string; name?: string } | null;
    } | null)[];
  } | null;
  statusCheckRollup: {
    state: CiState;
    contexts: {
      totalCount: number;
      checkRunCountsByState: { state: string; count: number }[] | null;
      statusContextCountsByState: { state: string; count: number }[] | null;
      nodes: (RawCheckRun | RawStatusContext | null)[];
    };
  } | null;
}

interface RawCheckRun {
  __typename: "CheckRun";
  name: string;
  status: string;
  conclusion: string | null;
  detailsUrl: string | null;
}

interface RawStatusContext {
  __typename: "StatusContext";
  context: string;
  state: string;
  targetUrl: string | null;
}

interface StackQueryData {
  repository: {
    pullRequest: {
      number: number;
      stack: {
        number: number;
        size: number;
        baseRefName: string;
        entries: {
          pageInfo: { hasNextPage: boolean };
          nodes: ({ position: number; pullRequest: RawPr | null } | null)[];
        };
      } | null;
    } | null;
  } | null;
}

/** Returns null when the PR is not part of a stack. */
export async function fetchStack(
  token: string,
  owner: string,
  repo: string,
  number: number,
): Promise<StackData | null> {
  const { data, errors } = await graphql<StackQueryData>(token, STACK_QUERY, {
    owner,
    name: repo,
    number,
  });

  const pr = data.repository?.pullRequest;
  if (!pr) {
    const first = errors[0];
    throw new GitHubApiError(
      first ? classify(first) : "no-access",
      `Can't read ${owner}/${repo}#${number}. Check that the token has access to this repository` +
        (first ? ` (${first.message})` : "."),
    );
  }

  if (!pr.stack) {
    // A null stack with an error on the stack field means "forbidden", not "no stack".
    const stackError = errors.find((e) => e.path?.includes("stack"));
    if (stackError) {
      throw new GitHubApiError(classify(stackError), `Can't read the stack: ${stackError.message}`);
    }
    return null;
  }

  const stack = pr.stack;
  const entries: StackEntry[] = [];
  for (const node of stack.entries.nodes) {
    if (!node?.pullRequest) {
      console.warn("[stacks-view] stack entry without a readable PR", node);
      continue;
    }
    const p = node.pullRequest;
    entries.push({
      position: node.position,
      number: p.number,
      title: p.title,
      url: p.url,
      state: p.state,
      isDraft: p.isDraft,
      headRefName: p.headRefName,
      baseRefName: p.baseRefName,
      review: p.reviewDecision,
      ci: p.statusCheckRollup?.state ?? null,
      checks: summarizeChecks(p.statusCheckRollup?.contexts),
      reviewers: collectReviewers(p),
      mergeable: p.mergeable,
      queue: p.mergeQueueEntry,
      behindBy: null,
    });
  }
  entries.sort((a, b) => a.position - b.position);

  const rebaseCheck = await fillBehindBy(token, owner, repo, entries);

  return {
    owner,
    repo,
    stackNumber: stack.number,
    size: stack.size,
    baseRefName: stack.baseRefName,
    entries,
    truncated: stack.entries.pageInfo.hasNextPage,
    rebaseCheck,
    fetchedAt: Date.now(),
  };
}

/**
 * Compares each open PR's base branch with its head branch, the same check
 * gh-stack does locally (`git merge-base --is-ancestor base head`).
 * Needs Contents: read. Failures degrade to "unavailable" instead of throwing,
 * except auth/rate-limit errors, which the caller should surface.
 */
async function fillBehindBy(
  token: string,
  owner: string,
  repo: string,
  entries: StackEntry[],
): Promise<"ok" | "unavailable"> {
  const open = entries.filter((e) => e.state === "OPEN");
  if (open.length === 0) return "ok";

  const params: string[] = ["$owner: String!", "$name: String!"];
  const fields: string[] = [];
  const variables: Record<string, unknown> = { owner, name: repo };
  open.forEach((e, i) => {
    params.push(`$b${i}: String!`, `$h${i}: String!`);
    fields.push(`c${i}: ref(qualifiedName: $b${i}) { compare(headRef: $h${i}) { behindBy } }`);
    variables[`b${i}`] = `refs/heads/${e.baseRefName}`;
    variables[`h${i}`] = e.headRefName;
  });
  const query = `query BehindBase(${params.join(", ")}) {
  repository(owner: $owner, name: $name) { ${fields.join("\n    ")} }
}`;

  type CompareData = {
    repository: Record<string, { compare: { behindBy: number } | null } | null> | null;
  };

  let data: CompareData;
  let errors: GqlError[];
  try {
    ({ data, errors } = await graphql<CompareData>(token, query, variables));
  } catch (e) {
    if (e instanceof GitHubApiError && (e.kind === "bad-token" || e.kind === "rate-limited")) {
      throw e;
    }
    console.warn("[stacks-view] rebase check failed; needs-rebase hidden", e);
    return "unavailable";
  }
  if (errors.length > 0) {
    console.warn("[stacks-view] rebase check returned errors (token may lack Contents: read)", errors);
  }

  // A single null (e.g. a deleted base branch) just leaves that PR unchecked.
  // Errors with nothing checked means the check as a whole didn't work.
  let anyChecked = false;
  open.forEach((e, i) => {
    const behindBy = data.repository?.[`c${i}`]?.compare?.behindBy;
    if (typeof behindBy === "number") {
      e.behindBy = behindBy;
      anyChecked = true;
    }
  });
  return errors.length > 0 && !anyChecked ? "unavailable" : "ok";
}

const RUN_BUCKET: Record<string, CheckBucket> = {
  SUCCESS: "passed",
  COMPLETED: "passed",
  SKIPPED: "skipped",
  NEUTRAL: "skipped",
  FAILURE: "failed",
  TIMED_OUT: "failed",
  CANCELLED: "failed",
  STARTUP_FAILURE: "failed",
  ACTION_REQUIRED: "failed",
  IN_PROGRESS: "pending",
  PENDING: "pending",
  QUEUED: "pending",
  WAITING: "pending",
  REQUESTED: "pending",
  STALE: "pending",
};

const STATUS_BUCKET: Record<string, CheckBucket> = {
  SUCCESS: "passed",
  FAILURE: "failed",
  ERROR: "failed",
  PENDING: "pending",
  EXPECTED: "pending",
};

function summarizeChecks(
  contexts: NonNullable<RawPr["statusCheckRollup"]>["contexts"] | undefined,
): CheckSummary | null {
  if (!contexts || contexts.totalCount === 0) return null;

  // Counts come from the server-side aggregates, so they're complete even
  // when there are more than 100 checks.
  const counts: Record<CheckBucket, number> = { passed: 0, failed: 0, pending: 0, skipped: 0 };
  for (const { state, count } of contexts.checkRunCountsByState ?? []) {
    counts[RUN_BUCKET[state] ?? "pending"] += count;
  }
  for (const { state, count } of contexts.statusContextCountsByState ?? []) {
    counts[STATUS_BUCKET[state] ?? "pending"] += count;
  }

  const items: CheckItem[] = [];
  for (const n of contexts.nodes) {
    if (!n) continue;
    const item: CheckItem =
      n.__typename === "CheckRun"
        ? {
            name: n.name,
            bucket: n.status === "COMPLETED" ? (RUN_BUCKET[n.conclusion ?? "COMPLETED"] ?? "pending") : "pending",
            url: n.detailsUrl,
          }
        : { name: n.context, bucket: STATUS_BUCKET[n.state] ?? "pending", url: n.targetUrl };
    if (item.bucket === "failed" || item.bucket === "pending") items.push(item);
  }
  items.sort((a, b) => (a.bucket === b.bucket ? a.name.localeCompare(b.name) : a.bucket === "failed" ? -1 : 1));

  return { total: contexts.totalCount, counts, items };
}

function collectReviewers(p: RawPr): Reviewer[] {
  const reviewers: Reviewer[] = [];
  const seen = new Set<string>();
  for (const r of p.latestOpinionatedReviews?.nodes ?? []) {
    const login = r?.author?.login;
    if (!r || !login || seen.has(login)) continue;
    seen.add(login);
    reviewers.push({ name: login, isTeam: false, state: r.state });
  }
  for (const req of p.reviewRequests?.nodes ?? []) {
    const who = req?.requestedReviewer;
    const name = who?.login ?? who?.name;
    if (!who || !name || seen.has(name)) continue;
    seen.add(name);
    reviewers.push({ name, isTeam: who.__typename === "Team", state: "REQUESTED" });
  }
  return reviewers;
}
