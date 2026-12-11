// Background service worker: the only place the token is read and the API is called.

import { getToken, graphql, toApiError } from "./api";
import { fetchStack } from "./stack";
import type { Request, StackData, StackResult, TestTokenResult } from "./types";

const CACHE_TTL_MS = 60_000;

// In-memory only: the worker may be stopped at any time, which just empties the cache.
const stacks = new Map<string, { data: StackData; at: number }>(); // "owner/repo#stack"
const prToStack = new Map<string, { stack: number | null; at: number }>(); // "owner/repo/pull/n"
const inFlight = new Map<string, Promise<StackResult>>();

const repoKey = (owner: string, repo: string) => `${owner}/${repo}`.toLowerCase();
const fresh = (at: number) => Date.now() - at < CACHE_TTL_MS;

async function getStack(owner: string, repo: string, number: number, force = false): Promise<StackResult> {
  const rk = repoKey(owner, repo);
  const prKey = `${rk}/pull/${number}`;

  if (!force) {
    const known = prToStack.get(prKey);
    if (known && fresh(known.at)) {
      if (known.stack === null) return { ok: true, stack: null };
      const cached = stacks.get(`${rk}#${known.stack}`);
      if (cached && fresh(cached.at)) return { ok: true, stack: cached.data };
    }
  }

  const pending = inFlight.get(prKey);
  if (pending) return pending;

  const run = (async (): Promise<StackResult> => {
    const token = await getToken();
    if (!token) {
      return {
        ok: false,
        error: { kind: "no-token", message: "No GitHub token set. Add one in the extension options." },
      };
    }
    try {
      const data = await fetchStack(token, owner, repo, number);
      const at = Date.now();
      if (!data) {
        prToStack.set(prKey, { stack: null, at });
        return { ok: true, stack: null };
      }
      stacks.set(`${rk}#${data.stackNumber}`, { data, at });
      for (const e of data.entries) {
        prToStack.set(`${rk}/pull/${e.number}`, { stack: data.stackNumber, at });
      }
      prToStack.set(prKey, { stack: data.stackNumber, at });
      console.info(`[stacks-view] fetched stack #${data.stackNumber} for ${owner}/${repo}#${number}`, data);
      return { ok: true, stack: data };
    } catch (e) {
      console.warn(`[stacks-view] failed to fetch stack for ${owner}/${repo}#${number}`, e);
      return { ok: false, error: toApiError(e) };
    }
  })();

  inFlight.set(prKey, run);
  try {
    return await run;
  } finally {
    inFlight.delete(prKey);
  }
}

async function testToken(candidate?: string): Promise<TestTokenResult> {
  const token = candidate?.trim() || (await getToken());
  if (!token) return { ok: false, error: { kind: "no-token", message: "No token entered." } };
  try {
    const { data } = await graphql<{ viewer: { login: string }; rateLimit: { remaining: number } }>(
      token,
      "query { viewer { login } rateLimit { remaining } }",
    );
    return { ok: true, login: data.viewer.login, remaining: data.rateLimit.remaining };
  } catch (e) {
    return { ok: false, error: toApiError(e) };
  }
}

chrome.runtime.onMessage.addListener((msg: Request, _sender, sendResponse) => {
  if (msg?.type === "getStack") {
    getStack(msg.owner, msg.repo, msg.number, msg.force).then(sendResponse);
    return true; // async response
  }
  if (msg?.type === "testToken") {
    testToken(msg.token).then(sendResponse);
    return true;
  }
  if (msg?.type === "openOptions") {
    // Web pages can't link to chrome-extension:// URLs, so the panel asks us.
    chrome.runtime.openOptionsPage();
    return false;
  }
  return false;
});

// A new or removed token invalidates everything fetched with the old one.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && "token" in changes) {
    stacks.clear();
    prToStack.clear();
  }
});

chrome.action.onClicked.addListener(() => {
  chrome.runtime.openOptionsPage();
});
