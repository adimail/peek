"""Letters, calendars and address cards."""
import base64
import datetime
import email
import email.policy
import re
import struct
from email.utils import parsedate_to_datetime

from .markup import clean, esc, plain, safe_link
from .media import Preview, Unfit, human
from .stream import Stream

MOST_PICTURES = 8_000_000


def _when(value):
    try:
        return f"{parsedate_to_datetime(str(value)):%A, %d %B %Y, %H:%M}"
    except (TypeError, ValueError):
        return str(value or "")


def _letter(heads, web, text, pictures, files, open_=True):
    """One letter. Pictures from the internet are left out: loading them tells the sender that it was read."""
    blocked = []

    def image(attrs):
        src = (attrs.get("src") or "").strip()
        if src.lower().startswith("cid:"):
            return pictures.get(src[4:].strip("<>"), "")
        if re.match(r"data:image/(png|jpeg|gif|webp);base64,", src, re.I):
            return src
        blocked.append(src)
        return ""
    if web:
        body = '<div class="paper">' + "".join(b for b, _ in clean(web, image, styled=True, every=10 ** 9)) + "</div>"
    else:
        body = f'<div class="plain">{plain(text or "")}</div>'
    subject = heads.get("Subject") or "No subject"
    rows = "".join(f"<dt>{k}</dt><dd>{esc(v)}</dd>" for k, v in heads.items() if v and k != "Subject")
    attached = "".join(f"<li>{esc(name)} <small>{human(size)}</small></li>" for name, size in files)
    note = f"<p class=\"empty\">{len(blocked)} picture{'s' * (len(blocked) > 1)} from the internet not loaded, so the sender does not learn that you opened this.</p>" if blocked else ""
    head = f"<header><h1>{esc(subject)}</h1><dl>{rows}</dl>{f'<ul>{attached}</ul>' if attached else ''}{note}</header>"
    return f'<article class="letter">{head}{body}</article>'


def _parts(message):
    pictures, files, room = {}, [], MOST_PICTURES
    chosen = message.get_body(("html", "plain"))
    for part in message.walk():
        if part.is_multipart() or part is chosen:
            continue
        kind, name = part.get_content_type(), part.get_filename()
        data = part.get_payload(decode=True) or b""
        ident = (part.get("Content-ID") or "").strip("<> ")
        if ident and re.fullmatch(r"image/(png|jpe?g|gif|webp)", kind) and len(data) < room:
            room -= len(data)
            pictures[ident] = f"data:{kind};base64,{base64.b64encode(data).decode()}"
        elif name or part.get_content_disposition() == "attachment":
            files.append((name or "Unnamed", len(data)))
    try:
        body = chosen.get_content() if chosen else ""
    except (LookupError, UnicodeError):  # an unknown alphabet
        body = (chosen.get_payload(decode=True) or b"").decode("latin-1")
    is_web = bool(chosen) and chosen.get_content_type() == "text/html"
    heads = {"Subject": str(message.get("Subject", "")), "From": str(message.get("From", "")), "To": str(message.get("To", "")),
             "Cc": str(message.get("Cc", "")), "Date": _when(message.get("Date"))}
    return _letter(heads, body if is_web else "", "" if is_web else body, pictures, files)


def render_eml(ctx):
    data = ctx.path.read_bytes()
    if ctx.ext == "emlx":  # Apple Mail puts a number before
        count, _, rest = data.partition(b"\n")
        data = rest[:int(count)] if count.strip().isdigit() else data
    message = email.message_from_bytes(data, policy=email.policy.default)
    if not message.keys():
        raise Unfit("it is not a letter")
    return Preview(_parts(message))


def render_mbox(ctx):
    with ctx.path.open("rb") as f:
        if f.read(5) != b"From ":
            raise Unfit("it is not a mailbox")

    def letters():
        with ctx.path.open("rb") as f:
            lines = []
            for line in f:
                if line.startswith(b"From ") and lines and not lines[-1].strip():
                    yield b"".join(lines[1:])
                    lines = []
                lines.append(line)
                if len(lines) > 400_000:
                    lines = lines[:1]
            yield b"".join(lines[1:])

    def chunks():
        for data in letters():
            message = email.message_from_bytes(data, policy=email.policy.default)
            title = f"<b>{esc(str(message.get('Subject') or 'No subject'))}</b> <span>{esc(str(message.get('From') or ''))}</span>"
            yield f'<details class="chunk mail"><summary>{title}</summary>{_parts(message)}</details>'
    stream = Stream(chunks())
    return Preview(f'<div class="letters"><div id="stream">{stream.get(0) or ""}</div></div>', "doc", stream)


def render_msg(ctx):
    """Outlook's own format."""
    from .office import Compound
    file = Compound(ctx.path)

    def text(folder, tag):
        wide = file.read(f"{folder}__substg1.0_{tag}001F")
        return wide.decode("utf-16-le", "replace") if wide else file.read(f"{folder}__substg1.0_{tag}001E").decode("cp1252", "replace")
    if not any(name.startswith("__substg1.0_") for name in file.streams):
        raise Unfit("it is not a letter")
    date, props = "", file.read("__properties_version1.0")
    for at in range(32, len(props) - 15, 16):
        if props[at + 2:at + 4] in (b"\x39\x00", b"\x06\x0e") and props[at:at + 2] == b"\x40\x00":
            ticks = struct.unpack("<Q", props[at + 8:at + 16])[0]
            date = f"{datetime.datetime(1601, 1, 1) + datetime.timedelta(microseconds=ticks // 10):%A, %d %B %Y, %H:%M} UTC"
    web = file.read("__substg1.0_10130102")
    coding = (re.search(rb"charset=[\"']?([\w-]+)", web[:3000]) or [b"", b"utf-8"])[1].decode()
    try:
        web = web.decode(coding, "replace")
    except LookupError:
        web = web.decode("utf-8", "replace")
    pictures, files = {}, []
    for folder in sorted({n.split("/")[0] + "/" for n in file.streams if n.startswith("__attach")}):
        data = file.read(f"{folder}__substg1.0_37010102")
        kind = (text(folder, "370E") or "").lower()
        ident = text(folder, "3712")
        if ident and re.fullmatch(r"image/(png|jpe?g|gif|webp)", kind) and len(data) < MOST_PICTURES:
            pictures[ident] = f"data:{kind};base64,{base64.b64encode(data).decode()}"
        else:
            files.append((text(folder, "3707") or text(folder, "3704") or "Unnamed", len(data)))
    sender = " ".join(filter(None, (text("", "0C1A"), f"<{text('', '5D01') or text('', '0C1F')}>")))
    heads = {"Subject": text("", "0037"), "From": sender, "To": text("", "0E04"), "Cc": text("", "0E03"), "Date": date}
    return Preview(_letter(heads, web, text("", "1000"), pictures, files))


# ---- Calendars and cards share a way of writing ----

def _lines(ctx):
    """(name, {settings}, value) of each line, with folded lines joined."""
    text = ctx.path.read_text("utf-8-sig", errors="replace").replace("\r\n", "\n")
    text = re.sub(r"=\n(?=[^\n]*)", "", text) if "QUOTED-PRINTABLE" in text.upper() else text
    for line in re.sub(r"\n[ \t]", "", text).split("\n"):
        head, colon, value = _split(line)
        if colon:
            name, *more = head.split(";")
            settings = {k.upper(): v.strip('"') for k, _, v in (m.partition("=") for m in more)}
            if "QUOTED-PRINTABLE" in (settings.get("ENCODING", "").upper(), *settings):
                import quopri
                value = quopri.decodestring(value.encode()).decode(settings.get("CHARSET", "utf-8"), "replace")
            yield name.rpartition(".")[2].upper(), settings, value


def _split(line):
    """At the first colon that is not in quotes."""
    quoted = False
    for i, c in enumerate(line):
        if c == '"':
            quoted = not quoted
        elif c == ":" and not quoted:
            return line[:i], ":", line[i + 1:]
    return line, "", ""


def _text(value):
    return re.sub(r"\\([\\,;nN])", lambda m: "\n" if m[1] in "nN" else m[1], value)


def _date(value, settings):
    """(datetime, whether it is a whole day) or (None, False)"""
    match = re.match(r"(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)?(Z)?)?", value)
    try:
        y, m, d, H, M, _, utc = match.groups()
        when = datetime.datetime(int(y), int(m), int(d), int(H or 0), int(M or 0))
        if utc:
            when = when.replace(tzinfo=datetime.timezone.utc).astimezone().replace(tzinfo=None)
        return when, H is None
    except (AttributeError, ValueError):
        return None, False


def render_ics(ctx):
    events, current, inside = [], None, []
    calendar = ""
    for name, settings, value in _lines(ctx):
        if name == "BEGIN":
            inside.append(value.upper())
            if inside[-1] in ("VEVENT", "VTODO"):
                current = {"kind": inside[-1]}
        elif name == "END":
            if inside and inside[-1] in ("VEVENT", "VTODO") and current:
                events.append(current)
                current = None
            inside = inside[:-1]
        elif current is not None and inside[-1] in ("VEVENT", "VTODO"):
            current.setdefault(name, (value, settings))
        elif name == "X-WR-CALNAME":
            calendar = _text(value)
    if not events:
        raise Unfit("it holds no events")
    for e in events:
        start = e.get("DTSTART") or e.get("DUE")
        e["when"], e["day"] = _date(*start) if start else (None, False)
    events.sort(key=lambda e: e["when"] or datetime.datetime.max)

    def chunks():
        month = None
        for i in range(0, len(events), 40):
            out = []
            for e in events[i:i + 40]:
                when = e["when"]
                name = f"{when:%B %Y}" if when else "No date"
                if name != month:
                    month = name
                    out.append(f"<h2>{name}</h2>")
                until, _ = _date(*e["DTEND"]) if "DTEND" in e else (None, False)
                times = "All day" if e["day"] else (f"{when:%H:%M}" if when else "") + (f" to {until:%H:%M}" if until and when else "")
                if e["day"] and until and when and (until - when).days > 1:
                    times = f"Until {until - datetime.timedelta(days=1):%d %B}"
                if "RRULE" in e:
                    times += ", " + {"DAILY": "every day", "WEEKLY": "every week", "MONTHLY": "every month", "YEARLY": "every year"}.get(
                        (re.search(r"FREQ=(\w+)", e["RRULE"][0]) or ["", ""])[1], "repeats")
                more = "".join(f"<p>{plain(_text(e[k][0]))}</p>" for k in ("LOCATION", "DESCRIPTION") if k in e and e[k][0].strip())
                day = f"<time><b>{when.day}</b>{when:%a}</time>" if when else "<time></time>"
                out.append(f'<div class="event">{day}<div><b>{esc(_text(e.get("SUMMARY", ("Untitled",))[0]))}</b><small>{times}</small>{more}</div></div>')
            yield f'<div class="part" style="--n:{len(out) * 3}">{"".join(out)}</div>'
    stream = Stream(chunks())
    title = f"<h1>{esc(calendar)}</h1>" if calendar else ""
    return Preview(f'<article class="markdown-body agenda">{title}<p class="empty">{len(events):,} event{"s" * (len(events) > 1)}</p><div id="stream">{stream.get(0)}</div></article>', "doc", stream)


def render_vcf(ctx):
    cards, card = [], None
    for name, settings, value in _lines(ctx):
        if name == "BEGIN":
            card = []
        elif name == "END" and card is not None:
            cards.append(card)
            card = None
        elif card is not None:
            card.append((name, settings, value))
    if not cards:
        raise Unfit("it holds no cards")
    kinds = {"TEL": "Phone", "EMAIL": "Email", "ADR": "Address", "ORG": "Company", "TITLE": "Job", "URL": "Website", "BDAY": "Birthday", "NOTE": "Note"}

    def draw(card):
        get = lambda key: next((v for n, _, v in card if n == key), "")
        name = _text(get("FN")) or " ".join(p for p in reversed(_text(get("N")).split(";")[:2]) if p) or "No name"
        photo = next(((s, v) for n, s, v in card if n == "PHOTO"), None)
        data = re.sub(r"^data:[^,]*,|\s", "", photo[1]) if photo and not photo[1].startswith("http") else ""
        picture = f'<img src="data:image/{"png" if data.startswith("iVBOR") else "jpeg"};base64,{data}" alt="">' if re.fullmatch(r"[A-Za-z0-9+/=]{40,}", data) else (
            f'<i>{esc("".join(w[0] for w in name.split()[:2]).upper())}</i>')
        rows = []
        for n, s, v in card:
            if n not in kinds or not v.strip(" ;"):
                continue
            shown = ", ".join(p.strip() for p in _text(v).split(";") if p.strip()) if n in ("ADR", "ORG") else _text(v)
            url = safe_link(v) if n == "URL" else safe_link("mailto:" + v) if n == "EMAIL" else ""
            rows.append(f"<dt>{kinds[n]}</dt><dd>{f'<a href={chr(34)}{url}{chr(34)}>{esc(shown)}</a>' if url else esc(shown)}</dd>")
        return f'<section class="person">{picture}<div><b>{esc(name)}</b><dl>{"".join(rows)}</dl></div></section>'
    stream = Stream(f'<div class="part people" style="--n:{len(cards[i:i + 30]) * 4}">{"".join(map(draw, cards[i:i + 30]))}</div>' for i in range(0, len(cards), 30))
    return Preview(f'<article class="markdown-body"><p class="empty">{len(cards):,} contact{"s" * (len(cards) > 1)}</p><div id="stream">{stream.get(0)}</div></article>', "doc", stream)
