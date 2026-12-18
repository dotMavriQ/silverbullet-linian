---
name: Library/dotmavriq/Linian
tags: meta/library
description: "Linear issues inline: [TEAM-123] becomes a live chip with status, priority and assignee; click for a preview card. Several workspaces, keys stay on each device."
author: dotMavriQ
website: https://github.com/dotMavriQ/silverbullet-linian
files:
- linian.js
---
# Linian

Linear issues, inline in your notes.

> **warning** Early alpha
> Linian reaches into SilverBullet's editor in ways no plug API covers yet. If a SilverBullet update breaks it, the chips simply stop showing; your pages are never changed.

## Setup
1. Run **Linian: Workspaces** and add a Linear personal API key (Linear → Settings → Account → Security & access). Add one per workspace and give each a label, e.g. *Personal* and *Work*.
2. Keys are kept **in this browser only**, never in your space and never synced. Add them again on each device you use.

## Use
* `[TEAM-123]`: a chip with priority, identifier, status colour and assignee.
* `[L_TEAM-123]`: the issue's title instead.
* Click a chip for a preview card; Ctrl/Cmd- or middle-click opens the issue in Linear.
* Put the cursor on a chip to edit its text.
* Works in tables too. Not inside code, and not in links like `[TEAM-123](https://…)`.

Issues are cached on each device, so chips show at once and offline, and are refreshed in the background when older than the time set below.

## Commands
* **Linian: Workspaces**: add, test and remove workspace keys
* **Linian: Refresh issues**: fetch the issues on this page again
* **Linian: Clear cache**: forget every saved issue on this device

## Settings
Under *Linian* in the Configuration tab, or with `config.set` in your config page.

```space-lua
-- boot: true
config.define("linianPriorityIcons", {
  description = "Show the priority icon on issue chips",
  type = "boolean",
  default = true,
  ui = {category = "Linian", label = "Priority icons"},
})
config.define("linianAvatars", {
  description = "Show the assignee's avatar on issue chips",
  type = "boolean",
  default = true,
  ui = {category = "Linian", label = "Assignee avatars"},
})
config.define("linianBackgroundRefresh", {
  description = "Refresh saved issues in the background when they are older than the time below",
  type = "boolean",
  default = true,
  ui = {category = "Linian", label = "Background refresh"},
})
config.define("linianRefreshHours", {
  description = "Hours before a saved issue is refreshed",
  type = "number",
  default = 6,
  ui = {category = "Linian", label = "Refresh after (hours)"},
})
config.define("linianMaxCachedIssues", {
  description = "Most issues kept in each device's cache",
  type = "number",
  default = 1000,
  ui = {category = "Linian", label = "Cache size"},
})
```

```space-lua
-- Linian: wires the module into the editor and registers the commands.
local LINIAN_MODULE = "Library/dotmavriq/linian.js"

local function linianModule()
  return js.importFromSpace(LINIAN_MODULE)
end

local function linianAttach()
  local ok, err = pcall(function()
    local problem = linianModule().install(
      config.get("linianPriorityIcons", true),
      config.get("linianAvatars", true),
      config.get("linianBackgroundRefresh", true),
      config.get("linianRefreshHours", 6),
      config.get("linianMaxCachedIssues", 1000),
      function(msg, kind) editor.flashNotification("Linian: " .. msg, kind or "info") end
    )
    if problem then
      editor.flashNotification("Linian can't hook into this SilverBullet version (" .. problem .. "). Your pages are not affected.", "error")
    end
  end)
  if not ok then print("Linian: " .. tostring(err)) end
end

linianAttach()
event.listen { name = "editor:pageLoaded", run = function(e) linianAttach() end }
event.listen { name = "editor:pageReloaded", run = function(e) linianAttach() end }

command.define {
  name = "Linian: Workspaces",
  run = function() linianModule().openWorkspaces() end,
}
command.define {
  name = "Linian: Refresh issues",
  run = function()
    local n = linianModule().refresh()
    editor.flashNotification("Linian: refreshing " .. n .. " issue chip(s)")
  end,
}
command.define {
  name = "Linian: Clear cache",
  run = function()
    linianModule().clearCache()
    editor.flashNotification("Linian: cache cleared on this device")
  end,
}
```
