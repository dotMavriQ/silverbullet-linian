# Linian for SilverBullet

Linear issues inline in your [SilverBullet](https://silverbullet.md) notes. Write `[ENG-123]` and it becomes a live chip showing the issue's status, priority and assignee. Click it for a preview card.

This is the SilverBullet sibling of [Linian for Obsidian](https://github.com/dotMavriQ/Linian).

![Linian chips and a preview card](docs/screenshot.png)

> **Early alpha.** SilverBullet has no plug API for inline widgets yet, so Linian hooks into the editor at runtime. If a SilverBullet update moves things around, the chips simply stop showing; Linian never changes your pages on its own. Tested with SilverBullet 3.0.1 in desktop Chrome; mobile is not tested yet.

## Install

1. Run **Library: Install** and enter
   ```
   github:dotMavriQ/silverbullet-linian/Library/dotmavriq/Linian.md
   ```
2. Run **System: Reload**.
3. Run **Linian: Workspaces** and add a Linear personal API key: in Linear, go to Settings → Account → Security & access → Personal API keys. Read access is enough. Add one key per workspace and give each a label, for example *Personal* and *Work*.

**Keys stay on the device.** They are kept in the browser's local storage, never written to your space and never synced, so add them again on each device. Any script running in your space can read the browser's storage, though, so only install space scripts you trust.

## Use

| You write | You get |
| --- | --- |
| `[ENG-123]` | a chip with priority, identifier, status colour and assignee avatar |
| `[L_ENG-123]` | the issue's title instead |

* **Click** a chip for a preview card: status, title, team, assignee, priority, labels, project, description and comments.
* **Ctrl/Cmd-click** or **middle-click** opens the issue in Linear.
* **Edit** a chip by putting the cursor on it: it turns back into text.
* Chips work in tables too. Linian leaves code, links like `[ENG-123](https://…)` and wikilinks alone.
* Only team keys from your workspaces become chips, and only in uppercase, as Linear writes them.

## Your issues stay yours

* **Device cache.** Every issue Linian loads is cached on the device, so chips, tooltips and cards work offline.
* **Synced copy.** With *Keep a synced copy* on (per key, on by default), issues also go into one JSON file per Linear workspace, in `Library/Linian/`. The file syncs to all your devices, including ones without a key, and keeps SilverBullet's version history. It is never trimmed, so your issues stay readable after a key stops working, for example when you leave a job. It holds descriptions, labels, project and comments.
* **Freeze.** **Linian: Freeze issues on this page** turns the chips on a page into plain links with title and status (`[ENG-123 · Fix login redirect · Done](https://linear.app/…)`), readable anywhere and forever. One undo brings the chips back.

Chips never go grey and never lose information. When something is off, a small mark says what:

| Mark | Meaning |
| --- | --- |
| 🗑 | The issue is in Linear's trash and can still be restored there. |
| ✖ | The issue was deleted in Linear. The chip and card show the last saved version. |
| ↻ | Linear hasn't confirmed the issue for more than 7 days although your key works, for example after a long time offline. |

Archived issues need no mark. Issues moved to another team show their new number, and your text stays as you wrote it. Deleted and trashed issues are checked again at most once a day for 7 days, then left alone for good. If a key stops working, its issues keep showing as they were, and the card says when they were last synced.

## Gentle on Linear's API

Linian doesn't poll.

* It only asks about issues you have on screen, and only when the saved copy is older than the refresh time (6 hours by default).
* For issues it already knows, it sends one small question per workspace: *which of these changed, moved, went to the trash or disappeared?* Only the issues that changed are then loaded in full.
* A page whose issues are all up to date costs no requests at all.
* At most 30 requests a minute per key. When Linear asks it to slow down, it waits as long as asked.
* Open tabs share what they load, and Linian checks again when the device comes back online.

## Commands

* **Linian: Workspaces**: add, test and remove keys, and switch the synced copy on or off per key
* **Linian: Refresh issues**: check the issues on this page now
* **Linian: Freeze issues on this page**: replace the chips with plain links (undoable)
* **Linian: Clear cache**: forget the issues cached on this device (the synced copy stays)

## Settings

Find these under *Linian* in the Configuration tab, or set them with `config.set`:

| Setting | Default | |
| --- | --- | --- |
| `linianPriorityIcons` | `true` | priority icon on chips |
| `linianAvatars` | `true` | assignee avatar on chips |
| `linianBackgroundRefresh` | `true` | refresh saved issues in the background |
| `linianRefreshHours` | `6` | hours before a saved issue is checked again |
| `linianMaxCachedIssues` | `1000` | issues kept in each device's cache (the synced copy keeps all) |
| `linianSnapshotFolder` | `Library/Linian` | folder for the synced copies |

## Synced copy format

`Library/Linian/<workspace-url-key>.json`:

```json
{
	"format": "linian-snapshot",
	"version": 1,
	"workspace": { "name": "Acme", "urlKey": "acme" },
	"issues": {
		"ENG-123": {
			"identifier": "ENG-123",
			"title": "…",
			"state": { "name": "Done", "color": "#5e6ad2", "type": "completed" },
			"comments": [],
			"linian": { "confirmedAt": "…", "checkedAt": "…", "gone": "deleted", "goneAt": "…" },
			"savedAt": "…"
		}
	}
}
```

Issues are stored by the identifier you wrote. `linian.gone` only appears for trashed or deleted issues. When two devices write the file, the newest version of each issue wins and nothing is dropped.

## Known limitations

* Linian relies on SilverBullet's editor internals (CodeMirror) and on its client object, so it can break with a SilverBullet update. It is built to fail quietly.
* Linian only reads from Linear: it doesn't create, change or comment on issues.
* Images in issue descriptions show as links, because Linear's uploads need a login.
* Up to 50 comments per issue are kept.

## Licence

MIT, see [LICENSE](LICENSE).
