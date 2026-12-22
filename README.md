# peek

Preview files from your terminal, in your browser, with live reload.

## Install

    pipx install .        # run inside this folder

## Use

    peek .                # file tree on the left, preview on the right
    peek README.md        # one file, no tree
    peek -c .             # open on the uncommitted git changes
    peek -a .             # include git-ignored files and dependency folders
    peek -n -p 8000 docs  # fixed port, don't open a browser

| Key        | Does                  |
|------------|-----------------------|
| `Ctrl/⌘ B` | Show or hide the tree |
| `/`        | Filter files          |

| Files | Preview |
|-------|---------|
| Markdown | GitHub style, Mermaid, alerts, footnotes, task lists (no math yet) |
| Video, audio | Custom player: seek, speed, loop, picture in picture, full screen |
| STL, OBJ, GLB, glTF, PLY, 3MF | 3D viewer: orbit, wireframe, grid, rotate |
| Images | Zoom and pan |
| DOCX, XLSX | Read-only rendering (simplified layout) |
| JSON, notebooks, CSV | Collapsible tree, cells with outputs, tables |
| Zip and tar | List of contents |
| Fonts | Specimen |
| HTML, PDF | Shown by the browser |
| Code and text | Syntax highlighting |
| Anything else | Size and first bytes |

Player keys: `space` play, `←`/`→` skip, `↑`/`↓` volume, `m` mute, `l` loop,
`f` full screen, `i` picture in picture. Video formats are limited to what your
browser can decode. Draco or KTX2 compressed glTF is not supported.

## Git changes

In a git repository, the tree marks changed files (M, A, D, R, U for untracked),
the **Changes** tab lists them with their diffs against the last commit, and a
changed file has a **Preview / Diff** switch. It only reads; it never stages or commits.

## Notes

- Git-ignored files are left out of the tree when the folder is in a git repository.
- Listens only on your own machine, and each run uses a random URL.
- Scripts inside Markdown never run. HTML files run sandboxed; if a page needs
  localStorage, fetch or ES modules, use `--trust` (your own files only).
- Because each run uses a new port, sidebar width is remembered between runs only
  with a fixed `-p` port.

## Layout

    src/peek/cli.py      command line
    src/peek/server.py   local web server and security rules
    src/peek/render.py   one function per file type
    src/peek/tree.py     file tree and ignore rules
    src/peek/git.py      read-only git queries
    src/peek/diffview.py diff pages
    src/peek/static/     page templates, styles, scripts

## Test

    pip install -e . && python -m unittest discover tests

Bundles [github-markdown-css](https://github.com/sindresorhus/github-markdown-css)
, [Mermaid](https://mermaid.js.org) and
[three.js](https://threejs.org) (all MIT) so it works offline. To rebuild the 3D
viewer: `cd frontend && npm install && npm run build`.
