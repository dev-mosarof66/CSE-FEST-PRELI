---
name: hack-demo
description: "Record the Mission 01 API demo video in the 15-minute slot (21:00-21:15 BST): script, ready-made requests against the live URL, recording and upload checklist. Also the pitch for the onsite final. Use for: record the video, demo video script, video checklist, prepare the demo, write the pitch."
---

# API demo video (Mission 01)

No UI, so the video shows **real requests to the deployed HTTPS URL** and their responses. Check the rulebook/form for a length limit; default to **3–4 minutes**. Record **after the 20:45 freeze and final deploy**, so the video shows exactly what's submitted and nothing gets redeployed afterwards.

## Prepare before 20:45 (one person, ~15 min while others build)

1. **`DEMO.md` script** with a timing for each segment:
   - **Intro (20 s):** team name and ID, the problem in one sentence, the solution in one sentence.
   - **Architecture (30 s):** a diagram: Express → Neon Postgres / Neon Object Storage → Gemini. Say where the AI is used and why.
   - **Live demo (2 min):** `GET /health`, then each main endpoint on the happy path, then 1–2 error cases (bad input → the spec's 400/422 error body). End on the most impressive AI response.
   - **Wrap-up (20 s):** the deployed URL, the repo, what you'd add next.
2. **Ready-made requests** so nobody types live:
   - Either a `demo.http` file (VS Code REST Client) or a Postman/Insomnia collection with `{{baseUrl}}` set to the HTTPS URL,
   - or `scripts/demo.sh`: numbered `curl -s ... | jq` commands with an `echo` header before each.
   - Use realistic sample inputs from the PDF examples, pre-filled.
3. **Warm the API** right before recording: hit every demo request once, so the Neon cold start and the LLM cache don't slow down the take.

## Record (21:00–21:15)

- Use OBS, Xbox Game Bar (Win+G) or Loom. Record at 1080p with the mic on, and do one short test clip first.
- Show the editor or terminal at a large font (zoom 150%+). Close Slack, email and any tab showing secrets. **Never show `.env`, the Neon console or the API keys.**
- **One person records alone:** they run the requests and narrate from `DEMO.md`. Do a single take and don't edit. Re-record only if a request fails. The other three keep working on the submission checks.
- If an LLM call is slow, say so and move on to the next request; don't wait on dead air.

## Upload and link (21:15–21:30)

- Upload to YouTube (Unlisted) or Google Drive ("Anyone with the link").
- **Open the link in a logged-out or incognito window** to check it plays.
- Add the link to the README (top section) and to the submission form if it asks for one. Committing the README change is fine; don't redeploy the API for it.

## Onsite final

Reuse the same structure as a pitch. Add a problem hook (who it helps, with one concrete number), and prepare answers to the likely judge questions: accuracy and hallucinations, cost per request, latency, scaling, what was built during the event, and limitations.
