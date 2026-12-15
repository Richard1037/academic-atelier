# Academic Atelier · Final Exam Command Center

A pure-static, multi-subject final exam command center for **Calculus I** (`高等数学Ⅰ`), **Linear Algebra I** (`高等代数Ⅰ`), **Academic English II** (`WordPulse`), and **Politics** (`习概`).

- **Live Site (GitHub Pages)**: https://richard1037.github.io/academic-atelier/
- **Course Slide PDFs**: https://github.com/Richard1037/Course-Resources

---

## Key Features

- **Multi-Subject Workspace & Brand Switcher**
  - Single-line top-left brand switcher (`Academic Atelier` / active subject) with dropdown menu, independent collapsible sidebar (`248px ↔ 68px`), and Light / Dark themes.
  - 4-subject exam countdown strip shown on `Home Overview` and hidden inside subject views for distraction-free focus.

- **Smart Home Queue**
  - Dynamically renders each scheduled subject's **first unfinished task** from start to finish, automatically badged as `滞后` (overdue), `今日` (today), or `预告` (upcoming) against local date.

- **Unified Daily Study Session**
  - Clicking any Home card, Timeline tile, or Daily Check-in row opens that day's study session (`#/<subj>/session/<MM-DD>`):
    - **Top**: Auto-sliced `notes_core.md` core knowledge summary matched to the day's modules/lectures.
    - **Bottom**: Assigned Stage 1 diagnostic problems (or error/review queue).
    - **Slides**: Direct links to lecture PDFs hosted on `Course-Resources`.

- **Clipboard AI Vision Grader & Auto GitHub Sync**
  - Expand **✨ AI 批改** on any problem card and paste handwritten solution screenshots (`Ctrl+V`, drag-and-drop, or file picker; supports multiple images, auto-compressed to `1600px` JPEG).
  - Connects to any **OpenAI-compatible Vision API** (defaults to DeepSeek `https://api.deepseek.com` + `deepseek-flash` with Thinking enabled) and renders clean KaTeX (`$...$`, `$$...$$`, `\(...\)`, `\[...\]`) once generation finishes.
  - Concise grading prompt: skips already-correct steps, never repeats methods the student already used, and only adds shortcut/verification tips when genuinely helpful.
  - Automatically merges compact takeaways into **Grading Notes** (`data/grading_<subj>.json`) in `localStorage` and silently commits updates to GitHub via PAT, with built-in **Test Connection** and live sync-status badges.

- **Browser-Native Navigation & Performance**
  - Driven by `history.pushState` / `replaceState` + URL Hash routing (e.g. `#/la/session/12-12`) with `scrollY` restoration for native `←` / `→` / `↻`.
  - Active-tab lazy rendering, chunked `requestAnimationFrame` KaTeX typesetting, and CSS `content-visibility: auto` for smooth, low-CPU operation.

---

## AI & GitHub Sync Setup

Click **AI & Sync** in the bottom-left sidebar footer:

1. **OpenAI-compatible Base URL**: e.g. `https://api.deepseek.com`
2. **API Key**: Your API key
3. **Vision Model**: e.g. `deepseek-flash`
4. **GitHub Token *(optional)***: Personal Access Token with `Contents: Read and write` permission on `Richard1037/academic-atelier` to auto-sync `Grading Notes` across devices.
5. Click **测试连接** to verify model latency and repository write access, then **Save Settings**.

> **Privacy**: All API keys and GitHub tokens are stored strictly in your browser's `localStorage` and are never committed to the repository.

---

## Project Structure

```text
dashboard/
├── index.html          # App shell, AI & Sync modal, KaTeX setup
├── styles.css          # Editorial light/dark design system & layout
├── app.js              # Hash router, lazy renderer, AI grader & GitHub sync
├── favicon.svg         # Adaptive light/dark contour SVG icon
├── server.py           # Optional local helper server
└── data/
    ├── state.json      # Exported schedules, problems & slide index
    ├── notes_am.json   # Calculus I core notes
    ├── notes_la.json   # Linear Algebra I core notes
    ├── grading_am.json # Calculus I AI grading notes
    └── grading_la.json # Linear Algebra I AI grading notes
```
