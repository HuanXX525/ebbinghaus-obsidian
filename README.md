# Ebbinghaus Review Assistant

Scan headings in your notes as knowledge points and review them following the Ebbinghaus forgetting curve (1, 2, 4, 7, 15 days).

## Features

- **Heading-based knowledge points**: Scan selected folders for headings at a configurable level (e.g., `##`) and treat each as a review item.
- **Ebbinghaus schedule**: Automatically schedule reviews at 1, 2, 4, 7, and 15 days after first seen.
- **Smart rename detection**: When you rename a heading, the plugin detects it and syncs the record automatically.
- **Review sidebar**: A dedicated panel showing due items, future plan, and mastered items with pagination.
- **Import/Export**: Backup and restore your review data via JSON files.
- **Mobile compatible**: Works on Obsidian Mobile.

## Installation

### From Community Plugins (after approval)

1. Open Settings > Community Plugins
2. Search for "Ebbinghaus Review Assistant"
3. Install and enable

### Manual Installation

1. Download `main.js`, `manifest.json`, and `styles.css` from the latest release
2. Create a folder `.obsidian/plugins/ebbinghaus/` in your vault
3. Copy the three files into that folder
4. Reload Obsidian and enable the plugin in Settings > Community Plugins

## Usage

1. Open the sidebar panel by clicking the book-marked icon in the ribbon, or use the command palette.
2. Configure target folders/files in Settings.
3. The plugin scans headings (default: `##`) in scope and creates review records.
4. Due items appear in "Today's Review" with overdue indicators.
5. Click "Complete Review" to advance to the next stage.
6. After completing all 5 stages, the item moves to "Mastered".

## Settings

| Setting | Description |
|---|---|
| Target folders | Folders to scan recursively for headings |
| Target files | Specific files to scan |
| Heading level | Which heading level to capture (default: `##`) |
| Review intervals | Days between stages (default: 1, 2, 4, 7, 15) |
| Notify on load | Show a notification when the plugin loads if there are due items |

## Data

Review data is stored in `.obsidian/plugins/ebbinghaus/data.json`. You can export/import this via the plugin settings for backup or migration.

## License

MIT
