# Welcome to your Lovable project

This project was built with [Lovable](https://lovable.dev).

## Build with Lovable

Open your project in the [Lovable editor](https://lovable.dev) and keep building.

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: connect the project to GitHub and every change made in Lovable is committed straight to your repository.
- **Full ownership**: this code is yours. Push to your repository and your changes sync back into Lovable, ready for your next prompt.

## Development

The main branch deploys to production. For development use a separate test Supabase project and keep provider generation disabled until an intentional smoke test.

Prefer working locally? You need Node.js 20+ and Bun — [install Bun](https://bun.sh/docs/installation).

```sh
git clone https://github.com/thawzinaung107-lgtm/flow-studio.git
cd flow-studio
cp .env.example .env
# Fill only test Supabase values in .env; never commit .env
bun install --frozen-lockfile
bun run dev
```

### Supabase and cPanel

The app reads `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` during the build, and reads `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` at runtime. On cPanel, put runtime values in `~/flow-studio/.env` with file mode `0600`; do not add them to GitHub. The GitHub Actions workflow uses repository **Actions variables** named `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_PROJECT_ID` for the public build-time values.

For cPanel deployment, configure the existing `CPANEL_HOST`, `CPANEL_PORT`, `CPANEL_USER`, and `CPANEL_SSH_KEY` repository secrets. The workflow deploys only the built bundle and preserves the server `.env` file. The cPanel Node process checks the queue every minute when commercial permissions and generation are enabled. For a separate cron scheduler, set `FLOW_STUDIO_WORKER=external` before restarting and configure `LOVABLE_CRON_SECRET` and the cron job. The HTTP worker endpoint always requires authentication.

See [`docs/setup.md`](docs/setup.md) for the operator checklist and [`MIGRATION.md`](MIGRATION.md) for the migration history.

## Built with

- TanStack Start
- TypeScript
- React
- Tailwind CSS
