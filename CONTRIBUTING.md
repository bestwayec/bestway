# Contributing to BESTWAY

Thanks for your interest in BESTWAY — Education Center System (Django 5.2 + DRF API + Next.js 16 frontend)!

## Code of Conduct

By participating, you agree to follow our [Code of Conduct](CODE_OF_CONDUCT.md).

## How to contribute

1. Fork the repo and create a branch from `main`:
   `git checkout -b feat/short-name` or `fix/short-name`
2. Make focused changes with tests where relevant.
3. Run the same checks as CI before pushing (see below).
4. Open a Pull Request against `main` using the PR template.
5. Link related issues (`Fixes #123`).

## Development setup

Requirements: Python 3.12+, Node 24, Docker + Docker Compose, PostgreSQL (via compose).

```bash
# 1. clone
git clone https://github.com/bestwayec/bestway.git
cd bestway

# 2. backend env
cp backend-django/.env.example backend-django/.env
# edit DJANGO_SECRET_KEY / JWT_SECRET / STREAM_TOKEN_SECRET (openssl rand -hex 32)

# 3. run all (postgres + redis + backend-django + frontend)
docker compose up -d --build
docker compose logs -f

# frontend -> http://localhost:3005
# backend  -> http://localhost:3001/v1/health
```

Migrations & seed (first run):

```bash
docker compose exec backend python manage.py migrate
docker compose exec backend python manage.py seed_local_dev
```

Local dev without Docker:

```bash
# backend (Django 5.2 + DRF)
cd backend-django
python -m venv .venv
source .venv/bin/activate  # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python manage.py migrate
python manage.py seed_local_dev
python manage.py runserver 0.0.0.0:3001

# frontend (Next.js 16, new terminal)
cd frontend && npm install && npm run dev
```

## Checks (must pass)

Backend (`backend-django/`, pure-Django migrations & pytest):

```bash
cd backend-django
python manage.py check
python manage.py makemigrations --check --dry-run
pytest
```

Frontend (`frontend/`):

```bash
cd frontend
npm ci
npm run lint
npm test
npm run build
```

Desktop contributions happen in [`bestwayec/bw-tauri`](https://github.com/bestwayec/bw-tauri) — the Tauri kiosk exam client lives there, not in this repo.

## Commit style

Use [Conventional Commits](https://www.conventionalcommits.org/):

* `feat: add points leaderboard export`
* `fix(backend): hide correctAnswer until grading completes`
* `docs: update seed instructions`
* `chore: update django dependencies`

Keep PRs small and focused. One feature/fix per PR.

## Pull Request rules

* Target `main`.
* Fill in the PR template: summary, what/why, how tested, screenshots for UI.
* Checklist: lint + tests + build pass, Django migration (`python manage.py makemigrations`) included if models changed, no secrets/`.env` committed.
* CI (`.github/workflows/ci.yml`) must be green. Tagged desktop releases (`bestway-app-vX.Y.Z`) ship from [`bestwayec/bw-tauri`](https://github.com/bestwayec/bw-tauri).

## Reporting bugs / requesting features

Use the issue templates (Bug report / Feature request). Include:

* backend / frontend version, steps to reproduce, expected vs actual, logs (`docker compose logs backend`), screenshots for UI.

## Security

Do NOT open public issues for vulnerabilities. See [SECURITY.md](SECURITY.md) — report via GitHub Security Advisory or `otashdev1@gmail.com`. Response within 48h.

## License

By contributing, you agree your contributions are licensed under [GPL-3.0](LICENSE).
