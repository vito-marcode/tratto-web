# Tratto web

Read and write [Tratto](https://github.com/vito-marcode) handwritten notes in the browser (Mac, PC, tablet).
Static app: it talks straight to your Google Drive (folder "Tratto", `drive.file` permission only).
No server, no data stored here.

- `render.js`: draws notes exactly like the Android app.
- `drive.js`: Google sign-in and Drive REST.
- `app.js`: note list and editor.
- `config.js`: OAuth client id (Web application) of the Google Cloud project.
