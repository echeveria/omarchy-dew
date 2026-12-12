// Pure helpers for the Dew widget: MET Norway's forecast summed up by day,
// the warning rules carried over from Dew (core/src/alerts.ts), which
// warnings are due as notifications, the user's points, and the tile maths
// for the map. Nothing here touches QML, so tests/model.test.mjs runs it
// under node.

var MAX_RESPONSE_CHARS = 4000000
var MAX_POINTS = 20
var MAX_NAME = 40
var MAX_STEPS = 120
var WET_RH = 90
var FULL_DAY = 20
var NOTIFY_DAYS = 3
var FALLBACK_TTL = 30 * 60 * 1000
var MIN_TTL = 10 * 60 * 1000
var RETRY_AFTER = 10 * 60 * 1000
// points.json and sent.json are read through head with this cap, so a huge
// file is refused before the shell buffers or parses it.
var MAX_STATE_BYTES = 64 * 1024
// At most this many notifications for one forecast; more are summed up in one.
var MAX_NOTIFY_BATCH = 3
var MARKER = "\n@@DEW@@"

var KINDS = ["blight", "downy", "rain", "storm", "frost", "heat"]
var CROPS = ["potato", "tomato", "grape", "orchard", "vegetables", "field"]
// Crops a kind matters for; a kind not listed matters to everyone.
var KIND_CROPS = { blight: ["potato", "tomato"], downy: ["grape"] }
// From which level a kind is worth a notification: disease watches matter
// (spraying takes planning), a little rain does not. As in Dew.
var NOTIFY_FROM = { blight: 1, downy: 1, rain: 2, storm: 2, frost: 2, heat: 2 }

var LANGUAGE_CHOICES = [
  { setting: "System", code: "", name: "" },
  { setting: "English", code: "en", name: "English" },
  { setting: "Български", code: "bg", name: "Български" }
]
var LANGUAGE_SETTINGS = LANGUAGE_CHOICES.map(function (c) { return c.setting })

// ---------------------------------------------------------------- glyphs

// Material Design glyphs from the Nerd Font, by code point, so no escape
// in the source can arrive mangled.
function glyph(code) { return String.fromCodePoint(code) }

var GLYPH = {
  app: 0xF058C,        // md-water
  sunny: 0xF0599,
  night: 0xF0594,
  partly: 0xF0595,
  nightPartly: 0xF0F31,
  cloudy: 0xF0590,
  fog: 0xF0591,
  rainy: 0xF0597,
  pouring: 0xF0596,
  partlyRainy: 0xF0F33,
  lightning: 0xF067E,
  snowy: 0xF0598,
  sleet: 0xF067F,
  thermometer: 0xF050F,
  windy: 0xF059D,
  snowflake: 0xF0717,
  fire: 0xF0238,
  sprout: 0xF0E66,
  grapes: 0xF1044,
  marker: 0xF034E,
  markerPlus: 0xF0651,
  bell: 0xF009A,
  bellOff: 0xF009B,
  remove: 0xF01B4,
  back: 0xF004D,
  plus: 0xF0415,
  minus: 0xF0374,
  close: 0xF0156
}

// MET Norway's symbol codes as glyphs.
function symbolGlyph(symbol) {
  var s = String(symbol || "")
  var night = /_night$/.test(s)
  s = s.replace(/_(day|night|polartwilight)$/, "")
  if (s.indexOf("thunder") !== -1) return glyph(GLYPH.lightning)
  if (s.indexOf("sleet") !== -1) return glyph(GLYPH.sleet)
  if (s.indexOf("snow") !== -1) return glyph(GLYPH.snowy)
  if (s.indexOf("showers") !== -1) return glyph(GLYPH.partlyRainy)
  if (s.indexOf("heavyrain") !== -1) return glyph(GLYPH.pouring)
  if (s.indexOf("rain") !== -1) return glyph(GLYPH.rainy)
  if (s === "fog") return glyph(GLYPH.fog)
  if (s === "cloudy") return glyph(GLYPH.cloudy)
  if (s === "partlycloudy" || s === "fair") return glyph(night ? GLYPH.nightPartly : GLYPH.partly)
  if (s === "clearsky") return glyph(night ? GLYPH.night : GLYPH.sunny)
  return glyph(GLYPH.thermometer)
}

var KIND_GLYPH = { blight: GLYPH.sprout, downy: GLYPH.grapes, rain: GLYPH.pouring, storm: GLYPH.lightning, frost: GLYPH.snowflake, heat: GLYPH.fire }
function kindGlyph(kind) { return glyph(KIND_GLYPH[kind] || GLYPH.thermometer) }

// ---------------------------------------------------------------- time

function pad(n) { return (n < 10 ? "0" : "") + n }

// Europe/Sofia: UTC+2, and UTC+3 from 01:00 UTC on the last Sunday of March
// to 01:00 UTC on the last Sunday of October. Dew sums days in Sofia time.
function lastSunday(year, month) {
  var d = new Date(Date.UTC(year, month + 1, 0, 1))
  d.setUTCDate(d.getUTCDate() - d.getUTCDay())
  return d.getTime()
}

function sofiaOffset(ms) {
  var year = new Date(ms).getUTCFullYear()
  return ms >= lastSunday(year, 2) && ms < lastSunday(year, 9) ? 3 : 2
}

function sofiaParts(ms) {
  var t = new Date(ms + sofiaOffset(ms) * 3600000)
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), h: t.getUTCHours(), wd: t.getUTCDay() }
}

function localDate(ms) {
  var p = sofiaParts(ms)
  return p.y + "-" + pad(p.m) + "-" + pad(p.d)
}

function localHour(ms) { return sofiaParts(ms).h }

// A YYYY-MM-DD date as a JS Date at local noon, for formatting with a locale.
function noonOf(date) {
  var p = String(date).split("-")
  return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]), 12)
}

// ---------------------------------------------------------------- forecast

function num(v) { return typeof v === "number" && isFinite(v) ? v : null }
function obj(v) { return v && typeof v === "object" && !Array.isArray(v) ? v : {} }
function round1(v) { return Math.round(v * 10) / 10 }

// Splits what curl printed into the body and the status line -w added.
function splitResponse(raw) {
  var text = String(raw || "")
  var at = text.lastIndexOf(MARKER)
  if (at === -1) return { body: text, status: 0, expires: "" }
  var tail = text.slice(at + MARKER.length).trim()
  var space = tail.indexOf(" ")
  return {
    body: text.slice(0, at),
    status: Number(space === -1 ? tail : tail.slice(0, space)) || 0,
    expires: space === -1 ? "" : tail.slice(space + 1).trim()
  }
}

// When to ask MET Norway again: what Expires says, kept between ten minutes
// and three hours from now so a bad header neither floods nor starves.
function nextFetch(expires, now) {
  var at = Date.parse(String(expires || ""))
  if (!isFinite(at)) at = now + FALLBACK_TTL
  return Math.min(now + 3 * 3600000, Math.max(now + MIN_TTL, at))
}

// MET Norway's Locationforecast 2.0 "complete" JSON as steps. Steps without
// the basics are skipped rather than guessed. Null when it is not a forecast.
function parseMetNo(raw) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_RESPONSE_CHARS) return null
  var json
  try { json = JSON.parse(raw) } catch (e) { return null }
  var properties = obj(obj(json).properties)
  var series = Array.isArray(properties.timeseries) ? properties.timeseries : null
  if (!series) return null
  var steps = []
  for (var i = 0; i < series.length && steps.length < MAX_STEPS; i++) {
    var entry = obj(series[i])
    var time = Date.parse(String(entry.time || ""))
    if (!isFinite(time)) continue
    var data = obj(entry.data)
    var now = obj(obj(data.instant).details)
    var one = obj(data.next_1_hours)
    var six = obj(data.next_6_hours)
    var hasOne = Object.keys(one).length > 0
    var next = hasOne ? one : six
    if (!Object.keys(next).length) continue
    var temp = num(now.air_temperature), rh = num(now.relative_humidity), wind = num(now.wind_speed)
    if (temp === null || rh === null || wind === null) continue
    var details = obj(next.details)
    var symbol = String(obj(next.summary).symbol_code || "")
    steps.push({
      time: time,
      hours: hasOne ? 1 : 6,
      temp: temp, rh: rh, wind: wind,
      gust: num(now.wind_speed_of_gust),
      fog: num(now.fog_area_fraction),
      rain: num(details.precipitation_amount) || 0,
      rainMax: num(details.precipitation_amount_max),
      thunder: num(details.probability_of_thunder),
      symbol: /^[a-z_]{1,40}$/.test(symbol) ? symbol : ""
    })
  }
  return steps.length ? steps : null
}

// The steps summed up by Sofia day. A six-hour step counts for its six hours;
// such days are marked not hourly and the rules treat them as less certain.
function summarize(steps) {
  var order = [], byDay = {}
  for (var i = 0; i < steps.length; i++) {
    var date = localDate(steps[i].time)
    if (!byDay[date]) { byDay[date] = []; order.push(date) }
    byDay[date].push(steps[i])
  }
  return order.map(function (date) {
    var list = byDay[date]
    var hours = 0, weighted = 0, rain = 0, rainMax = 0, wet = 0, fog = 0
    var tmin = Infinity, tmax = -Infinity, wmax = -Infinity, gmax = null, thunder = false, allHourly = true
    var middle = list[0]
    for (var j = 0; j < list.length; j++) {
      var s = list[j]
      hours += s.hours
      weighted += s.temp * s.hours
      rain += s.rain
      rainMax += s.rainMax !== null ? s.rainMax : s.rain
      if (s.rh >= WET_RH) wet += s.hours
      if ((s.fog || 0) >= 50 || s.symbol === "fog") fog += s.hours
      tmin = Math.min(tmin, s.temp)
      tmax = Math.max(tmax, s.temp)
      wmax = Math.max(wmax, s.wind)
      if (s.gust !== null) gmax = gmax === null ? s.gust : Math.max(gmax, s.gust)
      if (s.symbol.indexOf("thunder") !== -1 || (s.thunder || 0) >= 30) thunder = true
      if (s.hours !== 1) allHourly = false
      if (Math.abs(localHour(s.time) - 13) < Math.abs(localHour(middle.time) - 13)) middle = s
    }
    return {
      date: date,
      hoursCovered: hours,
      hourly: allHourly && hours >= 23,
      tempMin: tmin, tempMax: tmax, tempMean: weighted / hours,
      rain: round1(rain), rainMax: round1(rainMax),
      wetHours: wet, windMax: wmax, gustMax: gmax,
      thunder: thunder, fogHours: fog,
      symbol: middle.symbol
    }
  })
}

// ---------------------------------------------------------------- warnings

// Level 1 is a watch (close, or too coarse to be sure), 2 a warning.
// Each rule is Dew's, word for word in behaviour.
var RULES = {
  // Potato late blight, the Hutton criteria.
  blight: function (days) {
    var out = [], previous = false
    for (var i = 0; i < days.length; i++) {
      var day = days[i]
      if (day.hoursCovered < FULL_DAY) { previous = false; continue }
      var qualifies = day.tempMin >= 10 && day.wetHours >= 6
      if (qualifies) out.push({ kind: "blight", date: day.date, level: previous && day.hourly ? 2 : 1,
        facts: { tempMin: day.tempMin, wetHours: day.wetHours, period: previous ? 1 : 0 } })
      previous = qualifies
    }
    return out
  },
  // Grape downy mildew, the 3-10 rule, April to August.
  downy: function (days) {
    var out = []
    for (var i = 0; i < days.length; i++) {
      var day = days[i]
      var month = Number(day.date.slice(5, 7))
      if (month < 4 || month > 8 || day.hoursCovered < FULL_DAY || day.tempMean < 10) continue
      var before = days[i - 1]
      var rain = day.rain + (before ? before.rain : 0)
      var rainMax = day.rainMax + (before ? before.rainMax : 0)
      var level = rain >= 10 ? 2 : rain >= 7 || rainMax >= 10 ? 1 : 0
      if (level) out.push({ kind: "downy", date: day.date, level: level, facts: { tempMean: round1(day.tempMean), rain: round1(rain) } })
    }
    return out
  },
  rain: function (days) {
    return perDay(days, function (day) {
      var level = day.rain >= 20 ? 2 : day.rain >= 5 ? 1 : 0
      return level ? { kind: "rain", level: level, facts: { rain: day.rain } } : null
    })
  },
  storm: function (days) {
    return perDay(days, function (day) {
      var gust = day.gustMax !== null ? day.gustMax : day.windMax * 1.5
      var level = (day.thunder && day.rain >= 5) || gust >= 20 ? 2 : day.thunder || gust >= 15 ? 1 : 0
      return level ? { kind: "storm", level: level, facts: { gust: Math.round(gust), thunder: day.thunder ? 1 : 0 } } : null
    })
  },
  frost: function (days) {
    return perDay(days, function (day) {
      var level = day.tempMin <= 0 ? 2 : day.tempMin <= 2 ? 1 : 0
      return level ? { kind: "frost", level: level, facts: { tempMin: day.tempMin } } : null
    })
  },
  heat: function (days) {
    return perDay(days, function (day) {
      var level = day.tempMax >= 35 ? 2 : day.tempMax >= 32 ? 1 : 0
      return level ? { kind: "heat", level: level, facts: { tempMax: day.tempMax } } : null
    })
  }
}

function perDay(days, rule) {
  var out = []
  for (var i = 0; i < days.length; i++) {
    var hit = rule(days[i])
    if (hit) { hit.date = days[i].date; out.push(hit) }
  }
  return out
}

function kindsFor(crops) {
  var list = Array.isArray(crops) ? crops : []
  return KINDS.filter(function (kind) {
    var needs = KIND_CROPS[kind]
    return !needs || needs.some(function (c) { return list.indexOf(c) !== -1 })
  })
}

function evaluate(days, crops) {
  var out = []
  kindsFor(crops).forEach(function (kind) { out = out.concat(RULES[kind](days)) })
  return out
}

// The highest level among warnings dated within the first `count` days.
function topLevel(alerts, days, count) {
  var last = days.length ? days[Math.min(days.length, count) - 1].date : ""
  var top = 0
  for (var i = 0; i < alerts.length; i++)
    if (alerts[i].date <= last && alerts[i].level > top) top = alerts[i].level
  return top
}

// The worst warning per kind within the first `count` days, worst first.
function headlines(alerts, days, count) {
  var last = days.length ? days[Math.min(days.length, count) - 1].date : ""
  var best = {}
  for (var i = 0; i < alerts.length; i++) {
    var a = alerts[i]
    if (a.date > last) continue
    if (!best[a.kind] || best[a.kind].level < a.level) best[a.kind] = a
  }
  return Object.keys(best).map(function (k) { return best[k] })
    .sort(function (a, b) { return b.level - a.level || KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) })
}

// A fetched forecast, ready for the card: days from today on, the warnings,
// the hours ahead, and the weather now.
function buildWeather(steps, crops, now, nextAt) {
  var today = localDate(now)
  var days = summarize(steps).filter(function (d) { return d.date >= today })
  var current = steps[0]
  for (var i = 0; i < steps.length; i++) if (steps[i].time <= now) current = steps[i]
  var hours = steps.filter(function (s) { return s.hours === 1 && s.time >= now - 3600000 }).slice(0, 24)
    .map(function (s) { return { time: s.time, hour: localHour(s.time), temp: s.temp, rain: s.rain, symbol: s.symbol } })
  var alerts = evaluate(days, crops).filter(function (a) { return a.date >= today })
  return {
    fetchedAt: now,
    nextAt: nextAt,
    today: today,
    now: { temp: current.temp, symbol: current.symbol, wind: current.wind, rh: current.rh },
    days: days.slice(0, 9),
    hours: hours,
    alerts: alerts,
    top: topLevel(alerts, days, NOTIFY_DAYS)
  }
}

// ---------------------------------------------------------------- notifications

function sentKey(pointId, alert) { return pointId + "|" + alert.kind + "|" + alert.date }

// The warnings worth a notification that have not gone out at this level or
// higher: within the first days, and from the kind's threshold up.
function dueAlerts(pointId, weather, sent) {
  if (!weather || !weather.days.length) return []
  var last = weather.days[Math.min(weather.days.length, NOTIFY_DAYS) - 1].date
  var record = obj(sent)
  return weather.alerts.filter(function (a) {
    return a.date <= last && a.level >= NOTIFY_FROM[a.kind] && !((record[sentKey(pointId, a)] || 0) >= a.level)
  })
}

// The record of what was sent, without days that have passed or points gone.
function pruneSent(sent, today, pointIds) {
  var out = {}
  var record = obj(sent)
  Object.keys(record).slice(0, 2000).forEach(function (k) {
    var parts = k.split("|")
    var level = record[k]
    if (parts.length === 3 && parts[2] >= today && pointIds.indexOf(parts[0]) !== -1 && (level === 1 || level === 2)) out[k] = level
  })
  return out
}

// Bytes the text takes in UTF-8. Bytes that did not decode came back as
// U+FFFD, which takes three, so a cut-off file never counts as smaller.
function utf8Length(text) {
  var s = String(text || ""), n = 0
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xD800 && c < 0xDC00 && i + 1 < s.length) { n += 4; i++ }
    else n += 3
  }
  return n
}

function withinStateLimit(text) { return utf8Length(text) <= MAX_STATE_BYTES }

// Which of the due alerts get a notification of their own, and how many are
// summed up in one more: a summary only ever stands for two or more.
function notifyPlan(count) {
  if (count <= MAX_NOTIFY_BATCH + 1) return { each: count, more: 0 }
  return { each: MAX_NOTIFY_BATCH, more: count - MAX_NOTIFY_BATCH }
}

function parseSent(raw) {
  try { return obj(JSON.parse(String(raw || "{}"))) } catch (e) { return {} }
}

// ---------------------------------------------------------------- points

// Names come from the user; keep them short, on one line, and unable to be
// read as an option by the notification command.
function cleanName(value) {
  if (typeof value !== "string") return ""
  var text = value.replace(/[\x00-\x1f\x7f-\x9f]+/g, " ").split(String.fromCharCode(0x2028)).join(" ").split(String.fromCharCode(0x2029)).join(" ").replace(/\s+/g, " ").trim().replace(/^-+\s*/, "")
  return text.length > MAX_NAME ? text.slice(0, MAX_NAME).trim() : text
}

function cleanPoint(p) {
  var point = obj(p)
  var lat = num(point.lat), lon = num(point.lon)
  var id = String(point.id || "")
  if (lat === null || lon === null || Math.abs(lat) > 85 || Math.abs(lon) > 180 || !/^[a-z0-9]{1,16}$/.test(id)) return null
  var crops = Array.isArray(point.crops) ? point.crops.filter(function (c, i, all) { return CROPS.indexOf(c) !== -1 && all.indexOf(c) === i }) : []
  return {
    id: id,
    name: cleanName(point.name) || coordinates(lat, lon),
    lat: Math.round(lat * 1e4) / 1e4,
    lon: Math.round(lon * 1e4) / 1e4,
    crops: crops,
    notify: point.notify !== false
  }
}

function parsePoints(raw) {
  var json
  try { json = JSON.parse(String(raw || "{}")) } catch (e) { return [] }
  var list = Array.isArray(obj(json).points) ? json.points : []
  var out = [], seen = {}
  for (var i = 0; i < list.length && out.length < MAX_POINTS; i++) {
    var p = cleanPoint(list[i])
    if (p && !seen[p.id]) { seen[p.id] = true; out.push(p) }
  }
  return out
}

function serializePoints(points) {
  return JSON.stringify({ points: points }, null, 2) + "\n"
}

function newId(points, now) {
  var id = Math.floor(now).toString(36)
  while (points.some(function (p) { return p.id === id })) id = (parseInt(id, 36) + 1).toString(36)
  return id
}

function coordinates(lat, lon) {
  return Math.abs(lat).toFixed(3) + (lat >= 0 ? "N" : "S") + " " + Math.abs(lon).toFixed(3) + (lon >= 0 ? "E" : "W")
}

// MET Norway asks for no more than four decimals.
function forecastUrl(point) {
  return "https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=" + point.lat.toFixed(4) + "&lon=" + point.lon.toFixed(4)
}

// The point whose forecast is due first, or null. `state` maps an id to
// { nextAt } for a forecast in hand or { retryAt } after a failure.
function duePoint(points, state, now) {
  var best = null, bestAt = Infinity
  for (var i = 0; i < points.length; i++) {
    var s = obj(state[points[i].id])
    var at = s.retryAt || s.nextAt || 0
    if (at <= now && at < bestAt) { best = points[i]; bestAt = at }
  }
  return best
}

// ---------------------------------------------------------------- map

var TILE = 256
var MIN_ZOOM = 5
var MAX_ZOOM = 16
var MAX_TILES_PER_FETCH = 40
// The tile cache is pruned before every scan: tiles older than CACHE_DAYS
// go, then the oldest until at most CACHE_MAX_TILES and CACHE_MAX_BYTES stay.
var CACHE_DAYS = 30
var CACHE_MAX_TILES = 3000
var CACHE_MAX_BYTES = 100 * 1024 * 1024

function clampZoom(z) { return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(z))) }

// Web Mercator, in world pixels at zoom z.
function project(lat, lon, z) {
  var size = TILE * Math.pow(2, z)
  var s = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * Math.PI / 180)
  return { x: (lon + 180) / 360 * size, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * size }
}

function unproject(x, y, z) {
  var size = TILE * Math.pow(2, z)
  var lon = x / size * 360 - 180
  var n = Math.PI - 2 * Math.PI * y / size
  return { lat: 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))), lon: ((lon + 540) % 360) - 180 }
}

// The tiles that cover a w×h view centred on (lat, lon), with where each sits.
function tilesFor(lat, lon, z, w, h) {
  var c = project(lat, lon, z)
  var left = c.x - w / 2, top = c.y - h / 2
  var n = Math.pow(2, z)
  var out = []
  for (var ty = Math.floor(top / TILE); ty <= Math.floor((top + h) / TILE); ty++) {
    if (ty < 0 || ty >= n) continue
    for (var tx = Math.floor(left / TILE); tx <= Math.floor((left + w) / TILE); tx++) {
      var wx = ((tx % n) + n) % n
      out.push({ key: z + "/" + wx + "/" + ty, z: z, x: wx, y: ty, px: tx * TILE - left, py: ty * TILE - top })
    }
  }
  return out
}

function tileUrl(t) { return "https://tile.openstreetmap.org/" + t.z + "/" + t.x + "/" + t.y + ".png" }

// The zoom and centre that show every point, or Bulgaria when there are none.
function fit(points, w, h) {
  if (!points.length) return { lat: 42.75, lon: 25.3, zoom: 6 }
  var minLat = 90, maxLat = -90, minLon = 180, maxLon = -180
  points.forEach(function (p) {
    minLat = Math.min(minLat, p.lat); maxLat = Math.max(maxLat, p.lat)
    minLon = Math.min(minLon, p.lon); maxLon = Math.max(maxLon, p.lon)
  })
  var lat = (minLat + maxLat) / 2, lon = (minLon + maxLon) / 2
  for (var z = 11; z > MIN_ZOOM; z--) {
    var a = project(maxLat, minLon, z), b = project(minLat, maxLon, z)
    if (b.x - a.x < w * 0.75 && b.y - a.y < h * 0.75) return { lat: lat, lon: lon, zoom: z }
  }
  return { lat: lat, lon: lon, zoom: MIN_ZOOM }
}

// ---------------------------------------------------------------- language

function languageCode(setting) {
  for (var i = 0; i < LANGUAGE_CHOICES.length; i++) if (LANGUAGE_CHOICES[i].setting === setting) return LANGUAGE_CHOICES[i].code
  return ""
}

function languageChoice(code) {
  for (var i = 0; i < LANGUAGE_CHOICES.length; i++) if (LANGUAGE_CHOICES[i].code === code) return LANGUAGE_CHOICES[i]
  return LANGUAGE_CHOICES[0]
}

// Dew speaks Bulgarian and English; any other desktop language gets English.
function cardLanguage(override, desktop) {
  if (override !== "") return override
  return String(desktop || "").split("-")[0] === "bg" ? "bg" : "en"
}

function capitalized(text) {
  var s = String(text || "")
  return s.length ? s.charAt(0).toUpperCase() + s.slice(1) : s
}

// Text for the bar's tooltip, which may render markup: escape it.
function plain(text) {
  return String(text || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

function temp(value) { return Math.round(value) + "°" }
