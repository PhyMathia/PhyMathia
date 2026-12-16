# PhyMathia · Dual-Domain Physics & Math Explorer

> **Phy**sics + **Math**ematics + Utop**ia**
> **Make physics intuitive. Make math visible.**

[简体中文](README.md) | **English**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B-3776ab.svg)](https://www.python.org/)
[![Zero CDN](https://img.shields.io/badge/CDN-Zero%20Dependency-success.svg)](#project-structure-and-tech-stack)

**PhyMathia** is a locally hosted web app that turns linear AI chat into a growing network of understanding:

- **Dual-Domain Explanations + Live Sandboxes**: Every question is answered along both *physical intuition* and *mathematical rigor*, paired with an interactive widget where you can tweak variables in real time.
- **Exploration Canvas + Knowledge Continent**: Follow-ups branch directly from any node on an infinite canvas, while concepts accumulate across sessions into a searchable, semantic map of everything you have learned.
- **Built-in Φ Assistant · Offline-Ready**: Reshape your knowledge graph with natural language (preview first, deterministic undo anytime). Works with any OpenAI-compatible API or local Ollama, with **zero CDN dependencies**.

![PhyMathia Exploration Canvas: a single question grows into a cluster of linked knowledge nodes](baseline/shots/readme-hero.jpg)

---

## Table of Contents

- [Core Features](#core-features)
  - [Dual-Domain Explanations](#dual-domain-explanations)
  - [Exploration Canvas](#exploration-canvas)
  - [Interactive Visualizations and Socratic Questioning](#interactive-visualizations-and-socratic-questioning)
  - [Knowledge Continent](#knowledge-continent)
  - [Φ Canvas Assistant](#φ-canvas-assistant)
  - [More Learning and Customization Features](#more-learning-and-customization-features)
- [Quick Start](#quick-start)
  - [Install and Run](#install-and-run)
  - [Configure a Model](#configure-a-model)
  - [Recommended First Tour](#recommended-first-tour)
  - [Verify Your Setup](#verify-your-setup)
- [Project Structure and Tech Stack](#project-structure-and-tech-stack)
- [Developer Notes](#developer-notes)
- [Why PhyMathia](#why-phymathia)
- [Contributing and Feedback](#contributing-and-feedback)
- [License](#license)

---

## Core Features

### Dual-Domain Explanations

Instead of unstructured walls of chat text, every query generates a structured cluster of connected nodes:

| Module | What You Get |
|---|---|
| **Executive Summary** | The core takeaway up front |
| **Physical Intuition** | Everyday analogies, causal reasoning, cross-domain parallels, and counterintuitive insights |
| **Mathematical Essence** | Step-by-step derivation from phenomenon to equation, with every symbol and domain of validity explained |
| **Concept Graph** | At least 3 upstream prerequisites + 3 downstream extensions to locate the idea in the broader landscape |
| **Interactive Visualization** | An AI-generated, sandboxed interactive page to manipulate parameters hands-on |
| **Socratic Questioning** | Guided questions without spoilers to test genuine understanding |
| **Next Directions** | Three curated paths to go deeper |

All equations render locally via KaTeX and are automatically indexed into your Formula Cheat Sheet.

### Exploration Canvas

Knowledge is a graph, not a scrolling chat log:

- **Contextual Branching**: Five branch actions—**Follow Up**, **Still Confused**, **Go Deeper**, **Socratic Reply**, and **Free Continuation**—spawn new nodes right off the exact card you clicked.
- **Freeform Workspace**: Double-click anywhere to add custom notes, inputs, or documents; search within one canvas or across all canvases; auto-layout in one click; auto-sync between local storage and the local server.
- **Crisp Poster Export**: Export high-DPI PNG posters at 1×–4× scale (with optional transparent background). Text is re-typeset at target resolution rather than upscaled as a bitmap.
- **Smooth at Scale**: Viewport-tiered rendering cuts DOM nodes by **83%** and reduces worst-case frame stalls from **2121 ms to 343 ms** (measured).

### Interactive Visualizations and Socratic Questioning

- **Touch Every Variable**: Each answer cluster embeds a sandboxed `iframe` visualization—line plots, heatmaps, 3D perspectives, or speed-controlled animations chosen to fit the concept. Syncs with your active theme, supports fullscreen, and lets you copy the source code.
- **Think With AI, Not Through It**: Socratic prompts come in three tiers (Foundational / Intermediate / Advanced) and never hand over the answer outright. Submit your own explanation and PhyMathia adapts—pushing deeper when you nail it, or trying a fresh analogy when you get stuck. Includes confidence self-rating, progressive hint chains, and an automatic review queue for missed concepts.

<!-- TODO: Drag and drop a 10–15s .mp4 screen recording here showing canvas node growth + dragging sliders to update a physics curve or 3D plot in real time -->

### Knowledge Continent

Every concept you study across sessions is projected onto a zoomable map of islands, seas, cities, and trade routes. Zoom out to see how topics cluster across disciplines; zoom in to drop seamlessly back into the original canvas.

An optional local embedding model (`bge-small-zh-v1.5`; see [Configure a Model](#configure-a-model)) powers semantic island routing and search: new concepts can be routed to the right sea region even when their titles share no keywords, and searching *"electromagnetic induction"* still surfaces a node that only mentions *"Faraday."* Without it, PhyMathia falls back to lexical matching. Supports pinch-to-zoom and keyboard navigation.

![Knowledge Continent: cross-session semantic map organized into islands, seas, and routes](baseline/shots/readme-continent.jpg)

### Φ Canvas Assistant

Living in the bottom-right corner of the canvas, **Φ (Phi)** can both edit your graph and answer questions:

- **Natural-Language Graph Editing**: Ask *"Expand an advanced chain around simple harmonic motion"* or *"Review this entire map."* Φ extracts concepts, creates or fixes links, and extends branches—always showing a **preview for confirmation before applying**, and asking clarifying questions when your intent is ambiguous.
- **Knowledge-Grounded Q&A**: Before answering quick physics or math questions, Φ runs hybrid search (lexical + local vector similarity) across your canvases and library so replies reference what you have already learned.
- **Custom Node Creation**: Invent new knowledge node types in plain language, preview them on the canvas, and save reusable recipes.
- **Learning Diagnostics**: Ask *"What should I learn next?"* or *"Does this study map make sense?"* Φ analyzes structural metrics (isolated topics, chain depth, weak-spot coverage) and generates a tailored study roadmap.
- **Deterministic Undo**: Rollbacks execute inverse operations directly without calling an LLM—undo never fails. Includes full event logs for jumping back to any step, one-click full revert, automatic retries, and instant model switching.

<!-- TODO: Drag and drop a 10–15s .mp4 screen recording here showing a Φ edit command -> preview -> apply -> one-phrase deterministic undo -->

### More Learning and Customization Features

<details>
<summary><b>Expand to view: Knowledge Library, Adaptive Quizzes, Snapshots, and Themes</b></summary>

#### A Learning System That Compounds
- **Knowledge Hub**: Automatically extracts concepts from conversations into a searchable, filterable library. Click any item to jump straight back to its source node on the canvas.
- **Formula Cheat Sheet**: Collects, normalizes, and deduplicates formulas automatically, each paired with plain-language notes.
- **Adaptive Quizzes**: Generates multiple-choice questions directly from your canvases and formulas, prioritizing weak spots and past mistakes—with blind AI quality checks, mistake review, and global stats.
- **Transparent Learner Profile**: Picks up recurring goals and weak points over time (repeated patterns solidify; single occurrences wait in a suggestion queue for your approval). Fully inspectable and clearable anytime.
- **Multi-Account Support**: Canvases, libraries, quiz history, and profiles stay cleanly separated per account.

![Knowledge Hub: extracted concepts with categories, search, and jump-to-canvas links](baseline/shots/readme-knowledge.jpg)

#### Export, Sharing, and Personalization
- **`.pmu` Snapshots & Read-Only Sharing**: Native snapshot format for session viewing, drag-and-drop restoration, and single-file HTML exports (read-only by default so recipients cannot accidentally overwrite your map).
- **Theme System**: Mix and match 5 panel styles (*Aurora / Blueprint / Inkstone / Neon / Candy*), node skins, and wallpapers with paired light/dark palettes synced across the mascot and exports.
- **Extras**: Three difficulty tiers (*High School / Undergraduate / Research*), document extraction from PDF / Word / PPT / images, task list, onboarding walkthrough, and one-click data export/import with storage diagnostics.

![Exploration Canvas in light mode](baseline/shots/readme-light.jpg)

</details>

---

## Quick Start

### Prerequisites

- **Python 3.10+** (examples use `python3`; use `python` on Windows)
- Any modern browser (Chrome, Edge, or Firefox)
- **No Node.js required**: prebuilt frontend bundles are committed to the repo; Node is only needed if you modify frontend source files.

### Install and Run

```bash
git clone https://github.com/PhyMathia/PhyMathia.git
cd PhyMathia
```

> Or click **Code → Download ZIP** at the top of the repository.

**Option 1: One-Click Launcher (Recommended)**

- **Windows**: Double-click `start.bat`
- **Linux / macOS**: Run `./start.sh` (or `bash start.sh` if not executable)

On first launch, the script creates a virtual environment, installs dependencies, and opens your browser automatically. Close the terminal or press `Ctrl+C` to stop the server.

**Option 2: Manual Start**

```bash
pip install -r requirements.txt
python3 src/main.py
```

Open **http://localhost:5050** in your browser.

- Custom port: `python3 src/main.py -p 8080` (or `PHYMATHIA_PORT=8080 ./start.sh`).
- Runtime data (sessions, knowledge library, formulas) is created automatically under `data/`—no database setup required.

### Configure a Model

PhyMathia does not ship with any built-in chat model—add at least one before asking your first question. Open **Model Settings** (模型) in the top bar, click **Add Model** (添加模型), then:

- **Cloud APIs**: Pick a preset provider—DeepSeek, Zhipu GLM, Kimi, Qwen, OpenAI, OpenRouter, Google Gemini, Anthropic, Groq, and more—and enter your API key. Any other OpenAI-compatible endpoint can be added manually with its Base URL, API key, and model name.
- **Local Models**: Add a manual entry pointing to a local **Ollama** (or compatible) endpoint, such as `http://localhost:11434/v1`, to run inference entirely on your machine.

> **Note**: The app interface is currently in Simplified Chinese.

> **About Local Embeddings**: Semantic search and automatic sea-region routing in Knowledge Continent use an optional local embedding model (`bge-small-zh-v1.5`, int8 ONNX, ~24 MB). It is **not bundled in the repository** and is never downloaded automatically. To enable it, download `onnx/model_quantized.onnx` and `tokenizer.json` from [`Xenova/bge-small-zh-v1.5`](https://huggingface.co/Xenova/bge-small-zh-v1.5) (a mirror such as `hf-mirror.com` works too), rename the ONNX file to `model_int8.onnx`, and place both files in `models/bge-small-zh-v1.5/`—or point the `PHYMATHIA_EMBEDDING_DIR` environment variable at any directory containing both. Without the model, PhyMathia falls back cleanly to lexical matching and all core features keep working. Set `PHYMATHIA_EMBEDDING=0` to disable vector evidence explicitly.

### Recommended First Tour

1. Create a new canvas and enter a question in the central node—for example, *"What is simple harmonic motion?"*
2. Watch the full cluster bloom: Summary, Physics, Math, Concept Graph, Visualization, and Socratic Prompts lighting up one by one.
3. Click **Follow Up** on the *Physical Intuition* card to see a new branch sprout directly in place.
4. Open the **Interactive Visualization** and drag the sliders to change frequency and amplitude in real time.
5. Click **Φ** in the bottom-right corner and type *"Expand an advanced chain around simple harmonic motion."* Inspect the preview, apply it, then type *"Undo"* to watch it roll back instantly.
6. Open the top **Knowledge** panel to see concepts and formulas already indexed for you.
7. Switch to **Knowledge Continent** to see which island your new concepts landed on.

### Verify Your Setup

```bash
curl http://localhost:5050/health        # Returns {"status":"ok",...} when healthy
```

For developers running the test suite:

```bash
python3 -m pytest tests/ -q              # Backend unit tests
node scripts/frontend_smoke.mjs          # Frontend smoke tests (run npm install first)
```

---

## Project Structure and Tech Stack

| Path | Description |
|---|---|
| `src/main.py` | Single-command server entry point |
| `src/server/` | Backend modules (dual-domain generation, knowledge extraction, continent, learner profile, model routing) |
| `harness/` | Φ assistant backend (graph review, deterministic undo, clarification, streaming), mounted at `/api/harness` |
| `src/static/js/` | Frontend source modules; bundled outputs (including `app.js` and `viewer.js`) live in `src/static/dist/` |
| `src/static/vendor/` | Local copies of KaTeX, Marked, Mermaid, DOMPurify, three.js, and Muya (zero CDN) |
| `data/` | Runtime JSON storage (auto-created on first run) |
| `scripts/` | Frontend build and smoke-test scripts |
| `tests/` | Backend unit tests |

- **Backend**: Python, FastAPI, and Uvicorn with streaming responses and local JSON storage (zero database dependencies).
- **Frontend**: Vanilla JavaScript bundled via esbuild into `app.js`; Canvas-rendered exploration graph and sandboxed `iframe` visualizations.
- **Graph-Aware Context**: Each branch inherits only its own path—summaries from ancestors, full text from the current node, no bleed-through from sibling branches—plus asynchronous rolling summaries for deep sessions.
- **Third-Party Licenses**: All frontend dependencies ship locally, including the MarkText editor engine Muya (MIT). Full versions and license texts live in [`src/static/vendor/THIRD-PARTY-NOTICES.md`](src/static/vendor/THIRD-PARTY-NOTICES.md).

---

## Developer Notes

- **Backend changes**: Restart the server after editing `src/main.py`, `src/server/`, or `harness/` (no hot reload by default). Prompt constants live separately in `src/server/prompts.py` and `harness/prompts.py`.
- **Frontend changes**: After editing `src/static/js/*.js`, CSS, or `/phi/phi-pet.*`, rebuild before refreshing the browser:
  ```bash
  npm install && npm run build:js        # Rebuild the main app bundle
  npm run build:viewer                   # Run when editing viewer-*.js
  ```

---

## Why PhyMathia

Most students can compute a determinant quickly and accurately—expand, reduce, substitute, ace the exam. Ask *"what is it actually doing?"* and the room goes quiet: why it measures how volume scales under a transformation, or why invertibility is equivalent to a nonzero determinant.

Once a discipline gets carved into testable bullet points, learning collapses into memorizing textbook conclusions, drilling exam templates, and wiping your brain the moment the test ends. Even if you score near the top, what did you actually keep?

That is why PhyMathia exists. **Phy**sics + **Math**ematics + Utop**ia**: *Physics* brings intuition and meaning; *Mathematics* brings structure and precision. *Utopia* is not a claim about building a perfect app—it stands for an **ideal state of learning**, woven into the name as a reminder of why this project started.

What I believe:

- **Knowledge is already a web.** Academic boundaries are filing cabinets invented for convenience, not walls built into nature. Real learning is less about hoarding isolated facts and more about spotting shared structures underneath.
- **Know the *why*, not just the *what*.** Memorization never scales; understanding transfers.
- **Seeing change sparks understanding.** Often the moment something finally clicks is the moment you watch it move.
- **AI should think *with* you, not *for* you.**
- **Explore because exploring is worth doing.** When grades or credentials replace curiosity entirely, learning stops being discovery and becomes a transaction.

Every feature encodes a stance on learning:

| Feature | The Idea Behind It |
|---|---|
| Dual-Domain Explanations | Let physics and mathematics illuminate each other instead of living in separate silos |
| Exploration Canvas | Knowledge is a network, not a chat thread—make the connections visible |
| Concept Graph | Show where an idea sits inside the wider web of concepts |
| Socratic Questioning | Ask without spoiling—AI as a thinking partner, not an answer vending machine |
| Adaptive Quizzes | Testing is not about grading; it reveals the gap between *feeling* you understand and *actually* understanding |
| Formula Cheat Sheet | Formulas are meant to be looked up and re-understood, not crammed by rote |

I do not think I have found the final answer, nor do I think PhyMathia can fix education on its own. It is one ideal and one attempt—and unless someone tries, an idea stays just an idea.

---

## Contributing and Feedback

- Found a bug or have a feature idea? Open an [Issue](https://github.com/PhyMathia/PhyMathia/issues).
- Want to contribute code? Submit a [Pull Request](https://github.com/PhyMathia/PhyMathia/pulls).
- If PhyMathia resonates with you, leaving a [Star](https://github.com/PhyMathia/PhyMathia/stargazers) is the best encouragement.

---

## License

Released under the [MIT License](LICENSE).

---

*PhyMathia began with a simple observation: the walls between disciplines are man-made—and you are free to knock them down.*
