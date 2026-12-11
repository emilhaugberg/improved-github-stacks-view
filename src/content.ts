// Content script: on PR pages, ask the background worker for the stack and
// show the panel below the PR header. Follows GitHub's client-side navigation.
// It never sees the token and never throws into the page.

import { Mounter } from "./mount";
import { StackPanel } from "./panel";
import type { StackResult } from "./types";

const LOG = "[stacks-view]";
const PR_PATH = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/|$)/;

interface PrRef {
  owner: string;
  repo: string;
  number: number;
}

function currentPr(): PrRef | null {
  const m = PR_PATH.exec(location.pathname);
  if (!m) return null;
  return { owner: m[1]!, repo: m[2]!, number: Number(m[3]) };
}

let stopped = false;
let requestSeq = 0;

const panel = new StackPanel({
  onRefresh: () => void load(true),
  onOpenOptions: () => void send({ type: "openOptions" }),
});
const mounter = new Mounter(panel.host);

/** sendMessage that detects a reloaded/removed extension and shuts down quietly. */
async function send<T>(msg: unknown): Promise<T | undefined> {
  if (stopped || !chrome.runtime?.id) {
    shutdown();
    return undefined;
  }
  try {
    return (await chrome.runtime.sendMessage(msg)) as T;
  } catch (e) {
    if (String(e).includes("Extension context invalidated")) shutdown();
    else console.warn(LOG, "could not reach the background worker", e);
    return undefined;
  }
}

function shutdown(): void {
  if (stopped) return;
  stopped = true;
  mounter.destroy();
}

async function load(force = false): Promise<void> {
  if (stopped) return;
  const pr = currentPr();
  const seq = ++requestSeq;
  if (!pr) {
    mounter.hide();
    return;
  }

  if (force) panel.setRefreshing(true);
  const result = await send<StackResult>({ type: "getStack", ...pr, force });
  if (seq !== requestSeq) return; // a newer navigation or refresh superseded this one
  panel.setRefreshing(false);
  if (!result) return;

  try {
    if (!result.ok) {
      console.warn(LOG, `error (${result.error.kind}): ${result.error.message}`);
      panel.renderError(result.error);
      mounter.show();
    } else if (!result.stack) {
      mounter.hide();
    } else {
      panel.renderStack(result.stack, pr.number);
      mounter.show();
    }
  } catch (e) {
    console.warn(LOG, "failed to render the panel; hiding it", e);
    mounter.hide();
  }
}

// github.com is a single-page app: listen to every navigation signal it gives,
// plus a cheap URL poll as a fallback in case those change.
function watchNavigation(): void {
  let lastPath = location.pathname;
  const onMaybeNavigated = () => {
    if (location.pathname === lastPath) return;
    lastPath = location.pathname;
    void load();
  };

  document.addEventListener("turbo:load", onMaybeNavigated);
  window.addEventListener("popstate", onMaybeNavigated);
  const nav = (window as { navigation?: EventTarget }).navigation;
  nav?.addEventListener("navigatesuccess", onMaybeNavigated);

  const poll = setInterval(() => {
    if (stopped) {
      clearInterval(poll);
      return;
    }
    onMaybeNavigated();
    mounter.recheck();
  }, 1000);

  // Coming back to a tab: reload if the cache has expired (the background
  // worker serves fresh data from its cache without an API call).
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && currentPr()) void load();
  });

  void load();
}

try {
  watchNavigation();
} catch (e) {
  console.warn(LOG, "failed to start; stack overview disabled", e);
}
