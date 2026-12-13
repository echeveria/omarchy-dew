# Dew for Omarchy

**Dew is not a weather forecast.** It is a guide for farmers and gardeners: a
drop of dew in the Omarchy bar that points out changes in the weather that may
matter for your crops at the places you pick on a map. Above all it watches
for **potato late blight** and **grape downy mildew**, the two diseases that
come with warm, wet spells, and it also flags heavy rain, storms, frost and
heat. It also shows the windows for spraying, by the weather alone and while
bees stay home, and for an apiary how many hours the bees will fly. When
something new comes up in the next three days, it sends a desktop
notification. It speaks English and Bulgarian.

The alerts say when conditions are favourable for trouble, not that it will
happen. Use them to plan a look at the field or a spray, alongside your own
eyes and local advice.

Роса не е прогноза за времето, а указател за земеделци и градинари: показва
промени във времето, които може да засегнат културите в точките, избрани на
картата, и праща известие най-вече за мана по картофите и лозата.

It is the desktop side of [Dew (Роса)](https://github.com/echeveria/dew), with
the same rules but no server and no account. Your points stay on your computer.

![Dew open in the Omarchy bar: a map with three points and their frost and rain warnings](preview.png)

## Install

```bash
omarchy plugin add https://github.com/echeveria/omarchy-dew --enable
omarchy bar put stoyan.dew --section right
```

## Use

- **Click the drop** to open the map. A watch puts a dot on the drop, and a warning lights the whole drop.
- **Click the map** to add a point there. Give it a name, pick its crops and save.
  - Potatoes and tomatoes add blight warnings.
  - A vineyard adds downy mildew.
  - An apiary adds bee flight.
  - Rain, storm, frost and heat apply to every point, and so do the spraying windows.
- **Drag** the map to move it. **Scroll** or use the buttons to zoom.
- **Click a pin or a row** to see the point:
  - the weather now;
  - the warnings for the next three days, explained in words;
  - for an apiary, the hours bees will fly over the next five days;
  - the spraying windows for the days forecast hour by hour;
  - the next hours;
  - nine days ahead.
- **Notifications.** The bell turns them off for one point. "Remove" asks for a second click before it deletes the point.
- **Hover** over the drop for a summary of every point.
- **Keyboard.** You can bind a key to `omarchy-shell shell toggle stoyan.dew`.

### Warnings

| Kind | Rule | Notified from |
|---|---|---|
| Potato blight | Hutton criteria: a minimum of at least 10 °C and at least 6 hours of humidity at 90 % or more. The second such day in a row is a warning. | watch |
| Grape downy mildew | The 3-10 rule: a mean of at least 10 °C and at least 10 mm of rain over a day or two, April to August. | watch |
| Rain | 5 mm or more is a watch; 20 mm or more is a warning. | warning |
| Storm | Thunder, or gusts of 15 m/s or more, is a watch. Thunder with rain, or gusts of 20 m/s or more, is a warning. | warning |
| Frost | A minimum of 2 °C or less is a watch; 0 °C or less is a warning. | warning |
| Heat | A maximum of 32 °C or more is a watch; 35 °C or more is a warning. | warning |
| Bees fly again (apiary) | A day bees will fly after at least two whole days they could not. Not a warning: it does not light the drop. | always |

### Bees and spraying

These are chances, not dangers, so they never light the drop.

- **Bee flight.** An hour counts when the sun is at least 5° up, it is 12 °C or more, the wind is under 7 m/s and there is no rain or thunder. For days forecast hour by hour the card gives the hours and when; further on it says only whether they probably fly.
- **Spraying window.** The longest stretch of at least two hours between 5:00 and 22:00 with wind of 1 to 4 m/s, 8 to 25 °C, humidity of 40 % or more, no rain in the hour and under 0.2 mm in the four after it. Shown only for days forecast hour by hour, usually the first two or three.
- **Without bees.** The same window, in hours bees are not flying: for products harmful to them.
- Spraying windows are shown on the card but not notified. Every threshold is a guide; the product's label comes first.

Each warning is notified once, and again only if it grows from a watch into a
warning. Only the next three days are notified, because those are the days the
forecast is good for. Days are counted in Sofia time.

## Settings

```bash
omarchy bar set stoyan.dew language Български     # or English; System (default) follows the desktop
omarchy bar set stoyan.dew notifications false --json
```

"System" speaks Bulgarian when the desktop does, and English otherwise. The language can also be picked at the foot of the card.

## Data and network

- **Forecast.** It comes from [MET Norway Locationforecast 2.0](https://api.met.no/) under CC BY 4.0.
  - The plugin asks for each point once its last forecast expires, which MET Norway's `Expires` header says, usually every half hour or so.
  - It asks one point at a time, with coordinates rounded to four decimals.
- **Map.** The tiles are [OpenStreetMap](https://www.openstreetmap.org/copyright)'s.
  - Tiles are fetched only while the map is shown.
  - They are kept in `~/.cache/stoyan.dew/tiles`, so a place is fetched once.
  - The cache is pruned: tiles older than 30 days go, then the oldest until at most 3000 tiles and 100 MB stay.
- **Requests.** Both go through `curl`:
  - with `--proto =https`, a timeout and a size cap;
  - with a User-Agent that names this plugin, as both services ask.
- **What is stored.**
  - Your points are in `~/.local/state/stoyan.dew/points.json`.
  - The record of which warnings were already notified is in `sent.json` beside it.
  - Both are read with a 64 KB cap; a larger file is ignored.
- **Several screens.** Each screen's bar shows the drop, but only one copy fetches, notifies and writes the files.
- **Notifications.** At most three for one forecast; any more come as one summary.
  - Nothing else is stored, and nothing is sent anywhere else.

## Dependencies

Omarchy 4.5 or newer and `curl`, both already on an Omarchy system.

## Tests

```bash
node tests/model.test.mjs
omarchy plugin validate .
```

## Remove

```bash
omarchy plugin remove stoyan.dew
rm -rf ~/.local/state/stoyan.dew ~/.cache/stoyan.dew   # your points and the map cache, if you want them gone too
```

## License

AGPL-3.0-or-later, like Dew.
