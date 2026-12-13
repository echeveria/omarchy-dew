# Dew: notes for working on this plugin

An Omarchy shell plugin (`stoyan.dew`). It puts a drop in the bar that opens a map of the user's own points, with Dew's weather and crop warnings for each one and desktop notifications. It lives in `~/.config/omarchy/plugins/stoyan.dew/`. Dew itself is `~/Works/dew` (`echeveria/dew`). Follow the `omarchy-make-plugin` skill for the shell's kit, and `../stoyan.orthodox-calendar/CLAUDE.md` for the habits shared with the calendar plugin.

## Files

- `BarWidget.qml`: the widget, the card (list, point, add views), fetching, notifications and storage.
- `Hub.js`: a `.pragma library` shared by the copies of the widget on each screen's bar. The first copy leads: only it reads and writes the files, fetches and notifies; the others bind to its data and route changes to it.
- `MapView.qml`: the slippy map. It fetches OSM tiles into `~/.cache/stoyan.dew/tiles` with one `curl --parallel` per batch, then re-scans the cache with `find`.
- `Model.js`: pure functions:
  - the MET Norway parser, the day summary in Sofia time, and Dew's warning rules;
  - which warnings are due as notifications;
  - points validation;
  - Web Mercator maths.
  `tests/model.test.mjs` runs it under node.
- `Strings.qml`: the catalog loader with an override language, copied from the calendar.
- `i18n/en.json`, `i18n/bg.json`: the test requires both to have the same keys and placeholders.
- `tests/fixtures/metno-plovdiv.json`: a real Locationforecast response.

## Staying in step with Dew

The rules in `Model.js` (`RULES`, `summarize`, `hoursOf`, `beeFlight`, `sprayWindows`, `BEE`, `SPRAY`, `NOTIFY_FROM`, `NOTIFY_DAYS`) are a port of `dew/core/src/alerts.ts` and `forecast.ts`, and of `NOTIFY_FROM` in `dew/server/src/weather.ts`.

Where the plugin differs from Dew on purpose:
- Bee news (`GOOD_NEWS`) is kept in `weather.news`, apart from `weather.alerts`, so it never lights the drop or shows among the warnings.
- Spraying windows are day fields shown on the card, not alerts, and are not notified: there is no per-kind choice here, and Dew notifies them only to those who opt in.
- `summarize` takes the point as `place` for the sun; MET Norway's own coordinates are not read. The alert sentences come from `dew/core/src/i18n.ts`. When Dew changes a rule, change it here too.

Parity was checked by running both on the fixture: the days and the alerts were identical. To re-check, import Dew's TS from node 24 (it strips types) next to `vm`-loaded `Model.js`, and compare `summarize` and `evaluate`.

## Storage

- `~/.local/state/stoyan.dew/points.json`: `{ points: [{ id, name, lat, lon, crops, notify }] }`. It is watched, so a hand edit is picked up.
- `~/.local/state/stoyan.dew/sent.json`: `{ "id|kind|date": level }`, pruned of past days and removed points.
- Forecasts are kept in memory only and fetched again after a restart.

## Checking a change

```bash
node tests/model.test.mjs
omarchy plugin validate .
omarchy agent look plugin .
```

To see the card:

1. `omarchy-shell shell summon stoyan.dew`, then wait about 2 s for the open animation.
2. Find the drop in the bar with `grim -g "1536,0 1536x36"`.
3. Capture only the card under it.

The monitor is 3840x2160 at scale 1.25, so logical coordinates are 3072x1728.

## Things that have bitten

- **The running shell keeps old QML.** Run `omarchy-restart-shell` after editing `.qml` or `Model.js`.
- **A capture taken right after `summon` can be empty**, because the card is still animating in.
- **` ` written through a tool call arrives as the raw character** and breaks a regex. Use `String.fromCharCode` or `String.fromCodePoint`. Glyphs live in `Model.GLYPH` as code points for this reason.

## Rules this plugin keeps

- **One leader.** Every change to shared state goes through `leader` (see `Hub.js`); a follower never touches files, network or notifications.
- **Bounded reads.** State files are read through `head -c` (`Model.MAX_STATE_BYTES`); the `FileView`s only write atomically and watch, with `blockAllReads`.
- **Bounded processes.** One forecast sends at most `MAX_NOTIFY_BATCH` notifications plus one summary.

- **Text.** Every `Text` is `Text.PlainText`. The tooltip text goes through `Model.plain`.
- **Network.**
  - Only `api.met.no`, `tile.openstreetmap.org`, and for the season `archive-api.open-meteo.com` and `api.open-meteo.com`, through `curl` as an argv array, with `--proto =https`, a timeout, `--max-filesize` and our own User-Agent.
  - Forecasts follow the `Expires` header (`Model.nextFetch` keeps it between 10 minutes and 3 hours) and are fetched one at a time.
- **Notifications.**
  - They go through `omarchy-notification-send` as argv.
  - Point names are cleaned by `Model.cleanName`: one line, at most 40 characters, and no leading `-`, so a name cannot be read as an option.
- **Settings.** `root.bar.run` only gets the language setting, checked against `Model.LANGUAGE_SETTINGS`.

Publishing (a GitHub repo, the marketplace) acts in the owner's name: ask first.
