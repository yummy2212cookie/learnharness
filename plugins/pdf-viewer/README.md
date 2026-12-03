# LearnHarness PDF Viewer

Side-by-side PDF viewer plugin for [LearnHarness](https://github.com/amosblomqvist/learnharness) with clickable inline citations, passage highlighting, annotations, search/outline/page navigation, and annotated PDF export.

## Features

- **Resizable split-screen PDF viewer** beside the active teaching or practice session, toggled via the top-bar **PDF** button, `Mod+Shift+P`, clicking an attached `.pdf` chip, or clicking any inline citation pill.
- **Clickable inline citations & passage highlighting:** Grounded agent messages emit clickable `[p. N]` pills (`#pdf-cite?...`) that jump to the exact page and highlight the quoted passage with line-break–aware, de-hyphenated, and fuzzy/content-word fallback matching.
- **Multi-PDF tab bar:** Switch across all PDFs attached or read in the current session, with per-tab close and a persistent **+** (*PDFs in this chat*) switcher.
- **Highlights, annotations & export:** Select text to highlight in 6 colors, attach auto-saving notes, queue passages for your next chat message (**Add to chat**), ask quick grounded questions (**Ask**), and export either the original PDF or a copy with embedded PDF `/Highlight` annotations via `pdf-lib`.
- **Collapsible navigation sidebar:** Full-document search with snippet highlighting, 1-indexed document outline, and supersampled page thumbnails.
- **Theme-aware accents:** Follows the active LearnHarness theme and **Settings → Appearance → Accent** color automatically via `--lh-accent`, plus a **Show original colors** light/dark PDF toggle.

## Enabling as a Core Plugin

1. Open **Settings → Core plugins**.
2. Enable **PDF Viewer** (disabled by default).

## Standalone Community Installation

If extracted as a standalone repository:

```bash
npm install
npm run build
```

Copy the generated `dist/` contents into `<LearnHarness data>/plugins/pdf-viewer/dist/`, then click **Refresh** and enable **PDF Viewer** under **Settings → Community plugins**.

## License

AGPL-3.0-only — see `LICENSE` and `THIRD-PARTY.md`.
