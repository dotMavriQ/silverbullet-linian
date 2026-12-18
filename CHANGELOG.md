# Changelog

## 0.1.0-alpha (2026-12-18)

First public version.

- `[TEAM-123]` chips with priority, status colour and assignee; `[L_TEAM-123]` shows the title
- Preview card with description, labels, project and comments; Ctrl/middle-click opens Linear
- Several Linear workspaces; API keys kept per device, never in the space
- Device cache (works offline) plus an optional synced copy per workspace in `Library/Linian/`, never trimmed
- Marks for trashed (🗑), deleted (✖) and long-unconfirmed (↻) issues; moved issues show their new number
- Small status queries instead of polling, a request budget per key, Retry-After handling, tabs sharing results
- Chips in tables
- Commands: Workspaces, Refresh issues, Freeze issues on this page, Clear cache
