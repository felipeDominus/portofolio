# CI/CD Architecture

This document describes the end-to-end CI/CD setup: workflows, jobs, Docker, and Nginx.

---

## Overview

| Workflow | File | Triggers | Purpose |
|----------|------|----------|---------|
| **CI/CD** | `.github/workflows/ci-cd.yml` | `push` / `pull_request` to `main` or `master` | Lint, build, **GitHub Pages** (`pages_build` → `pages_deploy`) on push to `main`/`master`, Docker image push to GHCR, optional **`aws_deploy`** (S3 + CloudFront) when repository variable `AWS_S3_BUCKET` is set |
| **CodeQL** | `.github/workflows/codeql.yml` | `push` / `pull_request` to `main` or `master` | Security and code quality analysis |

## Dual static deployments

Two separate static publishes run from the same workflow on **push** to `main` or `master`: **GitHub Pages** (staging) and, when configured, **AWS** (production). Step-by-step job definitions are under **Job 3** and **Job 4** in this document.

### GitHub Pages vs AWS

| | **GitHub Pages** | **AWS (S3 + CloudFront)** |
|---|------------------|---------------------------|
| **Role** | Staging / preview URL | Production site |
| **`VITE_BASE`** | `/<repo>/` for project repos, or `/` for `*.github.io` repos | `/` (root-hosted domain) |
| **Jobs** | `pages_build` → `pages_deploy` | `aws_deploy` |
| **Gating** | Push to `main`/`master`; repo **Settings → Pages → Source: GitHub Actions** | Repository variable **`AWS_S3_BUCKET`** non-empty |
| **IAM / OIDC** | Not applicable | [AWS-DEPLOYMENT.md](./AWS-DEPLOYMENT.md) |

### Runtime (where traffic goes)

```mermaid
flowchart LR
  U1[Users] --> PagesURL[GitHubPages_staging]
  U2[Users] --> R53[Route53_fsdm.tech]
  R53 --> CF[CloudFront]
  CF --> S3Priv[S3_private_OAC]
```

CI uploads build output only on **`main`/`master` pushes** (not on pull requests): `pages_build` / `pages_deploy` publish to Pages; `aws_deploy` syncs to S3 when the bucket variable is set. End users reach production at **`https://fsdm.tech/`** via **Route 53** (DNS **alias** to CloudFront) → **CloudFront** (TLS via ACM in `us-east-1`) → **S3**; they do not browse the bucket directly.

### Production AWS stack (summary)

- **Route 53:** Public hosted zone for **`fsdm.tech`**; **A**/**AAAA** **alias** records point the apex (and **`www`** if used) at the **CloudFront distribution**; domain registration uses the same four **`awsdns-*`** nameservers as the zone (see [AWS-DEPLOYMENT.md](./AWS-DEPLOYMENT.md)).
- **S3:** Private bucket; **CloudFront** with **Origin Access Control (OAC)** and a bucket policy that allows only CloudFront to read objects.
- **CloudFront:** **Default root object** `index.html` so `/` resolves after deploy; **custom error responses** map 403/404 to `index.html` with 200 for SPA deep links; **alternate domain names** and **ACM** certificate in **`us-east-1`** for **`fsdm.tech`** (see [AWS-DEPLOYMENT.md](./AWS-DEPLOYMENT.md)).
- **Deploy identity:** IAM user with access keys, or **OIDC → IAM role**, with a least-privilege policy (S3 sync + invalidation only)—policy JSON lives in that doc, not duplicated here.

### Architecture diagram (Mermaid)

GitHub renders Mermaid in this file. Below: full pipeline, then Docker build stages.

**Pipeline (workflows + jobs):**

```mermaid
flowchart TB
  subgraph trigger["Trigger"]
    E[push or pull_request to main/master]
  end

  subgraph workflows["Workflows"]
    E --> CI
    E --> CodeQL
  end

  subgraph ci_job["CI job: Lint & Build"]
    CI[ci-cd.yml]
    A1[Checkout]
    A2[Setup Node.js]
    A3[npm ci]
    A4[Lint]
    A5[Build]
    CI --> A1 --> A2 --> A3 --> A4 --> A5
  end

  A5 --> branch{event?}

  branch -->|pull_request| pr_only[CI only on PR]
  branch -->|push to main/master| pages_flow["pages_build → pages_deploy"]
  branch -->|push to main/master| cd_job
  branch -->|push to main/master| aws_deploy

  subgraph cd_job["CD job: Docker Build & Push"]
    B1[Checkout]
    B2[Docker Buildx]
    B3[Log in GHCR]
    B4[Metadata / tags]
    B5[Build & push image]
    B1 --> B2 --> B3 --> B4 --> B5
    B5 --> GHCR[ghcr.io/owner/repo]
  end

  subgraph aws_deploy["aws_deploy — when AWS_S3_BUCKET is set"]
    W1[Checkout]
    W2[Setup Node]
    W3[npm ci]
    W4[Build with VITE_BASE=/]
    W5[configure-aws-credentials]
    W6[s3 sync + optional CloudFront invalidation]
    W1 --> W2 --> W3 --> W4 --> W5 --> W6
    W6 --> S3CF[S3 and CloudFront cache]
  end

  subgraph codeql_job["CodeQL workflow: Analyze"]
    CodeQL[codeql.yml]
    D1[Checkout]
    D2[Initialize CodeQL]
    D3[Perform CodeQL Analysis]
    CodeQL --> D1 --> D2 --> D3
    D3 --> Security[Security tab / PR checks]
  end
```

**Docker image build (multi-stage):**

```mermaid
flowchart LR
  subgraph builder["Stage: builder (node:24-alpine)"]
    P[package.json]
    N[npm ci]
    S[Copy source]
    V[npm run build]
    P --> N --> S --> V
    V --> dist["dist/"]
  end

  subgraph runner["Stage: runner (nginx:alpine)"]
    NGX[nginx.conf]
    HTML["/usr/share/nginx/html"]
    dist --> HTML
    NGX --> HTML
    HTML --> Serve[Serve on :80]
  end

  builder --> runner
```

**Pipeline flow (CI/CD workflow):** PRs run **CI** only (plus CodeQL). Pushes to `main`/`master` run **CI**, then in parallel **Pages** (`pages_build` → `pages_deploy`), **Docker** (`cd`), and optionally **`aws_deploy`** when `AWS_S3_BUCKET` is set. See [Dual static deployments](#dual-static-deployments) for staging vs production.

**CodeQL workflow** runs in parallel with CI (separate workflow):

```
push or pull_request
        │
        ▼
┌─────────────────────────────────────────────────────────────────────────┐
│  Analyze job (CodeQL)                                                    │
│  1. Checkout repository                                                 │
│  2. Initialize CodeQL (javascript-typescript)                            │
│  3. Perform CodeQL Analysis                                              │
│     → results in Security tab / PR checks                                │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## CI/CD Workflow (`.github/workflows/ci-cd.yml`)

### Triggers

- **Push** to `main` or `master`
- **Pull request** targeting `main` or `master`

### Job 1: `ci` — Lint & Build

Runs on every push and every PR. Must pass before the **cd**, **pages_build**, and **aws_deploy** jobs on pushes to `main`/`master` (`needs: ci`).

| Step | Action | Purpose |
|------|--------|---------|
| **Checkout** | `actions/checkout@v5` | Clone the repository into the runner. |
| **Setup Node.js** | `actions/setup-node@v5` | Install Node.js **24** and enable `npm` cache. |
| **Install dependencies** | `npm ci` | Install exact versions from `package-lock.json` (reproducible). |
| **Lint** | `npm run lint` | Run ESLint; fails the job on errors. |
| **Build** | `npm run build` | Run Vite build with default `base` (typically `/` in CI unless env overrides). |

### Job 2: `cd` — Docker Build & Push

Runs only on **push** to `main` or `master` (not on PRs). Depends on `ci` passing.

| Step | Action | Purpose |
|------|--------|---------|
| **Checkout** | `actions/checkout@v5` | Fresh clone for the Docker build context. |
| **Set up Docker Buildx** | `docker/setup-buildx-action@v4` | Enable Buildx for multi-stage and caching. |
| **Log in to Container Registry** | `docker/login-action@v4` | Authenticate to GitHub Container Registry (`ghcr.io`) with `GITHUB_TOKEN`. |
| **Extract metadata for Docker** | `docker/metadata-action@v6` | Generate image tags and labels (branch, SHA, `latest` on main/master). |
| **Build and push Docker image** | `docker/build-push-action@v7` | Build the Dockerfile and push to `ghcr.io/<owner>/<repo>`. Uses GHA cache. |

**Output:** Image available as e.g. `ghcr.io/<owner>/<repo>:latest`, branch tag, SHA tag.

### Job 3: pages_build and pages_deploy (staging)

Runs only on **push** to `main` or `master` (not on PRs). **`pages_build`** depends on **`ci`**; **`pages_deploy`** depends on **`pages_build`**. Requires **Settings → Pages → Build and deployment → Source: GitHub Actions** (one-time repo setup).

#### `pages_build` — Build GitHub Pages

| Step | Action | Purpose |
|------|--------|---------|
| **Checkout** | `actions/checkout@v5` | Clone the repository. |
| **Setup Node.js** | `actions/setup-node@v5` | Node **24** and npm cache. |
| **Install dependencies** | `npm ci` | Reproducible install from `package-lock.json`. |
| **Set Vite base for GitHub Pages** | Shell step with `GITHUB_OUTPUT` | If the repo name ends with **`.github.io`**, sets **`VITE_BASE=/`** (user/org site); otherwise **`VITE_BASE=/<repo>/`** (project site under `/<repo>/`). |
| **Build** | `npm run build` with `NODE_ENV=production` and **`VITE_BASE`** from the step above | Staging bundle for the Pages URL path. |
| **Upload Pages artifact** | `actions/upload-pages-artifact@v3` | Uploads `dist/` for the deploy job. |

**Permissions:** `contents: read`.

#### `pages_deploy` — Deploy GitHub Pages

| Step | Action | Purpose |
|------|--------|---------|
| **Deploy to GitHub Pages** | `actions/deploy-pages@v4` | Publishes the artifact to the **github-pages** environment. |

**Permissions:** `pages: write`, `id-token: write`. **Environment:** `github-pages` (exposes deployment URL). The workflow sets `environment.url` from the deploy step output so the run shows the live Pages link.

### Job 4: aws_deploy — AWS S3 + CloudFront (optional production)

Runs only on **push** to `main` or `master` when repository variable **`AWS_S3_BUCKET`** is non-empty. Depends on `ci` passing. The job **only** uploads artifacts to **S3** and (when configured) invalidates **CloudFront**; it does not edit **Route 53**. Visitors open **`https://fsdm.tech/`** (or another hostname you configured): **DNS** resolves to **CloudFront**, which serves the same distribution this job updates. **TLS**, caching, and SPA **custom error responses** are on the distribution; the bucket stays private behind **OAC**—see [AWS-DEPLOYMENT.md](./AWS-DEPLOYMENT.md). Full IAM/OIDC setup: same doc.

| Step | Action | Purpose |
|------|--------|---------|
| **Checkout** | `actions/checkout@v5` | Clone the repo. |
| **Setup Node.js** | `actions/setup-node@v5` | Node 24 + npm cache. |
| **Install dependencies** | `npm ci` | Same as CI. |
| **Build** | `npm run build` with `NODE_ENV=production` and **`VITE_BASE=/`** | Production bundle for root-hosted domain. |
| **Configure AWS credentials** | `aws-actions/configure-aws-credentials@v4` | **OIDC** when `AWS_USE_OIDC` is `true` and secret `AWS_ROLE_ARN` is set; otherwise IAM user keys from `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`. |
| **Sync to S3** | `aws s3 sync dist/ … --delete` | Publish static assets to the private bucket. |
| **Invalidate CloudFront** | `aws cloudfront create-invalidation` | Runs when `AWS_CLOUDFRONT_DISTRIBUTION_ID` is set. |
| **Deployment link (GitHub)** | `environment: aws-production` + `url` | When repository variable **`AWS_DEPLOYMENT_URL`** is set to your live **HTTPS** URL (e.g. CloudFront domain), the job shows **View deployment** in Actions, similar to Pages. |

**Permissions:** `contents: read`, `id-token: write` (OIDC), **`deployments: write`** (deployment record + URL on the job).

**Variables / secrets:** See [AWS-DEPLOYMENT.md](./AWS-DEPLOYMENT.md) (bucket, region, distribution id, **`AWS_DEPLOYMENT_URL`**, OIDC vs keys). That doc also explains what GitHub **masks in logs** vs **repository variables** (may appear in command output).

---

## CodeQL Workflow (`.github/workflows/codeql.yml`)

Runs on every push and every PR, independent of the CI/CD workflow. Used for security and quality checks.

| Step | Action | Purpose |
|------|--------|---------|
| **Checkout repository** | `actions/checkout@v5` | Clone the repo so CodeQL can analyze the code. |
| **Initialize CodeQL** | `github/codeql-action/init@v4` | Set up CodeQL and the database for `javascript-typescript`. |
| **Perform CodeQL Analysis** | `github/codeql-action/analyze@v4` | Run queries, upload results to the Security tab and PR checks. |

**Output:** Code Scanning results in the repo’s **Security** tab and as status checks on the PR.

---

## Docker Build

### Multi-stage Dockerfile

| Stage | Base image | Purpose |
|-------|------------|---------|
| **builder** | `node:24-alpine` | Install deps and run `npm run build` to produce `dist/`. |
| **runner** | `nginx:alpine` | Serve the built static files with Nginx. |

**Flow:**

1. **Build stage:** Copy `package*.json` → `npm ci` → copy source → `npm run build` → `dist/` is created.
2. **Production stage:** Copy `nginx.conf` and `dist/` from builder → Nginx serves them on port 80.

### Nginx Configuration (`nginx.conf`)

- **Listen:** Port 80.
- **Root:** `/usr/share/nginx/html` (where `dist/` is copied in the image).
- **SPA routing:** `try_files $uri $uri/ /index.html` so client-side routes work on refresh and direct links.
- **Static assets:** JS, CSS, images, fonts get long-lived cache (`expires 1y`, `Cache-Control: public, immutable`).

### Why Nginx Alpine (and not Apache httpd)?

We use **`nginx:alpine`** in the final Docker stage to serve the static SPA. Here’s how it compares to **Apache httpd** for this use case, and why Nginx Alpine is the better fit.

| Aspect | nginx:alpine | httpd (Apache) |
|--------|----------------|----------------|
| **Image size** | ~40 MB (Alpine base, minimal Nginx) | ~145 MB (Debian-based) or ~55 MB (Alpine-based `httpd:alpine`) — still larger than nginx:alpine. |
| **Static file performance** | Event-driven, very efficient for many small static files and concurrent connections. | Process/thread per request; fine for static but typically uses more memory under concurrency. |
| **Config for SPA** | One directive: `try_files $uri $uri/ /index.html`. | Needs `FallbackResource` or `RewriteRule`; slightly more verbose. |
| **Memory footprint** | Low; single process, worker model. | Higher; MPM (e.g. worker/prefork) uses more RAM per connection. |
| **Ecosystem** | Default choice in most “static site in Docker” examples and docs; easy to find snippets. | Common for dynamic apps (PHP, etc.); less often used as the only static server in a container. |
| **Alpine variant** | Official `nginx:alpine` is mature and widely used. | `httpd:alpine` exists but is less common than nginx:alpine. |

**Conclusion:** For a **static SPA in a container** (no server-side rendering, no PHP/Perl), **nginx:alpine is the better choice**: smaller image, lower memory use, simple SPA config, and a standard in the Docker/static-serving world. Apache httpd is a good fit when you need its features (e.g. `.htaccess`, mod_rewrite-heavy setups, or integration with other Apache modules); for “serve `dist/` with SPA fallback,” Nginx Alpine is simpler and more efficient.

### Build Context (`.dockerignore`)

Excluded from the Docker build context to keep the image small and avoid invalidating cache with irrelevant files:

- `node_modules`, `dist`, `.git`, `.github`, `*.md`, `.gitignore`, `.env*`, `.DS_Store`, `*.log`, `.vscode`, `.idea`.

---

## End-to-End Flow

1. **Developer pushes or opens a PR** to `main`/`master`.
2. **Husky** runs `npm run lint` on every `git commit` (pre-commit hook).
3. **CI** runs on every push/PR: checkout → Node 24 → `npm ci` → lint → build. **CodeQL** runs in parallel on the same triggers.
4. On **PR:** only CI (+ CodeQL). On **push to `main`/`master`:** CI unlocks **`cd`**, **`pages_build`/`pages_deploy`**, and (if `AWS_S3_BUCKET` is set) **`aws_deploy`**. Staging vs production static hosting is summarized in [Dual static deployments](#dual-static-deployments).
5. **Artifacts:** GHCR image from `cd`; Pages URL from `pages_deploy`; S3 + CloudFront from `aws_deploy` when configured—see [AWS-DEPLOYMENT.md](./AWS-DEPLOYMENT.md) for AWS verification.

---

## Component Summary

| Component | Role |
|-----------|------|
| **Checkout / Setup Node.js / npm ci / lint / build** | Shared pattern for CI and deploy jobs; Husky lint on commit locally. |
| **Docker Buildx + GHCR login + build/push** | Multi-stage image to `ghcr.io/<owner>/<repo>`. |
| **`upload-pages-artifact` + `deploy-pages`** | Staging static site on GitHub Pages ([dual deployments](#dual-static-deployments)). |
| **AWS CLI (S3 sync + invalidation)** | Production static assets; users hit **CloudFront**, not S3 directly. |
| **CodeQL init + analyze** | Security / quality results in the Security tab and PR checks. |
| **Nginx (Docker image)** | Serves `dist/` in the container with SPA routing and asset caching. |
