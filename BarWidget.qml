import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model
import "Hub.js" as Hub

// A drop of dew in the bar. Its colour is the worst warning for the next
// three days over all of the user's points. Clicking it opens a map of the
// points; a point opens its warnings, the next hours and nine days. The
// forecast is MET Norway's, read straight from api.met.no, and the warning
// rules are Dew's. New warnings arrive as desktop notifications.
BarWidget {
  id: root
  moduleName: "stoyan.dew"
  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  readonly property string userAgent: "omarchy-dew/0.1 (+https://github.com/echeveria/omarchy-dew)"
  readonly property string stateDir: Quickshell.env("HOME") + "/.local/state/stoyan.dew"
  readonly property string languageOverride: Model.languageCode(setting("language", "System"))
  readonly property string language: Model.cardLanguage(languageOverride, Commons.I18n.language)
  readonly property bool notificationsOn: setting("notifications", true) !== false
  readonly property var dateLocale: Qt.locale(language === "bg" ? "bg_BG" : "en_GB")
  readonly property color textColor: Commons.Color.popups.text
  readonly property color mutedColor: Util.alpha(Commons.Color.popups.text, 0.6)

  // The copy of the widget that leads (see Hub.js): only it touches the
  // files, the network and notifications; the others show its data.
  property var leader: null
  readonly property bool leading: leader === root

  property bool ready: false
  property var points: []
  property var sent: ({})
  // Forecasts by point id, as Model.buildWeather makes them.
  property var weather: ({})
  // When each point may be fetched again: { nextAt } or { retryAt }.
  property var schedule: ({})
  property var failedIds: ({})
  // The last forecast's steps and next fetch by point id, to build again
  // when a season arrives.
  property var stepsById: ({})
  // The season so far by point id (Model.mergeSeason), only for points that
  // grow something it is needed for, and when each may be tried again.
  property var seasons: ({})
  property var seasonRetry: ({})

  property bool popupOpen: false
  // "list", "point" or "add".
  property string view: "list"
  property string selectedId: ""
  property var draft: null
  property bool confirmRemove: false
  property bool languageListOpen: false

  readonly property var selected: pointById(selectedId)
  readonly property var selectedWeather: selected ? (weather[selected.id] || null) : null
  readonly property int topLevel: {
    var top = 0
    for (var i = 0; i < points.length; i++) {
      var w = weather[points[i].id]
      if (w && w.top > top) top = w.top
    }
    return top
  }
  readonly property var pins: points.map(function (p) {
    var w = weather[p.id]
    return { id: p.id, lat: p.lat, lon: p.lon, level: w ? w.top : 0, label: w ? Model.temp(w.now.temp) : "…" }
  })

  // open/close/opened are what `omarchy-shell shell summon|hide|toggle` look for.
  readonly property bool opened: popupOpen
  function open() { if (!popupOpen) toggle() }
  function close() { popupOpen = false; languageListOpen = false; confirmRemove = false }

  function toggle() {
    if (popupOpen) { close(); return }
    view = "list"
    draft = null
    popupOpen = true
    var f = Model.fit(points, map.width, map.height)
    map.centerOn(f.lat, f.lon, f.zoom)
    pump()
  }

  function pointById(id) {
    for (var i = 0; i < points.length; i++) if (points[i].id === id) return points[i]
    return null
  }

  function showPoint(id) {
    var p = pointById(id)
    if (!p) return
    selectedId = id
    view = "point"
    confirmRemove = false
    if (failedIds[id]) retry(id)
  }

  function startAdd(lat, lon) {
    draft = { lat: lat, lon: lon, crops: [] }
    view = "add"
    nameField.text = ""
    Qt.callLater(function () { nameField.forceActiveFocus() })
  }

  function toggleDraftCrop(crop) {
    if (!draft) return
    var crops = draft.crops.slice()
    var at = crops.indexOf(crop)
    if (at === -1) crops.push(crop); else crops.splice(at, 1)
    draft = { lat: draft.lat, lon: draft.lon, crops: crops }
  }

  function saveDraft() {
    if (!draft || points.length >= Model.MAX_POINTS) return
    var point = Model.cleanPoint({ id: Model.newId(points, Date.now()), name: nameField.text, lat: draft.lat, lon: draft.lon, crops: draft.crops })
    if (!point) return
    savePoints(points.concat([point]))
    draft = null
    showPoint(point.id)
    pump()
  }

  function setNotify(id, on) {
    savePoints(points.map(function (p) {
      return p.id === id ? Model.cleanPoint(Object.assign({}, p, { notify: on })) : p
    }))
  }

  function removePoint(id) {
    forgetPoint(id)
    view = "list"
    selectedId = ""
    confirmRemove = false
  }

  // Every change to shared state goes through the leader.
  function savePoints(list) {
    if (!leading) { if (leader) leader.savePoints(list); return }
    points = list
    pointsFile.setText(Model.serializePoints(list))
  }

  function forgetPoint(id) {
    if (!leading) { if (leader) leader.forgetPoint(id); return }
    var left = points.filter(function (p) { return p.id !== id })
    var w = Object.assign({}, weather); delete w[id]
    var s = Object.assign({}, schedule); delete s[id]
    weather = w
    schedule = s
    var st = Object.assign({}, stepsById); delete st[id]; stepsById = st
    var se = Object.assign({}, seasons); delete se[id]; seasons = se
    savePoints(left)
  }

  function saveSent(record) {
    sent = record
    sentFile.setText(JSON.stringify(record) + "\n")
  }

  // ------------------------------------------------------------ fetching

  function retry(id) {
    if (!leading) { if (leader) leader.retry(id); return }
    var s = Object.assign({}, schedule); delete s[id]
    var f = Object.assign({}, failedIds); delete f[id]
    schedule = s
    failedIds = f
    pump()
  }

  // One forecast at a time, the one due first; MET Norway's Expires header
  // says when a point is due again.
  function pump() {
    if (!leading) { if (leader) leader.pump(); return }
    if (!ready || fetcher.running) return
    var point = Model.duePoint(points, schedule, Date.now())
    if (!point) return
    fetcher.pointId = point.id
    fetcher.command = ["curl", "-sS", "--proto", "=https", "--max-time", "20", "--compressed",
      "--max-filesize", String(Model.MAX_RESPONSE_CHARS), "-A", root.userAgent, "-H", "Accept: application/json",
      "-w", "\n@@DEW@@%{http_code} %header{expires}", Model.forecastUrl(point)]
    fetcher.running = true
  }

  function receive(id, raw) {
    var point = pointById(id)
    var now = Date.now()
    var response = Model.splitResponse(raw)
    var steps = response.status === 200 ? Model.parseMetNo(response.body) : null
    var s = Object.assign({}, schedule)
    if (point && steps) {
      var nextAt = Model.nextFetch(response.expires, now)
      var kept = Object.assign({}, stepsById)
      kept[id] = { steps: steps, nextAt: nextAt }
      stepsById = kept
      var built = Model.buildWeather(steps, point.crops, now, nextAt, { lat: point.lat, lon: point.lon }, seasons[id] || null)
      var w = Object.assign({}, weather)
      w[id] = built
      weather = w
      s[id] = { nextAt: built.nextAt }
      if (failedIds[id]) { var f = Object.assign({}, failedIds); delete f[id]; failedIds = f }
      notifyDue(point, built)
    } else if (point) {
      s[id] = { retryAt: now + Model.RETRY_AFTER }
      var failed = Object.assign({}, failedIds)
      failed[id] = true
      failedIds = failed
      console.log("stoyan.dew: forecast for " + id + " failed with status " + response.status)
    }
    schedule = s
    Qt.callLater(root.pump)
    Qt.callLater(root.pumpSeason)
  }

  // The season so far from Open-Meteo, for one point at a time, every
  // Model.SEASON_EVERY: the archive and the recent days in one curl run.
  function pumpSeason() {
    if (!leading) { if (leader) leader.pumpSeason(); return }
    if (!ready || seasonFetcher.running || fetcher.running) return
    var now = Date.now()
    var point = Model.dueSeason(points, seasons, seasonRetry, now)
    if (!point) return
    var urls = Model.seasonUrls(point, now)
    var command = ["curl", "-sS", "--proto", "=https", "--max-time", "20", "--compressed",
      "--max-filesize", String(Model.MAX_SEASON_CHARS), "-A", root.userAgent, "-H", "Accept: application/json",
      "-w", "\n@@DEW@@%{http_code}\n"]
    seasonFetcher.pointId = point.id
    seasonFetcher.count = urls.length
    seasonFetcher.command = command.concat(urls)
    seasonFetcher.running = true
  }

  function receiveSeason(id, raw, count) {
    var point = pointById(id)
    var now = Date.now()
    var lists = Model.splitSeason(raw, count)
    if (!point) return
    if (!lists) {
      var r = Object.assign({}, seasonRetry)
      r[id] = now + Model.RETRY_AFTER
      seasonRetry = r
      console.log("stoyan.dew: season for " + id + " failed")
      return
    }
    var se = Object.assign({}, seasons)
    se[id] = Model.mergeSeason(lists, now)
    seasons = se
    // build the forecast again with the season, if there is one
    var kept = stepsById[id]
    if (kept) {
      var built = Model.buildWeather(kept.steps, point.crops, now, kept.nextAt, { lat: point.lat, lon: point.lon }, se[id])
      var w = Object.assign({}, weather)
      w[id] = built
      weather = w
      notifyDue(point, built)
    }
    Qt.callLater(root.pumpSeason)
  }

  // ------------------------------------------------------------ notifications

  function notifyDue(point, w) {
    var due = Model.dueAlerts(point.id, w, sent)
    if (!due.length) return
    var record = Model.pruneSent(sent, w.today, points.map(function (p) { return p.id }))
    for (var i = 0; i < due.length; i++) record[Model.sentKey(point.id, due[i])] = due[i].level
    saveSent(record)
    if (!notificationsOn || !point.notify) return
    // A few on their own, the rest in one, so one forecast starts at most
    // MAX_NOTIFY_BATCH + 1 notification processes.
    var plan = Model.notifyPlan(due.length)
    for (var j = 0; j < plan.each; j++) {
      var a = due[j]
      Quickshell.execDetached(["omarchy-notification-send", "--app-name", strings.t("title"),
        "-g", Model.kindGlyph(a.kind), "-u", a.level === 2 ? "critical" : "normal",
        Model.isGoodNews(a)
          ? strings.t("notify.news.title").arg(point.name).arg(strings.t("kind." + a.kind))
          : strings.t("notify.title").arg(point.name).arg(strings.t("kind." + a.kind)).arg(strings.t("level." + a.level)),
        strings.t("notify.body").arg(dayName(a.date)).arg(alertText(a))])
    }
    if (plan.more > 0) {
      var worst = 1
      for (var k = plan.each; k < due.length; k++) if (due[k].level === 2) worst = 2
      Quickshell.execDetached(["omarchy-notification-send", "--app-name", strings.t("title"),
        "-g", Model.glyph(Model.GLYPH.app), "-u", worst === 2 ? "critical" : "normal",
        strings.t("notify.more.title").arg(point.name).arg(number(plan.more)),
        strings.t("notify.more.body")])
    }
  }

  // ------------------------------------------------------------ words

  // Where codling moth stands, in a sentence or two (Model.codlingStatus).
  function codlingText(c) {
    if (c.phase === "after") return strings.t("season.codling.after." + c.generations)
    if (c.phase === "before") return strings.t("season.codling.before").arg(number(c.sum))
    if (!c.next) return strings.t("season.codling.all_done")
    var progress = strings.t("season.codling.progress").arg(number(c.sum)).arg(number(c.next.sum)).arg(strings.t("season.codling.next." + c.next.stage))
    if (c.inDays === null) return progress
    return progress + " " + (c.inDays === 0 ? strings.t("season.codling.today") : strings.t("season.codling.in_days").arg(number(c.inDays)))
  }

  function number(value, decimals) {
    var text = Number(value).toFixed(decimals || 0)
    if (text === "-0") text = "0"
    return language === "bg" ? text.replace(".", ",") : text
  }

  function dayName(date) {
    return Model.capitalized(dateLocale.toString(Model.noonOf(date), "dddd, d MMMM"))
  }

  function shortDay(date, index) {
    return Model.capitalized(dateLocale.toString(Model.noonOf(date), "ddd d"))
  }

  function alertText(a) {
    var f = a.facts
    switch (a.kind) {
    case "blight": return strings.t(f.period ? "alert.blight.period" : "alert.blight.day").arg(number(f.wetHours)).arg(number(f.tempMin))
    case "downy": return strings.t("alert.downy").arg(number(f.rain, 1)).arg(number(f.tempMean, 1))
    case "rain": return strings.t("alert.rain").arg(number(f.rain, 1))
    case "storm": return strings.t(f.thunder ? "alert.storm.thunder" : "alert.storm.gust").arg(number(f.gust))
    case "frost": return strings.t(f.ground ? "alert.frost.ground" : "alert.frost").arg(number(f.tempMin))
    case "codling": return strings.t("alert.codling." + f.stage).arg(number(f.sum))
    case "irrigation": return strings.t("alert.irrigation").arg(number(f.deficit)).arg(number(f.coming, 1))
    case "wintercold": return strings.t("alert.wintercold").arg(number(f.tempMin))
    case "scab": return strings.t("alert.scab").arg(number(f.hours)).arg(number(f.temp, 1)).arg(number(f.needed))
    case "powdery": return strings.t("alert.powdery").arg(number(f.days))
    case "botrytis": return strings.t("alert.botrytis").arg(number(f.hours)).arg(number(f.temp, 1))
    case "fireblight": return strings.t("alert.fireblight").arg(number(f.tempMean, 1)).arg(number(f.heat))
    case "heat": return strings.t("alert.heat").arg(number(f.tempMax))
    case "bees": return f.exact
      ? strings.t("alert.bees.exact").arg(number(f.still)).arg(number(f.hours)).arg(number(f.from)).arg(number(f.to))
      : strings.t("alert.bees.rough").arg(number(f.still))
    }
    return ""
  }

  function levelColor(level) {
    return level === 2 ? Commons.Color.urgent : level === 1 ? Commons.Color.warning : root.mutedColor
  }

  function pointSummary(p) {
    var w = weather[p.id]
    if (!w) return failedIds[p.id] ? strings.t("error") : strings.t("loading")
    var heads = Model.headlines(w.alerts, w.days, Model.NOTIFY_DAYS)
    if (!heads.length) return strings.t("tooltip.quiet")
    return heads.map(function (a) { return strings.t("kind_level").arg(strings.t("kind." + a.kind)).arg(strings.t("level." + a.level)) }).join(", ")
  }

  function tooltip() {
    if (!points.length) return strings.t("tooltip.empty")
    var lines = [strings.t("title")]
    for (var i = 0; i < points.length && i < 8; i++) {
      var w = weather[points[i].id]
      lines.push(strings.t("tooltip.point").arg(points[i].name).arg((w ? Model.temp(w.now.temp) + " · " : "") + pointSummary(points[i])))
    }
    return Model.plain(lines.join("\n"))
  }

  function chooseLanguage(value) {
    if (!root.bar || Model.LANGUAGE_SETTINGS.indexOf(value) === -1) return
    root.bar.run("omarchy bar set " + root.moduleName + " language '" + value + "'")
  }

  onPointsChanged: pump()
  onReadyChanged: pump()

  // Taking the lead starts from nothing and reads the files; following binds
  // to the leader's data and lets go of the files.
  function follow(next) {
    if (next === leader) return
    leader = next
    if (leading) {
      points = []
      weather = ({})
      schedule = ({})
      failedIds = ({})
      sent = ({})
      ready = false
      mkdir.running = true
    } else {
      pointsFile.path = ""
      sentFile.path = ""
      fetcher.running = false
      points = Qt.binding(function () { return root.leader ? root.leader.points : [] })
      weather = Qt.binding(function () { return root.leader ? root.leader.weather : ({}) })
      failedIds = Qt.binding(function () { return root.leader ? root.leader.failedIds : ({}) })
      ready = Qt.binding(function () { return root.leader ? root.leader.ready : false })
    }
  }

  function readPoints() {
    if (!leading) return
    if (pointsReader.running) { pointsReader.again = true; return }
    pointsReader.running = true
  }

  function takePoints(raw) {
    if (!leading) return
    if (Model.withinStateLimit(raw)) points = Model.parsePoints(raw)
    else { points = []; console.log("stoyan.dew: points.json is over " + Model.MAX_STATE_BYTES + " bytes; not read") }
    ready = true
  }

  function takeSent(raw) {
    if (!leading) return
    if (Model.withinStateLimit(raw)) sent = Model.parseSent(raw)
    else console.log("stoyan.dew: sent.json is over " + Model.MAX_STATE_BYTES + " bytes; not read")
  }

  Component.onCompleted: Hub.join(root)
  Component.onDestruction: Hub.leave(root)

  Strings { id: strings; directory: Qt.resolvedUrl("i18n"); override: root.language }

  Process {
    id: mkdir
    command: ["mkdir", "-p", root.stateDir]
    onExited: {
      if (!root.leading) return
      pointsFile.path = root.stateDir + "/points.json"
      sentFile.path = root.stateDir + "/sent.json"
      // sent.json first, so nothing is notified again before it is known.
      sentReader.running = true
    }
  }

  // The FileViews only write (atomically) and watch; they never read, since
  // FileView would take a file whole. Reading goes through head, capped.
  FileView {
    id: pointsFile
    atomicWrites: true
    printErrors: false
    preload: false
    blockAllReads: true
    watchChanges: true
    onFileChanged: root.readPoints()
  }

  FileView {
    id: sentFile
    atomicWrites: true
    printErrors: false
    preload: false
    blockAllReads: true
  }

  Process {
    id: pointsReader
    property bool again: false
    command: ["head", "-c", String(Model.MAX_STATE_BYTES + 1), "--", root.stateDir + "/points.json"]
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: root.takePoints(text)
    }
    onExited: if (again) { again = false; root.readPoints() }
  }

  Process {
    id: sentReader
    command: ["head", "-c", String(Model.MAX_STATE_BYTES + 1), "--", root.stateDir + "/sent.json"]
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: { root.takeSent(text); root.readPoints() }
    }
  }

  Process {
    id: seasonFetcher
    property string pointId: ""
    property int count: 0
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: root.receiveSeason(seasonFetcher.pointId, text, seasonFetcher.count)
    }
  }

  Process {
    id: fetcher
    property string pointId: ""
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: root.receive(fetcher.pointId, text)
    }
  }

  // Looks once a minute for a point whose forecast has expired; nothing runs
  // without points.
  Timer {
    interval: 60000
    repeat: true
    running: root.leading && root.ready && root.points.length > 0
    onTriggered: { root.pump(); root.pumpSeason() }
  }

  WidgetButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    text: Model.glyph(Model.GLYPH.app)
    active: root.topLevel === 2
    tooltipText: root.popupOpen ? "" : root.tooltip()
    onPressed: function (mouseButton) { root.toggle() }
  }

  // A small dot on the drop for a watch; a warning lights the whole icon.
  Rectangle {
    visible: root.topLevel === 1
    width: Style.space(6)
    height: width
    radius: width / 2
    color: Commons.Color.warning
    anchors.right: button.right
    anchors.top: button.top
    anchors.rightMargin: Style.space(4)
    anchors.topMargin: Style.space(5)
  }

  component Line: Text {
    width: parent ? parent.width : implicitWidth
    textFormat: Text.PlainText
    wrapMode: Text.Wrap
    color: root.textColor
    font.family: Style.font.family
    font.pixelSize: Style.font.body
  }

  component Chip: Rectangle {
    id: chip
    property string label: ""
    property bool lit: false
    property color tint: Commons.Color.accent
    signal activated()
    implicitWidth: chipLabel.implicitWidth + Style.spacing.lg * 2
    implicitHeight: chipLabel.implicitHeight + Style.spacing.sm * 2
    width: implicitWidth
    height: implicitHeight
    radius: Style.space(6)
    color: lit ? Util.alpha(tint, 0.22) : chipMouse.containsMouse ? Style.hoverFill : Style.normalFill
    border.width: lit ? 1 : 0
    border.color: tint
    scale: chipMouse.pressed ? 0.96 : 1
    Behavior on scale { NumberAnimation { duration: Style.duration(120); easing.type: Easing.Bezier; easing.bezierCurve: Style.easeOut } }
    Text {
      id: chipLabel
      anchors.centerIn: parent
      textFormat: Text.PlainText
      text: chip.label
      color: root.textColor
      font.family: Style.font.family
      font.pixelSize: Style.font.bodySmall
    }
    MouseArea {
      id: chipMouse
      anchors.fill: parent
      hoverEnabled: true
      cursorShape: Qt.PointingHandCursor
      onClicked: chip.activated()
    }
  }

  component IconButton: Rectangle {
    id: iconButton
    property string glyph: ""
    signal activated()
    width: Style.space(26)
    height: Style.space(26)
    radius: Style.space(6)
    color: iconMouse.containsMouse ? Style.hoverFill : "transparent"
    Text {
      anchors.centerIn: parent
      textFormat: Text.PlainText
      text: iconButton.glyph
      color: root.textColor
      font.family: Style.font.family
      font.pixelSize: Style.font.title
    }
    MouseArea {
      id: iconMouse
      anchors.fill: parent
      hoverEnabled: true
      cursorShape: Qt.PointingHandCursor
      onClicked: iconButton.activated()
    }
  }

  PopupCard {
    id: popup
    anchorItem: root
    bar: root.bar
    owner: root
    open: root.popupOpen
    contentWidth: popup.fittedContentWidth(Style.space(400))
    contentHeight: popup.fittedContentHeight(column.implicitHeight)

    Flickable {
      anchors.fill: parent
      contentWidth: width
      contentHeight: column.implicitHeight
      clip: contentHeight > height
      boundsBehavior: Flickable.StopAtBounds
      interactive: contentHeight > height

      Column {
        id: column
        width: parent.width
        spacing: Style.spacing.lg

        // ---- heading
        Item {
          width: parent.width
          implicitHeight: Math.max(headingText.implicitHeight, Style.space(26))
          height: implicitHeight

          IconButton {
            id: backButton
            visible: root.view !== "list"
            anchors.left: parent.left
            anchors.verticalCenter: parent.verticalCenter
            glyph: Model.glyph(Model.GLYPH.back)
            rotation: Commons.I18n.rightToLeft ? 180 : 0
            onActivated: { root.view = "list"; root.draft = null; root.confirmRemove = false }
          }
          Text {
            id: headingGlyph
            visible: root.view === "list"
            anchors.left: parent.left
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            text: Model.glyph(Model.GLYPH.app)
            color: Commons.Color.accent
            font.family: Style.font.family
            font.pixelSize: Style.font.title
          }
          Text {
            id: headingText
            anchors.left: root.view === "list" ? headingGlyph.right : backButton.right
            anchors.leftMargin: Style.spacing.md
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            elide: Text.ElideRight
            text: root.view === "add" ? strings.t("add.title") : root.view === "point" && root.selected ? root.selected.name : strings.t("title")
            color: root.textColor
            font.family: Style.font.family
            font.pixelSize: Style.font.subtitle
            font.bold: true
          }
        }

        // ---- the map, on the list and while picking a place
        MapView {
          id: map
          visible: root.view !== "point"
          width: parent.width
          height: Style.space(240)
          userAgent: root.userAgent
          pins: root.view === "add" ? [] : root.pins
          marker: root.view === "add" ? root.draft : null
          onTapped: function (lat, lon) {
            if (root.view === "add") root.draft = { lat: lat, lon: lon, crops: root.draft ? root.draft.crops : [] }
            else root.startAdd(lat, lon)
          }
          onPinTapped: function (id) { root.showPoint(id) }
        }

        Line {
          visible: root.view !== "point"
          text: root.view === "add" ? strings.t("pick.hint") : (root.points.length ? strings.t("map.hint") : strings.t("empty"))
          color: root.mutedColor
          font.pixelSize: Style.font.bodySmall
        }

        // ---- list of points
        Column {
          visible: root.view === "list" && root.points.length > 0
          width: parent.width
          spacing: Style.spacing.xs

          PanelSectionHeader { text: strings.t("section.points"); foreground: root.textColor }

          Repeater {
            model: root.view === "list" ? root.points : []
            Rectangle {
              id: row
              required property var modelData
              readonly property var w: root.weather[modelData.id] || null
              width: parent.width
              height: rowContent.implicitHeight + Style.spacing.sm * 2
              radius: Style.space(6)
              color: rowMouse.containsMouse ? Style.hoverFill : "transparent"

              Row {
                id: rowContent
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                anchors.leftMargin: Style.spacing.sm
                anchors.rightMargin: Style.spacing.sm
                spacing: Style.spacing.md

                Rectangle {
                  anchors.verticalCenter: parent.verticalCenter
                  width: Style.space(8)
                  height: width
                  radius: width / 2
                  color: root.levelColor(row.w ? row.w.top : 0)
                }
                Text {
                  anchors.verticalCenter: parent.verticalCenter
                  textFormat: Text.PlainText
                  text: row.w ? Model.symbolGlyph(row.w.now.symbol) : ""
                  color: root.textColor
                  font.family: Style.font.family
                  font.pixelSize: Style.font.title
                }
                Column {
                  width: rowContent.width - Style.space(8) - Style.space(70) - Style.spacing.md * 3
                  anchors.verticalCenter: parent.verticalCenter
                  Text {
                    width: parent.width
                    textFormat: Text.PlainText
                    elide: Text.ElideRight
                    text: row.modelData.name
                    color: root.textColor
                    font.family: Style.font.family
                    font.pixelSize: Style.font.body
                    font.bold: true
                  }
                  Text {
                    width: parent.width
                    textFormat: Text.PlainText
                    wrapMode: Text.Wrap
                    text: root.pointSummary(row.modelData)
                    color: row.w && row.w.top > 0 ? root.levelColor(row.w.top) : root.mutedColor
                    font.family: Style.font.family
                    font.pixelSize: Style.font.bodySmall
                  }
                }
                Text {
                  anchors.verticalCenter: parent.verticalCenter
                  textFormat: Text.PlainText
                  text: row.w ? Model.temp(row.w.now.temp) : ""
                  color: root.textColor
                  font.family: Style.font.family
                  font.pixelSize: Style.font.subtitle
                }
              }
              MouseArea {
                id: rowMouse
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: {
                  var id = row.modelData.id
                  root.showPoint(id)
                }
              }
            }
          }
        }

        // ---- adding a point
        Column {
          visible: root.view === "add"
          width: parent.width
          spacing: Style.spacing.md

          Line {
            text: root.draft ? Model.coordinates(root.draft.lat, root.draft.lon) : ""
            color: root.mutedColor
            font.pixelSize: Style.font.bodySmall
          }
          TextField {
            id: nameField
            width: parent.width
            placeholderText: strings.t("add.name")
            maximumLength: Model.MAX_NAME
            foreground: root.textColor
            onAccepted: root.saveDraft()
          }
          PanelSectionHeader { text: strings.t("section.crops"); foreground: root.textColor }
          Flow {
            width: parent.width
            spacing: Style.spacing.sm
            Repeater {
              model: Model.CROPS
              Chip {
                required property string modelData
                label: strings.t("crop." + modelData)
                lit: root.draft !== null && root.draft.crops.indexOf(modelData) !== -1
                onActivated: root.toggleDraftCrop(modelData)
              }
            }
          }
          Line {
            text: strings.t("add.crops_hint")
            color: root.mutedColor
            font.pixelSize: Style.font.bodySmall
          }
          Row {
            spacing: Style.spacing.sm
            Chip { label: strings.t("add.save"); lit: true; onActivated: root.saveDraft() }
            Chip { label: strings.t("add.cancel"); onActivated: { root.view = "list"; root.draft = null } }
          }
        }

        // ---- one point
        Column {
          visible: root.view === "point" && root.selected !== null
          width: parent.width
          spacing: Style.spacing.lg

          Line {
            visible: root.selectedWeather === null
            text: root.selected && root.failedIds[root.selected.id] ? strings.t("error") : strings.t("loading")
            color: root.selected && root.failedIds[root.selected.id] ? Commons.Color.urgent : root.mutedColor
            MouseArea {
              anchors.fill: parent
              enabled: root.selected !== null && root.failedIds[root.selected.id] === true
              cursorShape: Qt.PointingHandCursor
              onClicked: root.retry(root.selected.id)
            }
          }

          // now
          Row {
            visible: root.selectedWeather !== null
            spacing: Style.spacing.lg
            Text {
              anchors.verticalCenter: parent.verticalCenter
              textFormat: Text.PlainText
              text: root.selectedWeather ? Model.symbolGlyph(root.selectedWeather.now.symbol) : ""
              color: Commons.Color.accent
              font.family: Style.font.family
              font.pixelSize: Style.space(40)
            }
            Column {
              anchors.verticalCenter: parent.verticalCenter
              Text {
                textFormat: Text.PlainText
                text: root.selectedWeather ? Model.temp(root.selectedWeather.now.temp) : ""
                color: root.textColor
                font.family: Style.font.family
                font.pixelSize: Style.space(28)
                font.bold: true
              }
              Text {
                textFormat: Text.PlainText
                text: root.selectedWeather ? strings.t("now.line").arg(root.number(root.selectedWeather.now.wind)).arg(root.number(root.selectedWeather.now.rh)) : ""
                color: root.mutedColor
                font.family: Style.font.family
                font.pixelSize: Style.font.bodySmall
              }
            }
          }

          Line {
            text: root.selected ? (root.selected.crops.length
              ? root.selected.crops.map(function (c) { return strings.t("crop." + c) }).join(", ")
              : strings.t("point.no_crops")) + " · " + Model.coordinates(root.selected.lat, root.selected.lon) : ""
            color: root.mutedColor
            font.pixelSize: Style.font.bodySmall
          }

          // warnings
          Column {
            visible: root.selectedWeather !== null
            width: parent.width
            spacing: Style.spacing.xs
            PanelSectionHeader { text: strings.t("section.warnings"); foreground: root.textColor }
            Line {
              readonly property var w: root.selectedWeather
              visible: w !== null && w.alerts.filter(function (a) { return w.days.length && a.date <= w.days[Math.min(w.days.length, Model.NOTIFY_DAYS) - 1].date }).length === 0
              text: strings.t("warnings.none")
              color: root.mutedColor
            }
            Repeater {
              model: {
                var w = root.selectedWeather
                if (!w || !w.days.length) return []
                var last = w.days[Math.min(w.days.length, Model.NOTIFY_DAYS) - 1].date
                return w.alerts.filter(function (a) { return a.date <= last })
                  .sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : b.level - a.level })
              }
              Row {
                id: alertRow
                required property var modelData
                width: parent.width
                spacing: Style.spacing.md
                Text {
                  textFormat: Text.PlainText
                  text: Model.kindGlyph(alertRow.modelData.kind)
                  color: root.levelColor(alertRow.modelData.level)
                  font.family: Style.font.family
                  font.pixelSize: Style.font.title
                }
                Column {
                  width: parent.width - Style.space(30)
                  Line {
                    text: strings.t("kind_level").arg(strings.t("kind." + alertRow.modelData.kind)).arg(strings.t("level." + alertRow.modelData.level))
                      + (Model.ROUGH.indexOf(alertRow.modelData.kind) !== -1 ? " · " + strings.t("rough") : "") + " · " + root.dayName(alertRow.modelData.date)
                    color: root.levelColor(alertRow.modelData.level)
                    font.bold: true
                  }
                  Line { text: root.alertText(alertRow.modelData); font.pixelSize: Style.font.bodySmall }
                }
              }
            }
          }

          // bee flight, for a point with an apiary
          Column {
            visible: root.selectedWeather !== null && root.selected !== null && root.selected.crops.indexOf("apiary") !== -1
            width: parent.width
            spacing: Style.space(2)
            PanelSectionHeader { text: strings.t("section.bees"); foreground: root.textColor }
            Repeater {
              model: root.selectedWeather ? root.selectedWeather.days.slice(0, 5) : []
              Row {
                id: beeRow
                required property var modelData
                readonly property bool flies: modelData.beeExact ? modelData.beeHours >= 2 : modelData.beeHours >= 3
                width: parent.width
                spacing: Style.spacing.md
                Text { width: Style.space(70); textFormat: Text.PlainText; text: root.shortDay(beeRow.modelData.date); color: root.textColor; font.family: Style.font.family; font.pixelSize: Style.font.body }
                Text { width: Style.space(28); textFormat: Text.PlainText; text: Model.glyph(Model.GLYPH.bee); color: beeRow.flies ? Commons.Color.accent : root.mutedColor; font.family: Style.font.family; font.pixelSize: Style.font.title }
                Text {
                  textFormat: Text.PlainText
                  text: beeRow.modelData.beeExact
                    ? (beeRow.modelData.beeHours > 0
                      ? strings.t("bees.hours").arg(root.number(beeRow.modelData.beeHours)).arg(root.number(beeRow.modelData.beeFrom)).arg(root.number(beeRow.modelData.beeTo))
                      : strings.t("bees.none"))
                    : strings.t(beeRow.flies ? "bees.likely" : "bees.likely_not")
                  color: beeRow.flies ? root.textColor : root.mutedColor
                  font.family: Style.font.family
                  font.pixelSize: Style.font.body
                  font.bold: beeRow.flies
                }
              }
            }
            Line { text: strings.t("bees.hint"); color: root.mutedColor; font.pixelSize: Style.font.caption }
          }

          // spraying windows, for the days forecast hour by hour
          Column {
            id: sprayColumn
            readonly property var known: root.selectedWeather ? root.selectedWeather.days.filter(function (d) { return d.sprayKnown }) : []
            visible: known.length > 0
            width: parent.width
            spacing: Style.space(2)
            PanelSectionHeader { text: strings.t("section.spray"); foreground: root.textColor }
            Repeater {
              model: sprayColumn.known
              Row {
                id: sprayRow
                required property var modelData
                width: parent.width
                spacing: Style.spacing.md
                Text { width: Style.space(70); textFormat: Text.PlainText; text: root.shortDay(sprayRow.modelData.date); color: root.textColor; font.family: Style.font.family; font.pixelSize: Style.font.body }
                Text { width: Style.space(28); textFormat: Text.PlainText; text: Model.glyph(Model.GLYPH.spray); color: sprayRow.modelData.spray ? Commons.Color.accent : root.mutedColor; font.family: Style.font.family; font.pixelSize: Style.font.title }
                Column {
                  width: parent.width - Style.space(110)
                  Line {
                    text: strings.t("spray.any").arg(sprayRow.modelData.spray
                      ? strings.t("spray.window").arg(root.number(sprayRow.modelData.spray.from)).arg(root.number(sprayRow.modelData.spray.to))
                      : strings.t("spray.none"))
                    color: sprayRow.modelData.spray ? root.textColor : root.mutedColor
                    font.pixelSize: Style.font.bodySmall
                  }
                  Line {
                    text: strings.t("spray.no_bees").arg(sprayRow.modelData.sprayNoBees
                      ? strings.t("spray.window").arg(root.number(sprayRow.modelData.sprayNoBees.from)).arg(root.number(sprayRow.modelData.sprayNoBees.to))
                      : strings.t("spray.none"))
                    color: sprayRow.modelData.sprayNoBees ? root.textColor : root.mutedColor
                    font.pixelSize: Style.font.bodySmall
                  }
                }
              }
            }
            Line { text: strings.t("spray.hint"); color: root.mutedColor; font.pixelSize: Style.font.caption }
          }

          // the season so far: codling moth for an orchard, water balance
          Column {
            id: seasonColumn
            readonly property var season: root.selectedWeather ? root.selectedWeather.season : null
            readonly property var crops: root.selected ? root.selected.crops : []
            readonly property bool moth: season !== null && season.codling !== null && crops.indexOf("orchard") !== -1
            readonly property bool water: season !== null && season.waterBalance !== null && Model.kindsFor(crops).indexOf("irrigation") !== -1
            visible: moth || water
            width: parent.width
            spacing: Style.space(2)
            PanelSectionHeader { text: strings.t("section.season"); foreground: root.textColor }
            Line {
              visible: seasonColumn.moth
              text: Model.glyph(Model.GLYPH.bug) + "  " + strings.t("season.codling") + ": " + (seasonColumn.moth ? root.codlingText(seasonColumn.season.codling) : "")
              color: root.textColor
              font.pixelSize: Style.font.bodySmall
            }
            Line {
              visible: seasonColumn.water
              text: Model.glyph(Model.GLYPH.waterAlert) + "  " + strings.t("season.balance").arg(seasonColumn.water ? root.number(seasonColumn.season.waterBalance, 1) : "")
              color: root.textColor
              font.pixelSize: Style.font.bodySmall
            }
            Line { text: strings.t("season.note"); color: root.mutedColor; font.pixelSize: Style.font.caption }
          }

          // next hours
          Column {
            visible: root.selectedWeather !== null && root.selectedWeather.hours.length > 0
            width: parent.width
            spacing: Style.spacing.xs
            PanelSectionHeader { text: strings.t("section.hours"); foreground: root.textColor }
            Flickable {
              width: parent.width
              height: hoursRow.implicitHeight
              contentWidth: hoursRow.implicitWidth
              clip: true
              boundsBehavior: Flickable.StopAtBounds
              Row {
                id: hoursRow
                spacing: Style.spacing.md
                Repeater {
                  model: root.selectedWeather ? root.selectedWeather.hours : []
                  Column {
                    id: hourCell
                    required property var modelData
                    spacing: Style.space(2)
                    width: Style.space(34)
                    Text { anchors.horizontalCenter: parent.horizontalCenter; textFormat: Text.PlainText; text: root.number(hourCell.modelData.hour); color: root.mutedColor; font.family: Style.font.family; font.pixelSize: Style.font.caption }
                    Text { anchors.horizontalCenter: parent.horizontalCenter; textFormat: Text.PlainText; text: Model.symbolGlyph(hourCell.modelData.symbol); color: root.textColor; font.family: Style.font.family; font.pixelSize: Style.font.title }
                    Text { anchors.horizontalCenter: parent.horizontalCenter; textFormat: Text.PlainText; text: Model.temp(hourCell.modelData.temp); color: root.textColor; font.family: Style.font.family; font.pixelSize: Style.font.bodySmall }
                    Text { anchors.horizontalCenter: parent.horizontalCenter; textFormat: Text.PlainText; text: hourCell.modelData.rain > 0 ? root.number(hourCell.modelData.rain, 1) : " "; color: Commons.Color.accent; font.family: Style.font.family; font.pixelSize: Style.font.caption }
                  }
                }
              }
            }
          }

          // nine days
          Column {
            visible: root.selectedWeather !== null
            width: parent.width
            spacing: Style.space(2)
            PanelSectionHeader { text: strings.t("section.days"); foreground: root.textColor }
            Repeater {
              model: root.selectedWeather ? root.selectedWeather.days : []
              Row {
                id: dayRow
                required property var modelData
                width: parent.width
                spacing: Style.spacing.md
                readonly property int level: {
                  var top = 0, list = root.selectedWeather ? root.selectedWeather.alerts : []
                  for (var i = 0; i < list.length; i++) if (list[i].date === modelData.date && list[i].level > top) top = list[i].level
                  return top
                }
                Rectangle { anchors.verticalCenter: parent.verticalCenter; width: Style.space(6); height: width; radius: width / 2; color: dayRow.level ? root.levelColor(dayRow.level) : "transparent" }
                Text { width: Style.space(70); anchors.verticalCenter: parent.verticalCenter; textFormat: Text.PlainText; text: root.shortDay(dayRow.modelData.date); color: root.textColor; font.family: Style.font.family; font.pixelSize: Style.font.body }
                Text { width: Style.space(28); anchors.verticalCenter: parent.verticalCenter; textFormat: Text.PlainText; text: Model.symbolGlyph(dayRow.modelData.symbol); color: root.textColor; font.family: Style.font.family; font.pixelSize: Style.font.title }
                Text { width: Style.space(80); anchors.verticalCenter: parent.verticalCenter; textFormat: Text.PlainText; text: Model.temp(dayRow.modelData.tempMin) + " / " + Model.temp(dayRow.modelData.tempMax); color: root.textColor; font.family: Style.font.family; font.pixelSize: Style.font.body }
                Text { anchors.verticalCenter: parent.verticalCenter; textFormat: Text.PlainText; text: dayRow.modelData.rain > 0 ? strings.t("day.rain").arg(root.number(dayRow.modelData.rain, 1)) : ""; color: Commons.Color.accent; font.family: Style.font.family; font.pixelSize: Style.font.bodySmall }
              }
            }
          }

          Line {
            visible: root.selectedWeather !== null
            text: root.selectedWeather ? strings.t("updated").arg(root.dateLocale.toString(new Date(root.selectedWeather.fetchedAt), "HH:mm")) : ""
            color: root.mutedColor
            font.pixelSize: Style.font.caption
          }

          Flow {
            width: parent.width
            spacing: Style.spacing.sm
            Chip {
              label: Model.glyph(root.selected && root.selected.notify ? Model.GLYPH.bell : Model.GLYPH.bellOff) + "  "
                + strings.t(root.selected && root.selected.notify ? "point.notify_on" : "point.notify_off")
              lit: root.selected !== null && root.selected.notify && root.notificationsOn
              onActivated: if (root.selected) root.setNotify(root.selected.id, !root.selected.notify)
            }
            Chip {
              label: Model.glyph(Model.GLYPH.remove) + "  " + strings.t(root.confirmRemove ? "point.remove_confirm" : "point.remove")
              lit: root.confirmRemove
              tint: Commons.Color.urgent
              onActivated: {
                if (!root.selected) return
                if (root.confirmRemove) root.removePoint(root.selected.id)
                else root.confirmRemove = true
              }
            }
          }
          Line {
            visible: !root.notificationsOn
            text: strings.t("notifications.off")
            color: root.mutedColor
            font.pixelSize: Style.font.caption
          }
        }

        // ---- footer: language
        Chip {
          label: strings.t("language.button").arg(root.languageOverride === "" ? strings.t("language.system") : Model.languageChoice(root.languageOverride).name)
          lit: root.languageListOpen
          onActivated: root.languageListOpen = !root.languageListOpen
        }
        Column {
          visible: root.languageListOpen
          width: parent.width
          Repeater {
            model: root.languageListOpen ? Model.LANGUAGE_CHOICES : []
            PopupMenuRow {
              required property var modelData
              text: modelData.code === "" ? strings.t("language.system") : modelData.name
              checked: modelData.code === root.languageOverride
              onTriggered: {
                var picked = modelData.setting
                root.chooseLanguage(picked)
                root.languageListOpen = false
              }
            }
          }
        }

        Line {
          text: strings.t("source")
          color: root.mutedColor
          font.pixelSize: Style.font.caption
        }
      }
    }
  }
}
