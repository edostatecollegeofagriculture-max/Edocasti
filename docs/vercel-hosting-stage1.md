# Vercel hosting — Stage 1

## What this stage enables

- Vercel can build and host the Vite frontend from `dist`.
- Requests under `/api/*` reach a Vercel Node function and receive an explicit JSON `503 NOT_READY` response.
- The API boundary performs no database connections, schema migrations, provider requests, or data mutations.
- The existing Render API base URL is not removed or overwritten by this repository change.

## Why the API is intentionally blocked

The current Express app still includes legacy routes backed by a whole-document application-state store. That model relies on process-local snapshots and is not safe to mount directly in Vercel serverless functions. A serverless function may be started more than once, run concurrently, and be discarded between requests.

The PostgreSQL relational repositories are being introduced incrementally, but not all API routes have been migrated. Enabling the full Express router now could expose stale state, lose writes, or report success without durable persistence. The catch-all function therefore fails closed instead of pretending the API is ready.

## Current status

| Layer | Status |
|---|---|
| Vercel static frontend build | Configured |
| Vercel API function boundary | Present; deliberately returns 503 |
| Relational PostgreSQL foundations | Partial; not yet a complete API persistence layer |
| Cloudinary signed upload integration | Not yet implemented |
| Production DB configuration or migration | Not performed |
| Production deployment | Not performed |

## Next stages

1. Finish the relational repositories and route-by-route serverless API migration. Do not mount legacy state-backed routers in the function.
2. Add durable session/auth, fee, academic, document and settings APIs only after each has transaction-level tests and an isolated Neon integration test.
3. Add Cloudinary signed upload endpoints and access-controlled private document delivery.
4. Test the complete Preview deployment with isolated data and non-live payment settings.
5. Only after explicit approval, prepare production environment variables and reviewed schema rollout.

The API boundary can be removed only when the routes replacing it are demonstrably durable and safe under concurrent serverless invocations.
