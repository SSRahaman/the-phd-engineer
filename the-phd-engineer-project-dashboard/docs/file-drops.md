# File drops

Use `src/components/ui/useFileDrop.ts` on an upload surface. Spread its handlers on the target, add `is-over` when active, and retain the labelled picker for touch and keyboard use. The hook only consumes file transfers. Dragging text, links or board cards stays with the original control. Moving across a target’s child controls keeps its highlight.

| Target | Upload path | Review check |
| --- | --- | --- |
| Drive | `DriveManager.upload` | Drop two files into the current folder and check both names. |
| Project files | `AssetsTab.upload` | Drop a supported asset and check the selected folder and app. |
| Settings → Resources | `IconArtwork.upload` | Open a Google Cloud product. One SVG updates its artwork. Multiple files or an incompatible file leave it unchanged. The server validates and sanitizes the SVG. |
| Skills | `AddSkill` and `collectDropped` | Drop a folder containing a nested file, then a ZIP. Confirm preview counts before adding. |

The browser releases directory entries when the drop handler returns. Skills must collect those entries immediately. Other upload areas accept ordinary files and reject folders to avoid creating empty files or losing subfolders. Validation, permissions, storage, overwrite behaviour and upload limits remain with each feature. A busy target consumes file drops without starting another operation.
