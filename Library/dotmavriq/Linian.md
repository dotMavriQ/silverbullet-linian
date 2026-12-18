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

## Your issues stay yours
* Every issue Linian loads is cached on the device, so chips, tooltips and cards work offline.
* With **Keep a synced copy** on (per key, on by default), issues also go into one JSON file per Linear workspace in `Library/Linian/`. The file syncs to all your devices (including ones without a key) and keeps its version history. It is never trimmed, so issues stay readable after a key stops working. It includes descriptions, labels, project and comments.
* **Linian: Freeze issues on this page** turns the chips on a page into plain links with title and status, readable anywhere and forever.

Chips never go grey and never lose information. When something is off, a small mark says what:
* 🗑 the issue is in Linear's trash (it can still be restored there)
* ✖ the issue was deleted in Linear; the chip and card show the last saved version
* ↻ Linear hasn't confirmed the issue for more than 7 days although your key works (e.g. a long time offline)

Archived issues and issues moved to another team (shown with their new number) need no mark. Deleted and trashed issues are checked again at most once a day for 7 days, then left alone for good. If a key stops working (say you left a job), its issues keep showing as they were; the card tells when they were last synced.

Linian doesn't poll. It asks Linear only about issues you have on screen, at most every few hours (setting below). For issues it already knows, it asks a single question per workspace: *which of these changed?* When Linear asks it to slow down, it waits, and it never sends more than 30 requests a minute per key.

## Commands
* **Linian: Workspaces**: add, test and remove workspace keys
* **Linian: Refresh issues**: check the issues on this page again now
* **Linian: Freeze issues on this page**: replace the chips with plain links (title and status), undoable
* **Linian: Clear cache**: forget the issues cached on this device (the synced copy stays)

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
  description = "Most issues kept in each device's own cache (the synced copy in the space keeps all)",
  type = "number",
  default = 1000,
  ui = {category = "Linian", label = "Device cache size"},
})
config.define("linianSnapshotFolder", {
  description = "Folder in the space for the synced copies of your issues (one JSON file per Linear workspace)",
  type = "string",
  default = "Library/Linian",
  ui = {category = "Linian", label = "Synced copy folder"},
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
      function(msg, kind) editor.flashNotification("Linian: " .. msg, kind or "info") end,
      config.get("linianSnapshotFolder", "Library/Linian")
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
  name = "Linian: Freeze issues on this page",
  run = function()
    local n = linianModule().freezePage()
    if n == 0 then
      editor.flashNotification("Linian: nothing to freeze on this page")
    else
      editor.flashNotification("Linian: froze " .. n .. " issue(s) into plain links (undo with Ctrl+Z)")
    end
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
