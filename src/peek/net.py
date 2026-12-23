"""This computer's name and addresses on the local network."""
import os
import re
import socket
import subprocess

# Virtual machines, containers and VPNs: a phone on the Wi-Fi cannot reach these.
VIRTUAL = re.compile(r"^(lo|utun|tun|tap|docker|br-|bridge|veth|vmnet|vboxnet|awdl|llw|ap\d|zt|wg|tailscale)")


def printable(text, length=60):
    """Text from another computer, without codes that a terminal would obey."""
    return "".join(c if c.isprintable() else "?" for c in text[:length])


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
