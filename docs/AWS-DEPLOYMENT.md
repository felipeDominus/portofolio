# AWS deployment (S3 + CloudFront)

This guide walks through **everything** you need to host this Vite SPA on AWS and deploy from **GitHub Actions**: S3 (private bucket), CloudFront (CDN + TLS), and CI authentication (**IAM**—either an IAM user with access keys, or **GitHub OIDC → IAM role**, which is the closest equivalent to a “service account” with short-lived credentials).

**Relationship to GitHub Actions:** The workflow can publish **two** static sites when configured: **GitHub Pages** (staging, `pages_build` → `pages_deploy`) and **AWS** (production, `aws_deploy` when repository variable `AWS_S3_BUCKET` is set). This file covers **AWS only**—bucket, CloudFront, and credentials. For job order, triggers, and Pages vs AWS, see [CI-CD-ARCHITECTURE.md](./CI-CD-ARCHITECTURE.md).

**Staging:** You can keep **GitHub Pages** as a free preview (`VITE_BASE=/<repo>/`). **Production on AWS** uses `VITE_BASE=/` (see [CI-CD-ARCHITECTURE.md](./CI-CD-ARCHITECTURE.md)).

### Security and this public document

- **Nothing in this repo should be a copy of your real credentials.** Use GitHub **Secrets** for access keys, `AWS_ROLE_ARN`, and similar—never commit them, paste them into issues, or put them in tracked `.env` files.
- **Account IDs, ARNs, bucket names, and CloudFront IDs** in examples below are **placeholders** (e.g. `your-bucket`, `111111111111`, `E123456789EXAM`). Replace them with **your** values in the AWS Console and in GitHub; do not treat example numbers as real identifiers.
- **Workflow logs:** GitHub **redacts secret values** in Actions output. **Repository variables** (bucket name, distribution ID, region) are **not** automatically redacted and can appear in command lines in logs—restrict who can view **Actions** and **Environments** for this repository. Prefer **OIDC (Option B)** over long-lived IAM access keys.
- This file describes **patterns**; keep the actual policy JSON and trust policy in **your** AWS account and in **GitHub Secrets**, not in the git history of a public fork.

### Regions in this doc (disclosure vs security)

- **S3 and IAM API region:** Where you create the **bucket** and where GitHub Actions calls **S3/CloudFront APIs** is **not** a password. Knowing a region only narrows which AWS location might hold your objects; it does **not** grant access. Many teams still **avoid naming a specific region** in public READMEs so the docs stay generic—set repository variable **`AWS_REGION`** to the **same** region as your bucket (see [`.github/workflows/ci-cd.yml`](../.github/workflows/ci-cd.yml) for behavior when it is unset).
- **ACM + CloudFront TLS:** AWS **requires** public certificates used by **CloudFront** to live in **ACM `us-east-1` (N. Virginia)**. That is a **platform rule**, not “where your site data is stored,” and is widely documented by AWS.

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
- **Region** for S3 and IAM API calls: choose any AWS Region for the bucket and set **`AWS_REGION`** in GitHub to **match** that bucket. **CloudFront is global** (edge); the **origin bucket** stays in the region you picked.
- **GitHub repo** where Actions run (same repo as this code).
- **Custom domain (this project):** **Route 53** hosts DNS for **`fsdm.tech`**; **ACM public certificate in `us-east-1`** is required for CloudFront alternate domain names (ACM for CloudFront must always be in **us-east-1**).

Throughout this doc, **bucket names**, **account IDs**, and **CloudFront distribution IDs** stay as **placeholders** in examples (`your-bucket`, `111111111111`, `E123456789ABC`). The **public hostname** **`fsdm.tech`** is documented as this repo’s production site; forks should replace it with their own domain where relevant.

---

## Architecture (production)

### Production architecture (this project)

| Layer | Role |
|--------|------|
| **Public URL** | **`https://fsdm.tech/`** — production SPA (set GitHub variable **`AWS_DEPLOYMENT_URL`** to this URL so Actions shows the correct deployment link). Add **`https://www.fsdm.tech/`** in Cognito and DNS only if you use **`www`** on the certificate and in Route 53. |
| **DNS** | **Route 53** — public **hosted zone** for **`fsdm.tech`**. Domain registration is in **Route 53**; the **four** delegated nameservers (`ns-*.awsdns-*`) on the registered domain must match the **NS** record set in that hosted zone. |
| **TLS** | **ACM** — public certificate in **`us-east-1`** only, attached to the CloudFront distribution; **alternate domain names (CNAMEs)** on the distribution must exactly match names on the certificate. |
| **CDN + HTTPS** | **CloudFront** — viewers use HTTPS; **Origin Access Control (OAC)** reads objects from S3. |
| **Origin** | **S3** — private bucket; **`aws_deploy`** syncs `dist/` here; browsers never talk to S3 directly. |
| **CI/CD** | **GitHub Actions** — on push to `main`/`master`, job **`aws_deploy`** builds with **`VITE_BASE=/`**, runs **`aws s3 sync`**, and optionally **`cloudfront create-invalidation`**. |

**End-to-end traffic (visitors):** browser → **DNS lookup** (`fsdm.tech` → Route 53) → **alias** targets **CloudFront** → **TLS** (ACM) → **CloudFront** fetches from **S3** via OAC.

```mermaid
flowchart TB
  subgraph visitors [Visitors]
    users[Browser]
  end
  subgraph r53 [Route 53]
    hz[Public hosted zone fsdm.tech]
    alias[Alias A and AAAA to CloudFront]
    hz --> alias
  end
  subgraph gh [GitHub Actions aws_deploy]
    build[npm run build VITE_BASE=/]
    creds[configure-aws-credentials]
    sync[s3 sync dist]
    inv[CloudFront invalidation]
    build --> creds --> sync --> inv
  end
  subgraph aws [AWS]
    s3[S3 private bucket]
    cf[CloudFront plus ACM TLS plus OAC]
    s3 --> cf
  end
  users --> hz
  alias --> cf
  cf --> s3
  sync --> s3
  inv --> cf
```

- **S3:** Stores `dist/`; **block public access** on; no public ACLs.
- **CloudFront:** HTTPS and caching; **OAC** so only CloudFront reads the bucket (not legacy OAI).

**SPA routing:** Configure **custom error responses** so **403** and **404** return `/index.html` with **200** (see [Custom error responses (SPA)](#custom-error-responses-spa)), or use a CloudFront Function.

---

## Recommended order of work

Do these in order the first time:

1. [Find your AWS account ID](#find-your-aws-account-id) (you need it for ARNs).
2. [Route 53 hosted zone and registrar nameservers](#route-53-custom-domain) — create the public zone for **`fsdm.tech`** (if needed) and ensure the domain uses the zone’s **four** `awsdns-*` nameservers.
3. [Create S3 bucket](#1-s3-bucket) and note **bucket name** and **region**.
4. [Create CloudFront distribution + OAC](#2-cloudfront-origin-access-oac) and [apply bucket policy](#2-cloudfront-origin-access-oac); note **distribution ID**.
5. [SPA custom error responses](#custom-error-responses-spa) on the distribution.
6. [ACM certificate in us-east-1](#3-acm-certificate-custom-domain) — request for **`fsdm.tech`** (and **`www.fsdm.tech`** if needed); **DNS validation** records in the same hosted zone; wait until **Issued**.
7. Edit CloudFront → **Alternate domain name (CNAME)** → add **`fsdm.tech`** (and **`www.fsdm.tech`** if on the cert) → **Custom SSL certificate** → select the ACM cert → wait until **Deployed**.
8. [Route 53 alias records](#route-53-custom-domain) — **A** (and optional **AAAA**) **alias** from apex (**`fsdm.tech`**) and from **`www`** if used → this **CloudFront distribution**.
9. Choose **one** deployment identity: [Option A (IAM user + keys)](#option-a-iam-user-and-access-keys) *or* [Option B (OIDC)](#option-b-github-oidc-recommended).
10. [Configure GitHub](#github-repository-configuration) (secrets + variables); set **`AWS_DEPLOYMENT_URL`** to **`https://fsdm.tech/`** for this project.
11. Push to `main` or `master` and confirm the **`aws_deploy`** job succeeds.

---

## Find your AWS account ID

- **Console:** top-right account menu → **Account** — copy **Account ID** (12 digits).
- **CLI:** `aws sts get-caller-identity --query Account --output text`

You will use this in IAM ARNs (e.g. `arn:aws:iam::<your-account-id>:role/<role-name>`).

---

## Infrastructure (everyone does this first)

### 1. S3 bucket

1. Open **S3** → **Create bucket**.
2. **Bucket name:** globally unique (e.g. `your-org-portfolio-prod`).
3. **Region:** pick the AWS Region where you want the bucket; use the **same** value for **`AWS_REGION`** in GitHub.
4. **Block Public Access:** keep **all** settings **on**.
5. **Versioning:** optional.
6. Create the bucket.

### 2. CloudFront origin access (OAC)

1. **CloudFront** → **Create distribution**.
2. **Origin domain:** choose the S3 bucket’s **REST API** origin (from the dropdown). Do **not** use the legacy “website endpoint” for OAC setups.
3. Under **Origin access:** choose **Origin access control settings** → **Create control setting** (OAC). Use the recommended signing behavior.
4. After you save the distribution draft, AWS shows a **bucket policy** snippet. Apply it to the bucket so CloudFront’s OAC principal can `s3:GetObject` on `arn:aws:s3:::your-bucket/*`.
5. **Default cache behavior:** defaults are usually fine to start; you can tune caching later.
6. **Default root object:** Set to **`index.html`** (under the distribution’s **General** settings, or when creating the distribution—field name may vary slightly by console version). This makes **`/`** return the SPA; without it, the root URL often returns **AccessDenied** for a **private** S3 origin behind OAC.
7. Create the distribution and wait until **Deployed**. Copy the **Distribution ID** (for `AWS_CLOUDFRONT_DISTRIBUTION_ID`).

### Custom error responses (SPA)

In the distribution → **Error pages** (or **General** → **Custom error responses**):

| HTTP error | Response page | Response code | Error caching TTL |
|------------|---------------|---------------|-------------------|
| **403** | `/index.html` | **200** | 0–60 seconds |
| **404** | `/index.html` | **200** | 0–60 seconds |

S3 + OAC often returns **403** for missing objects; mapping **403** avoids broken client-side routes on refresh.

### 3. ACM certificate (custom domain)

1. **ACM** in region **`us-east-1`** only → **Request** public certificate → **DNS validation**.
2. Add **fully qualified domain names** that match what users will type and what you will add on CloudFront—for this project typically **`fsdm.tech`** and, if you use it, **`www.fsdm.tech`**. (A wildcard `*.fsdm.tech` does **not** cover the bare apex.)
3. In **Route 53**, create the ACM **validation CNAME** records (use **Create records in Route 53** from the ACM console when available). Wait until certificate status is **Issued**.
4. Edit the CloudFront distribution → **Alternate domain name (CNAME)** → add **`fsdm.tech`** (and **`www.fsdm.tech`** if on the certificate).
5. **Custom SSL certificate:** select the ACM certificate from **`us-east-1`** → save → wait until the distribution is **Deployed**.
6. Point **production DNS** at CloudFront using [Route 53 alias records](#route-53-custom-domain) (preferred for apex); do not rely on a bare **CNAME** at the zone apex.

Forks and other domains: replace **`fsdm.tech`** / **`www.fsdm.tech`** with your own hostnames everywhere above.

---

## Route 53 (custom domain)

Use this section with **Route 53** as DNS for **`fsdm.tech`** (domain registered in **Route 53** or transferred in; nameservers delegated to the hosted zone).

### Hosted zone and nameserver delegation

1. **Route 53** → **Hosted zones** → **Create hosted zone** → **Public hosted zone** → Domain name **`fsdm.tech`** (if it does not already exist).
2. Open the zone → copy the **NS** record values (four names like `ns-xxxx.awsdns-…`).
3. **Route 53** → **Registered domains** → **`fsdm.tech`** → **Add or edit name servers** → paste the **same four** nameservers as in the hosted zone. They must match exactly, or public DNS will not use your zone (and ACM validation and alias records will not work).
4. Confirm delegation from your machine: `dig NS fsdm.tech +short @8.8.8.8` should return the four **`awsdns`** hosts (resolver cache can lag; use `@8.8.8.8` or `@1.1.1.1` to verify).

### ACM validation records

- While the certificate is **Pending validation**, ACM shows **CNAME** names (usually under `_` labels) and targets ending in **`acm-validations.aws.`**. Create those records **in this hosted zone** (ACM can create them for you). They are separate from the **alias** records below.

### Alias records to CloudFront (production traffic)

After CloudFront has **alternate domain names** and a **Deployed** distribution:

1. **Create record** in zone **`fsdm.tech`**.
2. **Apex** (`fsdm.tech`): leave **Record name** blank; **Record type** **A**; enable **Alias**; **Route traffic to** → **Alias to CloudFront distribution** → choose your distribution.
3. Optionally repeat with **AAAA** for IPv6.
4. If you use **`www`**: create **A** (or **AAAA**) **alias** to the **same** distribution, or a **CNAME** **`www`** → the distribution domain name **`dxxxx.cloudfront.net`** (only if **`www.fsdm.tech`** is on the certificate and on CloudFront).

Alias to CloudFront is the right pattern for the **zone apex**; a **CNAME** at apex is not allowed in plain DNS.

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
      "Resource": "arn:aws:cloudfront::111111111111:distribution/E123456789ABC"
    }
  ]
}
```

- **`s3:ListBucket`** on the bucket ARN is required for `aws s3 sync` to list prefixes.
- **`cloudfront:CreateInvalidation`** must target the **full distribution ARN** as shown—substitute your account id and distribution id (not the placeholder values above).

---

## Option A: IAM user and access keys

Use when you want the fastest setup. **Rotate keys** on a schedule; prefer Option B for production hygiene.

### Create the IAM user

1. **IAM** → **Users** → **Create user**.
2. **User name:** e.g. `example-ci-deploy-user` (pick your own; avoid reusing names from public examples verbatim if you prefer).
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
        "Federated": "arn:aws:iam::111111111111:oidc-provider/token.actions.githubusercontent.com"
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

- Replace `111111111111` with your **account ID** (12 digits from the console or `aws sts get-caller-identity`).
- Replace `YOUR_GITHUB_ORG/YOUR_REPO` with your GitHub **owner/name** (case-sensitive; for org `acme` and repo `portfolio`, use `repo:acme/portfolio:ref:refs/heads/main`).
- If your default branch is **`master`**, use `refs/heads/master` instead of `main`.
- To allow **both** `main` and `master`, you can use two statements or a wildcard pattern you are comfortable with (tighten as much as your workflow allows).

**Federated ARN:** If your OIDC provider ARN differs, copy it from **IAM → Identity providers** and substitute it in `Principal.Federated`.

### 4. Permissions policy on the role

Attach the [same JSON policy](#iam-permissions-for-deployment-shared-policy) as an **inline policy** (or a dedicated customer-managed policy) on this role—**not** `AdministratorAccess`.

### 5. Role ARN for GitHub

**IAM** → **Roles** → your role → copy the **ARN** from the console (e.g. `arn:aws:iam::<your-account-id>:role/<your-role-name>`)—paste that value into GitHub Secret `AWS_ROLE_ARN` only; do not commit it.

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
| `AWS_REGION` | Recommended | Code for the AWS Region where the S3 bucket lives | Region for AWS API calls in **`aws_deploy`**; must match the bucket. If unset, the workflow uses a **default** defined in [`.github/workflows/ci-cd.yml`](../.github/workflows/ci-cd.yml)—set the variable explicitly so you do not rely on that default. |
| `AWS_CLOUDFRONT_DISTRIBUTION_ID` | Optional | *(id from CloudFront console)* | If set, workflow runs `create-invalidation` for `/*` |
| `AWS_DEPLOYMENT_URL` | Recommended | `https://fsdm.tech/` | **HTTPS** URL of the live site. For this project use the **custom domain** (trailing slash matches Cognito callback URL style in the API deploy checklist). You can use the **`dxxxx.cloudfront.net`** URL until DNS is ready. When set, the **`aws_deploy`** job shows a **View deployment** link in Actions (same idea as GitHub Pages). |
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
4. Open **`https://fsdm.tech/`** (or the CloudFront domain while testing); test a client-side route and refresh (SPA).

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
          aws-region: ${{ vars.AWS_REGION }}
      - uses: aws-actions/configure-aws-credentials@v4
        if: vars.AWS_USE_OIDC != 'true'
        with:
          aws-access-key-id: ${{ secrets.AWS_ACCESS_KEY_ID }}
          aws-secret-access-key: ${{ secrets.AWS_SECRET_ACCESS_KEY }}
          aws-region: ${{ vars.AWS_REGION }}
      - run: aws s3 sync dist/ "s3://${AWS_S3_BUCKET}/" --delete --only-show-errors
        env:
          AWS_S3_BUCKET: ${{ vars.AWS_S3_BUCKET }}
```

Exact steps match the repo; the snippet above may omit some `if:` / step names. The real **`configure-aws-credentials`** steps pass **`aws-region`** from **`vars.AWS_REGION`** with a **fallback** when the variable is unset—see [`.github/workflows/ci-cd.yml`](../.github/workflows/ci-cd.yml). Set **`AWS_REGION`** explicitly so production does not rely on that default. Credentials always use **`secrets.*`** (masked in logs); see [Security and this public document](#security-and-this-public-document).

---

## Debugging

| Symptom | Things to check |
|--------|-------------------|
| **403 on `aws s3 sync`** | IAM policy includes `s3:ListBucket` on the bucket ARN and object ARNs; `AWS_REGION` matches bucket region; bucket name correct. |
| **403 from browser via CloudFront** | OAC bucket policy applied; distribution origin points at correct bucket; Route 53 **alias** (or `www` **CNAME**) targets the correct distribution; alternate domain names and ACM cert include the hostname you use. |
| **Wrong site or old host** | `dig NS fsdm.tech @8.8.8.8` shows **awsdns**; apex **`A`**/**AAAA** alias points at **this** CloudFront distribution; clear browser or resolver cache if you recently changed NS. |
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
| **API Gateway HTTP API + Lambda** | Cheap for low traffic; configure **CORS** for **`https://fsdm.tech`** (or your API subdomain) as allowed origin. |
| **ECS Fargate** / **App Runner** | Good if you add the existing **Docker** image or a backend service. |

Frontend: use **`VITE_API_URL`** when you add API calls.
