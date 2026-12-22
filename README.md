# peek

Preview any file from your terminal. [Website and film](https://adimail.github.io/peek/)

![peek previewing a Markdown file](docs/screenshot.png)

```sh
pipx install git+https://github.com/adimail/peek.git
```

## Use

```sh
peek .              # a folder
peek README.md      # one file
peek -c .           # your uncommitted git changes
peek share photos   # QR code and link
peek get LINK       # download what someone else is sharing
```

It opens in your browser and updates when you save. Press `?` there for the shortcuts.

Shows Markdown, code, logs, CSV, JSON, notebooks, images, video, sound, PDF, Word, Excel
and 3D models. Files over 2 MB stream in as you scroll.

## Share

Press **Share** on a file or folder, then scan the code with your phone or open the link on
another computer. Both need to be on the same network.

Previews are only for your own machine. Sharing covers just what you picked, until you stop
it. `.env`, `.git` and git-ignored files in a folder are never included. Anyone on the network
with the link can download what you share, and transfers are not encrypted, so
don't share private files on public Wi-Fi.

## Develop

```sh
pip install -e . && python -m unittest discover tests
cd frontend && npm install && npm run dev
```

[MIT](LICENSE). Bundled fonts and libraries keep [their own licenses](src/peek/static/vendor).
