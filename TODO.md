# TODO

Open tasks and ideas for this app. Finished work is in the merged pull requests.

Format: `- [ ] T-XXX [status] title`, with `priority`, `created` and `notes` below. Statuses: `todo`, `analysis`, `ready`, `in-progress`, `blocked`, `done`. Finished tasks move to Done; IDs are never reused.

## Open

- [ ] T-002 [blocked] Run the tests on GitHub Actions
  - priority: low
  - created: 2026-12-11
  - notes: The live checks of T-002 are done (PR #2: board paging, trip ids match, "departed" only judged within 3 min of departure, vehicles on their previous run count as not started; fixture recorded). Left: a workflow running `node --test test/*.test.mjs` on push and pull requests. Actions is free for public repos. Blocked on the owner's decision; adding a workflow file needs a GitHub token with the `workflow` scope (`gh auth refresh -s workflow`).

- [ ] T-003 [todo] Analyse a native iOS app for background location features
  - priority: low
  - created: 2026-12-11
  - notes: A web app cannot do background location, arrival notifications, home-screen widgets or lock-screen Live Activities. A native app needs Xcode and a decision on an Apple developer account. The planner (`js/planner.js`) logic carries over.

## Done

- [x] T-001 [done] PWA v1: live departures for configured journeys (PR #1, 2026-12-11)
- [x] T-004 [done] Journey editor form and scrollable journey tabs (PR #4, 2026-12-11)
- [x] T-005 [done] Fewer API requests, and a Czech/English language setting (PR #5, 2026-12-12)
- [x] T-006 [done] Neutral example journeys instead of a personal route (2026-12-12)
- [x] T-007 [done] Right direction at transfer stops: trip in progress and usual hours (2026-12-17)
- [x] T-008 [done] Give up on a stalled request after 20 s, screenshots, justfile (2026-12-24)
