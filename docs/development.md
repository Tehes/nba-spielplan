# Frontend development

[Back to the project overview](../README.md) · [Backend documentation](../api/README.md)

## Favicons and app icons

The German and English manifests (`manifest.json` and `manifest-en.json`) share the same app icons.
The browser favicon and app icon use separate SVGs in `icons/`. Export both PNGs from `app-icon.svg`.

| File           | Size     | Used for                                 | Manifest purpose |
| -------------- | -------- | ---------------------------------------- | ---------------- |
| `favicon.svg`  | Scalable | Browser tabs and bookmarks               | —                |
| `app-icon.svg` | Scalable | Home screens and app launchers           | `any maskable`   |
| `192x192.png`  | 192×192  | Apple touch icon on iPhone and iPad, PWA | `any` (default)  |
| `512x512.png`  | 512×512  | Home screens and app launchers           | `any maskable`   |

Use the same icon links in `index.html`, `game.html`, `team.html` and `player.html`.

```html
<link rel="apple-touch-icon" href="icons/192x192.png" />
<link rel="icon" href="icons/favicon.svg" type="image/svg+xml">
```

## Service Worker

- All four pages call `initServiceWorker()` with the shared settings from
  `js/service-worker-config.js`. Keep `USE_SERVICE_WORKER` and `AUTO_RELOAD_ON_SW_UPDATE` set to `true`.
- Keep `js/service-worker-manager.js` byte-identical to the
  [Starting Template](https://github.com/Tehes/startingTemplate). It registers `service-worker.js`
  at a stable URL with `updateViaCache: "none"` and handles update checks and automatic reloads.
  It also provides the `appupdate` event on `document` and the `isUpdateAvailable()` export.
- Set `VERSION` only in `service-worker.js`. Use one unique `YYYY-MM-DD-vN` per commit that changes
  deployed behavior, browser files, runtime data or the worker itself. Start at `v1` each day and
  increment `N` for subsequent changes that day. Skip documentation-only commits.
- The worker precaches `data/teams.json`, the team logos and their variants, and `img/no-logo.svg`.
  Other assets are cached during use. Static HTML navigations share a cache entry per path across
  query strings, so a previously cached page can open offline with different game or date parameters.
  Available game data depends on the application's separate `nba-data-cache`, which survives worker updates.
