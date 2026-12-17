# ADR-022: Web app v2: data flow, loading on demand and the performance budgets

- Status: accepted
- Date: 2026-12-17

## Context

P7 builds the remaining screens of I.4 on the P0.5 tokens and primitives, adds the command palette,
shortcuts, dark mode and the tour, and puts the I.6 quality gates in place: stories for every state,
Playwright with visual snapshots in light and dark, axe, and the I.1 budgets (Lighthouse at 90 or
more, LCP at most 2 s, INP at most 200 ms, at most 200 KB of gzipped JavaScript in the app shell).
Meeting the budgets took more than the architecture in I.5 implies. This ADR records the decisions
and the measurements behind them, plus two engine changes the new screens needed.

## Decisions

**Screens read and write through the API.** I.5 has Server Components read through
`packages/services` and Server Actions for changes. The web app calls the Hono API instead: server
components forward the visitor's cookies, client components fetch `/v1/*` through the same-origin
rewrite, and TanStack Query caches the lists. The browser, CI tokens and the OpenAPI document share
one contract, and permissions and RLS are enforced in one place (ADR-021).

**Live data is server-sent events over one bus.** Review traces stream from `/v1/reviews/stream`.
Workspace events (a review stored, a change moved) stream from `/v1/events/stream`, and open screens
refresh the queries they affect. The bus is in memory for one API process and Valkey pub/sub across
replicas (`VALKEY_URL`), one channel per workspace. Events carry ids and decisions, never code or
keys. The web app proxies both streams so the browser stays same-origin.

**The change screen opens the stored review.** Opening a reviewed change shows its newest stored
review instead of spending an AI run on every visit, also when the demo persona changes. "Run again"
starts a new review. A review whose client goes away is cancelled, answered with 499, not stored, and
its shared-quota reservation is given back (API test).

**State that can be linked lives in the URL.** The changes filters and saved views, and the selected
finding (`?finding=gate-0`), so a link opens a finding's evidence. A link to a finding the review
doesn't have opens nothing. The finding's address is written half a second after the selection
changes: nuqs writes on the leading edge by default, and the write makes Next's router restore its
state inside the click, about 30 ms at 4x CPU. A navigation drops a pending write.

**Heavy parts load when used.** Monaco, React Flow with ELK (from the `@triage/ui/graph` entry point,
with layout in a Web Worker), ECharts, the command palette (cmdk), the shortcut help and the auth
client are dynamic imports. The graph wrappers reserve the graph's height, so nothing moves when it
arrives. `@triage/ui` declares itself free of side effects apart from its CSS, so a page gets only the
components it imports. The dashboard's first-load scripts went from 328 KB gzipped to 193 KB, the
landing page's from 255 KB to 137 KB (Lighthouse, which counts a little more, reports 198 KB and
139 KB).

**Dialogs keep Radix, without its scroll lock.** Radix's overlay locks scrolling by measuring the
page while rendering, adding a stylesheet and setting an inherited variable on `<body>`, and its
modal layer sets `pointer-events: none` on `<body>`. Each of these restyles the whole page, the
stylesheet change without the browser's style cache, on every open and every close. At 4x CPU,
opening the palette took 384 ms and clicking a finding 301 ms. Two changes:

- `Backdrop` (in `@triage/ui`) replaces `Dialog.Overlay`: it covers the page and sets
  `overflow: hidden` on `<html>` only, and `scrollbar-gutter: stable` keeps the page from shifting.
- `body > * { pointer-events: auto }` in the tokens' base layer stops the pointer-events change at
  `<body>`'s children: 2 ms instead of 56 ms at 4x CPU. The backdrop is what keeps the page behind a
  dialog from being clicked.

After them, at 4x CPU: a finding's evidence opens in 133 ms, the palette in 103 ms, and closing a
dialog takes 50 to 79 ms. The selection also renders the screen's heavy panels only once: the verdict,
trace, diffs and blast radius are memoized, and the changes filter runs on a deferred query over rows
prepared once per load. What remains in opening the evidence is mostly Radix: its Presence reads the
computed style when the drawer mounts, and its focus scope focuses the close button, each forcing
style and layout (about 45 ms together at 4x CPU), and the first opening in a page runs code that
hasn't been compiled yet.

**The theme flips with one restyle.** The switch used to turn transitions off for every element while
it flipped. Only two or three controls on a screen have a colour transition, and switching the rule
off again cost a second full restyle (about 18 ms, 100 ms at 4x CPU). Now the theme attribute
changes alone, and those controls fade into the new colours.

**Fonts come through `next/font`, preloaded.** I.5 asks for fonts self-hosted through `next/font`.
The Fontsource CSS loaded alone made a fresh tab lay the page out in fallback fonts, looking each
fallback name up among the system's fonts, then lay it out again when Inter arrived: 887 ms of layout
at 4x CPU on the landing page. `app/fonts.ts` declares the Latin and Latin Extended files of Inter and
Roboto Mono under the family names the tokens use, and the two Latin files are preloaded (an HTTP
`Link` header). Layout fell to 339 ms, the second pass is gone, and the dashboard's layout shift went
from 0.049 to 0. Other scripts (Cyrillic, Greek, Vietnamese) render in the system fonts that follow in
the stack.

**Focus goes back where it was.** The palette, the shortcut help and the evidence drawer open from
keys and lists rather than from a `Dialog.Trigger`, so Radix had nowhere to return focus. A
`useReturnFocus` hook records the focused element on open and restores it on close.

**How the budgets are measured.**

- Lighthouse (`pnpm --filter @triage/web lighthouse`) runs the landing page and the dashboard, mobile
  and desktop, three times each against the production build, and keeps the median run by performance
  score. It records the spread and the machine's benchmark index: Lighthouse calibrates its 4x mobile
  CPU slowdown for a desktop-class machine (1,000 or more).
- INP has no lab number in Lighthouse, so `e2e/app/inp.spec.ts` reads the browser's Event Timing
  entries for real interactions (typing a filter, j and k, the palette, the theme, a finding's
  evidence) at 4x CPU, and fails above 200 ms. It waits for each interaction's frame before the next
  action: Playwright finds the next element by running a query in the page, which the browser would
  count against the interaction still waiting for its paint. The slowest interactions are the first
  opening of a finding's evidence (176 to 192 ms over five runs) and the first theme switch (168 to
  184 ms).
- axe (WCAG 2.2 AA tags) runs on every screen in both themes and on every Storybook story.

## Engine changes

**Nearby-state checking.** A release plan's later imports land on a state that differs from a parsed
one by a few files. `compareBetween` checks such a state against the parsed workspace it is near,
instead of parsing the whole system again (seconds and hundreds of megabytes per import on real code).

**Warm-up off the event loop.** `warmTarget` parses a system's code into the shared workspace at API
start, yielding between files, so the first visitor doesn't pay the parse and requests are served
meanwhile. On this machine QA's 1,976 files took 34 s and production's 1,913 took 19 s, parsed side
by side.

## Consequences

- The dashboard's first load is 2 KB under the 200 KB budget. The next dependency in the app shell
  has to replace something or load on demand.
- Every modal dialog needs a `Backdrop` (or another element covering the page): with the
  pointer-events rule, a modal without one would leave the page behind it clickable.
- The dashboard can't use the back/forward cache: it holds an open event stream, and its responses
  are `no-store`. Lighthouse lists it; it carries no score.
- Lighthouse and Playwright run locally, not yet in GitHub Actions: the app needs the ingested
  landscape data (`data/`), which isn't in git.
- The numbers come from one Windows laptop (benchmark index 900 to 1,150 during the runs). On it, a
  single Lighthouse run varies by up to 9 points, which is why the median of three is used.
