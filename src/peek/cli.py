"""Command line entry point."""
import argparse
import os
import sys
import time
import webbrowser
from pathlib import Path

COMMANDS = {"share": "share_command", "get": "get_command", "receive": "receive_command"}
MORE = """sharing on your network:
  peek share PATH     show a QR code and link for a file or folder
  peek get LINK       download what another peek shares, as fast as the network allows
  peek receive [DIR]  let nearby computers send files here (asks first)
"""


def main():
    args = sys.argv[1:]
    # A folder that happens to be called "share" still opens.
    if args and args[0] in COMMANDS and not (len(args) == 1 and Path(args[0]).exists()):
        try:
            return globals()[COMMANDS[args[0]]](args[1:])
        except KeyboardInterrupt:
            return print()
    preview_command(args)


def preview_command(args):
    from .server import make_server

    ap = argparse.ArgumentParser(
        prog="peek", description="Preview files in your browser, with live reload.",
        epilog=MORE, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("target", nargs="?", default=".", help="file or folder (default: .)")
    ap.add_argument("-p", "--port", type=int, default=0, help="port (default: any free one)")
    ap.add_argument("-n", "--no-open", action="store_true", help="only print the URL")
    ap.add_argument("-a", "--all", action="store_true",
                    help="also list git-ignored files and dependency folders")
    ap.add_argument("-c", "--changes", action="store_true", help="open on the git changes")
    ap.add_argument("--trust", action="store_true",
                    help="run HTML files unsandboxed (only for your own files)")
    args = ap.parse_args(args)
    if not Path(args.target).exists():
        sys.exit(f"peek: no such file or folder: {args.target}")
    try:
        server, url = make_server(args.target, args.port, args.trust, args.all,
                                  args.changes)
    except OSError as e:
        sys.exit(f"peek: could not start on port {args.port}: {e.strerror}")
    print(f"Previewing at {url}\nPress Ctrl+C to stop.", flush=True)
    if not args.no_open:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print()
    finally:
        server.RequestHandlerClass.hub.close()
        server.server_close()


def _line(verb, title, done, total, speed):
    from .media import human
    percent = f"{done / total:4.0%}" if total else "100%"
    text = f"{verb} {title[:40]}  {percent}  {human(done)}  {human(speed)}/s"
    print(f"\r\033[K{text}" if sys.stdout.isatty() else text, end="", flush=True)


def share_command(args):
    from .media import human
    from .share import Hub

    ap = argparse.ArgumentParser(prog="peek share", description="Share a file or folder on your network.")
    ap.add_argument("path")
    ap.add_argument("-a", "--all", action="store_true", help="include git-ignored files")
    args = ap.parse_args(args)
    path = Path(args.path).resolve()
    if not path.exists():
        sys.exit(f"peek: no such file or folder: {args.path}")
    hub = Hub(args.all)
    share = hub.start_share(path)
    links, info = hub.links(share), hub.share_info(share)
    if not links:
        sys.exit("peek: this computer is not connected to a network")
    import segno
    if sys.stdout.isatty():
        segno.make(links[0]["url"], error="m", micro=False).terminal(compact=True, border=2)
    print(f"{info['name']}: {info['count']:,} file{'' if info['count'] == 1 else 's'}, {human(info['size'])}\n")
    print(f"  Phone or browser   {links[0]['url']}")
    for link in links[1:]:
        print(f"                     {link['url']}")
    print(f"  Another peek       peek get {links[0]['url']}\n\n"
          "Anyone on your network with this link can download it. Press Ctrl+C to stop.", flush=True)
    seen = set()
    try:
        while True:
            time.sleep(0.25)
            for t in reversed(hub.state()["transfers"]):
                if t["id"] in seen:
                    continue
                _line(f"{t['device']}:", t["title"], t["done"], t["total"], t["speed"])
                if t["status"] not in ("running", "waiting"):
                    seen.add(t["id"])
                    print(f"  {t['status']}", flush=True)
    finally:
        hub.close()


def _follow(download):
    """Shows progress until the download ends. True if it worked."""
    while download.status in ("starting", "running"):
        time.sleep(0.1)
        if sys.stdout.isatty() and download.status == "running":
            p = download.progress
            _line("Receiving", download.title, p.done, p.total, p.speed())
    p = download.progress
    if download.status == "done":
        _line("Received", download.title, p.done, p.total, p.speed())
        print(f"\nSaved to {download.path}", flush=True)
        return True
    print(f"\npeek: {download.error or download.status}", file=sys.stderr)
    return False


def get_command(args):
    import threading

    from . import net
    from .receive import Download

    ap = argparse.ArgumentParser(prog="peek get", description="Download what another peek shares.")
    ap.add_argument("link")
    ap.add_argument("folder", nargs="?", default=".", help="where to save it (default: here)")
    args = ap.parse_args(args)
    try:
        download = Download(args.link, args.folder, net.computer_name())
    except ValueError as e:
        sys.exit(f"peek: {e}")
    thread = threading.Thread(target=download.run)
    thread.start()
    try:
        ok = _follow(download)
    except KeyboardInterrupt:
        download.cancel()
        thread.join()
        sys.exit("\npeek: cancelled")
    thread.join()
    if not ok:
        sys.exit(1)


def receive_command(args):
    from .media import human
    from .share import Hub

    ap = argparse.ArgumentParser(prog="peek receive", description="Let nearby computers send files here.")
    ap.add_argument("folder", nargs="?", help="where to save them (default: Downloads)")
    args = ap.parse_args(args)
    hub = Hub()
    if args.folder:
        hub.folder = Path(args.folder).resolve()
    try:
        hub.set_visible(True)
    except OSError as e:
        sys.exit(f"peek: could not listen on the network: {e.strerror}")
    print(f"Visible nearby as {hub.name}. Files go to {hub.folder}.\nPress Ctrl+C to stop.", flush=True)
    try:
        while True:
            time.sleep(0.2)
            for offer in hub.state()["offers"]:
                files = f"{offer['count']:,} files, " if offer["folder"] else ""
                # Names come from the other computer, so keep control characters out of the terminal.
                clean = lambda s: "".join(c if c.isprintable() else "?" for c in s)
                question = (f"\n{clean(offer['device'])} ({offer['ip']}) wants to send "
                            f"{clean(offer['title'])} ({files}{human(offer['size'])}). Accept? [y/N] ")
                try:
                    accept = input(question).strip().lower() in ("y", "yes")
                    download = hub.answer(offer["id"], accept)
                except (ValueError, EOFError):
                    print("The offer has ended.")
                    continue
                if download:
                    _follow(download)
    finally:
        hub.close()


if os.name == "nt":  # lets the terminal understand the codes above
    os.system("")
