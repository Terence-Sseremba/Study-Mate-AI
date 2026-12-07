# StudyMate AI

### A Learning Companion That Understands You First

StudyMate AI brings course materials, tutoring conversations, and practice into one learning workspace. Tell the tutor what you want to learn and how you want help, then explore explanations with references you can inspect.

## Features

- **Smart Tutor:** Uses relevant uploaded passages when available and can fall back to general academic knowledge when the materials do not answer the question. General answers are labeled separately from source-based responses.
- **Grounded Study:** Restricts tutoring to selected study materials. A relevance gate returns an insufficient-information response when it cannot find enough supporting content, rather than falling back to general knowledge.
- **Citations and source inspection:** Open extracted passages and available page, slide, or section references to check the evidence behind a response. Word and text documents use section anchors rather than invented page numbers.
- **Learning Direction:** Save an explicit learning objective, preferred help style (Explain, Step by step, Hints, or Check understanding), context, and explanation adjustments for each conversation. These settings guide teaching; they do not supply facts or override Grounded Study source boundaries.
- **Conversation persistence:** Switch between conversations and restore messages, source selections, tutor mode, and Learning Direction after a reload in the same browser. Requests retain their originating conversation so a response arriving after a switch belongs to the correct conversation.
- **Quizzes and review:** Practise with multiple-choice questions built locally from extracted passages, view scores and source feedback, and schedule spaced reviews from completed attempts. Questions and distractors use templates; this is not a Gemini-generated or validated adaptive assessment engine.
- **Study materials and notes:** Upload PDF, DOCX, PPTX, Markdown, and plain-text documents, inspect indexed chunks, and save study notes. Document uploads have a 30 MB per-file limit.

## How it works

1. The browser extracts text from course documents and organizes it into chunks with source locations.
2. A tutor request sends the question, selected extracted materials, compatible conversation history, preferences, and a snapshot of Learning Direction to the server.
3. Local retrieval logic scores passages using keyword, stemming, and synonym heuristics, then applies a relevance threshold. There is no external vector database or embedding service in this implementation.
4. The server calls Gemini for tutoring according to the selected mode and returns the answer with available citations. Grounded Study can refuse insufficient evidence before calling Gemini.
5. The browser saves learning state locally. Relevant extracted passages and conversation context are sent to Gemini through the server when generating an answer.

Learning Direction is learner-controlled, not automatically inferred from chat. A new direction affects subsequent requests; an in-flight request keeps the snapshot with which it started.

## Technology stack

| Layer | Implementation |
| --- | --- |
| Interface | React 19, TypeScript, Vite 8 |
| Styling and interaction | Tailwind CSS 4, Motion, Lucide icons, KaTeX |
| Document extraction | PDF.js (`pdfjs-dist`), Mammoth for DOCX, JSZip for PPTX |
| Retrieval | In-process passage scoring and relevance gating |
| AI | Google Gen AI SDK (`@google/genai`), server-side Gemini requests |
| API | Vite development middleware; Vercel-compatible functions in `api/` |
| Persistence | Browser `localStorage`; no account-backed database or cross-device sync |
| Tests | Node test runner with `tsx`; browser tests use headless Chrome |

The server currently hardcodes the model identifier `gemini-3.6-flash`. This describes the code configuration, not a guarantee of provider availability or access for a particular API key.

## Local setup

### Prerequisites

- Node.js 22.13 or later compatible with the installed dependencies (Node 24 LTS is a suitable starting point).
- npm and Git.
- A Gemini API key with access to the configured model for live tutoring.

```sh
git clone https://github.com/Terence-Sseremba/Study-Mate-AI.git
cd Study-Mate-AI
npm ci
```

Create `.env.local` in the repository root and add your own credential:

```dotenv
GEMINI_API_KEY=replace_with_your_own_key
GEMINI_TIMEOUT_MS=30000
```

The committed `.env.example` currently lists only the optional timeout; copying it alone does not configure live tutoring.

| Variable | Purpose |
| --- | --- |
| `GEMINI_API_KEY` | Server-side credential required for Gemini-generated answers. |
| `GEMINI_TIMEOUT_MS` | Optional per-attempt request timeout in milliseconds; defaults to `30000`. |
| `STUDYMATE_HISTORY_CHAR_BUDGET` | Optional server history character budget; defaults to `24000`, accepts values from `4000`, and caps at `60000`. Client request validation still bounds the submitted history. |
| `DISABLE_HMR` | Optional development setting: `true` disables hot reload and file watching. Leave unset for normal local development. |

Keep real credentials out of source control, screenshots, and logs. `.env.local` is ignored by Git. Do not rename the key to a `VITE_` variable, which would expose it to client code. In hosting, configure credentials as server environment variables.

Start the application:

```sh
npm run dev
```

Open the URL printed by Vite, normally `http://localhost:3000`. The development server includes the API middleware; no separate API process is needed.

Visit `/api/status` to check whether a key is configured. `apiKeyConfigured: true` only confirms that a value was found; it does not validate the key, model access, quota, or a successful Gemini request. Without a usable key, live tutor generation returns an error rather than a fabricated answer. Document extraction and local quiz practice can still be used.

### Checks and production build

```sh
npm run lint
npm run build
```

`lint` runs TypeScript checking (`tsc --noEmit`). The production frontend is written to `dist/`.

There is no `npm test` script. To discover and run the checked-in tests in PowerShell:

```powershell
$testFiles = @(Get-ChildItem src -Recurse -File | Where-Object { $_.Name -match '\.test\.(ts|tsx)$' } | ForEach-Object { $_.FullName })
node --import tsx --test $testFiles
```

Browser tests currently look for Chrome at `C:/Program Files/Google/Chrome/Application/chrome.exe` and skip when it is unavailable. The real-PDF test also skips when its developer-specific external fixture is absent. Review skips as well as failures.

### Deployment

The repository supplies `GET /api/status`, `POST /api/tutor`, and `POST /api/tutor/chat` as Vercel-compatible function entry points sharing the development handler. A Vercel deployment needs both the Vite frontend build and these server functions, plus the server environment variables above.

`npm run preview` previews frontend assets only: the API plugin registers development middleware, not preview middleware. A static `dist/` host likewise needs a separately deployed compatible API. Verify a real tutor request in the target deployment after checking `/api/status`.

## Short demo flow

Before presenting, use one browser tab and confirm that the intended deployment can complete a real Gemini request.

1. Upload a short, text-based course document and inspect its extracted passages.
2. Open a conversation, save a learning objective in **Learning Direction**, and choose **Step by step**.
3. Select the document, choose **Grounded Study**, and ask about a concept explicitly covered in it. Open a returned citation and compare the explanation with the passage.
4. Ask something outside the document's scope to show the insufficient-information behavior. Switch to **Smart Tutor** to demonstrate general tutoring separately.
5. Switch conversations, return, and reload to show that the saved direction and messages persist. Finish a short quiz and show the score and source feedback.

Allow extra time for model latency. If using recorded or mocked output as a fallback, identify it clearly.

## Verification and known limitations

- **Implemented does not mean live verified.** Automated coverage includes routing, session ownership, Learning Direction, persistence, and browser interactions. Tutor responses in the reported integration checks were mocked. No live Gemini smoke test was performed as part of this README refresh; deployed credentials or passing mocked tests do not prove live model behavior.
- **Grounding is a safeguard, not a correctness guarantee.** Retrieval uses heuristics, and citations identify supporting passages rather than independently verifying every generated claim. Check answers against the source text.
- **Text extraction has limits.** There is no OCR for scanned pages or image-only slides, and visual diagrams are not interpreted. Legacy binary `.ppt` files are not supported by the OpenXML extractor even though the file picker may accept the extension; convert them to `.pptx`.
- **Persistence is local and bounded.** Clearing browser storage loses saved state, quotas can prevent saves, and conversations do not sync across devices. Retention targets 25 conversations while protecting the active conversation and sessions with unresolved requests; older eligible conversations can be removed. Only bounded, compatible history is sent to the tutor, not the entire archive.
- **Practice is heuristic.** Template questions, distractors, difficulty labels, and progress indicators are study aids, not validated measures of mastery or guaranteed personalization.
- **Provider and deployment constraints remain.** Gemini availability, model access, quotas, network failures, and timeouts can interrupt tutoring. Missing or invalid credentials do not trigger an offline AI tutor. Large application and PDF-worker bundles can affect initial loading.
- **Further verification is needed.** Live Gemini behavior for the integrated flow, physical-device behavior, and coordination across multiple browser tabs remain outside the reported automated verification.

## Contributors and ownership

Project lead: **Terence Sseremba**. Team members: **Lule Aaron, Nabuufu Tina Linah, Antengorit Anne Grace, and Mukundane Silver**.

Development combines human planning, review, and testing with AI-assisted tooling.

Copyright © 2026 StudyMate AI Contributors. All rights reserved. No general reuse license is granted by this README; third-party dependencies and assets retain their respective licenses.
