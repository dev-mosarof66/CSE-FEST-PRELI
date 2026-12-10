---
name: hack-deploy
description: "Deploy the hackathon API to a public HTTPS URL that stays awake until the uptime deadline: VPS with Docker + nginx/certbot, or a no-sleep PaaS. Use for: deploy it, get a public URL, set up HTTPS, redeploy, is the API live, check uptime."
---

# Deploy for an always-on graded API

Requirements (`.claude/EVENT.md`): public **HTTPS** base URL, `GET /health` → 200, no localhost or expiring tunnels, **live and unchanged until 12 Dec 22:00**. Free tiers that sleep (Render free, for example, with its ~50 s cold start) risk failed grader requests. Avoid them, or keep them warm.

## Chosen host: Render (Shanjid)

1. **New → Web Service** from the GitHub repo, branch `main`. Runtime: Docker (uses the Dockerfile), or Node with build `npm ci` and start `node src/index.js`. Region: Singapore (closest to Neon `ap-southeast-1` and Bangladesh).
2. **Instance: Free + UptimeRobot keep-alive** (team decision). Free instances spin down after ~15 min without traffic, so:
   - In uptimerobot.com, add an **HTTP(s)** monitor on `https://<service>.onrender.com/health`, interval **5 min**, with email alerts to Shanjid. That keeps the service awake and doubles as the uptime monitor until 12 Dec.
   - Create it **right after the first successful deploy (by 18:45)** and leave it running until 12 Dec 22:00.
   - Ping only `/health` (no DB or AI call), so the pings cost nothing.
   - Remaining risks: free instances have small CPU/RAM (keep the app light, keep LLM calls with timeouts) and Render can still restart them. After any restart the next request is slow, but the next ping wakes it within 5 min. A paid Starter instance removes both risks if the team changes its mind.
3. **Auto-Deploy: Off.** Deploy with the **Manual Deploy → Deploy latest commit** button after each merge. This keeps the API frozen after 20:45 even when README PRs merge into `main`.
4. **Health Check Path:** `/health`. Render sets `PORT`; the app must listen on `process.env.PORT`.
5. **Environment:** add `DATABASE_URL`, `AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_BUCKET_NAME`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `NODE_ENV=production` in the dashboard (Environment tab), never in the repo. Values come from the team's `.env` via a private channel.
6. **Migrations:** run `npm run migrate` once from a dev machine against the production Neon branch (direct/unpooled URL) before the first deploy that needs a table, or set it as the Pre-Deploy Command on a paid instance.
7. The base URL is `https://<service>.onrender.com`. Record the deployed commit (shown on each deploy in the Events tab); it must match the submitted hash.

## Fallback: the user's own VPS

The user has a VPS (`root@164.68.116.207`). **Ask before touching it.** Follow the global off-limits rules in `~/.claude/CLAUDE.md`: never read or modify anything belonging to `aiwithtahmid` or `addresspropertymentor`, and filter them out of `docker ps`, nginx and `/var/www` listings up front.

1. Check what already holds ports 80/443 (likely nginx serving other sites). Do **not** replace it. Add a new site next to it.
2. Put the app in `/opt/byte-city-api` (or similar), run it with Docker (`Dockerfile` per `hack-stack`: `node:22-alpine`, `npm ci --omit=dev`, `CMD ["node","src/index.js"]`; run `npm run migrate` once before starting) and `restart: unless-stopped`, bound to `127.0.0.1:<free port>`.
3. HTTPS:
   - If nginx already owns 80/443: add a server block for a hostname that points at the VPS, reverse proxy to the container, then `certbot --nginx -d <host>`.
   - Hostname: a subdomain of a domain the user controls, or `api-164-68-116-207.sslip.io`, which resolves to the IP with no DNS setup and works with Let's Encrypt.
   - Run `nginx -t` before every reload.
4. Pass secrets as an env file on the server (`chmod 600`), never baked into the image.
5. Deploy by pulling the git commit on the server, then `docker compose up -d --build`. Record the deployed commit hash. It must match the one submitted.

## Option B: PaaS without sleep

Railway, Fly.io (needs a card), or Render with a paid instance. Set the env vars in the dashboard and confirm the HTTPS URL. If a sleeping free tier is the only choice, add an external keep-alive ping to `/health` every 5 min (cron-job.org or UptimeRobot) and tell the user about the cold-start risk.

## Protect main (once, right after the first push)

Ask the user first, then:
```bash
gh api -X PUT repos/<owner>/<repo>/branches/main/protection --input - <<'J'
{"required_status_checks":null,"enforce_admins":true,"required_pull_request_reviews":{"required_approving_review_count":0},"restrictions":null,"allow_force_pushes":false,"allow_deletions":false}
J
```
Zero required approvals keeps it fast; PRs are still mandatory. Deploy only from `main`.

## After every deploy

- `curl -sS -i https://<host>/health` → 200
- `BASE_URL=https://<host> npm test` (the contract suite from `hack-api`)
- Check from outside the dev machine (any web checker), so you're not fooled by local DNS or cache.

## Freeze

After submission, **don't redeploy or change anything** until 12 Dec 22:00. Set up an uptime monitor on `/health` and keep the LLM key funded and its rate limits in mind. If the API goes down, restart the same commit only.
