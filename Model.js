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

var KINDS = ["blight", "downy", "powdery", "botrytis", "wintercold", "scab", "fireblight", "codling", "irrigation", "rain", "storm", "frost", "heat", "bees"]
var CROPS = ["potato", "tomato", "grape", "orchard", "vegetables", "field", "apiary"]
// Crops a kind matters for; a kind not listed matters to everyone.
var KIND_CROPS = {
  blight: ["potato", "tomato"], downy: ["grape"], powdery: ["grape"], botrytis: ["grape"], wintercold: ["grape"],
  scab: ["orchard"], fireblight: ["orchard"], codling: ["orchard"],
  irrigation: ["potato", "tomato", "vegetables", "orchard", "field"], bees: ["apiary"]
}
// Kinds whose rule is a rough guide: the card says that their accuracy is low.
var ROUGH = ["fireblight", "codling", "irrigation"]
// Kinds that tell of a chance, not a danger: they are not warnings, do not
// light the drop and are kept apart from the warnings (weather.news).
var GOOD_NEWS = ["bees"]
// From which level a kind is worth a notification: disease watches matter
// (spraying takes planning), a little rain does not. As in Dew. Spraying
// windows are shown on the card but not notified: here there is no
// per-kind choice, and one a day for every point would be too many.
var NOTIFY_FROM = { blight: 1, downy: 1, powdery: 1, botrytis: 1, scab: 1, fireblight: 1, codling: 1, irrigation: 2, wintercold: 2, rain: 2, storm: 2, frost: 2, heat: 2, bees: 1 }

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
  bee: 0xF0FA1,        // md-bee
  mushroom: 0xF07DF,   // md-mushroom
  leaf: 0xF032A,       // md-leaf
  snowAlert: 0xF0F29,  // md-snowflake_alert
  fireAlert: 0xF15D7,  // md-fire_alert
  bug: 0xF00E4,        // md-bug
  waterAlert: 0xF1502, // md-water_alert
  spray: 0xF0665,      // md-spray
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

var KIND_GLYPH = { blight: GLYPH.sprout, downy: GLYPH.grapes, rain: GLYPH.pouring, storm: GLYPH.lightning, frost: GLYPH.snowflake, heat: GLYPH.fire, bees: GLYPH.bee,
  powdery: GLYPH.grapes, botrytis: GLYPH.mushroom, wintercold: GLYPH.snowAlert, scab: GLYPH.leaf, fireblight: GLYPH.fireAlert,
  codling: GLYPH.bug, irrigation: GLYPH.waterAlert }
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
      cloud: num(now.cloud_area_fraction),
      symbol: /^[a-z_]{1,40}$/.test(symbol) ? symbol : ""
    })
  }
  return steps.length ? steps : null
}

// The steps summed up by Sofia day. A six-hour step counts for its six hours;
// such days are marked not hourly and the rules treat them as less certain.
// `place` ({ lat, lon }) says when the sun is up, for the bees.
function summarize(steps, place) {
  var hourList = hoursOf(steps, place)
  var bees = beeFlight(hourList)
  var sprayAny = sprayWindows(hourList, false)
  var sprayBees = sprayWindows(hourList, true)
  var order = [], byDay = {}
  for (var i = 0; i < steps.length; i++) {
    var date = localDate(steps[i].time)
    if (!byDay[date]) { byDay[date] = []; order.push(date) }
    byDay[date].push(steps[i])
  }
  var wetSpells = wetPeriods(hourList)
  return order.map(function (date) {
    var list = byDay[date]
    var hourly = dayHours(hourList.filter(function (h) { return h.date === date }))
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
      symbol: middle.symbol,
      beeHours: bees[date] ? bees[date].hours : 0,
      beeExact: bees[date] ? bees[date].exact : false,
      beeFrom: bees[date] ? bees[date].from : null,
      beeTo: bees[date] ? bees[date].to : null,
      sprayKnown: sprayAny.known[date] === true,
      spray: sprayAny.best[date] || null,
      sprayNoBees: sprayBees.best[date] || null,
      clearCalmMin: hourly.clearCalmMin, warmRun: hourly.warmRun, hot: hourly.hot, degreeHours: hourly.degreeHours,
      wetPeriods: wetSpells[date] || []
    }
  })
}

// ---------------------------------------------------------------- bees and spraying

// The forecast hour by hour. In a six-hour step the temperature runs in a
// line to the next step's; wind, humidity and the rain per hour stay the same.
function hoursOf(steps, place) {
  var lat = place ? num(place.lat) : null, lon = place ? num(place.lon) : null
  var out = []
  for (var i = 0; i < steps.length; i++) {
    var step = steps[i], next = steps[i + 1]
    var joined = next && next.time === step.time + step.hours * 3600000
    for (var k = 0; k < step.hours; k++) {
      var time = step.time + k * 3600000
      out.push({
        time: time, date: localDate(time), hour: localHour(time), exact: step.hours === 1,
        sun: sunElevation(time + 1800000, lat, lon),
        temp: joined ? step.temp + (next.temp - step.temp) * (k / step.hours) : step.temp,
        rh: step.rh, wind: step.wind, gust: step.gust,
        rain: step.rain / step.hours,
        thunder: step.symbol.indexOf("thunder") !== -1 || (step.thunder || 0) >= 30,
        cloud: step.cloud === undefined ? null : step.cloud
      })
    }
  }
  return out
}

// A clear, calm night: little cloud and wind let the ground freeze while the
// air at 2 m is a few degrees above. As in Dew.
var CLEAR_CALM = { cloudMax: 30, windMax: 2 }

// What the hour-by-hour rules need from one day's hours.
function dayHours(hourList) {
  var clearCalmMin = null, run = 0, warmRun = 0, degreeHours = 0, hot = false
  for (var i = 0; i < hourList.length; i++) {
    var h = hourList[i]
    if (h.sun < 0 && h.cloud !== null && h.cloud <= CLEAR_CALM.cloudMax && h.wind <= CLEAR_CALM.windMax)
      clearCalmMin = clearCalmMin === null ? h.temp : Math.min(clearCalmMin, h.temp)
    run = h.temp >= 21 && h.temp <= 30 ? run + 1 : 0
    warmRun = Math.max(warmRun, run)
    degreeHours += Math.max(0, h.temp - 18.3)
    if (h.temp >= 35) hot = true
  }
  return { clearCalmMin: clearCalmMin, warmRun: warmRun, hot: hot, degreeHours: Math.round(degreeHours) }
}

// Wet spells (rain, or humidity at WET_RH or more; one dry hour does not end
// one), by the Sofia day each ends on: { hours, temp, exact }.
function wetPeriods(hourList) {
  var out = {}, current = null, dry = 0
  function close() {
    if (!current) return
    var list = out[current.end] || (out[current.end] = [])
    list.push({ hours: current.hours, temp: Math.round(current.tempSum / current.hours * 10) / 10, exact: current.exact })
    current = null
  }
  for (var i = 0; i < hourList.length; i++) {
    var h = hourList[i]
    if (h.rain > 0 || h.rh >= WET_RH) {
      if (!current) current = { hours: 0, tempSum: 0, exact: true, end: h.date }
      current.hours += 1 + dry
      current.tempSum += h.temp * (1 + dry)
      current.exact = current.exact && h.exact
      current.end = h.date
      dry = 0
    } else if (current && dry === 0) dry = 1
    else { close(); dry = 0 }
  }
  close()
  return out
}

// How high the sun stands, in degrees (the usual low-precision formulas).
// Without a place, daylight is 8:00 to 18:00 Sofia time.
function sunElevation(time, lat, lon) {
  if (lat === null || lon === null || lat === undefined || lon === undefined) {
    var h = localHour(time)
    return h >= 8 && h < 18 ? 90 : -90
  }
  var rad = Math.PI / 180
  var d = time / 86400000 - 10957.5
  var g = (357.529 + 0.98560028 * d) * rad
  var q = 280.459 + 0.98564736 * d
  var L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad
  var e = (23.439 - 0.00000036 * d) * rad
  var ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L))
  var dec = Math.asin(Math.sin(e) * Math.sin(L))
  var ha = (18.697374558 + 24.06570982441908 * d) * 15 * rad + lon * rad - ra
  return Math.asin(Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(ha)) / rad
}

// Honeybees fly in daylight from about 12 °C, in wind below about 7 m/s,
// and not in rain or thunder. As in Dew.
var BEE = { temp: 12, wind: 7, sun: 5 }

function beesFly(h) {
  return h.sun >= BEE.sun && h.temp >= BEE.temp && h.wind < BEE.wind && h.rain <= 0.1 && !h.thunder
}

// The daylight hours bees can fly, by day; a day is exact only if all its
// daylight is in one-hour steps.
function beeFlight(hourList) {
  var out = {}
  for (var i = 0; i < hourList.length; i++) {
    var h = hourList[i]
    if (h.sun < BEE.sun) continue
    var d = out[h.date] || (out[h.date] = { hours: 0, exact: true, from: null, to: null })
    if (!h.exact) d.exact = false
    if (!beesFly(h)) continue
    d.hours++
    if (d.from === null) d.from = h.hour
    d.to = h.hour + 1
  }
  return out
}

// Spraying: wind (at 10 m) of 1 to 4 m/s, 8 to 25 °C, humidity of 40 % or
// more, no rain in the hour and under 0.2 mm in the four after it, between
// 5:00 and 22:00. As in Dew.
var SPRAY = { windMin: 1, windMax: 4, gustMax: 7, tempMin: 8, tempMax: 25, rhMin: 40, rainAfter: 0.2, after: 4, first: 5, last: 22 }

function sprayable(hourList, i) {
  var h = hourList[i]
  if (!h.exact || h.hour < SPRAY.first || h.hour >= SPRAY.last) return false
  if (h.wind < SPRAY.windMin || h.wind > SPRAY.windMax || (h.gust || 0) > SPRAY.gustMax) return false
  if (h.temp < SPRAY.tempMin || h.temp > SPRAY.tempMax || h.rh < SPRAY.rhMin) return false
  if (h.rain > 0 || h.thunder) return false
  var after = hourList.slice(i + 1, i + 1 + SPRAY.after)
  if (after.length < SPRAY.after) return false
  var rain = 0
  for (var j = 0; j < after.length; j++) { rain += after[j].rain; if (after[j].thunder) return false }
  return rain < SPRAY.rainAfter
}

// The longest window for spraying in each day whose working hours are all
// in one-hour steps (`known`), at least two hours long; with bees in mind,
// only hours they are not flying.
function sprayWindows(hourList, mindBees) {
  var known = {}, best = {}, current = null, currentDate = ""
  for (var i = 0; i < hourList.length; i++) {
    var h = hourList[i]
    var working = h.hour >= SPRAY.first && h.hour < SPRAY.last
    if (working) known[h.date] = known[h.date] !== false && h.exact
    var ok = sprayable(hourList, i) && (!mindBees || !beesFly(h))
    if (ok && current && currentDate === h.date && current.to === h.hour) { current.to++; current.hours++ }
    else if (ok) { current = { from: h.hour, to: h.hour + 1, hours: 1 }; currentDate = h.date }
    else current = null
    if (current && current.hours >= 2 && (!best[currentDate] || best[currentDate].hours < current.hours))
      best[currentDate] = { from: current.from, to: current.to, hours: current.hours }
  }
  Object.keys(best).forEach(function (date) { if (known[date] !== true) delete best[date] })
  return { known: known, best: best }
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
  // Air at 2 m; under a clear, calm night sky 4 °C is a watch and 2 °C a warning.
  frost: function (days) {
    return perDay(days, function (day) {
      var air = day.tempMin <= 0 ? 2 : day.tempMin <= 2 ? 1 : 0
      var clear = day.clearCalmMin
      var ground = clear === null || clear === undefined ? 0 : clear <= 2 ? 2 : clear <= 4 ? 1 : 0
      var level = Math.max(air, ground)
      return level ? { kind: "frost", level: level, facts: { tempMin: day.tempMin, ground: ground > air ? 1 : 0 } } : null
    })
  },
  // Winter cold that kills the dormant buds of vines.
  wintercold: function (days) {
    return perDay(days, function (day) {
      var level = day.tempMin <= -18 ? 2 : day.tempMin <= -15 ? 1 : 0
      return level ? { kind: "wintercold", level: level, facts: { tempMin: day.tempMin } } : null
    })
  },
  // Apple and pear scab, March to July, after Mills' table.
  scab: function (days) {
    var out = []
    for (var i = 0; i < days.length; i++) {
      var day = days[i], month = Number(day.date.slice(5, 7))
      if (month < 3 || month > 7) continue
      var best = null
      var spells = day.wetPeriods || []
      for (var j = 0; j < spells.length; j++) {
        var spell = spells[j], needed = millsHours(spell.temp)
        if (needed === null || spell.hours < needed) continue
        var level = spell.hours >= needed * 1.5 && spell.exact ? 2 : 1
        if (!best || level > best.level) best = { kind: "scab", date: day.date, level: level, facts: { hours: spell.hours, temp: spell.temp, needed: Math.round(needed) } }
      }
      if (best) out.push(best)
    }
    return out
  },
  // Grape powdery mildew, April to September, after the Gubler-Thomas index.
  powdery: function (days) {
    var out = [], run = 0
    for (var i = 0; i < days.length; i++) {
      var day = days[i], month = Number(day.date.slice(5, 7))
      if (month < 4 || month > 9 || day.hoursCovered < FULL_DAY) { run = 0; continue }
      run = day.warmRun >= 6 && !day.hot ? run + 1 : 0
      if (run >= 2) out.push({ kind: "powdery", date: day.date, level: run >= 3 && day.hourly ? 2 : 1, facts: { days: run } })
    }
    return out
  },
  // Grey mould on grapes, May to October: a long, mild wet spell.
  botrytis: function (days) {
    var out = []
    for (var i = 0; i < days.length; i++) {
      var day = days[i], month = Number(day.date.slice(5, 7))
      if (month < 5 || month > 10) continue
      var spell = null
      ;(day.wetPeriods || []).forEach(function (w) { if (w.temp >= 15 && w.temp <= 25 && w.hours >= 15 && (!spell || w.hours > spell.hours)) spell = w })
      if (spell) out.push({ kind: "botrytis", date: day.date, level: spell.hours >= 24 && spell.exact ? 2 : 1, facts: { hours: spell.hours, temp: spell.temp } })
    }
    return out
  },
  // Fire blight, a simplified Maryblyt for April and May, taken as bloom. Rough.
  fireblight: function (days) {
    var out = []
    for (var i = 0; i < days.length; i++) {
      var day = days[i], month = Number(day.date.slice(5, 7))
      if (month < 4 || month > 5 || day.hoursCovered < FULL_DAY) continue
      var heat = 0
      for (var j = Math.max(0, i - 2); j <= i; j++) heat += days[j].degreeHours || 0
      if (!(day.rain >= 0.25 || day.wetHours >= 2) || day.tempMean < 15.6) continue
      var level = heat >= 110 ? 2 : heat >= 55 ? 1 : 0
      if (level) out.push({ kind: "fireblight", date: day.date, level: level, facts: { tempMean: round1(day.tempMean), heat: heat } })
    }
    return out
  },
  heat: function (days) {
    return perDay(days, function (day) {
      var level = day.tempMax >= 35 ? 2 : day.tempMax >= 32 ? 1 : 0
      return level ? { kind: "heat", level: level, facts: { tempMax: day.tempMax } } : null
    })
  },
  // Codling moth: the day the degree-days since 1 January reach a stage.
  // Only when the year is known from 1 March. Rough.
  codling: function (days, season) {
    if (!season || !days.length || !coversYear(season, days[0].date)) return []
    var out = [], sum = degreeDaysBefore(season, days[0].date)
    for (var i = 0; i < days.length; i++) {
      var before = sum
      sum += degreeDays(days[i].tempMin, days[i].tempMax)
      for (var j = 0; j < CODLING_STAGES.length; j++) {
        var stage = CODLING_STAGES[j]
        if (before < stage.sum && sum >= stage.sum) out.push({ kind: "codling", date: days[i].date, level: stage.level, facts: { sum: Math.round(sum), stage: j } })
      }
    }
    return out
  },
  // Time to water, April to September, for today only. Rough.
  irrigation: function (days, season) {
    var today = days[0]
    if (!season || !today) return []
    var month = Number(today.date.slice(5, 7))
    if (month < 4 || month > 9) return []
    var balance = waterBalance(season, today.date)
    if (balance === null) return []
    var coming = 0
    for (var i = 0; i < Math.min(3, days.length); i++) if (days[i].rain >= EFFECTIVE_RAIN) coming += days[i].rain
    if (coming >= 10) return []
    var level = balance <= -40 ? 2 : balance <= -25 ? 1 : 0
    return level ? [{ kind: "irrigation", date: today.date, level: level, facts: { deficit: Math.round(-balance), coming: round1(coming) } }] : []
  },
  // A day bees fly again after at least two whole days they could not.
  bees: function (days) {
    var out = [], still = 0
    for (var i = 0; i < days.length; i++) {
      var day = days[i]
      var flies = day.beeExact ? day.beeHours >= 2 : day.beeHours >= 3
      if (flies && still >= 2) out.push({ kind: "bees", date: day.date, level: 1,
        facts: { hours: day.beeHours, exact: day.beeExact ? 1 : 0, from: day.beeFrom || 0, to: day.beeTo || 0, still: still } })
      if (flies) still = 0
      else if (day.hoursCovered >= FULL_DAY) still++
    }
    return out
  }
}

// The hours leaves must stay wet for a light apple scab infection, by the
// mean temperature: Mills' table as revised by MacHardy and Gadoury.
var MILLS = [[1, 41], [2, 35], [3, 30], [4, 28], [5, 21], [6, 18], [7, 15], [8, 13], [9, 12], [10, 11],
  [11, 9], [12, 8], [13, 7], [16, 7], [17, 6], [24, 6], [25, 8], [26, 11]]

function millsHours(temp) {
  if (temp < MILLS[0][0] || temp > MILLS[MILLS.length - 1][0]) return null
  for (var i = 1; i < MILLS.length; i++) {
    var a = MILLS[i - 1], b = MILLS[i]
    if (temp <= b[0]) return a[1] + (b[1] - a[1]) * (temp - a[0]) / (b[0] - a[0])
  }
  return null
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

function evaluate(days, crops, season) {
  var out = []
  kindsFor(crops).forEach(function (kind) { out = out.concat(RULES[kind](days, season)) })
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

function isGoodNews(alert) { return GOOD_NEWS.indexOf(alert.kind) !== -1 }

// A fetched forecast, ready for the card: days from today on, the warnings,
// the good news (bees), the hours ahead, and the weather now.
function buildWeather(steps, crops, now, nextAt, place, season) {
  var today = localDate(now)
  var days = summarize(steps, place).filter(function (d) { return d.date >= today })
  var current = steps[0]
  for (var i = 0; i < steps.length; i++) if (steps[i].time <= now) current = steps[i]
  var hours = steps.filter(function (s) { return s.hours === 1 && s.time >= now - 3600000 }).slice(0, 24)
    .map(function (s) { return { time: s.time, hour: localHour(s.time), temp: s.temp, rain: s.rain, symbol: s.symbol } })
  var all = evaluate(days, crops, season).filter(function (a) { return a.date >= today })
  var alerts = all.filter(function (a) { return !isGoodNews(a) })
  return {
    fetchedAt: now,
    nextAt: nextAt,
    today: today,
    now: { temp: current.temp, symbol: current.symbol, wind: current.wind, rh: current.rh },
    days: days.slice(0, 9),
    hours: hours,
    alerts: alerts,
    news: all.filter(isGoodNews),
    season: season ? seasonSummary(season, today, days.filter(function (d) { return d.hoursCovered >= FULL_DAY })) : null,
    top: topLevel(alerts, days, NOTIFY_DAYS)
  }
}

// ---------------------------------------------------------------- the season so far

// Open-Meteo gives the season since 1 January (daily temperatures, rain and
// evapotranspiration) for codling moth and watering. CC BY 4.0, no key. The
// archive lags about five days, so the last two weeks and the days ahead
// come from its forecast API. Fetched every SEASON_EVERY per point, kept in
// memory only. As in Dew (core/src/history.ts).
var SEASON_EVERY = 12 * 3600000
var MAX_SEASON_CHARS = 1000000
var MAX_SEASON_DAYS = 400
var SEASON_DAILY = "temperature_2m_max,temperature_2m_min,precipitation_sum,et0_fao_evapotranspiration"

function seasonPlace(point) {
  return "latitude=" + point.lat.toFixed(4) + "&longitude=" + point.lon.toFixed(4) + "&daily=" + SEASON_DAILY + "&timezone=Europe%2FSofia"
}

// The addresses to fetch for a point: the archive from 1 January to a week
// ago (left out in the first week of the year), then the recent days.
function seasonUrls(point, now) {
  var today = localDate(now), yearStart = today.slice(0, 4) + "-01-01", weekAgo = localDate(now - 7 * 86400000)
  var urls = []
  if (weekAgo >= yearStart) urls.push("https://archive-api.open-meteo.com/v1/archive?" + seasonPlace(point) + "&start_date=" + yearStart + "&end_date=" + weekAgo)
  urls.push("https://api.open-meteo.com/v1/forecast?" + seasonPlace(point) + "&past_days=14&forecast_days=4")
  return urls
}

// Open-Meteo's daily block as days; days without temperatures are skipped.
function parseOpenMeteo(raw) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_SEASON_CHARS) return null
  var json
  try { json = JSON.parse(raw) } catch (e) { return null }
  var daily = obj(obj(json).daily)
  var time = Array.isArray(daily.time) ? daily.time : null
  if (!time) return null
  var list = function (v) { return Array.isArray(v) ? v : [] }
  var max = list(daily.temperature_2m_max), min = list(daily.temperature_2m_min)
  var rain = list(daily.precipitation_sum), et0 = list(daily.et0_fao_evapotranspiration)
  var out = []
  for (var i = 0; i < time.length && out.length < MAX_SEASON_DAYS; i++) {
    var date = time[i], tmin = num(min[i]), tmax = num(max[i])
    if (typeof date !== "string" || !/^\d{4}-\d\d-\d\d$/.test(date) || tmin === null || tmax === null) continue
    out.push({ date: date, tempMin: tmin, tempMax: tmax, rain: num(rain[i]) || 0, et0: num(et0[i]) })
  }
  return out
}

// What curl printed for the season's addresses, each body followed by the
// MARKER and its status: the days by address, or null when any failed.
function splitSeason(raw, count) {
  var parts = String(raw || "").split(MARKER)
  if (parts.length < count + 1) return null
  var out = []
  for (var i = 0; i < count; i++) {
    var body = i === 0 ? parts[0] : parts[i].slice(parts[i].indexOf("\n") + 1)
    var status = Number(parts[i + 1].trim().split(/\s/)[0]) || 0
    if (status !== 200) return null
    var days = parseOpenMeteo(body)
    if (!days) return null
    out.push(days)
  }
  return out
}

// The season from the fetched lists: days before today, oldest first (the
// recent list wins), and the evapotranspiration ahead by date.
function mergeSeason(lists, now) {
  var today = localDate(now), byDate = {}, ahead = {}
  lists.forEach(function (days) {
    days.forEach(function (d) {
      if (d.date < today) byDate[d.date] = d
      else if (d.et0 !== null) ahead[d.date] = d.et0
    })
  })
  var past = Object.keys(byDate).sort().slice(-MAX_SEASON_DAYS).map(function (k) { return byDate[k] })
  return { past: past, et0Ahead: ahead, fetchedAt: now }
}

// Degree-days above 10 °C with an upper limit of 31 °C (simple average).
function degreeDays(tmin, tmax) {
  return Math.max(0, (Math.min(tmax, 31) + Math.max(tmin, 10)) / 2 - 10)
}

// Codling moth stages by degree-days since 1 January, without a trap: first
// flight about 100, each generation's egg hatch about 350, 960 and 1570.
var CODLING_STAGES = [
  { sum: 100, stage: "flight", level: 1 },
  { sum: 350, stage: "hatch1", level: 2 },
  { sum: 960, stage: "hatch2", level: 2 },
  { sum: 1570, stage: "hatch3", level: 2 }
]

function coversYear(season, today) {
  var first = season.past.length ? season.past[0].date : ""
  return first !== "" && first <= today.slice(0, 4) + "-03-01" && first.slice(0, 4) === today.slice(0, 4)
}

function degreeDaysBefore(season, date) {
  var yearStart = date.slice(0, 4) + "-01-01", sum = 0
  season.past.forEach(function (d) { if (d.date >= yearStart && d.date < date) sum += degreeDays(d.tempMin, d.tempMax) })
  return sum
}

// Rain counts only from 2 mm a day.
var EFFECTIVE_RAIN = 2

// Rain that counts minus evapotranspiration over the past `days` days, mm.
function waterBalance(season, before, days) {
  var n = days || 7
  var recent = season.past.filter(function (d) { return d.date < before }).slice(-n)
  if (recent.length < n || recent.some(function (d) { return d.et0 === null })) return null
  var sum = 0
  recent.forEach(function (d) { sum += (d.rain >= EFFECTIVE_RAIN ? d.rain : 0) - d.et0 })
  return Math.round(sum * 10) / 10
}

// Where codling moth stands: phase (before April, season, after September),
// the sum, the generations hatched, the next stage and about how many days.
function codlingStatus(season, today, ahead) {
  if (!coversYear(season, today)) return null
  var sum = degreeDaysBefore(season, today)
  var month = Number(today.slice(5, 7))
  var phase = month < 4 ? "before" : month > 9 ? "after" : "season"
  var generations = CODLING_STAGES.filter(function (s) { return s.stage !== "flight" && sum >= s.sum }).length
  var next = null
  for (var i = 0; i < CODLING_STAGES.length && !next; i++) if (sum < CODLING_STAGES[i].sum) next = CODLING_STAGES[i]
  var inDays = null
  if (next && phase === "season") {
    var running = sum
    for (var j = 0; j < (ahead || []).length && inDays === null; j++) {
      running += degreeDays(ahead[j].tempMin, ahead[j].tempMax)
      if (running >= next.sum) inDays = j
    }
    if (inDays === null) {
      var week = season.past.filter(function (d) { return d.date < today }).slice(-7), pace = 0
      week.forEach(function (d) { pace += degreeDays(d.tempMin, d.tempMax) })
      pace = pace / Math.max(1, week.length)
      if (pace >= 0.5) inDays = (ahead || []).length + Math.ceil((next.sum - running) / pace)
    }
  }
  return { phase: phase, sum: Math.round(sum), generations: generations, next: next ? { stage: next.stage, sum: next.sum } : null, inDays: inDays }
}

function seasonSummary(season, today, ahead) {
  return { since: season.past.length ? season.past[0].date : null, codling: codlingStatus(season, today, ahead), waterBalance: waterBalance(season, today) }
}

// Whether a point grows something the season is needed for.
function needsSeason(crops) {
  var kinds = kindsFor(crops)
  return kinds.indexOf("codling") !== -1 || kinds.indexOf("irrigation") !== -1
}

// The point whose season is due first, or null: never fetched, or older
// than SEASON_EVERY, or a failure's retry time passed.
function dueSeason(points, seasons, retry, now) {
  for (var i = 0; i < points.length; i++) {
    if (!needsSeason(points[i].crops)) continue
    var id = points[i].id, s = seasons[id], r = retry[id] || 0
    if (r > now) continue
    if (!s || now - s.fetchedAt >= SEASON_EVERY) return points[i]
  }
  return null
}

// ---------------------------------------------------------------- notifications

function sentKey(pointId, alert) { return pointId + "|" + alert.kind + "|" + alert.date }

// The warnings worth a notification that have not gone out at this level or
// higher: within the first days, and from the kind's threshold up.
function dueAlerts(pointId, weather, sent) {
  if (!weather || !weather.days.length) return []
  var last = weather.days[Math.min(weather.days.length, NOTIFY_DAYS) - 1].date
  var record = obj(sent)
  return weather.alerts.concat(weather.news || []).filter(function (a) {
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
