# LearnHarness PDF Viewer (Zero-Hook Community Plugin)

Side-by-side PDF viewer community plugin for [LearnHarness](https://github.com/amosblomqvist/learnharness) with clickable inline citations, passage highlighting, hover previews, `@pdfname` composer autocomplete, annotations, search/outline/page navigation, and annotated PDF export.

Works as a **100% standalone community plugin** on unmodified LearnHarness (no core hooks required) while a native core-plugin version is being developed.

## Demo

[![LearnHarness PDF Viewer Demo](./assets/demo-preview.png)](./assets/demo.mp4)

**[Watch the full demo video (MP4)](./assets/demo.mp4)** — shows clickable inline citations, continuous accent-colored passage highlighting, multi-PDF tabs, anchored side questions, and composer citations.

## Features

- **Resizable split-screen PDF viewer** beside the active teaching or practice session, toggled via the top-bar **PDF** button, `Mod+Shift+P`, clicking an attached `.pdf` chip, or clicking any inline citation link.
- **Clickable inline citations & passage highlighting:** Grounded agent messages emit clickable `[p. N]` links (`#pdf-cite?...`) that jump to the exact 1-based PDF page and highlight the quoted passage with full-sentence bounds, IDF disambiguation, continuous annotation bars in your active Settings accent color (`--lh-accent`), and line-break/offset fallback matching.
- **Citation hover preview cards:** Hovering over any inline PDF citation shows a fast preview card of the cited page.
- **`@pdfname` composer autocomplete:** Type `@` in the chat composer or side-question input to search session and sibling PDFs and insert native file chips.
- **Multi-PDF tab bar:** Switch across all PDFs attached or read in the current session, with per-tab close and a persistent **+** (*PDFs in this chat*) switcher.
- **Highlights, annotations & export:** Select text to highlight in 6 colors, attach auto-saving notes, cite passages into the composer (**Add to chat**), ask grounded **Side questions** anchored to your selection, and export either the original PDF or a copy with embedded PDF `/Highlight` annotations via `pdf-lib`.
- **Collapsible navigation sidebar:** Lazy-loaded full-document search with snippet highlighting, 1-indexed document outline, and page thumbnails.
- **Theme-aware dark mode:** Matches the active LearnHarness theme background when inverted, with a **Show original colors** toggle.

## Quick Install (Prebuilt)

A prebuilt bundle is included in [`dist/`](./dist/).

1. Copy the contents of `plugins/pdf-viewer/dist/` into `<LearnHarness data>/plugins/pdf-viewer/dist/`:
   - **Windows:** `%APPDATA%\LearnHarness\data\plugins\pdf-viewer\dist\`
   - **macOS:** `~/Library/Application Support/LearnHarness/data/plugins/pdf-viewer/dist/`
   - **Linux:** `~/.local/share/LearnHarness/data/plugins/pdf-viewer/dist/`
2. Open LearnHarness → **Settings → Community plugins**, click **Refresh**, and enable **PDF Viewer**.

## Build from Source

From a checkout of this branch:

```bash
cd plugins/pdf-viewer
npm install
npm run build
```

Then copy `plugins/pdf-viewer/dist/` into `<LearnHarness data>/plugins/pdf-viewer/dist/` and refresh in **Settings → Community plugins**.

## License

AGPL-3.0-only — see `LICENSE` and `THIRD-PARTY.md`.
