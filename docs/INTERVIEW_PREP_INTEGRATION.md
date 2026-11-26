# Interview practice + Obsidian / ChatGPT handoff

This addition keeps Northstar's existing exercise definitions, grading and local persistence unchanged.
It offers a **curated view** and a **local export**, not a live ChatGPT connection.

## Using it

1. Open **Learn → Interview prep** and start with **First pass** if the interview is soon.
2. Choose an exercise. Work in Guided or Assessment mode. The simulator evaluates the resulting state and recorded actions as before.
3. Submit the exercise and open its review in **Learn → History**.
4. Select **Markdown (.md)** for an Obsidian note, or **JSON (.json)** for a ChatGPT review.
5. Review the exported file before sharing it. It includes simulated identities, task context, criterion evidence and targeted audit actions. It deliberately does **not** export the full World, credentials, model solutions or arbitrary audit messages.
6. In ChatGPT, upload the JSON and ask: "Review my Northstar exercise using its actual criteria and actions. Tell me what I demonstrated, what I guessed, what remains unproven, and ask one realistic IT Operations interview follow-up."

**Scope:** 10 existing exercises grouped into 3 phases. No new exercise implementations or assessment claims. There is no API, background sync or automatic upload to ChatGPT. These are simulator results, not evidence of working with real Windows Server or Active Directory.

**Files:** `src/lab/interview-prep.ts`, `src/components/learn/interview-prep.tsx`, `src/lib/learning-export.ts`, and wiring in `src/pages/learn.tsx` / `src/components/learn/attempt-history.tsx`.

## Verification

Run `npm ci`, `npm run typecheck`, `npm run build`, and available automated tests in a development environment with the project's required dependencies. Review source exposure before publishing the simulator, particularly where exercise fixtures or audit entries contain secrets or identifiers.
