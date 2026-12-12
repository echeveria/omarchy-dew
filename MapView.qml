import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import "Model.js" as Model

// A small slippy map of OpenStreetMap's tiles with the points on it. Tiles
// are fetched with curl under a name of our own, as OSM's tile policy asks,
// kept in ~/.cache/stoyan.dew/tiles (pruned to a bounded size) and shown from there. Drag to move,
// scroll or the buttons to zoom; a click that is not a drag reports where.
Item {
  id: root

  property real centerLat: 42.75
  property real centerLon: 25.3
  property int zoom: 6
  // [{ id, lat, lon, label, level }]
  property var pins: []
  // { lat, lon } of a place being picked, or null.
  property var marker: null
  property string userAgent: ""

  signal tapped(real lat, real lon)
  signal pinTapped(string id)

  readonly property string cacheDir: Quickshell.env("HOME") + "/.cache/stoyan.dew/tiles"
  readonly property var origin: Model.project(centerLat, centerLon, zoom)
  readonly property real viewLeft: origin.x - width / 2
  readonly property real viewTop: origin.y - height / 2
  readonly property var tiles: width > 0 && height > 0 ? Model.tilesFor(centerLat, centerLon, zoom, width, height) : []
  readonly property color textColor: Commons.Color.popups.text

  // Tiles on disk, by "z/x/y"; replaced whole so bindings see a change.
  property var have: ({})
  property var failed: ({})

  function centerOn(lat, lon, z) {
    centerLat = lat
    centerLon = lon
    if (z !== undefined) zoom = Model.clampZoom(z)
  }

  function screenPos(lat, lon) {
    var p = Model.project(lat, lon, zoom)
    return { x: p.x - viewLeft, y: p.y - viewTop }
  }

  function zoomAt(delta, x, y) {
    var next = Model.clampZoom(zoom + delta)
    if (next === zoom) return
    var at = Model.unproject(viewLeft + x, viewTop + y, zoom)
    var p = Model.project(at.lat, at.lon, next)
    var c = Model.unproject(p.x - x + width / 2, p.y - y + height / 2, next)
    zoom = next
    centerLat = c.lat
    centerLon = c.lon
  }

  function tilePath(key) { return cacheDir + "/" + key + ".png" }

  // Fetch what the view lacks, a batch at a time, then look again.
  function fetchMissing() {
    if (fetcher.running || scanner.running) return
    var args = ["curl", "-sS", "--fail", "--proto", "=https", "--max-time", "20", "--max-filesize", "1000000",
      "-A", root.userAgent, "--create-dirs", "--parallel", "--parallel-max", "4"]
    var count = 0
    for (var i = 0; i < tiles.length && count < Model.MAX_TILES_PER_FETCH; i++) {
      var t = tiles[i]
      if (have[t.key] || failed[t.key]) continue
      args.push("-o", tilePath(t.key), Model.tileUrl(t))
      count++
    }
    if (count === 0) return
    fetcher.asked = tiles.map(function (t) { return t.key })
    fetcher.command = args
    fetcher.running = true
  }

  function scan() {
    if (scanner.running) return
    scanner.running = true
  }

  onTilesChanged: settle.restart()

  Timer {
    id: settle
    interval: 150
    onTriggered: root.fetchMissing()
  }

  Process {
    id: scanner
    // Prune first, so the cache cannot grow without end and the listing
    // below stays small; head bounds what is read even so. The paths go in
    // as arguments, never into the script. Only regular files named like a
    // tile, ./z/x/y.png in digits, inside the cache are ever touched, and
    // eviction passes them NUL-delimited, so no name can split into others.
    command: ["sh", "-c",
      'd="$1"; n="$2"; b="$3"; days="$4"\n' +
      '[ -d "$d" ] && [ ! -L "$d" ] && cd -P -- "$d" || exit 0\n' +
      'tiles() { find . -regextype posix-extended -type f -regex "\\./[0-9]{1,2}/[0-9]{1,6}/[0-9]{1,6}\\.png" "$@"; }\n' +
      'tiles \\( -size 0 -o ! -mtime -"$days" \\) -delete\n' +
      'tiles -printf "%T@ %s %p\\0" | sort -z -rn |' +
      ' awk -v RS="\\0" -v ORS="\\0" -v n="$n" -v b="$b" \'{ c++; t += $2 } c > n || t > b { print $3 }\' |' +
      ' xargs -0 -r rm -f --\n' +
      'find . -mindepth 1 -type d -empty -delete\n' +
      'tiles -size +0 -mtime -"$days" | head -n "$n"\n',
      "sh", root.cacheDir, String(Model.CACHE_MAX_TILES), String(Model.CACHE_MAX_BYTES), String(Model.CACHE_DAYS)]
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        var next = ({})
        var prefix = "./"
        var lines = String(text || "").split("\n")
        for (var i = 0; i < lines.length && i < Model.CACHE_MAX_TILES; i++) {
          var line = lines[i]
          if (line.indexOf(prefix) !== 0) continue
          var key = line.slice(prefix.length, -4)
          if (/^\d{1,2}\/\d{1,6}\/\d{1,6}$/.test(key)) next[key] = true
        }
        root.have = next
        Qt.callLater(root.fetchMissing)
      }
    }
  }

  Process {
    id: fetcher
    property var asked: []
    onExited: {
      // What is still missing after a fetch failed; do not ask again this session.
      root.scan()
      failCheck.asked = asked
      failCheck.restart()
    }
  }

  // After the rescan, whatever the fetch asked for and did not get is
  // marked failed so a bad tile is not fetched over and over.
  Timer {
    id: failCheck
    property var asked: []
    interval: 800
    onTriggered: {
      if (scanner.running) { restart(); return }
      var next = Object.assign({}, root.failed)
      for (var i = 0; i < asked.length; i++) if (!root.have[asked[i]]) next[asked[i]] = true
      root.failed = next
    }
  }

  Component.onCompleted: scan()

  Rectangle {
    anchors.fill: parent
    radius: Style.space(8)
    color: Util.alpha(root.textColor, 0.08)
  }

  Item {
    id: canvas
    anchors.fill: parent
    clip: true

    Repeater {
      model: root.tiles
      Image {
        required property var modelData
        x: Math.round(modelData.px)
        y: Math.round(modelData.py)
        width: Model.TILE
        height: Model.TILE
        asynchronous: true
        cache: true
        smooth: false
        source: root.have[modelData.key] ? "file://" + root.tilePath(modelData.key) : ""
      }
    }

    MouseArea {
      id: drag
      anchors.fill: parent
      preventStealing: true
      cursorShape: pressed && moved ? Qt.ClosedHandCursor : Qt.CrossCursor
      property real startX: 0
      property real startY: 0
      property var startWorld: null
      property bool moved: false
      onPressed: function (mouse) {
        startX = mouse.x
        startY = mouse.y
        startWorld = Model.project(root.centerLat, root.centerLon, root.zoom)
        moved = false
      }
      onPositionChanged: function (mouse) {
        if (!pressed || !startWorld) return
        var dx = mouse.x - startX, dy = mouse.y - startY
        if (!moved && Math.abs(dx) + Math.abs(dy) < 5) return
        moved = true
        var c = Model.unproject(startWorld.x - dx, startWorld.y - dy, root.zoom)
        root.centerLat = c.lat
        root.centerLon = c.lon
      }
      onReleased: function (mouse) {
        if (moved) return
        var at = Model.unproject(root.viewLeft + mouse.x, root.viewTop + mouse.y, root.zoom)
        root.tapped(at.lat, at.lon)
      }
      onWheel: function (wheel) {
        root.zoomAt(wheel.angleDelta.y > 0 ? 1 : -1, wheel.x, wheel.y)
      }
    }

    Repeater {
      model: root.pins
      Rectangle {
        id: pin
        required property var modelData
        readonly property var at: root.screenPos(modelData.lat, modelData.lon)
        x: Math.round(at.x - width / 2)
        y: Math.round(at.y - height / 2)
        visible: at.x > -40 && at.y > -20 && at.x < root.width + 40 && at.y < root.height + 20
        width: pinLabel.implicitWidth + Style.space(12)
        height: pinLabel.implicitHeight + Style.space(6)
        radius: height / 2
        color: Commons.Color.popups.background
        border.width: Style.space(2)
        border.color: modelData.level === 2 ? Commons.Color.urgent : modelData.level === 1 ? Commons.Color.warning : Util.alpha(root.textColor, 0.5)
        scale: pinMouse.containsMouse ? 1.08 : 1
        Behavior on scale { NumberAnimation { duration: Style.duration(120); easing.type: Easing.OutCubic } }

        Text {
          id: pinLabel
          anchors.centerIn: parent
          textFormat: Text.PlainText
          text: pin.modelData.label
          color: root.textColor
          font.family: Style.font.family
          font.pixelSize: Style.font.caption
          font.bold: true
        }
        MouseArea {
          id: pinMouse
          anchors.fill: parent
          hoverEnabled: true
          cursorShape: Qt.PointingHandCursor
          onClicked: {
            var id = pin.modelData.id
            root.pinTapped(id)
          }
        }
      }
    }

    Text {
      visible: root.marker !== null
      readonly property var at: root.marker ? root.screenPos(root.marker.lat, root.marker.lon) : ({ x: 0, y: 0 })
      x: Math.round(at.x - width / 2)
      y: Math.round(at.y - height + Style.space(3))
      textFormat: Text.PlainText
      text: Model.glyph(Model.GLYPH.marker)
      color: Commons.Color.urgent
      style: Text.Outline
      styleColor: Commons.Color.popups.background
      font.family: Style.font.family
      font.pixelSize: Style.space(30)
    }
  }

  Column {
    anchors.right: parent.right
    anchors.top: parent.top
    anchors.margins: Style.space(6)
    spacing: Style.space(4)

    Repeater {
      model: [1, -1]
      Rectangle {
        required property int modelData
        width: Style.space(24)
        height: Style.space(24)
        radius: Style.space(6)
        color: zoomMouse.containsMouse ? Qt.lighter(Commons.Color.popups.background, 1.3) : Commons.Color.popups.background
        border.width: 1
        border.color: Util.alpha(root.textColor, 0.25)
        Text {
          anchors.centerIn: parent
          textFormat: Text.PlainText
          text: Model.glyph(parent.modelData > 0 ? Model.GLYPH.plus : Model.GLYPH.minus)
          color: root.textColor
          font.family: Style.font.family
          font.pixelSize: Style.font.body
        }
        MouseArea {
          id: zoomMouse
          anchors.fill: parent
          hoverEnabled: true
          cursorShape: Qt.PointingHandCursor
          onClicked: root.zoomAt(parent.modelData, root.width / 2, root.height / 2)
        }
      }
    }
  }

  Rectangle {
    anchors.right: parent.right
    anchors.bottom: parent.bottom
    width: credit.implicitWidth + Style.space(8)
    height: credit.implicitHeight + Style.space(2)
    color: Util.alpha(Commons.Color.popups.background, 0.75)
    Text {
      id: credit
      anchors.centerIn: parent
      textFormat: Text.PlainText
      text: "© OpenStreetMap"
      color: root.textColor
      font.family: Style.font.family
      font.pixelSize: Math.max(9, Style.font.caption - 2)
    }
  }
}
