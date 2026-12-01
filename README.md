# My Stuff Tracker (Obsidian plugin)

Catalog your possessions inside your vault. Every **category** and every **item** is its own Markdown note, so you can also filter and query them with Obsidian Bases / Dataview.

## Features
- Dashboard (ribbon icon or command **My Stuff Tracker: Open dashboard**) with a category sidebar, search, sort and totals
- Categories with notes; items with category, quantity, value, location and notes
- Storage folder is chosen by you (required on first launch)

## Status and import
- Each item has a **Status**: Keep, To confirm, To decide or Let go. The dashboard can filter by it.
- **Import from JSON** (upload icon in the sidebar, or the command) takes `{"categories":[{"name","notes","items":[{"name","quantity","status","value","location","notes"}]}]}`, shows a preview, then **replaces everything**: existing categories and items in the storage folder are moved to trash and only the JSON's contents are kept. Only `name` is required.

## Storage layout
```
<your folder>/
  Categories/Tools.md   ->  type: stuff-category   (body = category notes)
  Items/Drill.md        ->  type: stuff-item, category: "[[Tools]]", quantity, value, location (body = item notes)
```

## Install on iPad / any device (no file access needed): BRAT
1. In Obsidian: Settings -> Community plugins -> Browse -> install **BRAT**, enable it.
2. BRAT settings -> **Add beta plugin** -> paste `josha1971/obisidan-mystufftracker`.
3. Enable **My Stuff Tracker** in Community plugins.

## Updating
Edit files on GitHub (web or the GitHub app), bump `version` in `manifest.json` (and `versions.json`), commit to `main`.
A GitHub Action publishes a release automatically; in BRAT run **Check for updates** (BRAT can also auto-update on startup).

## Manual install
Copy `main.js`, `manifest.json`, `styles.css` into `<vault>/.obsidian/plugins/my-stuff-tracker/`.
