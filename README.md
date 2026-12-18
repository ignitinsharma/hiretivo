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
