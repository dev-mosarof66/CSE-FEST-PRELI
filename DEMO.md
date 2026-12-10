# Demo video script — Night Watch, Team Reelism

Target length: 3 to 4 minutes. One person, one take. Record after the final deploy.

## Before recording

1. Close every tab or window that shows `.env`, the Render environment page or any API key.
2. VS Code terminal, font zoomed to about 150%, terminal maximised.
3. Warm the API once, without pauses. Git Bash: `AUTO=1 node scripts/demo.mjs`. PowerShell: `$env:AUTO=1; node scripts/demo.mjs; Remove-Item Env:AUTO`.
4. Open two browser tabs: `https://team-reelism.onrender.com/` and the GitHub repository README.
5. Start the recorder (Win+G, OBS or Loom), 1080p, microphone on. Record a 5-second test clip first.

## Script

| Time | On screen | Say |
|---|---|---|
| 0:00–0:20 | Browser: `https://team-reelism.onrender.com/` | "We are Team Reelism from RUET, team ID ___. This is Night Watch: an API that watches a bank's overnight transactions and decides, for every payment, whether to approve, hold or decline it. It is live at this address, and this page lists its routes." |
| 0:20–0:50 | GitHub README, "What it does" and "How the AI part works" | "The fraud rules arrive as plain English sentences. An AI model compiles each sentence into a structured condition. We validate the result and cache it. If no AI provider answers in time, a deterministic parser takes over. The decisions, balances and facts are all computed by ordinary code. It is Node and Express, with state kept in memory per session, deployed with Docker on Render." |
| 0:50–1:00 | Terminal: run `node scripts/demo.mjs`, press Enter | Step 1. "Health check: 200, status ok." |
| 1:00–1:20 | Enter | Step 2. "A night starts: one account with 80,000 Taka and one rule in English. The service compiles the rule and acknowledges." |
| 1:20–1:30 | Enter | Step 3. "A failed login. It is not a money event, so it is acknowledged, but the service remembers it." |
| 1:30–1:50 | Enter | Step 4. "Events can arrive out of order. Here event 4, a SIM swap, arrives before event 3. The service waits for event 3, then answers both in the right order." |
| 1:50–2:05 | Enter | Step 5. "The rules are replaced in the middle of the night with two new English rules." |
| 2:05–2:40 | Enter | Step 6, the main moment. "Now a transfer of 15,000 Taka to a payee this customer has never paid. The answer is HOLD, reason account takeover, matched rule R-ATO-03. The facts show why: a SIM swap 15 minutes ago and two failed logins in the last 45 minutes. The balance goes from 80,000 to 65,000 because the held money is reserved." |
| 2:40–2:55 | Enter | Step 7. "The same event delivered twice returns the same answer. The money is not reserved a second time." |
| 2:55–3:05 | Enter | Step 8. "The same sequence number with a different amount is rejected: 409, payload mismatch." |
| 3:05–3:15 | Enter | Step 9. "Broken JSON gets the exact error code from the specification, never a server error." |
| 3:15–3:20 | Enter | Step 10. "The night ends." |
| 3:20–3:40 | GitHub README, "AI disclosure" | "The API is at team-reelism.onrender.com and the code is in this repository. The README lists every AI model and coding assistant we used. Thank you." |

## If something goes wrong

- A step takes a few seconds: say "this is the AI compiling the rule" and keep going.
- A step shows an unexpected answer: stop, run the warm-up command again, and re-record from the start. Each run uses a new session, so re-running is safe.

## After recording

1. Upload to YouTube as Unlisted, or to Google Drive with "Anyone with the link".
2. Open the link in an incognito window and check that it plays.
3. Put the link in the submission form.
