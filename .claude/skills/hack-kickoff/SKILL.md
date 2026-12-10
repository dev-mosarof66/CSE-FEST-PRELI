---
name: hack-kickoff
description: "Turn a hackathon problem statement into a scoped plan: requirements, judging criteria, MVP cut, stack, timeline. Use for: here is the problem statement, start the hackathon, plan our solution, what should we build, rescope, we're running out of time."
---

# Hackathon kickoff

Goal: in under 15 minutes, go from problem statement to a written plan the team can execute. Time is the scarcest resource, so bias to decisions over options.

## Steps

0. **Read `.claude/EVENT.md`** for this event's known facts (window 18:00–22:00 BST, HTTP-graded API, submission rules). For Mission 01 the deliverable is a graded API, so the plan centres on `CONTRACT.md` (`hack-api`) and an early deploy (`hack-deploy`), not on a UI or a pitch.

1. **Get the inputs.** Problem statement, judging rubric, deadline (absolute time), submission format (here: deployed HTTPS API + repo + README), team size, any mandated tech, APIs or datasets. If a file or URL was given, read it fully. Ask only for what is missing *and* would change the plan — at most one question round.

2. **Extract, don't paraphrase.** List:
   - Hard requirements (must-haves stated in the brief, verbatim where possible)
   - Judging criteria with weights; for each, the one thing that would score it
   - Deliverables and their format constraints
   - Hidden traps: data size limits, offline eval, banned services, word/time limits

3. **Pick ONE approach per endpoint.** Prefer deterministic logic where it gives the exact answer and the LLM where judgment or language is needed; note the trade-off in one line.

4. **Cut the MVP.** Three tiers:
   - **P0:** `/health` + every required endpoint returning spec-shaped responses (even if simple), deployed. Must be live by ~50% of the time.
   - **P1 – score boosters:** answer accuracy, edge cases, error codes, latency.
   - **P2 – polish:** README depth, extra robustness.

5. **Choose the stack.** API only, with no UI or frontend. Fixed: Node + Express + zod, Neon Postgres, Neon Object Storage (see `hack-stack`). LLM → Google Gemini via `@google/genai` (`hack-ai-feature`). Deploy → `hack-deploy` (an always-on host).

6. **Timeline.** Work backwards from the deadline. For the 4-hour Mission 01: 18:00–18:20 read the PDF and rulebook, write CONTRACT.md + PLAN.md · by 18:45 repo created, skeleton with `/health` deployed on HTTPS · 18:45–20:45 endpoints one by one, contract tests green, commit + redeploy each · **20:45 feature freeze**, final deploy + prod contract tests · **21:00–21:15 record the video** (`hack-demo`) while the others run `hack-submit` · 21:15–21:30 upload the video, add its link to the README, final checks · submit by 21:40.

7. **Write `PLAN.md`** in the project root with: problem summary, rubric map, endpoint list + approach per endpoint, P0/P1/P2 checklist, stack, architecture sketch (mermaid), timeline with clock times, risks + fallbacks. Keep it under one screen where possible.

## Rescoping (mid-hackathon)

When asked "where are we" or time is short: read `PLAN.md`, check what actually runs, compare to the clock, and cut ruthlessly — move anything not grader-critical to P2. Update `PLAN.md`. Every endpoint answering in the right shape beats a few perfect ones and some missing.
