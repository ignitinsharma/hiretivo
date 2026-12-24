# Hiretivo

[Open Hiretivo](https://hiretivo.com/)

Hiretivo helps job seekers find roles, tailor resumes with AI, and track applications on a Kanban board. Start with a job from the feed or paste a job posting URL.

## Application

The web app uses Next.js, TypeScript, Prisma, and PostgreSQL. Redis supports rate limiting. Production resume generation uses QStash for background processing.

## Local development

1. Use Node.js 22 and pnpm 10.32.1.
2. Configure a private local environment with development credentials for PostgreSQL, authentication, Redis, and the integrations you want to test. Keep secrets out of Git.
3. Run `pnpm install` and apply migrations to your development database with `pnpm exec prisma migrate deploy`.
4. Run `pnpm dev` and open [localhost:3000](http://localhost:3000).

## Deployment

The commercial app was restored from commit `2a11d09b`. The previous deployment and cron workflows are stored in `.github/inactive-workflows`. Verify their project, database, and schedule settings before enabling them.

## Commercial AI providers

[Example configuration](.env.ai.example) lists the platform settings. Set the platform OpenRouter key on the server. Replace old model overrides with the example values. Retired Gemini 2.5 Flash overrides are ignored. Users enter personal keys under **Settings → AI Providers**. Background ingestion always uses platform credentials.

Before enabling the tab, confirm the commercial database has the two account tables in the personal AI migration. Generate a dedicated 32-byte secret once with `openssl rand -base64 32`. Store it as `AI_ENCRYPTION_KEY_V1` in the server secret manager. Keep it stable across redeployments and share it with the worker serving the same database. Use isolated secrets and databases for preview. Set `NEXT_PUBLIC_AI_PROVIDERS=true` at build time to enable the UI and API.

For rotation, provision `AI_ENCRYPTION_KEY_V2` on all servers before setting `AI_KEY_VERSION=v2`. Preserve earlier keys while any rows or backups need them. Successful manual tests, model changes and replacements re-encrypt with the current version. To pause personal spending, set `AI_PERSONAL_ROUTING=false` and redeploy with the tab still enabled. Personal-only users remain blocked until routing resumes or they select platform credits. Saved keys remain available for management.

### Verification

- Run `pnpm test`. To exercise PostgreSQL, set `AI_TEST_DATABASE_URL` to an isolated, migrated localhost database and `NEXT_PUBLIC_AI_PROVIDERS=true`. The integration test uses synthetic accounts and mock provider responses.
- With an authorized platform key, run `pnpm exec tsx scripts/verify/jd-benchmark.ts`. The benchmark sends 30 synthetic postings and reports latency, token use, cost and fallback counts. Check outputs for omissions and inventions. Require at least 29 correct extractions and median latency below five seconds. If accuracy falls short, swap the JD primary and fallback and benchmark again.
- In preview, connect Groq, enable personal-only usage and parse a job. Close the browser, sign back in and repeat parsing and generation. Repeat in a separate browser and after redeployment. Confirm no verification requests on sign-in, unchanged monthly usage, and no personal calls after disconnect. Check the sanitized AI logs for latency, errors and fallback attempts. Confirm platform costs in OpenRouter before production rollout.
