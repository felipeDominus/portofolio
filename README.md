# Portfolio

A React portfolio application built with **Vite**. CI/CD uses GitHub Actions: lint/build on every push and PR; on `main`/`master` pushes it deploys a **staging** build to **GitHub Pages** (subpath `VITE_BASE`), pushes a **Docker** image to **GHCR**, and—when you configure AWS—deploys **production** to **S3 + CloudFront** (`VITE_BASE=/`). See [docs/AWS-DEPLOYMENT.md](docs/AWS-DEPLOYMENT.md).

## Tech Stack

- **React 19** + **Vite 8**
- **Node.js 22** (local dev and CI — see `.github/workflows/ci-cd.yml`)
- **npm** for package management
- **Docker** (multi-stage: Node build → Nginx serve) for containerized deployment
- **GitHub Actions** — CI/CD, GitHub Pages (staging), optional AWS static deploy, CodeQL

## Quick Start

```bash
npm install
npm run dev
```

## Scripts

| Command | Description |
| ------- | ------------- |
| `npm run dev` | Start dev server (Vite) |
| `npm run build` | Production build |
| `npm run lint` | Run ESLint |
| `npm run preview` | Preview production build |
| `npm test` | Placeholder (exits 0; no tests configured yet) |
| `npm run docker:build` | Build Docker image tagged `portofolio` |
| `npm run docker:run` | Run container with **host port 8080** → container 80 |

On `npm install`, the `prepare` script runs **Husky**, which installs Git hooks from the `.husky/` directory. The `pre-commit` hook runs:

```bash
npm run lint
```

So each `git commit` runs ESLint first and aborts on lint errors.

## Docker

From the repo root:

```bash
npm run docker:build
npm run docker:run
```

Then open **http://localhost:8080** (maps host `8080` → container `80`).

Alternatively:

```bash
docker build -t portofolio .
docker run -p 80:80 portofolio
```

Then open **http://localhost** (requires binding to port 80 on the host).

The image uses **Nginx** to serve `dist/` with SPA routing (`try_files $uri $uri/ /index.html`) and long-lived caching for hashed static assets.

## Deployment overview

| Target | Role | Base path |
|--------|------|-----------|
| **AWS S3 + CloudFront** | Production static site (when configured) | `VITE_BASE=/` |
| **GitHub Pages** | Free staging / preview URL | `/<repo>/` or `/` for `*.github.io` repos |
| **GHCR Docker image** | Container runs (ECS, App Runner, local, etc.) | N/A (Nginx serves built assets) |

**AWS:** Set repository variables (e.g. `AWS_S3_BUCKET`) and secrets or OIDC per [docs/AWS-DEPLOYMENT.md](docs/AWS-DEPLOYMENT.md). The `aws_deploy` job in [`.github/workflows/ci-cd.yml`](.github/workflows/ci-cd.yml) runs only when `AWS_S3_BUCKET` is non-empty.

**Optional Firebase CLI:** [`firebase.json`](firebase.json) and [`.firebaserc`](.firebaserc) are not used by GitHub Actions for AWS. They remain for optional local Firebase emulator or manual deploys; production SPA behavior on AWS is configured in CloudFront (see AWS doc).

## CI/CD Architecture

Two workflows:

| Workflow | Purpose |
| -------- | ------- |
| **CI/CD** ([`.github/workflows/ci-cd.yml`](.github/workflows/ci-cd.yml)) | **Lint & build** on every push/PR. On **push** to `main`/`master`: **GitHub Pages** (staging), **Docker** → **GHCR**, and **AWS** deploy when `AWS_S3_BUCKET` is set. |
| **CodeQL** ([`.github/workflows/codeql.yml`](.github/workflows/codeql.yml)) | Security / code quality (JavaScript/TypeScript) on push/PR. |

**CI job:** Checkout → Setup Node.js 22 → `npm ci` → Lint → Build.

**CD job** (push to `main`/`master` only): Checkout → Docker Buildx → GHCR login → metadata tags → build and push `ghcr.io/<owner>/<repo>`.

**GitHub Pages** (push to `main`/`master` only): After CI passes, `pages_build` sets `VITE_BASE` for project sites (`/<repo>/`) or `/` for `*.github.io` repos, uploads `dist/`, then `pages_deploy` publishes the site.

**AWS deploy** (push to `main`/`master`, optional): `aws_deploy` builds with `VITE_BASE=/`, syncs `dist/` to S3, optionally invalidates CloudFront.

**CodeQL:** Checkout → Initialize CodeQL → Analyze (results in **Security** tab and PR checks).

**Full documentation:** [docs/CI-CD-ARCHITECTURE.md](docs/CI-CD-ARCHITECTURE.md) — jobs, Docker stages, Nginx, and end-to-end flow.

### GitHub setup

1. Create a repository and push this project.
2. Default branch: `main` or `master`.
3. **Enable GitHub Pages from Actions:** Repository **Settings** → **Pages** → **Build and deployment** → **Source:** **GitHub Actions** (not “Deploy from a branch”). Without this, the `pages_deploy` job cannot publish.
4. On push to `main`/`master`, the workflow publishes the **staging** site to Pages and a **container image** to GHCR. For **AWS production**, add variables and secrets per [docs/AWS-DEPLOYMENT.md](docs/AWS-DEPLOYMENT.md).

### Run the published image

```bash
docker run -p 8080:80 ghcr.io/<owner>/<repo>:latest
```

Open **http://localhost:8080** (adjust host port as needed).
