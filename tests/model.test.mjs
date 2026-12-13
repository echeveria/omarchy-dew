// Run with: node tests/model.test.mjs
// Loads Model.js the way QML does (a plain script) and checks it.
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import vm from "node:vm"
import assert from "node:assert/strict"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const M = vm.createContext({})
vm.runInContext(readFileSync(join(root, "Model.js"), "utf8"), M)
const fixture = readFileSync(join(root, "tests/fixtures/metno-plovdiv.json"), "utf8")

let checks = 0
const check = (name, fn) => { fn(); checks++; console.log("ok  " + name) }
const plainCopy = v => JSON.parse(JSON.stringify(v))

const day = (date, over) => Object.assign({
  date, hoursCovered: 24, hourly: true, tempMin: 5, tempMax: 15, tempMean: 10,
  rain: 0, rainMax: 0, wetHours: 0, windMax: 3, gustMax: 6, thunder: false, fogHours: 0, symbol: "cloudy"
}, over || {})

check("Sofia time follows EU summer time", () => {
  assert.equal(M.sofiaOffset(Date.UTC(2026, 0, 15)), 2)
  assert.equal(M.sofiaOffset(Date.UTC(2026, 6, 15)), 3)
  // 2026: summer time from 29 March 01:00 UTC to 25 October 01:00 UTC
  assert.equal(M.sofiaOffset(Date.UTC(2026, 2, 29, 0, 59)), 2)
  assert.equal(M.sofiaOffset(Date.UTC(2026, 2, 29, 1, 0)), 3)
  assert.equal(M.sofiaOffset(Date.UTC(2026, 9, 25, 0, 59)), 3)
  assert.equal(M.sofiaOffset(Date.UTC(2026, 9, 25, 1, 0)), 2)
  assert.equal(M.localDate(Date.UTC(2026, 11, 10, 22, 30)), "2026-12-11")
  assert.equal(M.localHour(Date.UTC(2026, 6, 10, 21, 0)), 0)
})

check("MET Norway's forecast parses and sums up by day", () => {
  const steps = M.parseMetNo(fixture)
  assert.ok(steps.length > 50)
  assert.ok(steps.every(s => (s.hours === 1 || s.hours === 6) && typeof s.temp === "number"))
  const days = M.summarize(steps)
  assert.ok(days.length >= 9)
  for (const d of days) {
    assert.match(d.date, /^\d{4}-\d\d-\d\d$/)
    assert.ok(d.tempMin <= d.tempMean && d.tempMean <= d.tempMax)
    assert.ok(d.hoursCovered > 0 && d.hoursCovered <= 30)
  }
})

check("what is not a forecast is refused", () => {
  assert.equal(M.parseMetNo(""), null)
  assert.equal(M.parseMetNo("<html>"), null)
  assert.equal(M.parseMetNo("{}"), null)
  assert.equal(M.parseMetNo(JSON.stringify({ properties: { timeseries: [] } })), null)
  assert.equal(M.parseMetNo("x".repeat(M.MAX_RESPONSE_CHARS + 1)), null)
})

check("an odd symbol code is dropped", () => {
  const raw = JSON.stringify({ properties: { timeseries: [{ time: "2026-12-11T12:00:00Z", data: {
    instant: { details: { air_temperature: 4, relative_humidity: 80, wind_speed: 2 } },
    next_1_hours: { summary: { symbol_code: "<img src=x>" }, details: { precipitation_amount: 0 } } } }] } })
  assert.equal(M.parseMetNo(raw)[0].symbol, "")
})

check("blight: one day is a watch, the second in a row a warning", () => {
  const wet = { tempMin: 11, wetHours: 7 }
  const alerts = M.evaluate([day("2026-06-01", wet), day("2026-06-02", wet), day("2026-06-03")], ["potato"])
    .filter(a => a.kind === "blight")
  assert.deepEqual(plainCopy(alerts.map(a => [a.date, a.level, a.facts.period])), [["2026-06-01", 1, 0], ["2026-06-02", 2, 1]])
  // a coarse day stays a watch
  const coarse = M.evaluate([day("2026-06-01", wet), day("2026-06-02", Object.assign({ hourly: false }, wet))], ["potato"])
  assert.equal(coarse[1].level, 1)
})

check("downy mildew only in season and only for vineyards", () => {
  const wet = { rain: 6, rainMax: 8, tempMean: 14 }
  const june = M.evaluate([day("2026-06-01", wet), day("2026-06-02", wet)], ["grape"]).filter(a => a.kind === "downy")
  assert.deepEqual(plainCopy(june.map(a => [a.date, a.level])), [["2026-06-02", 2]])
  assert.equal(M.evaluate([day("2026-11-01", wet), day("2026-11-02", wet)], ["grape"]).filter(a => a.kind === "downy").length, 0)
  assert.equal(M.evaluate([day("2026-06-01", wet), day("2026-06-02", wet)], ["potato"]).filter(a => a.kind === "downy").length, 0)
})

check("rain, storm, frost and heat thresholds", () => {
  const level = (over, kind) => (M.evaluate([day("2026-07-01", over)], []).find(a => a.kind === kind) || { level: 0 }).level
  assert.equal(level({ rain: 4.9 }, "rain"), 0)
  assert.equal(level({ rain: 5 }, "rain"), 1)
  assert.equal(level({ rain: 20 }, "rain"), 2)
  assert.equal(level({ gustMax: 15 }, "storm"), 1)
  assert.equal(level({ gustMax: 20 }, "storm"), 2)
  assert.equal(level({ thunder: true }, "storm"), 1)
  assert.equal(level({ thunder: true, rain: 5 }, "storm"), 2)
  assert.equal(level({ gustMax: null, windMax: 14 }, "storm"), 2)
  assert.equal(level({ tempMin: 2 }, "frost"), 1)
  assert.equal(level({ tempMin: 0 }, "frost"), 2)
  assert.equal(level({ tempMax: 32 }, "heat"), 1)
  assert.equal(level({ tempMax: 35 }, "heat"), 2)
})

check("the kinds follow the crops", () => {
  assert.deepEqual(plainCopy(M.kindsFor([])), ["rain", "storm", "frost", "heat"])
  assert.deepEqual(plainCopy(M.kindsFor(["tomato", "grape"])), ["blight", "downy", "powdery", "botrytis", "wintercold", "irrigation", "rain", "storm", "frost", "heat"])
})

check("a forecast becomes the card's weather", () => {
  const steps = M.parseMetNo(fixture)
  const now = steps[0].time + 30 * 60000
  const w = M.buildWeather(steps, ["potato"], now, now + 1800000)
  assert.equal(w.today, M.localDate(now))
  assert.ok(w.days.length <= 9 && w.days[0].date === w.today)
  assert.ok(w.hours.length > 0 && w.hours.length <= 24)
  assert.ok(w.top === 0 || w.top === 1 || w.top === 2)
  assert.equal(typeof w.now.temp, "number")
})

check("notifications go out once per level, within three days", () => {
  const w = {
    today: "2026-12-11",
    days: [day("2026-12-11"), day("2026-12-12"), day("2026-12-13"), day("2026-12-14")],
    alerts: [
      { kind: "frost", date: "2026-12-11", level: 2, facts: {} },
      { kind: "rain", date: "2026-12-12", level: 1, facts: {} },   // under rain's threshold
      { kind: "blight", date: "2026-12-12", level: 1, facts: {} }, // disease watches count
      { kind: "frost", date: "2026-12-14", level: 2, facts: {} }   // too far ahead
    ]
  }
  const first = M.dueAlerts("a1", w, {})
  assert.deepEqual(plainCopy(first.map(a => a.kind + a.date)), ["frost2026-12-11", "blight2026-12-12"])
  const sent = {}
  first.forEach(a => { sent[M.sentKey("a1", a)] = a.level })
  assert.equal(M.dueAlerts("a1", w, sent).length, 0)
  // a watch that grows into a warning is sent again
  const grown = Object.assign({}, w, { alerts: [{ kind: "blight", date: "2026-12-12", level: 2, facts: {} }] })
  assert.equal(M.dueAlerts("a1", grown, sent).length, 1)
})

check("the sent record drops past days, gone points and junk", () => {
  const pruned = M.pruneSent({ "a|frost|2026-12-10": 2, "a|frost|2026-12-11": 2, "b|rain|2026-12-12": 2, "a|heat|2026-12-12": 7, "junk": 1 }, "2026-12-11", ["a"])
  assert.deepEqual(plainCopy(pruned), { "a|frost|2026-12-11": 2 })
  assert.deepEqual(plainCopy(M.parseSent("not json")), {})
})

check("points are validated and bounded", () => {
  const raw = JSON.stringify({ points: [
    { id: "a1", name: "  Нивата\n<b>на</b> дядо  ", lat: 42.123456, lon: 24.7, crops: ["potato", "potato", "rice"] },
    { id: "a1", name: "dup", lat: 1, lon: 1 },
    { id: "../x", name: "bad id", lat: 1, lon: 1 },
    { id: "b2", name: "-u critical", lat: 95, lon: 1 },
    { id: "c3", name: "--app-name x", lat: 41, lon: 23, notify: false },
    { id: "d4", lat: "42", lon: 23 }
  ] })
  const points = M.parsePoints(raw)
  assert.equal(points.length, 2)
  assert.equal(points[0].name, "Нивата <b>на</b> дядо")
  assert.equal(points[0].lat, 42.1235)
  assert.deepEqual(plainCopy(points[0].crops), ["potato"])
  assert.equal(points[1].name, "app-name x")
  assert.equal(points[1].notify, false)
  assert.equal(M.cleanName("x".repeat(100)).length, M.MAX_NAME)
  assert.deepEqual(plainCopy(M.parsePoints("{")), [])
  const many = { points: Array.from({ length: 50 }, (_, i) => ({ id: "p" + i, lat: 42, lon: 24 })) }
  assert.equal(M.parsePoints(JSON.stringify(many)).length, M.MAX_POINTS)
  const back = M.parsePoints(M.serializePoints(points))
  assert.deepEqual(plainCopy(back), plainCopy(points))
})

check("a nameless point is named by where it is", () => {
  assert.equal(M.cleanPoint({ id: "x", lat: 42.5, lon: 24.25 }).name, "42.500N 24.250E")
})

check("ids stay unique", () => {
  const id = M.newId([], 1000)
  assert.notEqual(M.newId([{ id }], 1000), id)
})

check("the forecast address has four decimals and a fixed host", () => {
  assert.equal(M.forecastUrl({ lat: 42.13541, lon: 24.7 }), "https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=42.1354&lon=24.7000")
})

check("curl's trailer is split off and Expires bounded", () => {
  const r = M.splitResponse('{"a":1}\n@@DEW@@200 Thu, 11 Dec 2026 14:00:00 GMT')
  assert.equal(r.body, '{"a":1}')
  assert.equal(r.status, 200)
  assert.equal(r.expires, "Thu, 11 Dec 2026 14:00:00 GMT")
  assert.equal(M.splitResponse("\n@@DEW@@000 ").status, 0)
  const now = Date.UTC(2026, 11, 11, 13, 0)
  assert.equal(M.nextFetch("Thu, 11 Dec 2026 14:00:00 GMT", now), Date.UTC(2026, 11, 11, 14, 0))
  assert.equal(M.nextFetch("Thu, 11 Dec 2026 13:01:00 GMT", now), now + M.MIN_TTL)
  assert.equal(M.nextFetch("garbage", now), now + M.FALLBACK_TTL)
  assert.equal(M.nextFetch("Thu, 31 Dec 2026 13:00:00 GMT", now), now + 3 * 3600000)
})

check("the point due first is fetched first", () => {
  const points = [{ id: "a" }, { id: "b" }, { id: "c" }]
  assert.equal(M.duePoint(points, {}, 100).id, "a")
  assert.equal(M.duePoint(points, { a: { nextAt: 500 }, b: { retryAt: 50 }, c: { nextAt: 80 } }, 100).id, "b")
  assert.equal(M.duePoint(points, { a: { nextAt: 500 }, b: { nextAt: 500 }, c: { nextAt: 500 } }, 100), null)
})

check("map projection round-trips and tiles cover the view", () => {
  const p = M.project(42.7, 25.3, 8)
  const back = M.unproject(p.x, p.y, 8)
  assert.ok(Math.abs(back.lat - 42.7) < 1e-9 && Math.abs(back.lon - 25.3) < 1e-9)
  const tiles = M.tilesFor(42.7, 25.3, 7, 400, 240)
  assert.ok(tiles.length >= 4 && tiles.length <= 9)
  assert.ok(tiles.every(t => /^\d+\/\d+\/\d+$/.test(t.key) && t.px > -256 && t.py > -256))
  assert.equal(M.tileUrl({ z: 7, x: 72, y: 47 }), "https://tile.openstreetmap.org/7/72/47.png")
  assert.deepEqual(plainCopy(M.fit([], 400, 240)), { lat: 42.75, lon: 25.3, zoom: 6 })
  const one = M.fit([{ lat: 42.1, lon: 24.7 }], 400, 240)
  assert.equal(one.zoom, 11)
  const spread = M.fit([{ lat: 41.5, lon: 23.2 }, { lat: 43.8, lon: 28.5 }], 400, 240)
  assert.ok(spread.zoom <= 7)
})

check("the card speaks Bulgarian or English", () => {
  assert.equal(M.cardLanguage("", "bg"), "bg")
  assert.equal(M.cardLanguage("", "de"), "en")
  assert.equal(M.cardLanguage("en", "bg"), "en")
  assert.equal(M.languageCode("Български"), "bg")
  assert.equal(M.languageCode("anything"), "")
})

check("tooltip text is escaped", () => {
  assert.equal(M.plain('<img src="x">&'), '&lt;img src="x"&gt;&amp;')
})

check("every weather symbol and kind has a glyph", () => {
  for (const s of ["clearsky_day", "clearsky_night", "fair_day", "partlycloudy_night", "cloudy", "fog", "lightrain", "heavyrain",
    "rainshowers_day", "heavyrainandthunder", "sleet", "snow", ""]) assert.equal([...M.symbolGlyph(s)].length, 1)
  for (const k of M.KINDS) assert.equal([...M.kindGlyph(k)].length, 1)
})

check("state files are measured in UTF-8 bytes and capped", () => {
  assert.equal(M.utf8Length("a"), 1)
  assert.equal(M.utf8Length("я"), 2)
  assert.equal(M.utf8Length("€"), 3)
  assert.equal(M.utf8Length("\u{1F4A7}"), 4)
  assert.equal(M.utf8Length("\uFFFD"), 3)
  assert.equal(M.withinStateLimit("x".repeat(M.MAX_STATE_BYTES)), true)
  assert.equal(M.withinStateLimit("x".repeat(M.MAX_STATE_BYTES + 1)), false)
  assert.equal(M.withinStateLimit("я".repeat(M.MAX_STATE_BYTES / 2 + 1)), false)
})

check("notifications come a few at a time and the rest in one", () => {
  const n = M.MAX_NOTIFY_BATCH
  assert.deepEqual(plainCopy(M.notifyPlan(0)), { each: 0, more: 0 })
  assert.deepEqual(plainCopy(M.notifyPlan(n + 1)), { each: n + 1, more: 0 })
  assert.deepEqual(plainCopy(M.notifyPlan(n + 2)), { each: n, more: 2 })
  assert.deepEqual(plainCopy(M.notifyPlan(360)), { each: n, more: 360 - n })
})

check("both catalogs carry the same keys and placeholders", () => {
  const en = JSON.parse(readFileSync(join(root, "i18n/en.json"), "utf8"))
  const bg = JSON.parse(readFileSync(join(root, "i18n/bg.json"), "utf8"))
  assert.deepEqual(Object.keys(bg).sort(), Object.keys(en).sort())
  for (const key of Object.keys(en)) {
    const marks = s => (s.match(/%\d/g) || []).sort().join()
    assert.equal(marks(bg[key]), marks(en[key]), key)
  }
  for (const k of M.KINDS) assert.ok(en["kind." + k] && bg["kind." + k])
  for (const c of M.CROPS) assert.ok(en["crop." + c] && bg["crop." + c])
})

// hour by hour from 00:00 Sofia summer time on the date, in Plovdiv
const PLOVDIV = { lat: 42.15, lon: 24.75 }
const hourly = (date, temp, over) => Array.from({ length: 24 }, (_, h) => Object.assign({
  time: Date.parse(date + "T00:00:00+03:00") + h * 3600000, hours: 1,
  temp: temp(h), rh: 60, wind: 2, gust: null, fog: null, rain: 0, rainMax: null, thunder: null, symbol: "cloudy"
}, over ? over(h) : {}))

check("the sun is up by day and down by night", () => {
  assert.ok(M.sunElevation(Date.parse("2026-06-21T10:00:00Z"), 42.15, 24.75) > 65)
  assert.ok(M.sunElevation(Date.parse("2026-06-21T22:00:00Z"), 42.15, 24.75) < -15)
  const winterNoon = M.sunElevation(Date.parse("2026-12-21T10:00:00Z"), 42.15, 24.75)
  assert.ok(winterNoon > 20 && winterNoon < 26)
})

check("bees fly in warm daylight, and news comes after two days at home", () => {
  const cold = d => hourly(d, () => 8)
  const mild = d => hourly(d, h => (h >= 10 && h < 16 ? 15 : 9))
  const days = M.summarize([].concat(cold("2026-06-08"), cold("2026-06-09"), mild("2026-06-10"), mild("2026-06-11")), PLOVDIV)
  assert.equal(days[2].beeHours, 6)
  assert.deepEqual([days[2].beeFrom, days[2].beeTo, days[2].beeExact], [10, 16, true])
  const news = M.evaluate(days, ["apiary"]).filter(a => a.kind === "bees")
  assert.deepEqual(plainCopy(news.map(a => a.date)), ["2026-06-10"])
  assert.equal(news[0].facts.still, 2)
  assert.ok(!M.kindsFor(["potato"]).includes("bees"))
  // wind or rain keep them home
  assert.equal(M.summarize(hourly("2026-06-10", () => 20, () => ({ wind: 9 })), PLOVDIV)[0].beeHours, 0)
  assert.equal(M.summarize(hourly("2026-06-10", () => 20, () => ({ rain: 1 })), PLOVDIV)[0].beeHours, 0)
})

check("bee news is good news: notified, but no warning and no light on the drop", () => {
  const steps = [].concat(hourly("2026-06-08", () => 8), hourly("2026-06-09", () => 8), hourly("2026-06-10", h => (h >= 10 && h < 16 ? 15 : 9)))
  const now = Date.parse("2026-06-08T00:30:00+03:00")
  const w = M.buildWeather(steps, ["apiary"], now, now + 1800000, PLOVDIV)
  assert.equal(w.alerts.some(a => a.kind === "bees"), false)
  assert.equal(w.news.length, 1)
  assert.equal(M.headlines(w.alerts, w.days, 3).some(a => a.kind === "bees"), false)
  assert.deepEqual(plainCopy(M.dueAlerts("p1", w, {}).filter(a => a.kind === "bees").map(a => a.date)), ["2026-06-10"])
  assert.ok(M.isGoodNews(w.news[0]))
})

check("spraying windows, by the weather and while bees stay home", () => {
  // calm and dry; cool morning, bees fly from 10:00 to 16:00
  const fine = d => hourly(d, h => (h >= 10 && h < 16 ? 18 : 10))
  const days = M.summarize([].concat(fine("2026-06-10"), fine("2026-06-11")), PLOVDIV)
  assert.deepEqual(plainCopy(days[0].spray), { from: 5, to: 22, hours: 17 })
  assert.deepEqual(plainCopy(days[0].sprayNoBees), { from: 16, to: 22, hours: 6 })
  assert.equal(days[0].sprayKnown, true)
  // rain from noon: the last hour to start is 7:00
  const wet = hourly("2026-06-10", () => 15, h => ({ rain: h >= 12 ? 1 : 0 }))
  assert.deepEqual(plainCopy(M.summarize([].concat(wet, fine("2026-06-11")), PLOVDIV)[0].spray), { from: 5, to: 8, hours: 3 })
  // too windy
  assert.equal(M.summarize([].concat(hourly("2026-06-10", () => 15, () => ({ wind: 6 })), fine("2026-06-11")), PLOVDIV)[0].spray, null)
})

check("the real forecast gives windows only for days hour by hour", () => {
  const days = M.summarize(M.parseMetNo(fixture), PLOVDIV)
  assert.ok(days.some(d => d.sprayKnown))
  assert.ok(days.filter(d => !d.sprayKnown).every(d => d.spray === null && d.sprayNoBees === null))
})

check("frost under a clear, calm night sky from 4 °C", () => {
  const clear = hourly("2026-04-10", h => (h < 7 ? 3 : 12), () => ({ wind: 1, cloud: 10 }))
  const frost = M.evaluate(M.summarize(clear, PLOVDIV), []).filter(a => a.kind === "frost")
  assert.equal(frost.length, 1)
  assert.equal(frost[0].facts.ground, 1)
  const cloudy = hourly("2026-04-10", h => (h < 7 ? 3 : 12), () => ({ wind: 1, cloud: 90 }))
  assert.equal(M.evaluate(M.summarize(cloudy, PLOVDIV), []).filter(a => a.kind === "frost").length, 0)
})

check("winter cold, scab, powdery mildew, grey mould and fire blight", () => {
  const kinds = (steps, crops, kind) => plainCopy(M.evaluate(M.summarize(steps, PLOVDIV), crops).filter(a => a.kind === kind))
  assert.ok(kinds(hourly("2026-01-10", () => -19), ["grape"], "wintercold").some(a => a.level === 2))
  assert.equal(M.millsHours(10), 11)
  assert.equal(kinds(hourly("2026-04-10", () => 10, h => ({ rh: h >= 6 && h < 18 ? 95 : 60 })), ["orchard"], "scab")[0].facts.hours, 12)
  const warm = d => hourly(d, h => (h >= 9 && h < 19 ? 26 : 17))
  assert.deepEqual(kinds([].concat(warm("2026-06-10"), warm("2026-06-11"), warm("2026-06-12")), ["grape"], "powdery").map(a => a.level), [1, 2])
  assert.equal(kinds(hourly("2026-06-10", () => 18, h => ({ rh: h < 20 ? 95 : 60 })), ["grape"], "botrytis")[0].facts.hours, 20)
  const hot = (d, rain) => hourly(d, h => (h >= 10 && h < 18 ? 27 : 14), () => ({ rain: rain / 24 }))
  const blight = kinds([].concat(hot("2026-04-20", 0), hot("2026-04-21", 0), hot("2026-04-22", 3)), ["orchard"], "fireblight")
  assert.deepEqual(blight.map(a => [a.date, a.level]), [["2026-04-22", 2]])
  assert.ok(M.ROUGH.indexOf("fireblight") !== -1)
})

// days from `start` on, each made by `make`
const pastDays = (start, count, make) => Array.from({ length: count }, (_, i) => {
  const date = new Date(Date.parse(start + "T12:00:00Z") + i * 86400000).toISOString().slice(0, 10)
  return Object.assign({ date }, make(date))
})

check("the season: addresses, curl's output, and merging", () => {
  const now = Date.parse("2026-07-15T09:00:00Z")
  const urls = M.seasonUrls({ lat: 42.15, lon: 24.75 }, now)
  assert.equal(urls.length, 2)
  assert.ok(urls[0].startsWith("https://archive-api.open-meteo.com/v1/archive?latitude=42.1500&longitude=24.7500&"))
  assert.ok(urls[0].includes("start_date=2026-01-01&end_date=2026-07-08"))
  assert.ok(urls[1].startsWith("https://api.open-meteo.com/v1/forecast?"))
  assert.equal(M.seasonUrls({ lat: 42.15, lon: 24.75 }, Date.parse("2026-01-03T09:00:00Z")).length, 1)
  const body = dates => JSON.stringify({ daily: { time: dates, temperature_2m_max: dates.map(() => 20), temperature_2m_min: dates.map(() => 10),
    precipitation_sum: dates.map(() => 0), et0_fao_evapotranspiration: dates.map(() => 4) } })
  const raw = body(["2026-07-01", "2026-07-02"]) + "\n@@DEW@@200\n" + body(["2026-07-02", "2026-07-15", "2026-07-16"]) + "\n@@DEW@@200\n"
  const lists = M.splitSeason(raw, 2)
  assert.equal(lists.length, 2)
  const season = M.mergeSeason(lists, now)
  assert.deepEqual(plainCopy(season.past.map(d => d.date)), ["2026-07-01", "2026-07-02"])
  assert.deepEqual(plainCopy(season.et0Ahead), { "2026-07-15": 4, "2026-07-16": 4 })
  // a failed transfer, or junk, gives nothing
  assert.equal(M.splitSeason(body(["2026-07-01"]) + "\n@@DEW@@500\n" + body([]) + "\n@@DEW@@200\n", 2), null)
  assert.equal(M.splitSeason("<html>\n@@DEW@@200\n", 1), null)
  assert.equal(M.parseOpenMeteo("x".repeat(M.MAX_SEASON_CHARS + 1)), null)
  // due: never fetched, then after half a day
  assert.equal(M.dueSeason([{ id: "b", crops: ["grape"] }], {}, {}, now), null)
  const pts = [{ id: "a", crops: ["orchard"] }]
  assert.equal(M.dueSeason(pts, {}, {}, now).id, "a")
  assert.equal(M.dueSeason(pts, { a: { fetchedAt: now } }, {}, now + 3600000), null)
  assert.equal(M.dueSeason(pts, {}, { a: now + 60000 }, now), null)
})

check("codling moth and time to water, as in Dew", () => {
  const cool = pastDays("2026-01-01", 100, () => ({ tempMin: 0, tempMax: 10, rain: 0, et0: 1 }))
  const warm = pastDays("2026-04-11", 18, () => ({ tempMin: 10, tempMax: 20, rain: 0, et0: 3 }))
  const season = { past: cool.concat(warm), et0Ahead: {} }
  const days = [day("2026-04-29", { tempMin: 15, tempMax: 25 })]
  const codling = plainCopy(M.evaluate(days, ["orchard"], season).filter(a => a.kind === "codling"))
  assert.deepEqual(codling.map(a => [a.date, a.level, a.facts.stage]), [["2026-04-29", 1, 0]])
  assert.deepEqual(plainCopy(M.codlingStatus(season, "2026-04-29", [])), { phase: "season", sum: 90, generations: 0, next: { stage: "flight", sum: 100 }, inDays: 2 })
  const dry = { past: pastDays("2026-07-01", 7, () => ({ tempMin: 20, tempMax: 33, rain: 1, et0: 7 })), et0Ahead: {} }
  assert.equal(M.waterBalance(dry, "2026-07-08"), -49)
  const water = plainCopy(M.evaluate([day("2026-07-08")], ["vegetables"], dry).filter(a => a.kind === "irrigation"))
  assert.deepEqual(water.map(a => [a.level, a.facts.deficit]), [[2, 49]])
  assert.equal(M.evaluate([day("2026-07-08", { rain: 12 })], ["vegetables"], dry).some(a => a.kind === "irrigation"), false)
  // no season, nothing
  assert.equal(M.evaluate([day("2026-07-08")], ["vegetables", "orchard"]).some(a => a.kind === "irrigation" || a.kind === "codling"), false)
})

console.log(`\n${checks} checks passed`)
