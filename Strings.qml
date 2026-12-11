import QtQuick
import qs.Commons as Commons

// The plugin's strings, like Commons.Translations, but in a language of the
// plugin's own choosing: `override` is a catalog code ("bg"), or empty to
// follow the language Omarchy runs in. Missing strings fall back to the base
// language, then to English, then to the caller's fallback or the key.
QtObject {
  id: root

  property var directory: ""
  property string override: ""

  readonly property string language: override !== "" ? override : Commons.I18n.language
  readonly property string baseLanguage: language.split("-")[0]
  readonly property string directoryPath: String(directory).replace(/^file:\/\//, "").replace(/\/+$/, "")

  readonly property var strings: {
    var merged = ({})
    var layers = [parseCatalog(englishFile.text), parseCatalog(baseFile.text), parseCatalog(languageFile.text)]
    for (var i = 0; i < layers.length; i++)
      for (var key in layers[i])
        if (typeof layers[i][key] === "string") merged[key] = layers[i][key]
    return merged
  }

  function t(key, fallback) {
    var value = root.strings[key]
    if (typeof value === "string" && value.length > 0) return value
    return fallback !== undefined ? fallback : key
  }

  function parseCatalog(raw) {
    try {
      var parsed = JSON.parse(raw || "{}")
      return (parsed && typeof parsed === "object" && !Array.isArray(parsed)) ? parsed : ({})
    } catch (e) {
      return ({})
    }
  }

  function catalogPath(code) {
    return root.directoryPath !== "" && /^[A-Za-z-]{2,8}$/.test(code) ? root.directoryPath + "/" + code + ".json" : ""
  }

  property Commons.WatchedFile englishFile: Commons.WatchedFile {
    path: root.catalogPath("en")
  }

  property Commons.WatchedFile baseFile: Commons.WatchedFile {
    path: root.baseLanguage !== root.language && root.baseLanguage !== "en" ? root.catalogPath(root.baseLanguage) : ""
  }

  property Commons.WatchedFile languageFile: Commons.WatchedFile {
    path: root.language !== "en" ? root.catalogPath(root.language) : ""
  }
}
