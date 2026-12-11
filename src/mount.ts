// Keeps one host element mounted below the PR header. GitHub's React app may
// re-render the header and drop our node, so a MutationObserver puts it back.
// If no known mount point exists, the panel is just not shown (with one warning).

const LOG = "[stacks-view]";

interface Spot {
  name: string;
  parent: Node;
  before: Node | null;
}

/** Insert after `el`, i.e. as its next sibling. */
function after(name: string, el: Element | null | undefined): Spot | null {
  if (!el?.parentNode) return null;
  return { name, parent: el.parentNode, before: el.nextSibling };
}

/**
 * First match that is rendered. During client-side navigation GitHub can keep
 * the previous page in the DOM (hidden) next to the new one; the hidden copy
 * must not win, or the panel ends up mounted somewhere invisible.
 */
function firstVisible(selector: string): Element | null {
  for (const el of document.querySelectorAll(selector)) {
    if (el.checkVisibility()) return el;
  }
  return null;
}

// Tried in order. Each targets a different layer, so one GitHub DOM change
// is unlikely to break all of them.
const STRATEGIES: (() => Spot | null)[] = [
  // Current React PR page: the header region wrapping title + tab bar.
  () =>
    after(
      "pr-header-region",
      firstVisible('[data-telemetry-action="pull_requests.header.region"]'),
    ),
  // Same page, found via the tab bar instead.
  () =>
    after(
      "pr-tabs-page-header",
      firstVisible('nav[aria-label="Pull request navigation"]')?.closest(
        '[data-component="PageHeader"]',
      ),
    ),
  // Older server-rendered PR page.
  () => after("classic-header", firstVisible("#partial-discussion-header")),
];

export function findMountPoint(): Spot | null {
  for (const find of STRATEGIES) {
    try {
      const spot = find();
      if (spot) return spot;
    } catch {
      // A broken strategy must never break the page; try the next one.
    }
  }
  return null;
}

/**
 * First matching element that is actually laid out (non-zero size). Searches
 * the PR header region first, so hidden copies (e.g. the sticky header) lose.
 */
function visibleRect(selector: string): DOMRect | null {
  const region = document.querySelector('[data-telemetry-action="pull_requests.header.region"]');
  const scopes: ParentNode[] = region ? [region, document] : [document];
  for (const scope of scopes) {
    for (const el of scope.querySelectorAll(selector)) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return r;
    }
  }
  return null;
}

const GIVE_UP_MS = 8000;

export class Mounter {
  private wanted = false;
  private observer: MutationObserver | null = null;
  private scheduled = false;
  private warned = false;
  private warnTimer: ReturnType<typeof setTimeout> | undefined;
  private lastSpot = "";

  constructor(private readonly host: HTMLElement) {}

  show(): void {
    if (!this.wanted) {
      this.wanted = true;
      this.warned = false;
      clearTimeout(this.warnTimer);
      this.warnTimer = setTimeout(() => this.warnIfMissing(), GIVE_UP_MS);
    }
    this.observe();
    this.ensure();
    this.align();
  }

  /** Safety net for the content script's poll: re-mount if the panel got lost. */
  recheck(): void {
    this.schedule();
  }

  hide(): void {
    this.wanted = false;
    clearTimeout(this.warnTimer);
    this.host.remove();
  }

  destroy(): void {
    this.hide();
    this.observer?.disconnect();
    this.observer = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  private observe(): void {
    if (this.observer) return;
    this.observer = new MutationObserver(() => this.schedule());
    // Not document.body: Turbo navigations replace <body> with a new element,
    // which would leave the observer watching a detached tree forever.
    this.observer.observe(document.documentElement, { childList: true, subtree: true });
    // Re-align whenever the layout width changes (window resize, sidebar
    // toggles, late font/layout shifts after the first mount).
    let pending = false;
    this.resizeObserver = new ResizeObserver(() => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        this.align();
      });
    });
    this.resizeObserver.observe(document.documentElement);
  }

  private resizeObserver: ResizeObserver | null = null;
  private lastAlign = "";

  /**
   * The header region spans the full width, but GitHub's title, tabs and
   * content sit in a centered column. Inset the panel to that column:
   * left edge = the tab bar (or title), right edge = the header's action
   * buttons. Falls back to full width if those can't be measured.
   */
  private align(): void {
    if (!this.wanted || !this.host.isConnected) return;
    let ml: number | null = null;
    let mr: number | null = null;
    try {
      const parent = this.host.parentElement;
      if (parent) {
        // Margins apply inside the parent's padding, so measure from its content box.
        const outer = parent.getBoundingClientRect();
        const cs = getComputedStyle(parent);
        const padL = parseFloat(cs.paddingLeft) || 0;
        const padR = parseFloat(cs.paddingRight) || 0;
        const p = {
          left: outer.left + padL,
          right: outer.right - padR,
          width: outer.width - padL - padR,
        };
        const left =
          visibleRect('nav[aria-label="Pull request navigation"]') ??
          visibleRect('[data-component="PageHeader"] h1');
        const right = visibleRect('[data-component="PH_Actions"]');
        // Ignore nonsense values (elements hidden, or laid out elsewhere).
        const sane = (m: number) => m > 0 && m < p.width / 3;
        if (left && sane(left.left - p.left)) {
          ml = Math.round(left.left - p.left);
          mr = right && sane(p.right - right.right) ? Math.round(p.right - right.right) : ml;
        }
        const desc =
          `parent ${Math.round(p.left)}–${Math.round(p.right)}, ` +
          `left edge ${left ? Math.round(left.left) : "?"}, right edge ${right ? Math.round(right.right) : "?"} ` +
          `→ margins ${ml ?? "-"}/${mr ?? "-"}`;
        if (desc !== this.lastAlign) {
          this.lastAlign = desc;
          console.debug(LOG, "align:", desc);
        }
      }
    } catch (e) {
      console.debug(LOG, "align failed", e);
    }
    this.host.style.marginLeft = ml === null ? "" : `${ml}px`;
    this.host.style.marginRight = mr === null ? "" : `${mr}px`;
  }

  /** Mounted and actually rendered (not inside a hidden, outgoing page). */
  private isShowing(): boolean {
    return this.host.isConnected && this.host.checkVisibility();
  }

  /** Real work at most once per frame, however many mutations arrive. */
  private schedule(): void {
    if (!this.wanted || this.scheduled) return;
    this.scheduled = true;
    requestAnimationFrame(() => {
      this.scheduled = false;
      this.ensure();
    });
  }

  private ensure(): void {
    if (!this.wanted || this.isShowing()) return;
    const spot = findMountPoint();
    if (!spot) return; // the observer retries as the page renders
    // Already there (and hidden for some other reason): don't churn.
    if (spot.parent === this.host.parentNode && spot.before === this.host) return;
    try {
      if (this.host.isConnected) console.debug(LOG, "panel was in a hidden page; moving it");
      spot.parent.insertBefore(this.host, spot.before);
      this.align();
      if (spot.name !== this.lastSpot) {
        this.lastSpot = spot.name;
        console.debug(LOG, `panel mounted via "${spot.name}"`);
      }
    } catch (e) {
      console.warn(LOG, "could not insert the panel", e);
    }
  }

  private warnIfMissing(): void {
    if (this.wanted && !this.host.isConnected && !this.warned) {
      this.warned = true;
      console.warn(
        LOG,
        "no mount point found on this page (GitHub's layout may have changed); panel not shown",
      );
    }
  }
}
