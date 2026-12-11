// Renders the stack overview into a shadow root (isolated from GitHub's CSS).
// All text goes through textContent, never innerHTML.

import { HoverCard } from "./hovercard";
import css from "./panel.css";
import type { ApiError, StackData, StackEntry } from "./types";

const COLLAPSED_KEY = "stacks-view:collapsed";

type Child = Node | string | null | undefined | false;

function h(
  tag: string,
  attrs: Record<string, string | undefined> = {},
  ...children: Child[]
): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined) el.setAttribute(k, v);
  for (const c of children) if (c) el.append(c);
  return el;
}

export interface PanelHandlers {
  onRefresh: () => void;
  onOpenOptions: () => void;
}

export class StackPanel {
  readonly host: HTMLElement;
  private readonly container: HTMLElement;
  private collapsed: boolean;
  private refreshBtn: HTMLElement | null = null;
  private readonly card: HoverCard;

  constructor(private readonly handlers: PanelHandlers) {
    this.host = document.createElement("div");
    this.host.id = "stacks-view-panel";
    const root = this.host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = css;
    this.container = h("section", { class: "panel", "aria-label": "Stack overview" });
    root.append(style, this.container);
    this.card = new HoverCard(root);
    this.collapsed = readCollapsed();
  }

  setRefreshing(busy: boolean): void {
    this.refreshBtn?.classList.toggle("busy", busy);
  }

  renderStack(stack: StackData, current: number): void {
    this.card.hide();
    const entries = [...stack.entries].reverse(); // top of the stack first

    const head = h(
      "div",
      { class: "head" },
      this.toggleButton(),
      h(
        "a",
        { class: "title", href: stackUrl(stack), title: "Open the stack on GitHub" },
        `Stack #${stack.stackNumber}`,
      ),
      h("span", { class: "meta" }, `· ${stack.size} PRs → ${stack.baseRefName}`),
      h("span", { class: "summary" }, summarize(stack.entries)),
      this.refreshButton(stack.fetchedAt),
    );

    const rows = h("ol", { class: "rows" });
    const startHere = reviewStart(stack);
    for (const e of entries) {
      rows.append(renderRow(e, e.number === current, e.number === startHere, stack, this.card));
    }
    rows.append(
      h(
        "li",
        { class: "row base-row" },
        h("span", { class: "base-dot" }, "○"),
        h("span", { class: "branch" }, stack.baseRefName),
      ),
    );

    const notes: string[] = [];
    if (stack.rebaseCheck === "unavailable") {
      notes.push("Needs-rebase check unavailable: the token may lack Contents: read.");
    }
    if (stack.truncated) notes.push("Only the first 100 PRs of this stack are shown.");

    this.container.replaceChildren(head, rows);
    if (notes.length) this.container.append(h("div", { class: "note" }, notes.join(" ")));
    this.applyCollapsed();
  }

  renderError(error: ApiError): void {
    this.card.hide();
    const actions: Node[] = [];
    if (error.kind === "no-token" || error.kind === "bad-token" || error.kind === "no-access") {
      actions.push(button("Open options", () => this.handlers.onOpenOptions()));
    }
    if (error.kind !== "no-token") {
      actions.push(button("Retry", () => this.handlers.onRefresh()));
    }

    this.collapsed = false; // errors are never hidden by a collapsed panel
    this.refreshBtn = null;
    this.container.replaceChildren(
      h(
        "div",
        { class: "head" },
        h("span", { class: "title" }, "Stack overview"),
      ),
      h("div", { class: "error" }, h("span", { class: "msg" }, errorText(error)), ...actions),
    );
    this.applyCollapsed();
  }

  private toggleButton(): HTMLElement {
    const btn = h(
      "button",
      { class: "icon-btn", type: "button", "aria-label": "Collapse or expand stack overview" },
      h("span", { class: "chev" }, "▾"),
    );
    btn.addEventListener("click", () => {
      this.collapsed = !this.collapsed;
      writeCollapsed(this.collapsed);
      this.applyCollapsed();
    });
    return btn;
  }

  private refreshButton(fetchedAt: number): HTMLElement {
    const time = new Date(fetchedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const btn = h(
      "button",
      {
        class: "icon-btn refresh",
        type: "button",
        title: `Updated ${time}. Click to refresh.`,
        "aria-label": "Refresh stack",
      },
      h("span", { class: "spin" }, "↻"),
    );
    btn.addEventListener("click", () => this.handlers.onRefresh());
    this.refreshBtn = btn;
    return btn;
  }

  private applyCollapsed(): void {
    this.container.classList.toggle("collapsed", this.collapsed);
    const toggle = this.container.querySelector(".head .icon-btn");
    toggle?.setAttribute("aria-expanded", String(!this.collapsed));
  }
}

function renderRow(
  e: StackEntry,
  isCurrent: boolean,
  isReviewStart: boolean,
  stack: StackData,
  card: HoverCard,
): HTMLElement {
  const done = e.state !== "OPEN";
  const cls = ["row", isCurrent && "current", done && "done"].filter(Boolean).join(" ");

  const link = h(
    "a",
    { href: e.url, title: `#${e.number} ${e.title}` },
    h("span", { class: "num" }, `#${e.number}`),
    h("span", { class: "t" }, e.title),
  );

  return h(
    "li",
    { class: cls, "aria-current": isCurrent ? "page" : undefined },
    h("span", { class: "pos" }, String(e.position)),
    statePill(e),
    h("span", { class: "pr" }, isReviewStart && reviewStartBadge(card), link),
    done ? h("span") : ciCell(e, card),
    done ? h("span") : reviewCell(e, card),
    done ? h("span") : warningCell(e, stack, card),
  );
}

function statePill(e: StackEntry): HTMLElement {
  if (e.state === "MERGED") return h("span", { class: "pill state merged" }, "Merged");
  if (e.state === "CLOSED") return h("span", { class: "pill state closed" }, "Closed");
  if (e.queue) {
    return h(
      "span",
      { class: "pill state queued", title: `Merge queue: ${e.queue.state.toLowerCase()}` },
      `Queued #${e.queue.position}`,
    );
  }
  if (e.isDraft) return h("span", { class: "pill state draft" }, "Draft");
  return h("span", { class: "pill state open" }, "Open");
}

function ciCell(e: StackEntry, card: HoverCard): HTMLElement {
  const c = e.checks?.counts;
  let cell: HTMLElement;
  switch (e.ci) {
    case "SUCCESS":
      cell = h("span", { class: "cell ok" }, "✓ CI");
      break;
    case "FAILURE":
    case "ERROR":
      cell = h("span", { class: "cell bad" }, c?.failed ? `✗ ${c.failed} failed` : "✗ CI");
      break;
    case "PENDING":
    case "EXPECTED":
      cell = h("span", { class: "cell wait" }, c?.pending ? `● ${c.pending} pending` : "● CI");
      break;
    default:
      return h("span", { class: "cell muted" }, "– no CI");
  }
  card.attach(cell, () => checksCard(e));
  return cell;
}

const MAX_CHECKS = 8;

function checksCard(e: StackEntry): Node {
  const s = e.checks;
  const box = h("div");
  if (!s) {
    box.append(h("div", { class: "card-title" }, "No check details available"));
    return box;
  }
  const title = h("div", { class: "card-title" }, `${s.total} check${s.total === 1 ? "" : "s"}`);
  const parts: [number, string, string][] = [
    [s.counts.failed, "failed", "bad"],
    [s.counts.pending, "pending", "wait"],
    [s.counts.passed, "passed", "ok"],
    [s.counts.skipped, "skipped", "muted"],
  ];
  for (const [n, label, cls] of parts) {
    if (n) title.append(" · ", h("span", { class: cls }, `${n} ${label}`));
  }
  box.append(title);

  const groups = [
    ["failed", "Failing", "✗", "bad"],
    ["pending", "Pending", "●", "wait"],
  ] as const;
  for (const [bucket, heading, glyph, cls] of groups) {
    const items = s.items.filter((i) => i.bucket === bucket);
    if (items.length === 0) continue;
    const list = h("ul");
    for (const item of items.slice(0, MAX_CHECKS)) {
      const label = h("span", {}, h("span", { class: cls }, `${glyph} `), item.name);
      list.append(
        h(
          "li",
          {},
          item.url ? h("a", { href: item.url, target: "_blank", rel: "noreferrer" }, label) : label,
        ),
      );
    }
    if (items.length > MAX_CHECKS) {
      list.append(h("li", { class: "muted" }, `+${items.length - MAX_CHECKS} more`));
    }
    box.append(h("div", { class: "card-heading" }, heading), list);
  }
  if (s.counts.failed === 0 && s.counts.pending === 0) {
    box.append(h("div", { class: "ok" }, "All checks passed"));
  }

  box.append(h("a", { class: "card-link", href: `${e.url}/checks` }, "View all checks →"));
  return box;
}

function reviewCell(e: StackEntry, card: HoverCard): HTMLElement {
  let cell: HTMLElement;
  switch (e.review) {
    case "APPROVED":
      cell = h("span", { class: "cell ok" }, "✓ Approved");
      break;
    case "CHANGES_REQUESTED":
      cell = h("span", { class: "cell bad" }, "✗ Changes requested");
      break;
    case "REVIEW_REQUIRED":
      cell = h("span", { class: "cell muted" }, "Review required");
      break;
    default:
      cell = h("span", { class: "cell muted" }, "–");
  }
  card.attach(cell, () => reviewersCard(e));
  return cell;
}

const REVIEW_GROUPS: [state: string, heading: string, glyph: string, cls: string][] = [
  ["CHANGES_REQUESTED", "Changes requested", "✗", "bad"],
  ["APPROVED", "Approved", "✓", "ok"],
  ["COMMENTED", "Commented", "•", "muted"],
  ["DISMISSED", "Dismissed", "–", "muted"],
  ["REQUESTED", "Awaiting review", "○", "wait"],
];

function reviewersCard(e: StackEntry): Node {
  const box = h("div");
  if (e.reviewers.length === 0) {
    box.append(h("div", { class: "muted" }, "No reviews or review requests"));
    return box;
  }
  const known = new Set(REVIEW_GROUPS.map(([s]) => s));
  for (const [state, heading, glyph, cls] of REVIEW_GROUPS) {
    const people = e.reviewers.filter(
      (r) => r.state === state || (state === "COMMENTED" && !known.has(r.state)),
    );
    if (people.length === 0) continue;
    const list = h("ul");
    for (const r of people) {
      list.append(
        h("li", {}, h("span", { class: cls }, `${glyph} `), r.isTeam ? `${r.name} (team)` : r.name),
      );
    }
    box.append(h("div", { class: "card-heading" }, heading), list);
  }
  return box;
}

function warningCell(e: StackEntry, stack: StackData, card: HoverCard): HTMLElement {
  const parts: { text: string; detail: string }[] = [];
  if (e.mergeable === "CONFLICTING") {
    parts.push({ text: "⚠ Conflicts", detail: `Has merge conflicts with ${e.baseRefName}.` });
  }
  if (e.behindBy && e.behindBy > 0) {
    const below = prBelow(e, stack);
    const base = below ? `#${below} (${e.baseRefName})` : e.baseRefName;
    parts.push({
      text: "⚠ Needs rebase",
      detail: `${e.behindBy} commit${e.behindBy === 1 ? "" : "s"} behind ${base}.`,
    });
  }
  if (parts.length === 0) return h("span");
  const cell = h("span", { class: "cell wait" }, parts.map((p) => p.text).join(" · "));
  card.attach(cell, () => {
    const box = h("div");
    for (const p of parts) box.append(h("div", {}, p.detail));
    if (e.behindBy && e.behindBy > 0) {
      box.append(h("div", { class: "muted card-hint" }, "Fix with: gh stack rebase"));
    }
    return box;
  });
  return cell;
}

/**
 * The lowest open PR that isn't approved yet: where a reviewer should start,
 * so each review builds on approved code. Drafts and queued PRs are skipped.
 */
function reviewStart(stack: StackData): number | undefined {
  return stack.entries.find(
    (e) => e.state === "OPEN" && !e.isDraft && !e.queue && e.review !== "APPROVED",
  )?.number;
}

function reviewStartBadge(card: HoverCard): HTMLElement {
  const badge = h("span", { class: "start" }, "▸ Review next");
  card.attach(badge, () =>
    h(
      "div",
      {},
      h("div", { class: "card-title" }, "Start reviewing here"),
      h(
        "div",
        {},
        "The lowest PR in the stack that isn't approved yet. Everything below it is approved, merged, closed or queued (drafts are skipped).",
      ),
    ),
  );
  return badge;
}

/** GitHub's web page for the stack. */
function stackUrl(stack: StackData): string {
  return `https://github.com/${stack.owner}/${stack.repo}/stack/${stack.stackNumber}`;
}

/** Number of the PR whose head branch this PR targets, if it's in the stack. */
function prBelow(e: StackEntry, stack: StackData): number | undefined {
  return stack.entries.find((x) => x.headRefName === e.baseRefName)?.number;
}

export function isReady(e: StackEntry): boolean {
  return (
    e.state === "OPEN" &&
    !e.isDraft &&
    !e.queue &&
    (e.ci === "SUCCESS" || e.ci === null) &&
    e.review === "APPROVED" &&
    !(e.behindBy && e.behindBy > 0) &&
    e.mergeable !== "CONFLICTING"
  );
}

function summarize(entries: StackEntry[]): string {
  const merged = entries.filter((e) => e.state === "MERGED").length;
  const queued = entries.filter((e) => e.state === "OPEN" && e.queue).length;
  const ready = entries.filter(isReady).length;
  const notReady = entries.filter((e) => e.state === "OPEN" && !e.queue && !isReady(e)).length;
  const closed = entries.filter((e) => e.state === "CLOSED").length;
  return [
    merged && `${merged} merged`,
    queued && `${queued} queued`,
    ready && `${ready} ready`,
    notReady && `${notReady} not ready`,
    closed && `${closed} closed`,
  ]
    .filter(Boolean)
    .join(" · ");
}

function errorText(error: ApiError): string {
  switch (error.kind) {
    case "no-token":
      return "Add a GitHub token in the extension options to see this PR's stack.";
    case "rate-limited": {
      if (!error.resetAt) return "GitHub API rate limit reached. Try again later.";
      const at = new Date(error.resetAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      return `GitHub API rate limit reached. It resets at ${at}.`;
    }
    case "no-access":
      return `${error.message} If the org uses SSO, the token must be authorized for it.`;
    default:
      return error.message;
  }
}

function button(label: string, onClick: () => void): HTMLElement {
  const b = h("button", { class: "btn", type: "button" }, label);
  b.addEventListener("click", onClick);
  return b;
}

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

function writeCollapsed(value: boolean): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, value ? "1" : "0");
  } catch {
    // Storage blocked: collapse still works for this page view.
  }
}
