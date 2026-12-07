# Station Practice (LearnHarness Community Plugin)

Trace knowledge graph propositions back to the exact station of your teaching session's learning plan and launch isolated practice sessions for each station.

Works as a **100% pure community plugin** (no core LearnHarness modifications required, compatible with LearnHarness v0.8.0+).

## Demo

[![Station Practice Demo](./assets/preview.png)](https://github.com/yummy2212cookie/learnharness/raw/feat/station-practice/plugins/station-practice/assets/demo.mp4)

[Watch / download full demo video (MP4)](https://github.com/yummy2212cookie/learnharness/raw/feat/station-practice/plugins/station-practice/assets/demo.mp4)

## Features

- **Retroactive deterministic tracing:** Reads each teaching session's `PlanTree` and transcript (`nodeId`-tagged `quiz` / `explain` / plugin questions) and maps `GraphNode.provenance` (`messageId`) back to the station where each proposition was taught. Works immediately on existing teaching sessions.
- **Automatic background AI mapping:** Any leftover legacy or pre-plan nodes that cannot be deterministically traced are mapped automatically in the background using your configured LearnHarness model (toggleable in Plugin Settings).
- **Single-station invariant + manual reassignment:** Every proposition belongs to at most one station, and you can manually reassign any node via the inline edit button.
- **Per-node & per-station practice telemetry:** Automatically scans your native LearnHarness practice sessions (`problem` -> `conclude`) to show how many times each node has been solved (`1×`, `2×`, etc.) and each station's status (`Ready to practice`, `In progress`, `Completed · N×`, `Upcoming`).
- **Fresh practice or resume:** Click **Practice** / **Practice again** to open a fresh isolated practice session preloaded with that station's propositions in `GraphContext`, or click **Resume** on an in-progress station to jump back into its open practice chat.
- **Live plan sync & open-ended goal filtering:** Automatically stays in sync when a tutor splits or adds stations mid-session via `plan_init`, and automatically hides open-ended wrap-up stations (with a one-click **Show** / **Hide** toggle).
- **Pin & search teaching plans:** Search your teaching plans and pin active exam prep plans to the top of the sidebar.

## Quick Install (Prebuilt)

A prebuilt `dist/` folder is included directly in this directory — no build step required:

1. Open **Settings -> Community plugins** in LearnHarness (exit Restricted mode if needed) and click the folder icon next to **Installed plugins** to open your `plugins/` directory.
2. Copy the `station-practice/` folder (containing `dist/manifest.json`, `dist/main.js`, `dist/backend.cjs`, `dist/styles.css`) into `<plugins-directory>/station-practice/`.
3. Click **Refresh** in **Settings -> Community plugins** and enable **Station Practice**.

## Build from Source

If you want to modify and rebuild the plugin from a LearnHarness checkout:

```sh
cd plugins/station-practice
npm run build
```

Then copy `plugins/station-practice/dist/` into `<LearnHarness data>/plugins/station-practice/dist/` and restart LearnHarness.

## Plugin Settings

Open **Settings -> Station Practice** (or click the gear icon in the Station Practice view):

- **Auto-send opening prompt:** Optionally auto-send a starter prompt when launching a new station practice session.
- **Opening prompt template:** Customize the starter prompt (`{station}` is replaced with the station title).
- **Automatic background AI mapping:** Toggle automatic background classification for unmapped/legacy nodes and open-ended goal stations.
