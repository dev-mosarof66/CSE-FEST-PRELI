---
name: hack-ai-feature
description: "Build the LLM/AI core of a hackathon project inside a graded API: Gemini API calls, structured output, RAG, tools, timeouts, caching, mock mode. Use for: add the AI part, call the LLM, build the agent, add RAG, make it smarter, prompt engineering."
---

# AI feature, hackathon edition

The API calls **Google Gemini** through the official `@google/genai` SDK (`npm i @google/genai`). Before writing Gemini code, check the current SDK usage and model names in the official docs (ai.google.dev/gemini-api/docs). Don't write SDK calls or model IDs from memory.

## Defaults

- **Model:** use a current Gemini Pro-class model for the core reasoning step and a Flash/Flash-Lite-class model for cheap high-volume steps (classification, extraction, routing). Put the model name in an env var (`GEMINI_MODEL`) so it can change without a code edit.
- **Keys:** `GEMINI_API_KEY` in `.env`, loaded with `node --env-file`; commit a `.env.example` with empty values. Never hardcode or print keys.
- **One wrapper module** (`llm.py` / `lib/llm.ts`) that every call goes through. It owns: model choice, retries with backoff, timeouts, logging of prompt/response size, and the mock switch below.

## Patterns (pick the simplest that works)

| Need | Pattern |
|---|---|
| Typed data out of text | Gemini structured output (`responseMimeType: "application/json"` + a response schema); validate with zod anyway |
| Answer over provided docs | Start with **stuffing the docs into the prompt** (long context + prompt caching). Only build embeddings/vector search if the corpus truly doesn't fit |
| Multi-step actions | Gemini function calling with 2–5 well-described functions; cap iterations |
| Repeated big context | Gemini context caching for a large static prefix, plus our own response cache |

## Prompting

- System prompt: role, task, output format, 1–2 worked examples, explicit "if unsure, say so".
- Keep prompts in their own file (`prompts/`) so they can be tuned without touching code.
- Build a tiny eval: 5–10 sample inputs in a JSON file + a script that runs them and prints outputs side by side. Run it after every prompt change. The grader scores accuracy; this is how you get it.

## Grader safety (API only, no UI)

- **Mock mode:** `LLM_MOCK=1` returns canned responses from `fixtures/`, so contract tests run without network or a key.
- **Response cache** keyed by normalized input; graders repeat requests.
- Hard timeout + spec-shaped fallback on every call; never a 500 or a stack trace (see `hack-api`).
- Don't stream: return the complete JSON body the contract expects.
