// Options page: save, test and remove the GitHub token.

import type { TestTokenResult } from "./types";

const input = document.getElementById("token") as HTMLInputElement;
const status = document.getElementById("status") as HTMLDivElement;
const show = document.getElementById("show") as HTMLInputElement;

function setStatus(text: string, kind: "ok" | "err" | "" = ""): void {
  status.textContent = text;
  status.className = kind;
}

async function load(): Promise<void> {
  const { token } = await chrome.storage.local.get("token");
  if (typeof token === "string" && token) {
    input.value = token;
    setStatus("A token is saved.");
  } else {
    setStatus("No token saved yet.");
  }
}

async function test(token?: string): Promise<boolean> {
  setStatus("Testing…");
  const res: TestTokenResult = await chrome.runtime.sendMessage({ type: "testToken", token });
  if (res.ok) {
    setStatus(`Works: signed in as ${res.login} (${res.remaining} API points left this hour).`, "ok");
    return true;
  }
  setStatus(`Token test failed: ${res.error.message}`, "err");
  return false;
}

document.getElementById("save")!.addEventListener("click", async () => {
  const token = input.value.trim();
  if (!token) {
    setStatus("Enter a token first.", "err");
    return;
  }
  await chrome.storage.local.set({ token });
  if (await test(token)) setStatus(status.textContent + " Saved.", "ok");
  else setStatus(status.textContent + " (Saved anyway.)", "err");
});

document.getElementById("test")!.addEventListener("click", () => {
  void test(input.value.trim() || undefined);
});

document.getElementById("clear")!.addEventListener("click", async () => {
  await chrome.storage.local.remove("token");
  input.value = "";
  setStatus("Token removed.");
});

show.addEventListener("change", () => {
  input.type = show.checked ? "text" : "password";
});

void load();
