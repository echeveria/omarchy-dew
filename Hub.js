.pragma library

// The bar puts a copy of the widget on every screen, and they all share this
// one library. The first copy that joins leads: only it reads and writes the
// state files, fetches forecasts and sends notifications, and the others show
// its data. When it goes, the next one in line takes over.

var members = []

function lead() { return members.length ? members[0] : null }

function announce() {
  var leader = lead()
  var all = members.slice()
  for (var i = 0; i < all.length; i++) all[i].follow(leader)
}

function join(item) {
  if (members.indexOf(item) === -1) members.push(item)
  announce()
}

function leave(item) {
  var at = members.indexOf(item)
  if (at === -1) return
  members.splice(at, 1)
  announce()
}
