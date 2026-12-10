---
name: hack-build
description: "Fast build loop for a hackathon: scaffold the project, implement the next PLAN.md item end to end, keep it runnable. Use for: scaffold the app, set up the project, build the next feature, keep going, implement P0."
---

# Hackathon build loop

Speed with a working app at every step. Read `PLAN.md` first (run `hack-kickoff` if it doesn't exist).

## Scaffold (once)

- Scaffold per `hack-stack` (Express + pg + AWS S3 SDK for Neon storage + zod; API only, no UI).
- Create immediately: `.gitignore` (incl. `node_modules`, `.env`, `.env.*` with a `!.env.example` exception), `.env.example`, `README.md` stub, `Dockerfile`, and `npm run dev`.
- **Mission 01 repo rule:** the GitHub repo must be *created after 18:00 BST* and show *regular commits*. Don't create it earlier. At the start, ask the user once for standing permission to commit (and push) at every green milestone, then commit small and often with clear messages.
- Get `/health` returning 200 locally (`curl`), then deployed (`hack-deploy`), before writing features.

## Loop (per feature)

1. Take the top unchecked item in `PLAN.md`.
2. Implement the endpoint to the exact contract (`hack-api`): request validation → logic/AI → spec-shaped response. Start by returning a valid stub, then make it correct.
3. Run the contract tests (`npm test`) and a manual `curl`. Don't claim done untested.
4. Push on a new branch and open a PR to `main` (`gh pr create --base main --fill`); never push to `main`. Tick the item in `PLAN.md`, note any shortcuts taken.
5. Report in 2–3 lines and move to the next item.

## Rules

- Never leave the app broken for long; if a change spirals, revert to the last working state.
- No premature abstraction, no auth unless required, no tests beyond the eval script and a smoke test — unless the rubric rewards them.
- Watch the clock against `PLAN.md` checkpoints; flag when P0 is at risk.
