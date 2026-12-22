"""Command line entry point."""
import argparse
import sys
import webbrowser
from pathlib import Path

from .server import make_server


def main():
    ap = argparse.ArgumentParser(
        prog="peek", description="Preview files in your browser, with live reload.")
    ap.add_argument("target", nargs="?", default=".", help="file or folder (default: .)")
    ap.add_argument("-p", "--port", type=int, default=0, help="port (default: any free one)")
    ap.add_argument("-n", "--no-open", action="store_true", help="only print the URL")
    ap.add_argument("-a", "--all", action="store_true",
                    help="also list git-ignored files and dependency folders")
    ap.add_argument("-c", "--changes", action="store_true", help="open on the git changes")
    ap.add_argument("--trust", action="store_true",
                    help="run HTML files unsandboxed (only for your own files)")
    args = ap.parse_args()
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
        server.server_close()
