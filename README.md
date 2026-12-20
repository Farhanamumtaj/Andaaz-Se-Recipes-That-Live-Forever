# Andaaz Se – Recipes That Live Forever

## Project Introduction

**Andaaz Se** is a full-stack, multilingual family recipe preservation platform built with React, TypeScript, and a serverless AWS multimodal AI pipeline. It transforms recorded cooking videos spoken in **Tamil, Hindi, or English** into structured, translated heirloom cookbooks—synchronizing spoken stories with visual cooking actions while refusing to guess unmeasured (*"andaaz se"*) quantities.

---

## Problem Statement

Across Indian households, heirloom recipes are rarely written down. They are passed down through spoken instructions, visual cues, and intuition (*"thoda"*, *"konjam"*, *"by eye"*). Traditional recipe apps force cooks to type exact measurements, while generic AI tools hallucinate weights and volumes when they see a freehand pour. As generations move apart, these family recipes and the stories behind them risk being lost forever.

**Andaaz Se** solves this by capturing natural cooking videos as they happen, aligning speech with visual actions, preserving unmeasured quantities honestly until confirmed by family members, and making every recipe accessible across English, Tamil, and Hindi.

---

## Key Features

* **Multimodal Video-to-Recipe Pipeline:** Extracts audio and key video frames, transcribes speech, analyzes cooking actions visually, and reconciles both streams into ingredients, steps, visual cues, and a synchronized timeline.
* **Honest Quantity Preservation:** Never fabricates numeric weights or volumes for freehand pours. Unmeasured amounts are explicitly flagged as `Unknown – confirmation required` until confirmed by the cook or family.
* **Ask Dadi (Clarifications & Grounded Q&A):** Generates clarification prompts for unknown quantities or speech/visual mismatches, retains original AI observations alongside human edits, and answers free-form questions grounded strictly in the video's transcript and frames with exact `MM:SS` citations.
* **Multilingual UI & Recipes (English, Tamil, Hindi):** Full UI localization (`en`, `ta`, `hi`), automatic spoken-language detection (`ta-IN`, `hi-IN`, `en-IN`, `en-US`, or `unknown` for silent clips), and on-demand recipe translation.
* **Automatic Categorization:** Classifies recipes into *sweets*, *curries*, *soups*, *beverages*, *breakfast*, or *other* directly from session evidence.
* **Resilient Uploads & Refresh Recovery:** Direct browser-to-S3 presigned PUT uploads with live progress, automatic retry on expired URLs (`403`), and per-user session checkpointing to recover live processing state after a page refresh.
* **Strict Failure Transparency:** Real AWS/Cognito sessions never silently fall back to mock data when a backend request or pipeline execution fails.

---

## Architecture

```text
Browser (React 19 + TypeScript + Vite)
  │
  ├── Authentication ──► Amazon Cognito User Pool (JWT Bearer Tokens)
  │
  ├── REST API Calls ──► API Gateway HTTP API (v2, JWT Authorizer)
  │                            │
  │                            ▼
  │                      Session API Lambda (Python 3.11)
  │                        ├── DynamoDB (Sessions & Recipes)
  │                        ├── S3 Presigned PUT/GET URLs
  │                        ├── Amazon Translate (en / ta / hi)
  │                        ├── Amazon Bedrock Nova Lite (Ask Dadi Q&A)
  │                        └── AWS Step Functions (Recipe Pipeline)
  │
  └── Direct Video PUT ──► Amazon S3 (No Authorization header)

```

### Step Functions Processing Pipeline

```text
ValidateUpload (Lambda)
  └─► ExtractAudioAndFrames (ECS Fargate + FFmpeg/FFprobe)
        └─► StartTranscription (Lambda → Amazon Transcribe)
              └─► Poll GetTranscription (10s wait loop / skip if silent)
                    └─► AnalyzeFramesAndReconcile (Lambda → Bedrock Nova Lite + Translate)
                          └─► Save to S3 + DynamoDB

```

---

## Technology Stack

| Layer | Technologies |
| --- | --- |
| **Frontend** | React 19, TypeScript, Vite 8, Tailwind CSS v4, `lucide-react`, `amazon-cognito-identity-js` |
| **Local Server** | Express (`server.ts`) serving Vite middleware in dev and static `dist/` in prod |
| **Backend Runtime** | Python 3.11 (AWS Lambda & Docker/ECS Fargate), `boto3` |
| **Media Processing** | FFmpeg & FFprobe (containerized on ECS Fargate) |
| **Testing** | `node:test` + `tsx` (frontend contract/audit tests), Python `unittest` (offline backend tests) |

---

## How It Works

1. **Record or Upload:** A user signs in via Amazon Cognito and uploads or records a cooking video (MP4, MOV, or WebM, up to 150 MB / 2 hours). The client validates format, size, and file magic bytes before uploading directly to Amazon S3 via a short-lived presigned PUT URL.
2. **Validate & Extract Media:** AWS Step Functions validates the uploaded S3 object's headers and triggers an ECS Fargate task running FFmpeg/FFprobe to extract mono 16 kHz WAV audio and sample up to 18 evenly spaced JPEG frames.
3. **Transcribe Speech:** Amazon Transcribe detects the spoken language (`ta-IN`, `hi-IN`, `en-IN`, `en-US`) and generates timestamped transcript segments. Silent or low-confidence clips are safely labeled `unknown`.
4. **Visual Analysis & Reconciliation:** Amazon Bedrock (Nova Lite) analyzes up to 12 evenly spaced frames, aligns visual actions with speech within a ±4.5s window, and runs batched speech-action synchronization (with automatic batch-splitting on output truncation) to produce structured ingredients, steps, and category tags.
5. **Preserve, Translate & Clarify:** Unmeasured quantities are flagged for confirmation, missing `en`/`ta`/`hi` fields are translated via Amazon Translate (keeping original spoken quotes verbatim), and the final recipe is saved to S3 and DynamoDB. Family members can then confirm quantities, edit recipes, or query the video using **Ask Dadi**.

---

## AWS Services

* **Amazon Cognito:** User authentication, email verification, password management, and JWT issuance.
* **Amazon API Gateway (HTTP API v2):** Authenticated REST endpoints with Cognito JWT Authorizer.
* **AWS Lambda (Python 3.11):** REST API handler (`session_api`) and pipeline tasks (validation, transcription control, vision reconciliation, translation, failure marking).
* **Amazon ECS (Fargate) & ECR:** Serverless container execution for FFmpeg/FFprobe audio extraction and adaptive frame sampling.
* **AWS Step Functions:** Orchestrates the multi-stage video pipeline with retries and centralized failure handling.
* **Amazon S3:** Isolated per-session storage for original videos, extracted audio, frames, transcripts, analysis artifacts, and recipes.
* **Amazon DynamoDB:** NoSQL storage for session metadata (`AndaazSessions`) and structured multilingual recipes (`AndaazRecipes`).
* **Amazon Transcribe:** Multi-language speech-to-text transcription with automatic language identification.
* **Amazon Bedrock (`apac.amazon.nova-lite-v1:0`):** Multimodal vision extraction, speech-action reconciliation, category classification, and grounded Ask Dadi Q&A.
* **Amazon Translate:** On-demand and pipeline translation across English, Tamil, and Hindi.

---

## Installation Instructions

### Prerequisites

* Node.js 20+ (22+ recommended)
* npm (or Bun)
* Python 3.11+ *(optional, for backend unit tests and Lambda packaging)*
* AWS CLI & Docker *(optional, for AWS deployment)*

### Local Setup

```bash
# 1. Clone the repository
git clone <your-repo-url>
cd <your-repo-directory>

# 2. Install dependencies
npm install

# 3. Configure environment variables (never commit real secrets or keys)
cp .env.example .env

```

Update `.env` with your public AWS configuration:

```env
VITE_AWS_REGION=ap-south-1
VITE_COGNITO_USER_POOL_ID=<your-cognito-user-pool-id>
VITE_COGNITO_APP_CLIENT_ID=<your-cognito-app-client-id>
VITE_API_GATEWAY_URL=<your-https-api-gateway-url>
VITE_ENABLE_DEMO_MODE=false
PORT=3000

```

```bash
# 4. Start the development server (Express + Vite on port 3000)
npm run dev

```

Open `http://localhost:3000` in your browser.

### Verification & Tests

```bash
# Frontend audit & contract tests
npx tsx --test src/__tests__/frontendAudit.test.ts

# TypeScript type checking
npm run lint

# Offline Python backend unit tests
python3 -m unittest discover -s aws/tests -v

```

---

## Team Members

| Name | Role | GitHub / LinkedIn |
| --- | --- | --- |
| **Jafina Zeenath** | Full-Stack & AI/ML Developer | 
| **[Farhana Mumthaj]** |  Full-Stack & AI/ML Developer | 

---

## Demo Video

* **Watch the Demo:** [https://youtu.be/LchTRwM45Ho?si=X0xPPeEdFyqvBfRJ](https://www.google.com/search?q=%23)
