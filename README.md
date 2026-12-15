# Tratto web

Read and write [Tratto](https://github.com/vito-marcode) handwritten notes in the browser (Mac, PC, tablet).
Static app: it talks straight to your Google Drive (folder "Tratto", `drive.file` permission only).
No server. Edits not yet on Drive (offline, expired sign-in, tab closed mid-save) are kept in the
browser (IndexedDB) and sent at the next chance.

- `render.js`: draws notes exactly like the Android app.
- `drive.js`: Google sign-in and Drive REST.
- `sync.js`: how a note is merged with its Drive copy (same rules as the Android app's `NoteMerge.kt`):
  deletions travel as tombstones (`del` in the note file), so no copy is ever "in conflict" and a
  copy that lacks a stroke never deletes it.
- `app.js`: note list and editor.
- `config.js`: OAuth client id (Web application) of the Google Cloud project.


Tests: `node test/merge.test.mjs` runs the merge cases in `test/merge-cases.json`, shared with the
Android app's unit test. `test/run-harness.sh` runs the whole app in headless Chrome against an
in-memory Drive (synthetic notes): sync, merges, offline, expired sign-in. Run `./bump.sh` before committing.
