# Markdown Viewer + Reader

A static browser app for loading many Markdown files or full folders, reading them in one continuous view, and listening with synced browser speech.

## Features

- Runs as plain `index.html` + `styles.css` + browser modules under `src/`
- Works with Live Server or any simple local static server
- Imports loose `.md` / `.markdown` files and recursive folder selections
- Groups imported content by folder path and sorts files alphabetically
- Highlights the active spoken block and scrolls it into view
- Uses browser speech synthesis, preferring Google voices when Chrome exposes them
- Supports play, pause, stop, next line, next section, skip ahead, voice selection, and speed control
- Includes light and dark mode plus estimated total and remaining reading time

## Running Locally

1. Open this folder in VS Code.
2. Start **Live Server** on `index.html`.
3. Open the app in desktop Chrome or Edge.

## Notes

- Folder import relies on the browser's `webkitdirectory` support, which is best in Chrome and Edge.
- Speech uses the browser's built-in voices, so the exact voice list depends on your machine and browser.
