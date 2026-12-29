# Middle-click close

Close bb tabs with a middle-click, the same way browser tabs work.

The plugin does not patch the app. It registers a document-level
`mousedown` / `auxclick` listener (`button === 1`) and clicks the host
control that already does the job:

- Tab chips → `[data-tab-pill-close]`
- Thread info → "Hide right panel"
- Split pane titles → that pane's "Close pane" button

Pinned tabs and any tab the host already refuses to close have no
enabled close button, so they stay open. The last remaining pane has
no Close pane button, so a title middle-click there is a no-op.
Middle-clicking the chat body does not close the pane.

Works for terminal tabs and other panel/file tabs that use the shared
tab chip.

Middle-clicking the Thread info button (the default right-panel view)
clicks the host's existing "Hide right panel" control, so the whole
side panel collapses. That tab has no close button of its own.

## Install

```
cd ~/.bb/local-plugins/bb-plugin-middle-click-close
npm install --include=dev
bb plugin install . --yes
```

Reload after edits (no full app restart):

```
bb plugin reload middle-click-close
```

## Verify

1. Open a second terminal tab (or any extra file/panel tab).
2. Middle-click the tab chip (scroll-wheel click).
3. The tab should close. A pinned tab, or the last tab the host keeps,
   should stay open.
4. With two or more split views, middle-click a pane title. That split
   should close.
