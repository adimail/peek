"""This computer's place on the local network, and finding other peeks there."""
import json
import os
import re
import secrets
import selectors
import socket
import subprocess
import threading
import time

GROUP, PORT = "239.255.47.47", 47474
# Virtual machines, containers and VPNs: a phone on the Wi-Fi cannot reach these.
VIRTUAL = re.compile(r"^(lo|utun|tun|tap|docker|br-|bridge|veth|vmnet|vboxnet|awdl|llw|ap\d|zt|wg|tailscale)")


def computer_name():
    return re.sub(r"\.(local|lan|home)$", "", socket.gethostname()) or "Computer"


def _from_tools():
    for command in (["ip", "-4", "-o", "addr"], ["ifconfig"]):
        try:
            text = subprocess.run(command, capture_output=True, timeout=3, check=True).stdout.decode()
        except (OSError, subprocess.SubprocessError, ValueError):
            continue
        name, found = "", []
        for line in text.splitlines():
            head = re.match(r"^(?:\d+:\s+)?([\w.@-]+):?\s", line)
            if head:
                name = head[1]
            address = re.search(r"\binet (?:addr:)?(\d+\.\d+\.\d+\.\d+)", line)
            if address and not VIRTUAL.match(name):
                found.append(address[1])
        return found
    return []


def _default_route():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("192.0.2.1", 9))  # sends nothing, only picks a route
            return [s.getsockname()[0]]
        except OSError:
            return []


def addresses():
    """IPv4 addresses other devices can use, the likeliest first."""
    if os.environ.get("PEEK_ADDRESS"):
        return [os.environ["PEEK_ADDRESS"]]
    route, found = _default_route(), _from_tools()
    if not found:
        try:
            found = socket.gethostbyname_ex(socket.gethostname())[2]
        except OSError:
            pass
        found += route
    usable = [a for a in dict.fromkeys(found) if not a.startswith(("127.", "169.254.", "0."))]
    return sorted(usable, key=lambda a: (a not in route, not a.startswith(("192.168.", "10.", "172."))))


class Beacon:
    """While visible, answers other peeks that ask who is there."""

    def __init__(self, port, name, ident):
        self.reply = {"peek": 1, "id": ident, "name": name[:60], "port": port}
        self.stopped = False
        self.socket = s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        if hasattr(socket, "SO_REUSEPORT"):  # several peeks can run at once
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
        s.bind(("", PORT))
        s.settimeout(1)
        threading.Thread(target=self._run, daemon=True).start()

    def _join(self, joined):
        for address in set(addresses()) - joined:
            try:
                self.socket.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP,
                                       socket.inet_aton(GROUP) + socket.inet_aton(address))
                joined.add(address)
            except OSError:
                pass

    def _run(self):
        joined, checked = set(), 0.0
        while not self.stopped:
            if time.monotonic() - checked > 20:  # the network may have changed
                self._join(joined)
                checked = time.monotonic()
            try:
                data, sender = self.socket.recvfrom(1024)
                ask = json.loads(data)
                if isinstance(ask, dict) and ask.get("peek") == 1 and isinstance(ask.get("ask"), str):
                    answer = json.dumps({**self.reply, "ask": ask["ask"][:32]})
                    self.socket.sendto(answer.encode(), sender)
            except (OSError, ValueError):
                pass  # nothing arrived, or it was not for us
        self.socket.close()

    def stop(self):
        self.stopped = True


def find(own_id, seconds=0.7):
    """Visible peeks on this network: [{"id", "name", "ip", "port"}]"""
    ask = secrets.token_hex(8)
    message = json.dumps({"peek": 1, "ask": ask}).encode()
    found, sockets, selector = {}, [], selectors.DefaultSelector()
    for address in addresses():
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.bind((address, 0))
            s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
            s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(address))
            s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 1)
            s.setblocking(False)
            selector.register(s, selectors.EVENT_READ)
            sockets.append(s)
        except OSError:
            s.close()

    def shout():
        for s in sockets:
            for target in (GROUP, "255.255.255.255"):  # some routers drop one or the other
                try:
                    s.sendto(message, (target, PORT))
                except OSError:
                    pass

    try:
        began, shouted = time.monotonic(), 0
        while sockets and time.monotonic() - began < seconds:
            if time.monotonic() - began >= shouted * 0.25:
                shout()
                shouted += 1
            for key, _ in selector.select(0.05):
                try:
                    data, (ip, _) = key.fileobj.recvfrom(1024)
                    peer = json.loads(data)
                    if peer["ask"] == ask and peer["id"] != own_id and 0 < int(peer["port"]) < 65536:
                        found[str(peer["id"])[:32]] = {
                            "id": str(peer["id"])[:32], "name": str(peer["name"])[:60],
                            "ip": ip, "port": int(peer["port"])}
                except (OSError, ValueError, KeyError, TypeError):
                    pass
    finally:
        selector.close()
        for s in sockets:
            s.close()
    return sorted(found.values(), key=lambda p: p["name"].lower())
