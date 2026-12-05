function objectFromJson(text) {
  var value = JSON.parse(text)
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected a JSON object from mise")
  return value
}

// Tools declared in system config, e.g. Omarchy's /etc/mise/conf.d defaults.
function systemTools(configs) {
  var result = {}
  if (!Array.isArray(configs)) throw new Error("Expected a JSON array from mise config ls")
  configs.forEach(function(config) {
    if (String(config.path || "").indexOf("/etc/") === 0)
      (config.tools || []).forEach(function(name) { result[name] = true })
  })
  return result
}

// Directories of the project configs that request this version, from
// `mise ls --all-sources`. Global and system configs are the header row.
function projectsFor(records, version) {
  var record = (Array.isArray(records) ? records : []).find(function(item) { return String(item.version) === version })
  var dirs = []
  ;((record && record.sources) || []).forEach(function(source) {
    var path = String(source.path || "")
    if (!path || path.indexOf("/etc/") === 0 || path.indexOf("/.config/mise/") !== -1) return
    var dir = path.slice(0, path.lastIndexOf("/")) || "/"
    if (dirs.indexOf(dir) === -1) dirs.push(dir)
  })
  // Shortest path suffix that no other listed project ends with.
  return dirs.map(function(dir) {
    var parts = dir.split("/").filter(Boolean)
    for (var n = 1; n < parts.length; n++) {
      var label = parts.slice(-n).join("/")
      if (dirs.every(function(other) { return other === dir || ("/" + other).slice(-label.length - 1) !== "/" + label }))
        return { label: label, path: dir }
    }
    return { label: dir, path: dir }
  })
}

function projectSummary(projects, max) {
  var shown = projects.slice(0, max || 2).map(function(item) { return item.label }).join(", ")
  return projects.length > (max || 2) ? shown + " +" + (projects.length - (max || 2)) + " more" : shown
}

function rows(installed, globals, updates, prunable, filter, system, sources) {
  system = system || {}
  sources = sources || {}
  var names = {}
  for (var name in installed) names[name] = true
  for (var globalName in globals) names[globalName] = true
  var query = String(filter || "").trim().toLowerCase()
  var result = []

  for (var tool in names) {
    if (query && tool.toLowerCase().indexOf(query) === -1) continue
    var selected = Array.isArray(globals[tool]) ? globals[tool] : []
    var active = selected.find(function(record) { return record.active }) || selected[0] || null
    var installedRecords = Array.isArray(installed[tool]) ? installed[tool] : []
    var prunableRecords = Array.isArray(prunable[tool]) ? prunable[tool] : []
    var versions = []

    for (var i = installedRecords.length - 1; i >= 0; i--) {
      var record = installedRecords[i]
      if (!record.installed) continue
      var version = String(record.version)
      versions.push({
        version: version,
        active: !!active && version === String(active.version),
        prunable: prunableRecords.some(function(candidate) { return String(candidate.version) === version }),
        projects: projectsFor(sources[tool], version)
      })
    }
    // Versions projects use first, unused ones last; newest first within each.
    versions = versions.filter(function(item) { return item.projects.length })
      .concat(versions.filter(function(item) { return !item.projects.length && !item.prunable }))
      .concat(versions.filter(function(item) { return !item.projects.length && item.prunable }))

    var requested = active ? String(active.requested_version || active.version || "") : ""
    var activeVersion = active && active.installed ? String(active.version) : ""
    var source = active && active.source ? String(active.source.path || "") : ""
    var fromSystem = source.indexOf("/etc/") === 0
    // Lazy system defaults install on first run; list them only when searched.
    if (fromSystem && !activeVersion && !versions.length && !query) continue
    var displayVersion = activeVersion || (selected.length ? requested : (versions[0] ? versions[0].version : ""))

    result.push({
      name: tool,
      configured: selected.length > 0,
      requested: requested,
      activeVersion: activeVersion,
      displayVersion: displayVersion,
      pinned: requested !== "" && requested === activeVersion,
      fromSystem: fromSystem,
      systemDefault: !!system[tool],
      latest: updates[tool] && activeVersion ? String(updates[tool].latest || "") : "",
      projects: projectsFor(sources[tool], displayVersion),
      unusedCount: versions.filter(function(item) { return item.prunable && item.version !== displayVersion }).length,
      versions: versions.filter(function(item) { return item.version !== displayVersion })
    })
  }

  result.sort(function(a, b) {
    if (a.configured !== b.configured) return a.configured ? -1 : 1
    return a.name.localeCompare(b.name)
  })
  return result
}

function searchResults(text) {
  var result = []
  var lines = String(text || "").split("\n")
  for (var i = 0; i < lines.length && result.length < 4; i++) {
    var match = lines[i].match(/^(\S+)\s{2,}(.*)$/)
    if (match) result.push({ name: match[1], description: match[2] })
  }
  return result
}

function validToolSpec(value) {
  return /^[A-Za-z0-9][A-Za-z0-9_.:+/@-]*$/.test(String(value || "").trim())
}

function upgradeProgressLine(line, names) {
  var text = String(line || "").replace(/\x1b\[[0-9;]*m/g, "")
  for (var i = 0; i < names.length; i++) {
    var marker = names[i] + "@"
    var start = text.indexOf(marker)
    if (start < 0 || (start > 0 && !/\s/.test(text[start - 1]))) continue
    var match = text.slice(start + marker.length).match(/^\S+\s{2,}(.+?)\s{2,}\d+(?:\.\d+)?(?:ms|s)\b(?:\s{2,}(.+))?$/)
    if (!match) continue
    var amount = String(match[2] || "").match(/^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)(?:\s|$)/)
    var percent = amount && Number(amount[2]) > 0 ? Math.min(100, Math.round(100 * Number(amount[1]) / Number(amount[2]))) : null
    return { name: names[i], phase: match[1], percent: percent }
  }
  return null
}

// mise prints progress to stderr before the error; keep only the error onward.
function errorText(text) {
  var clean = String(text || "").replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")
  var start = clean.search(/^.*\bERROR\b/m)
  return (start < 0 ? clean : clean.slice(start)).replace(/^mise ERROR /gm, "").trim()
}

function addRows(query, suggestions, known) {
  var text = String(query || "").trim()
  if (text.indexOf("@") !== -1) return validToolSpec(text) ? [{ name: text, description: "Install this version" }] : []
  return suggestions.filter(function(item) { return !known[item.name] })
}

function presetOptions(presets, current) {
  var value = String(current || "")
  if (presets.some(function(option) { return option.value === value })) return presets
  return presets.concat([{ value: value, label: value }])
}

if (typeof module !== "undefined") module.exports = {
  objectFromJson: objectFromJson,
  systemTools: systemTools,
  rows: rows,
  projectSummary: projectSummary,
  searchResults: searchResults,
  validToolSpec: validToolSpec,
  upgradeProgressLine: upgradeProgressLine,
  presetOptions: presetOptions,
  addRows: addRows,
  errorText: errorText
}
