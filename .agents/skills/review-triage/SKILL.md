---
name: review-triage
description: How the coordinator handles review findings - set each finding's priority yourself, leave rare ones unfixed, stop reviewing when nothing is above low, and take an area flagged twice in a row to the owner to simplify or cut. Use this whenever a review, QA pass or adversarial review comes back with findings, when deciding whether a fix or another review round is worth it, when deciding whether a slice or step is done, when writing a review brief, and when writing the report of a review for the owner - even if nobody says "triage".
---

# Review triage

A review hands you a list of findings. This skill is how you decide what happens to each one, when the reviewing stops, and when the problem is the design and not the finding.

The reason it exists: reviewers, adversarial ones most of all, will always find something. Each fix costs a review round, and a fix for a rare case often adds a new rule or a new state, which the next review then flags. Followed without judgement, that loop grows the product around cases nobody meets and never ends. The owner wants a tool they will use, wants reviewing to end on a stated condition, and wants to be the one who decides when an area that keeps drawing findings is simplified or removed.

## 1. Restate each finding before judging it

For every finding write down, in a line or two:

- the steps a person takes to get there,
- what they then see,
- what is lost, if anything, and whether it can be got back.

If the report does not give the steps, work them out from the code or ask the reviewer. You cannot judge how often something happens from a title.

## 2. Set the priority yourself

The reviewer's label (A or B, a severity, "critical") is information. It does not set the priority and it does not decide anything. Reviewers label by how bad a thing sounds; you judge by whether a person using the product will meet it.

| Priority | Meaning |
| --- | --- |
| **High** | It loses work in ordinary use, crashes, leaves saved data that cannot be opened or saved, or a person meets it in most sessions. |
| **Medium** | A person meets it now and then in normal use, and something is visibly wrong: a wrong message, a control off screen, a step that has to be done twice. |
| **Low** | Rare. It takes an unusual sequence, a window of milliseconds, a change made by hand to stored files, an unusual device, size or limit, or two things going wrong at once. |

Questions that settle most cases:

- Would the owner, using the product the way they do, get here in a month of use?
- Does it need the program to stop, or a file to change, at one particular instant?
- Does it need someone to edit stored data by hand?
- If it happens, does the person see it, and can they get out with a reload, an undo or a retry?

A breach of a rule the plan states is not automatically high. Ask the same questions: a breach that ordinary use reaches is above low; a breach that takes a rare sequence is low, and is recorded.

When you are unsure between low and medium, say so in the report and say which you took. Do not move a finding up because the reviewer called it serious, or down because the fix looks large.

## 3. Decide what happens to it

- **High or medium: fix it.** The implementer writes the fix, not the coordinator. Fix the cause where it lives; if the fix would be a new rule that exists only for this case, change the design choice underneath so the case cannot arise, or bring that choice to the owner. Price a fix by the review round it triggers, not by its line count.
- **Low: do not fix it.** Dismiss it with a one-line reason, and record it as a known limit when it is worth a sentence to someone using the product. This holds when the fix looks nearly free: a free fix still changes behaviour that has just been reviewed.
- **The one exception: a rare finding that destroys saved work with no way back.** Fix it once and have the fix reviewed. If that area is flagged again, stop and ask the owner (section 4). "No way back" means the work is gone: not in the tab, not in a history, not in another copy.

The owner can always overrule a dismissal. When you dismiss something you think they might want, say what the alternative would add, in a line, and carry on.

## 4. The same area flagged twice in a row

When two reviews in a row each produce a finding above low in the same area, stop fixing that area. The second flag says the design is hard to get right, and a third fix is likely to buy a third flag.

An area is one mechanism or one behaviour (how a lost reply to a save is handled; how a name is made unique), not a file or a whole feature. Two signs you are in one: the second finding is in code the first fix added, or the fix you are about to write adds a rule, a remembered state or a special case.

Bring the owner a short note, and build nothing more in that area until they answer:

- what was flagged each time, in a sentence each;
- **simplify:** the simpler design, what a person would see change, what it adds to the work;
- **cut:** what is removed, and what a person can no longer do;
- **fix again:** what the third fix would be, with the review round it costs.

Give your recommendation. Do not steer to the cheapest option because it is cheaper.

Repeated low findings in one area do not trigger this, but mention them in the report: they are an early sign of the same thing.

## 5. When reviewing stops

Reviewing of a step stops when a review comes back with nothing above low priority. Do not run another round to see whether a reviewer has more.

- A fix gets a re-review. Keep it narrow: the fix's own rules tried by hand, a look for something the fix broke next to it, and any sentences changed in the documents.
- A fix that changes only tests or documents gets one round.
- A change to wording only needs no review: a sentence the app shows or writes, with the test that holds it, and no change to what the app does. The coordinator checks it against the code and reports it.
- Do not ask a reviewer to rerun checks you have just run on the same commit. A deterministic check proves nothing the second time.
- Rounds are not dropped to save time. The first review, by someone using the product as a person would, stays; so does the adversarial review for anything that touches saving or stored data. What ends the reviewing is the result, not the clock.
- A review cut short has cleared nothing: resume it or replace it.

## 6. Writing the brief

Because you judge by how a person gets there, ask reviewers for what you need to judge:

- for each finding, the exact steps, what was seen, and what the plan says should happen;
- how a person would come to do those steps, in the reviewer's opinion;
- what was tried and held, so you know what was covered.

A label may still be asked for. Say in the brief that it is the reviewer's view and that the coordinator sets the priority.

## 7. Reporting to the owner

One line per finding, yours and not the reviewer's:

| Finding | My priority | Why | What I did |
| --- | --- | --- | --- |
| A folder name of 160 characters pushes both buttons off screen | Medium | A long folder name is ordinary, and the buttons cannot be reached | Fixed in `169ff63e` |
| The program stops in the instant after a copy is written, and the next edit saves over it | Low | Needs a window of milliseconds; the copy is still in the browser and in the history | Dismissed; known limit |

Then say:

- which review ended the step, and that nothing in it was above low;
- any area flagged twice, with the note of section 4;
- where you differed from the reviewer's label, in a word;
- who reviewed, and the checks actually run.

Keep the reviewer's own labels out of the table. If the owner wants them they can ask.
