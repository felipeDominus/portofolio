# Portfolio

A React portfolio application built with **Vite**. CI/CD is **GitHub Actions**: lint/build on every push and PR; on `main`/`master` it also publishes **Docker** to **GHCR** and runs two optional static deploys—**GitHub Pages** (staging) and **AWS** (production) when configured. See [docs/CI-CD-ARCHITECTURE.md](docs/CI-CD-ARCHITECTURE.md) for the full pipeline and [docs/AWS-DEPLOYMENT.md](docs/AWS-DEPLOYMENT.md) for AWS setup (S3, CloudFront, IAM/OIDC).

## Tech Stack

- **React 19** + **Vite 8**
- **Node.js 24** (local dev and CI — see `.github/workflows/ci-cd.yml`)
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

## Deployment

- **Production:** **`https://fsdm.tech/`** — **Route 53** (DNS alias to **CloudFront**) → **CloudFront** (TLS via **ACM** in `us-east-1`) → **private S3** (content published by **`aws_deploy`**). Staging remains **GitHub Pages** (subpath `VITE_BASE`, e.g. `/<repo>/`).
- **Two static deployments:** **GitHub Pages** = staging; **AWS S3 + CloudFront** = production at the site root (`VITE_BASE=/`) when you set repo variables and credentials. Details: [docs/AWS-DEPLOYMENT.md](docs/AWS-DEPLOYMENT.md).
- **Docker:** The same workflow pushes a multi-stage image to **GHCR** on every push to `main`/`master`.

**Docs:** [docs/CI-CD-ARCHITECTURE.md](docs/CI-CD-ARCHITECTURE.md) (workflows, jobs, `pages_build` / `pages_deploy` / `aws_deploy`, Docker, Nginx). [docs/AWS-DEPLOYMENT.md](docs/AWS-DEPLOYMENT.md) (bucket, CloudFront OAC, default root object, SPA errors, IAM or OIDC).

### GitHub setup

1. Push this repo; default branch **`main`** or **`master`**.
2. **Pages:** **Settings → Pages → Build and deployment → Source: GitHub Actions** (required for `pages_deploy`).
3. **AWS (optional):** Set `AWS_S3_BUCKET` and follow [docs/AWS-DEPLOYMENT.md](docs/AWS-DEPLOYMENT.md) for secrets, region, CloudFront distribution id, and Route 53. Set **`AWS_DEPLOYMENT_URL`** to **`https://fsdm.tech/`** so the **`aws_deploy`** job shows a **View deployment** link in Actions (use the CloudFront domain URL only while DNS is not ready).

### Run the published image

```bash
docker run -p 8080:80 ghcr.io/<owner>/<repo>:latest
```

Open **http://localhost:8080** (adjust host port as needed).
