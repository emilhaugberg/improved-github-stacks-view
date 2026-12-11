# Improved GitHub Stacks View

A Chrome extension that shows a GitHub [native stack](https://github.com/github/gh-stack)
as one overview on every pull request page in the stack.

For each PR in the stack it shows:

- its position and state: open, draft, queued, merged or closed
- CI status, with the failing and pending checks on hover
- review status, with who approved, who requested changes and who is still requested on hover
- warnings for merge conflicts and "needs rebase" (the PR's branch is behind the branch below it)
- a **▸ Review next** marker on the lowest PR that isn't approved yet, so reviewers know where to start

The current PR is highlighted. Click **Stack #N** to open the stack page on GitHub.

## Install

Requires Node.js 20 or later and Chrome (or another Chromium browser).

```sh
git clone <this repo>
cd improved-github-stacks-view
npm ci
npm run build
```

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and pick the `dist/` folder.
3. The options page opens when you click the extension's toolbar icon. Add a token there (see below).

To update: `git pull && npm run build`, then click the reload icon on the extension in
`chrome://extensions` and reload your GitHub tabs.

## Token

The extension calls the GitHub API with a personal access token that you create.
A **fine-grained, read-only** token is recommended:

1. Go to [Settings → Developer settings → Fine-grained tokens](https://github.com/settings/personal-access-tokens/new).
2. **Resource owner:** the organization that owns your repos. The org may need to approve the token.
3. **Repository access:** all repositories, or only the ones where you use stacks.
4. **Repository permissions** (all read-only):

   | Permission      | Used for                                             |
   | --------------- | ---------------------------------------------------- |
   | Pull requests   | The stack, PR states and reviews                     |
   | Commit statuses | CI status from commit statuses                       |
   | Checks          | CI status from check runs (if offered)               |
   | Contents        | The "needs rebase" check (optional; works without it) |
   | Metadata        | Required by GitHub for every token                   |

5. Paste the token on the extension's options page, then click **Save**. **Test token** checks that it works.

A classic token also works, but it needs the `repo` scope, which grants write access to
everything you can reach. If your org uses SAML SSO, authorize the token for the org as well.

### Where the token goes

- It is stored only in `chrome.storage.local` in your browser.
- Only the extension's background service worker reads it, and it only sends it to `api.github.com`.
  The script running on github.com pages never sees it.
- The extension only reads data. It never changes anything on GitHub.

## How it works

- One GraphQL query fetches the stack and every PR's state, reviews and checks.
  A second query compares each PR's branch with its base for the "needs rebase" warning.
- Results are cached for 60 seconds per stack. The refresh button in the panel bypasses the cache.
- The panel follows GitHub's page navigation and theme (light/dark).
- If GitHub changes its page layout and the panel can't find where to attach, it is simply not shown
  (with a warning in the console). It never breaks the page.

## Development

```sh
npm run watch      # rebuild on change
npm run typecheck  # tsc --noEmit
```

Sources are in `src/` (TypeScript, bundled with esbuild, no framework). `static/` holds the manifest
and the options page, and is copied into `dist/` on build.

| File            | What it does                                           |
| --------------- | ------------------------------------------------------ |
| `background.ts` | Service worker: holds the token, calls the API, caches |
| `stack.ts`      | The GraphQL queries and mapping                        |
| `api.ts`        | GraphQL client and error classification                |
| `content.ts`    | Runs on PR pages: detects the PR, requests the stack   |
| `mount.ts`      | Finds where to put the panel and keeps it there        |
| `panel.ts`      | Renders the panel (shadow DOM)                         |
| `hovercard.ts`  | The hover cards                                        |
| `options.ts`    | The options page                                       |
