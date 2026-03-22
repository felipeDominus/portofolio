# AWS deployment (S3 + CloudFront)

This guide walks through **everything** you need to host this Vite SPA on AWS and deploy from **GitHub Actions**: S3 (private bucket), CloudFront (CDN + TLS), and CI authentication (**IAM**—either an IAM user with access keys, or **GitHub OIDC → IAM role**, which is the closest equivalent to a “service account” with short-lived credentials).

**Staging:** You can keep **GitHub Pages** as a free preview (`VITE_BASE=/<repo>/`). **Production on AWS** uses `VITE_BASE=/` (see [CI-CD-ARCHITECTURE.md](./CI-CD-ARCHITECTURE.md)).

---

## Terminology (AWS vs “service account”)

| Idea (GCP / general) | On AWS for this project |
|----------------------|-------------------------|
| Service account | **IAM user** (access keys) or **IAM role** (assumed via OIDC) |
| Service account JSON key in CI | **Access key ID + secret** (Option A) — long-lived; rotate regularly |
| Workload Identity / OIDC | **GitHub OIDC → `sts:AssumeRoleWithWebIdentity`** (Option B) — **recommended**; no static AWS keys in GitHub |

This repo’s workflow ([`.github/workflows/ci-cd.yml`](../.github/workflows/ci-cd.yml)) implements **Option A** or **B** based on the repository variable `AWS_USE_OIDC`.

---

## Prerequisites

- **AWS account** you can administer (IAM, S3, CloudFront, ACM).
- **Region** for S3 and IAM API calls (e.g. `eu-west-1`). The S3 bucket lives in that region; **CloudFront is global**.
- **GitHub repo** where Actions run (same repo as this code).
- **Optional custom domain:** DNS control; **ACM public certificate in `us-east-1`** is required for CloudFront custom hostnames (ACM for CloudFront must be in **us-east-1**).

Throughout this doc, placeholders use account `123456789012`, bucket `your-bucket`, CloudFront distribution id `EDFDVBD6EXAMPLE`, GitHub org `YOUR_GITHUB_ORG` and repo `YOUR_REPO`. Replace with your values.

---

## Architecture (production)

```mermaid
flowchart LR
  subgraph gh [GitHub Actions]
    build[npm run build VITE_BASE=/]
    creds[configure-aws-credentials]
    sync[s3 sync dist]
    inv[CloudFront invalidation]
    build --> creds --> sync --> inv
  end
  subgraph aws [AWS]
    s3[S3 private bucket]
    cf[CloudFront OAC]
    s3 --> cf
  end
  sync --> s3
  users[Users] --> cf
```

- **S3:** Stores `dist/`; **block public access** on; no public ACLs.
- **CloudFront:** HTTPS and caching; **Origin Access Control (OAC)** so only CloudFront reads the bucket (not legacy OAI).

**SPA routing:** Configure **custom error responses** so **403** and **404** return `/index.html` with **200** (see [Custom error responses (SPA)](#custom-error-responses-spa)), or use a CloudFront Function.

---

## Recommended order of work

Do these in order the first time:

1. [Find your AWS account ID](#find-your-aws-account-id) (you need it for ARNs).
2. [Create S3 bucket](#1-s3-bucket) and note **bucket name** and **region**.
3. [Create CloudFront distribution + OAC](#2-cloudfront-origin-access-oac) and [apply bucket policy](#2-cloudfront-origin-access-oac); note **distribution ID**.
4. [SPA custom error responses](#custom-error-responses-spa) on the distribution.
5. [Optional: ACM + custom domain](#4-acm-certificate-custom-domain-only) in `us-east-1`.
6. Choose **one** deployment identity: [Option A (IAM user + keys)](#option-a-iam-user-and-access-keys) *or* [Option B (OIDC)](#option-b-github-oidc-recommended).
7. [Configure GitHub](#github-repository-configuration) (secrets + variables).
8. Push to `main` or `master` and confirm the **`aws_deploy`** job succeeds.

---

## Find your AWS account ID

- **Console:** top-right account menu → **Account** — copy **Account ID** (12 digits).
- **CLI:** `aws sts get-caller-identity --query Account --output text`

You will use this in IAM ARNs (e.g. `arn:aws:iam::123456789012:role/...`).

---

## Infrastructure (everyone does this first)

### 1. S3 bucket

1. Open **S3** → **Create bucket**.
2. **Bucket name:** globally unique (e.g. `your-org-portfolio-prod`).
3. **Region:** e.g. `eu-west-1` (match what you will set as `AWS_REGION` in GitHub).
4. **Block Public Access:** keep **all** settings **on**.
5. **Versioning:** optional.
6. Create the bucket.

### 2. CloudFront origin access (OAC)

1. **CloudFront** → **Create distribution**.
2. **Origin domain:** choose the S3 bucket’s **REST API** origin (from the dropdown). Do **not** use the legacy “website endpoint” for OAC setups.
3. Under **Origin access:** choose **Origin access control settings** → **Create control setting** (OAC). Use the recommended signing behavior.
4. After you save the distribution draft, AWS shows a **bucket policy** snippet. Apply it to the bucket so CloudFront’s OAC principal can `s3:GetObject` on `arn:aws:s3:::your-bucket/*`.
5. **Default cache behavior:** defaults are usually fine to start; you can tune caching later.
6. Create the distribution and wait until **Deployed**. Copy the **Distribution ID** (for `AWS_CLOUDFRONT_DISTRIBUTION_ID`).

### Custom error responses (SPA)

In the distribution → **Error pages** (or **General** → **Custom error responses**):

| HTTP error | Response page | Response code | Error caching TTL |
|------------|---------------|---------------|-------------------|
| **403** | `/index.html` | **200** | 0–60 seconds |
| **404** | `/index.html` | **200** | 0–60 seconds |

S3 + OAC often returns **403** for missing objects; mapping **403** avoids broken client-side routes on refresh.

### 3. ACM certificate (custom domain only)

1. **ACM** in region **`us-east-1`** only → **Request** public certificate → **DNS validation**.
2. Add the CNAME records at your DNS provider that ACM shows.
3. After **Issued**, edit the CloudFront distribution → **Alternate domain name (CNAME)** → add e.g. `www.example.com`.
4. **Custom SSL certificate:** select the ACM certificate from `us-east-1`.
5. Point DNS (CNAME) for `www` to the CloudFront **domain name** (`dxxxx.cloudfront.net`).

---

## IAM permissions for deployment (shared policy)

Whether you use an **IAM user** (Option A) or an **IAM role** (Option B), attach a **least-privilege** policy like below. Replace `your-bucket`, account id, and distribution id.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DeployToBucket",
      "Effect": "Allow",
      "Action": [
        "s3:PutObject",
        "s3:DeleteObject",
        "s3:GetObject",
        "s3:ListBucket"
      ],
      "Resource": [
        "arn:aws:s3:::your-bucket",
        "arn:aws:s3:::your-bucket/*"
      ]
    },
    {
      "Sid": "InvalidateCloudFront",
      "Effect": "Allow",
      "Action": "cloudfront:CreateInvalidation",
      "Resource": "arn:aws:cloudfront::123456789012:distribution/EDFDVBD6EXAMPLE"
    }
  ]
}
```

- **`s3:ListBucket`** on the bucket ARN is required for `aws s3 sync` to list prefixes.
- **`cloudfront:CreateInvalidation`** must target the **full distribution ARN** as shown (not `*` unless you accept broader scope).

---

## Option A: IAM user and access keys

Use when you want the fastest setup. **Rotate keys** on a schedule; prefer Option B for production hygiene.

### Create the IAM user

1. **IAM** → **Users** → **Create user**.
2. **User name:** e.g. `github-actions-portfolio-deploy`.
3. **Provide user access to the AWS Management Console:** **no** (programmatic only).
4. **Set permissions:** **Attach policies directly** is optional; easier: finish the user, then **Add permissions** → **Create inline policy** → JSON → paste the [shared policy](#iam-permissions-for-deployment-shared-policy) (adjusted for your bucket and distribution).
5. Create the user.

### Create access keys

1. Open the user → **Security credentials** → **Create access key**.
2. **Use case:** **Command Line Interface (CLI)** (or **Application running outside AWS**).
3. Store the **Access key ID** and **Secret access key** once; the secret is shown only at creation.

### Map to GitHub

| GitHub secret | Value |
|---------------|--------|
| `AWS_ACCESS_KEY_ID` | Access key ID |
| `AWS_SECRET_ACCESS_KEY` | Secret access key |

You will also set [repository variables](#github-repository-configuration) and keep **`AWS_USE_OIDC` unset** or set to **`false`**.

---

## Option B: GitHub OIDC (recommended)

Lets GitHub Actions obtain **short-lived** credentials by assuming an **IAM role**. No long-lived AWS keys in the repository.

Official references: [GitHub: Configuring OpenID Connect in Amazon Web Services](https://docs.github.com/en/actions/deployment/security-hardening-your-deployments/configuring-openid-connect-in-amazon-web-services), [`aws-actions/configure-aws-credentials`](https://github.com/aws-actions/configure-aws-credentials).

### 1. Add the GitHub OIDC identity provider (once per account)

1. **IAM** → **Identity providers** → **Add provider**.
2. **Provider type:** **OpenID Connect**.
3. **Provider URL:** `https://token.actions.githubusercontent.com`  
   → **Get thumbprint** (AWS fills the thumbprint).
4. **Audience:** `sts.amazonaws.com`
5. **Add provider**.

If this provider already exists (another project set it up), skip this step.

### 2. Create an IAM role trusted by GitHub

1. **IAM** → **Roles** → **Create role**.
2. **Trusted entity type:** **Web identity**.
3. **Identity provider:** `token.actions.githubusercontent.com`.
4. **Audience:** `sts.amazonaws.com`.
5. **Next** — do **not** pick an AWS managed job policy yet; add permissions on the next screen.

### 3. Trust policy (restrict to your repository)

On the role, **Trust relationships** → **Edit trust policy**. Use a policy that only allows your **repo** and the **branch** that deploys (e.g. `main`):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com"
        },
        "StringLike": {
          "token.actions.githubusercontent.com:sub": "repo:YOUR_GITHUB_ORG/YOUR_REPO:ref:refs/heads/main"
        }
      }
    }
  ]
}
```

- Replace `123456789012` with your **account ID**.
- Replace `YOUR_GITHUB_ORG/YOUR_REPO` with your GitHub **owner/name** (case-sensitive; for org `acme` and repo `portfolio`, use `repo:acme/portfolio:ref:refs/heads/main`).
- If your default branch is **`master`**, use `refs/heads/master` instead of `main`.
- To allow **both** `main` and `master`, you can use two statements or a wildcard pattern you are comfortable with (tighten as much as your workflow allows).

**Federated ARN:** If your OIDC provider ARN differs, copy it from **IAM → Identity providers** and substitute it in `Principal.Federated`.

### 4. Permissions policy on the role

Attach the [same JSON policy](#iam-permissions-for-deployment-shared-policy) as an **inline policy** (or a dedicated customer-managed policy) on this role—**not** `AdministratorAccess`.

### 5. Role ARN for GitHub

**IAM** → **Roles** → your role → copy the **ARN**, e.g. `arn:aws:iam::123456789012:role/GitHubActionsPortfolioDeploy`.

| GitHub secret | Value |
|---------------|--------|
| `AWS_ROLE_ARN` | Full role ARN |

Set repository variable **`AWS_USE_OIDC`** to **`true`** (see below).

---

## GitHub repository configuration

Configure this in the GitHub repo: **Settings** → **Secrets and variables** → **Actions**.

### Secrets

| Secret | Option A (IAM user) | Option B (OIDC) |
|--------|---------------------|-----------------|
| `AWS_ACCESS_KEY_ID` | Required | Omit |
| `AWS_SECRET_ACCESS_KEY` | Required | Omit |
| `AWS_ROLE_ARN` | Omit | Required |

Secrets are **encrypted**; workflow `if:` conditions **cannot** test whether a secret is empty—use variables to enable/disable behavior (this repo uses `AWS_S3_BUCKET` and `AWS_USE_OIDC`).

### Variables (repository **Variables** tab)

| Variable | Required | Example | Purpose |
|----------|----------|---------|---------|
| `AWS_S3_BUCKET` | **Yes** (to enable deploy) | `your-bucket` | Non-empty value turns on the `aws_deploy` job |
| `AWS_REGION` | Recommended | `eu-west-1` | Region for AWS API calls (defaults to `eu-west-1` in workflow if unset) |
| `AWS_CLOUDFRONT_DISTRIBUTION_ID` | Optional | `EDFDVBD6EXAMPLE` | If set, workflow runs `create-invalidation` for `/*` |
| `AWS_USE_OIDC` | For Option B | `true` | When exactly `true`, workflow uses `AWS_ROLE_ARN` (OIDC). Otherwise it expects access keys |

### Workflow permissions (OIDC)

The **`aws_deploy`** job in this repo includes:

```yaml
permissions:
  contents: read
  id-token: write
```

**`id-token: write`** is **required** for GitHub to mint the OIDC token used with Option B. Do not remove it if you use OIDC.

### Enable or pause AWS deploys

- **Enable:** set **`AWS_S3_BUCKET`** to your bucket name.
- **Pause:** clear **`AWS_S3_BUCKET`** (empty) or remove the variable.

---

## First deploy and verification

1. Commit and push to **`main`** or **`master`** (must match your trust policy if using OIDC).
2. Open **Actions** → latest workflow run → **`Deploy to AWS (S3 + CloudFront)`** job.
3. Confirm **Configure AWS credentials**, **Sync to S3**, and (if configured) **Invalidate CloudFront** succeed.
4. Open the **CloudFront domain name** or your **custom domain** in a browser; test a client-side route and refresh (SPA).

---

## Workflow snippet (reference)

Implemented in [`.github/workflows/ci-cd.yml`](../.github/workflows/ci-cd.yml):

```yaml
permissions:
  contents: read
  id-token: write

jobs:
  aws_deploy:
    if: github.event_name == 'push' && (github.ref == 'refs/heads/main' || github.ref == 'refs/heads/master') && vars.AWS_S3_BUCKET != ''
    # ...
      - uses: aws-actions/configure-aws-credentials@v4
        if: vars.AWS_USE_OIDC == 'true'
        with:
          role-to-assume: ${{ secrets.AWS_ROLE_ARN }}
          aws-region: ${{ vars.AWS_REGION || 'eu-west-1' }}
      - uses: aws-actions/configure-aws-credentials@v4
        if: vars.AWS_USE_OIDC != 'true'
        with:
          aws-access-key-id: ${{ secrets.AWS_ACCESS_KEY_ID }}
          aws-secret-access-key: ${{ secrets.AWS_SECRET_ACCESS_KEY }}
          aws-region: ${{ vars.AWS_REGION || 'eu-west-1' }}
      - run: aws s3 sync dist/ "s3://${{ vars.AWS_S3_BUCKET }}/" --delete
```

Exact steps match the repo; the snippet above may omit some `if:` / step names.

---

## Debugging

| Symptom | Things to check |
|--------|-------------------|
| **403 on `aws s3 sync`** | IAM policy includes `s3:ListBucket` on the bucket ARN and object ARNs; `AWS_REGION` matches bucket region; bucket name correct. |
| **403 from browser via CloudFront** | OAC bucket policy applied; distribution origin points at correct bucket; custom domain CNAME targets CloudFront. |
| **Stale assets after deploy** | CloudFront invalidation ran; wait a few minutes; check cache headers on `index.html` vs hashed files. |
| **Broken deep links** | Custom error responses 403/404 → `index.html` 200; production build uses **`VITE_BASE=/`**. |
| **OIDC: failed to assume role** | Trust policy `sub` matches `repo:owner/name:ref:refs/heads/branch`; `id-token: write` present; `AWS_ROLE_ARN` correct; branch is allowed. |

---

## Cost vs security (summary)

| Approach | Typical portfolio cost | Security notes |
|----------|------------------------|----------------|
| S3 + CloudFront | Often **cents** (verify [AWS pricing](https://aws.amazon.com/pricing/)) | Private bucket + OAC + HTTPS on CloudFront. |
| IAM user keys | No extra fee | Rotate keys; scope policy to one bucket + one distribution. |
| OIDC role | No extra fee | No static AWS keys in GitHub; **preferred** for CI. |

---

## Future: API + CORS

| Option | Notes |
|--------|--------|
| **API Gateway HTTP API + Lambda** | Cheap for low traffic; configure **CORS** for your site origin or use **`api.example.com`**. |
| **ECS Fargate** / **App Runner** | Good if you add the existing **Docker** image or a backend service. |

Frontend: use **`VITE_API_URL`** when you add API calls.

---

## Optional: `firebase.json` / `.firebaserc`

Not used by the AWS GitHub Actions deploy. Optional for **Firebase CLI** locally. SPA behavior on AWS is configured in **CloudFront**, not `firebase.json`.

---

## Migrating from Firebase Hosting

- **TLS + CDN:** CloudFront + ACM (cert in **us-east-1**) replace Firebase-managed hosting.
- **Deploy:** `aws s3 sync` + invalidation replace `firebase deploy`.
- **CI auth:** Prefer **OIDC** (Option B) instead of storing long-lived GCP service account JSON in GitHub.
