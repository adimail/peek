# peek

Preview any file from your terminal, in your browser, with live reload. Then send it
to your phone or another computer with a QR code.

![peek previewing a Markdown file](docs/screenshot.png)

## Install

```sh
pipx install git+https://github.com/adimail/peek.git
```

## Use

```sh
peek .                # a folder: files on the left, preview on the right
peek README.md        # one file
peek -c .             # open on the uncommitted git changes
peek -a .             # include git-ignored files and dependency folders
peek -n -p 8000 docs  # fixed port, don't open a browser
```

| Key | Does |
|-----|------|
| `⌘/Ctrl K` | Open a file by name |
| `⌘/Ctrl B` | Show or hide the sidebar |
| `/` | Filter the tree |
| `↑` `↓` | Move through files and preview them |
| `S` | Share what is open |
| `?` | All shortcuts |

Right-click a file or folder for more. Alt-click a folder to open everything in it.
**Aa** in the toolbar sets the theme, reading font, text size and page width.

## Share

![The share dialog, with a QR code and nearby computers](docs/share.png)

Press **Share** on any file or folder. Everyone needs to be on the same network.

- **Phone:** scan the QR code. It opens the preview, with a download button.
- **Any computer:** open the link in a browser. Folders download as one zip.
- **A computer with peek:** turn on **Receive** there, and it appears in the dialog.
  Press **Send**, they accept, and the files go straight to their Downloads folder.

From the terminal:

```sh
peek share photos     # QR code and link
peek get LINK         # download from another peek
peek receive          # let nearby computers send files here
```

Between two peeks, files travel over several connections at once, straight from disk,
and pick up again if the connection drops. On one machine that reaches about 1 GB/s, so
your network sets the pace. Use a cable or fast Wi-Fi for large files.

## What it shows

| Files | Preview |
|-------|---------|
| Markdown | Mermaid, alerts, footnotes, task lists (no math) |
| Code, text, logs | Highlighted up to 2 MB; larger files stream in as you scroll |
| CSV, TSV | Table that loads as you scroll |
| JSON, notebooks | Collapsible tree, cells with outputs |
| Images, video, audio | Zoom and pan, full player |
| STL, OBJ, GLB, glTF, PLY, 3MF | 3D viewer (no Draco or KTX2) |
| DOCX, XLSX, PDF, HTML, fonts, archives | Read-only view |

In Markdown you can copy a code block, a table (pastes into spreadsheets), a
diagram's source, a whole section as Markdown, or inline code with a click.

## Safety

The preview listens only on your machine, at a random URL. Scripts in Markdown never run.
HTML files run sandboxed; use `--trust` for your own pages that need storage or
modules. Git is only ever read.

Sharing opens a second port to your network, for the shared items only, until you stop
sharing or quit. Anyone there with the link can download them. Transfers are not
encrypted, so avoid sharing private files on public Wi-Fi. `.env`, `.git`, `.ssh` and
git-ignored files in a folder are never included, and nobody can send you anything
unless you turn on Receive and accept it.

## Develop

The server is Python (`src/peek`), the interface is React and Vite (`frontend`).
The built interface is committed, so installing never needs Node.

```sh
pip install -e .
python -m unittest discover tests
cd frontend && npm install && npm run build   # or: npm run dev, to rebuild on save
```

## License

[MIT](LICENSE). Bundled fonts and libraries keep their own licenses, in
[`src/peek/static/vendor`](src/peek/static/vendor).
