# Working on Yuriful

Yuriful is Mars's desktop-first, local-only reference canvas. People arrange pictures and text on a board, group references in frames and make notes about what inspires them. Boards live in a local folder or in the browser's IndexedDB. Keep ideas like magazine layouts and ReScened links separate from shipped behaviour and approved work.

The board is the saved document. The canvas is where people edit it. Pan and zoom change the view. A transform changes an item or selection. A frame owns items by stored membership and clips nothing. A spread is a composition, often in a frame.

## Scope and judgement

- Questions, research and reviews are read-only. Explore ambitious ideas in terms of the creative job, compare simpler options and name real constraints. Wait for approval to build.
- Once work is approved, own the outcome. Find and pursue the next useful step within scope, including verification and fixes. Continue independent work while a decision is pending. If a tool repeatedly fails the same way, change approach within your authority or report the blocker.
- Choose architecture, code organisation, tests and minor interaction details. Follow established conventions. Make a reversible guess when a mistake is visible, easy to correct and unlikely to frustrate someone repeatedly. For example, choose a sensible initial position for a card the person can drag.
- Ask Mars before changing scope, agreed behaviour, significant creative workflows, storage commitments that are hard to undo, or material risk or cost. Give a concrete example, the tradeoff and a recommendation. Fix crashes, data loss and departures from the approved plan within scope. If a fix would redefine a rule, preserve the rule and ask.
- Stay within authorised tools, providers, usage and data boundaries. Get explicit permission for paid services, sharing sensitive data, destructive operations, publishing or deployment. Delegation grants no extra authority.

## Planning and references

Start with the [README](README.md), relevant code and settled [behaviour](docs/expected-behavior.md). Consult the [engineering reference](docs/engineering-reference.md) before implementing or reviewing interaction or persistence work. Use its lifecycle checks for the affected paths.

For milestones, agree a short plan with Mars. State the creative goal, important constraints, owner decisions and observable acceptance criteria. Link to settled rules. Keep the current decision in one place and update it when Mars changes it. Split work at boundaries that can be built, checked and reviewed independently. Add detail where mistakes would be expensive, such as migrations or shared interfaces. The [planning example](docs/planning-checklist.md) is optional.

Use relevant project skills from `.agents/skills/` (Codex/T3) or `.claude/skills/` (Claude). Read the [skill guidance](docs/PROJECT_SKILLS.md) for provenance and inheritance. Use `frontend-design` for UI design, `clean-copy` for app wording and `review-triage` for review findings. Council requires explicit opt-in and authorised provider and data scope.

## Coordination

The coordinator owns scope, integration, verification and the result. Keep small or tightly coupled changes local. Delegate independent work when it improves delivery or review. Choose concurrency based on actual overlap, machine resources, provider limits and coordination cost. Honour Mars's explicit model choices. If a requested model is unavailable, say so and get approval before switching.

| Preferred agent | Assignment |
| --- | --- |
| Opus | Feature implementation, especially changes spanning several parts of the app |
| Neon | Optimisation, exploration and alternatives. Try implementation on small, independently verifiable tasks |
| Sol | Use the feature as a person would and check real browser interactions |
| Astra | Architecture, integration, difficult debugging and targeted adversarial checks |

These are preferences. Give each agent a bounded task, files, acceptance criteria and checks. Cross-check the brief against the approved plan and leave implementation choices open. Each editor uses a separate checkout. Subagents report back without delegating or changing Git state. An independent slice can start while review runs if its files and behaviour are separate. Wait for review to clear before starting a dependent slice.

## Verification

- For documentation alone, check the changed instructions, links, paths and commands. Skip app checks.
- Test each implementation step with focused checks and nearby regressions. Fix failures as they arise. Use real Chromium for geometry, focus, input order and persistence across reload. Add `npm run test:smoke` when a quick cross-feature pass helps.
- At integration run `npm run lint`, `npm run typecheck` and `npm test` on the combined code. At major checkpoints and before completion, include `npm run build` and `npm run test:e2e`. Bring the full gate forward for storage, migrations, note sync, history and cross-board writes. `npm run test:all` covers both complete test suites. Reuse passing results for unchanged code, configuration and environment.
- Keep tests for distinct risks, including lost work, timing, browser behaviour and demonstrated regressions. Show new tests can fail for the intended reason. Investigate failing seeds. Retire temporary development checks after review when retained coverage suffices. Leave visual sweeps and ordinary usability checks to reviewers where appropriate.
- Aim for two minutes for `npm run test:all` on Mars's current machine. Investigate sustained overruns. Timing alone never blocks delivery or justifies weakening coverage.

## Independent review

Review the completed slice by default. Commits are recovery points and steps are implementation milestones. Neither triggers a routine review. Complete [verification](#verification) first, including the full gate for integrated code. Give one independent subagent the base and final commits, the plan, the user workflow and the risks. Ask them to check the entire slice against the plan and neighbouring code.

Request an earlier, focused review only when waiting could make a mistake expensive to undo. Examples include a migration, a shared foundation for later slices, an architectural change that's hard to reverse or uncertainty that could invalidate the approach. Name the risk and resolve it before building on it. Keep the end-of-slice review and reuse valid evidence.

Ask for concrete failures and relevant browser evidence. Assign a second reviewer only for a distinct risk, such as interruption during a save. Assign each scenario once. Reviewers leave the repository untouched. Run any review checks in a separate copy of the exact commit using the [checkout instructions](docs/engineering-reference.md#review-checkouts). Resume or replace an interrupted review. Disclose unavailable or incomplete review. Never claim self-review as independent.

Group meaningful fixes and focus the second round on those fixes and nearby regressions. Beyond two rounds, reassess the approach and justify any further review by a specific unresolved risk. Simplify within scope. Escalate only decisions requiring Mars. Use `review-triage` for severity and review exceptions, including wording-only changes.

Finish when acceptance criteria and applicable checks pass and required review finds no meaningful ordinary-use fault or unresolved blocker. Lost work, corruption, crashes and unsavable boards or notes always block completion.

## Protect the workspace

- Preserve unrelated changes. Inspect the full diff, run relevant checks and commit safe, logical checkpoints. Explain the effect and why. Do not push, merge, reset, switch branches, rewrite history or clean up destructively without permission.
- Until `main` contains the app and project guidance, use `origin/feat/milestone-2-frames` or an approved descendant as the base for new work. Thereafter use an up-to-date approved base. Verify both instruction files and both skill directories on the base and new branch.
- Mars may have a real board open on port 5173. Saving a source file can hot-reload it. Never touch a server you do not own. Identify the process before stopping an owned server. Use temporary folders, isolated browser storage and free ports. Always pass `--port` to `npm run vault -- <folder> --port <port>`. Never use an owner's folder for tests.
- Playwright serves its own bundle on `127.0.0.1:5199` by default. Set a distinct `E2E_PORT` for concurrent runs. Run only one full browser suite at once and avoid competing for the system clipboard.

## Communication and maintenance

Describe what changes for the person using the canvas in plain language. Report meaningful decisions, limitations, review outcomes and checks run, reused or skipped. Avoid routine reminders, empty decision reports and standalone commits for review notes. For a requested PR, give the impact, change, checks and gaps. Filing it requires permission.

Update the README and expected behaviour together when behaviour, shortcuts, storage or user-facing limits change. Keep engineering details in the engineering reference. Every recurring requirement must justify its cost. Prefer a local fix or targeted test when sufficient, and simplify existing rules before adding more.
