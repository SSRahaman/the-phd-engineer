# File drops

Use `src/components/ui/useFileDrop.ts` on an upload surface. Spread its handlers on the target, add `is-over` when active, and retain the labelled picker for touch and keyboard use. The hook only consumes file transfers. Dragging text, links or board cards stays with the original control. Moving across a target’s child controls keeps its highlight.

Board cards are no file drops: dnd-kit moves them, with the mouse, a pen or the keyboard. The pointer decides the lane, and the nearest card only the place in it. The rules and their tests are in [Board totals](board.md#which-lane-and-which-place-a-dragged-card-gets).

| Target | Upload path | Review check |
| --- | --- | --- |
| Drive | `DriveManager.upload` | Check blank space in All files and inside an empty folder. Drop on a folder tile, a list row and Upload. Check each file lands in the indicated folder once. Drop a file whose name is taken there, and check **Replace**, **Keep both** and **Cancel**. |
| Project files | `AssetsTab.upload` | Drop a supported asset and check the selected folder and app. Then drop one whose name is taken. |
| Settings → Resources | `IconArtwork.upload` | Open a Google Cloud product. One SVG updates its artwork. Multiple files or an incompatible file leave it unchanged. The server validates and sanitizes the SVG. |
| Markdown | `useImageDrop` → `uploadImage` | Drop two pictures in Write or Side by side, try the picker, and save. Preview alone is read-only. |
| Documents and rich text | `useImageDrop` → `uploadImage` | Drop an image, paste two together, then drop two together. Check all five images survive saving. Save while one is still on its way: a message says that it has to be inserted again. |
| Skills | `AddSkill` and `collectDropped` | Drop a folder containing a nested file, then a ZIP. Confirm preview counts before adding. |

The browser releases directory entries when the drop handler returns. Skills must collect those entries immediately. Other upload areas accept ordinary files and reject folders to avoid creating empty files or losing subfolders. Validation, permissions, storage and upload limits remain with each feature. Drive and Project files share `useUpload`, which asks before a file takes the place of another one ([Files](../../phd%20documentation/dev%20documentation/Files.md#a-storage-name-holds-one-version-of-one-file)). A busy target consumes file drops without starting another operation. Drive and Project files keep them: the next selection waits until the one before is finished.

An editor captures file events on its frame before Tiptap sees them. Keep text drags with the editor. Use `uploadImage` for all three sources (`drop`, `paste` and `pick`) so the project’s Files list shows the correct origin. Insert block images after an existing image selection because Tiptap selects newly added images. Recheck editor liveness after each upload.

Drive uses one drop target that fills the workspace below any reminder. The innermost `data-drive-folder` determines the destination in grid and list views. Resolve it from the actual drop event even if the last highlighted item differs. Ignore portalled dialogs, and avoid browser globals when rendering on the server. The receipt stays inside the drop area to leave Upload accessible.
