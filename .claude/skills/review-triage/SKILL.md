---
name: review-triage
description: Use when briefing reviewers, assessing review findings, deciding whether another round is justified or reporting review outcomes.
---

# Review triage

The coordinator owns the decision. Apply the project rules in AGENTS.md.

## Establish the impact

Ask what the reviewer tried, how a person reaches the problem, what happened, what was expected and how to recover. Check against the approved behaviour and neighbouring code. Use real browser evidence for interaction problems. Separate unrelated discoveries from the current work.

Judge consequences, recoverability and likelihood together. A rare failure can still destroy work. A reviewer's label is advice.

| Priority | Example | Action |
| --- | --- | --- |
| Critical | An interrupted save permanently loses a note | Block completion and protect the data |
| High | Accepting one proposal changes the wrong card | Fix and verify |
| Medium | A normal drag shows the wrong destination | Fix and verify |
| Low | An unusual key sequence briefly leaves a highlight behind | Accept with a reason or make a straightforward low-risk fix |
| Cosmetic | A harmless one-pixel offset | Use judgement |

Always block on lost work, corruption, crashes or an unsavable board or note. Apply the same standard to evidence that a test could silently miss one of these failures.

## Keep review bounded

1. Review the completed slice across its full commit range. Walk through the feature as a person would use it. Keep any earlier review focused on the specific risk that justified it. For changes that can damage saved work, include a targeted check such as interrupting a write and reopening. Divide distinct risks between reviewers when needed. Reuse valid results.
2. Fix related issues together. Check the failing examples and nearby behaviour. Have an independent reviewer verify meaningful fixes against the fix commit. Do not reopen the whole feature.
3. If a blocker persists, reconsider the mechanism and simplify within the approved behaviour. State the unresolved risk and what new evidence another round would provide. Escalate a consequential product choice with options and a recommendation. Continue unrelated work meanwhile.

Stop when the acceptance criteria hold and nothing above low remains. Verify small low-risk fixes locally. They alone need no new round. Tests or documentation alone get one independent round unless the review reveals an app fault the checks would miss. For wording alone and its matching assertions, the coordinator can verify directly.

Report who reviewed, what was verified and the outcome of each finding. Include the fix commit or a brief reason for accepting the limitation. Record limits that matter to users in the README and expected behaviour. Keep routine review notes out of Git.
