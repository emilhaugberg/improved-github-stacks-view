// One shared hover card for the panel. Uses the popover API so it renders in
// the top layer (not clipped by the panel's overflow), positioned under the
// trigger. Opens on hover or keyboard focus; stays open while the pointer is
// on the card so its links can be clicked.

const SHOW_DELAY_MS = 250;
const HIDE_DELAY_MS = 150;

export class HoverCard {
  private readonly el: HTMLElement;
  private showTimer: ReturnType<typeof setTimeout> | undefined;
  private hideTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(root: ShadowRoot) {
    this.el = document.createElement("div");
    this.el.className = "card";
    this.el.setAttribute("popover", "manual");
    this.el.setAttribute("role", "tooltip");
    this.el.id = "stacks-view-card";
    this.el.addEventListener("mouseenter", () => clearTimeout(this.hideTimer));
    this.el.addEventListener("mouseleave", () => this.scheduleHide());
    root.append(this.el);

    // A fixed-position card would drift away from its row on scroll.
    window.addEventListener("scroll", () => this.hide(), { capture: true, passive: true });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.hide();
    });
  }

  /** Make `trigger` open the card with the content from `build` (built lazily). */
  attach(trigger: HTMLElement, build: () => Node): void {
    trigger.classList.add("has-card");
    trigger.tabIndex = 0;
    trigger.setAttribute("aria-describedby", this.el.id);
    const open = (delay: number) => {
      clearTimeout(this.hideTimer);
      clearTimeout(this.showTimer);
      this.showTimer = setTimeout(() => this.show(trigger, build()), delay);
    };
    trigger.addEventListener("mouseenter", () => open(SHOW_DELAY_MS));
    trigger.addEventListener("focus", () => open(0));
    trigger.addEventListener("mouseleave", () => this.scheduleHide());
    trigger.addEventListener("blur", () => this.scheduleHide());
  }

  hide(): void {
    clearTimeout(this.showTimer);
    clearTimeout(this.hideTimer);
    try {
      if (this.el.matches(":popover-open")) this.el.hidePopover();
    } catch {
      // Not connected any more; nothing to hide.
    }
  }

  private scheduleHide(): void {
    clearTimeout(this.showTimer);
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => this.hide(), HIDE_DELAY_MS);
  }

  private show(trigger: HTMLElement, content: Node): void {
    if (!trigger.isConnected) return;
    this.el.replaceChildren(content);
    try {
      if (!this.el.matches(":popover-open")) this.el.showPopover();
    } catch {
      return;
    }
    // Below the trigger, kept inside the viewport; above it if there's no room.
    const t = trigger.getBoundingClientRect();
    const c = this.el.getBoundingClientRect();
    const margin = 8;
    const left = Math.min(Math.max(margin, t.left), window.innerWidth - c.width - margin);
    let top = t.bottom + 4;
    if (top + c.height > window.innerHeight - margin) top = Math.max(margin, t.top - c.height - 4);
    this.el.style.left = `${Math.round(left)}px`;
    this.el.style.top = `${Math.round(top)}px`;
  }
}
