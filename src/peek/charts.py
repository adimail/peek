"""Charts from Office files, as SVG. Programs save the numbers next to the drawing."""
import math

from .markup import esc, number

COLORS = ("4472C4", "ED7D31", "A5A5A5", "FFC000", "5B9BD5", "70AD47")


def _values(el):
    """The saved numbers or names of a series, in order."""
    if el is None:
        return []
    points = {int(p.get("idx", 0)): (p.findtext("v") or "") for p in el.iter("pt")}
    count = next((int(number(c.get("val"))) for c in el.iter("ptCount")), 0) or len(points)
    return [points.get(i, "") for i in range(min(count, 2000))]


def _nice(top):
    """A round number at or above, and the step to get there."""
    if top <= 0:
        return 1, 0.25
    step = 10 ** math.floor(math.log10(top / 4 or 1))
    step *= next(m for m in (1, 2, 2.5, 5, 10) if m * step * 4.5 >= top)
    return math.ceil(top / step - 1e-9) * step, step


def _short(v):
    return f"{v:g}" if abs(v) < 10000 else f"{v / 1000:g}k" if abs(v) < 1e6 else f"{v / 1e6:g}M"


def draw(root, w, h, look):
    accents = [f"#{look.colors.get(f'accent{i + 1}', c)}" for i, c in enumerate(COLORS)]
    plot = next(root.iter("plotArea"), None)
    kinds = [el for el in plot if el.tag.endswith("Chart")] if plot is not None else []
    if not kinds or w < 20 or h < 20:
        return ""
    title_el = root.find("chart/title")
    title = "".join(t.text or "" for t in title_el.iter("t")) if title_el is not None else ""
    font = max(6, min(12, h / 22))
    out, names, order = [], [], 0
    top = font * 2.4 if title else font
    low = h - font * 3.4
    series = [(kind, s) for kind in kinds for s in kind.findall("ser")]
    label = lambda s, i: next(iter(_values(s.find("tx"))), "") or f"Series {i + 1}"
    paint = lambda s, i: look.color(s.find("spPr/solidFill")) or look.color(s.find("spPr/ln/solidFill")) or accents[i % 6]
    if any(k.tag.startswith(("pie", "doughnut", "ofPie")) for k in kinds):
        s = series[0][1] if series else None
        values = [max(0, number(v)) for v in _values(s.find("val"))] if s is not None else []
        cats, total, angle = _values(s.find("cat")) if s is not None else [], sum(values) or 1, -math.pi / 2
        own = {int(number(d.find("idx").get("val"))): look.color(d.find("spPr/solidFill")) for d in s.findall("dPt") if d.find("idx") is not None} if s is not None else {}
        r, cx, cy = min(w, low - top) / 2.15, w / 2, (top + low) / 2
        for i, v in enumerate(values):
            end, color = angle + v / total * 2 * math.pi * 0.99999, own.get(i) or accents[i % 6]
            out.append(f'<path d="M{cx:.1f} {cy:.1f}L{cx + r * math.cos(angle):.1f} {cy + r * math.sin(angle):.1f}A{r:.1f} {r:.1f} 0 {int(end - angle > math.pi)} 1 '
                       f'{cx + r * math.cos(end):.1f} {cy + r * math.sin(end):.1f}Z" fill="{color}" stroke="#fff" stroke-width=".8"/>')
            names.append((cats[i] if i < len(cats) else str(i + 1), color))
            angle = end
        if kinds[0].tag.startswith("doughnut"):
            out.append(f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{r * .55:.1f}" fill="#fff"/>')
    else:
        data = [(kind, s, [number(v) for v in _values(s.find("val") if s.find("val") is not None else s.find("yVal"))]) for kind, s in series]
        flat = [v for _, _, vs in data for v in vs]
        grouping = lambda k: k.find("grouping").get("val") if k.find("grouping") is not None else ""
        stacked = any("tacked" in grouping(k) for k in kinds)
        count = max((len(vs) for _, _, vs in data), default=0)
        if not count:
            return ""
        highest = max(sum(max(0, vs[i]) for _, _, vs in data if i < len(vs)) for i in range(count)) if stacked else max(flat)
        if any(grouping(k) == "percentStacked" for k in kinds):
            sums = [sum(vs[i] for _, _, vs in data if i < len(vs)) or 1 for i in range(count)]
            data = [(k, s, [v / sums[i] * 100 for i, v in enumerate(vs)]) for k, s, vs in data]
            highest = 100
        most, step = _nice(max(highest, 0))
        least = -_nice(-min(flat))[0] if min(flat) < 0 else 0
        left, right = font * 3.6, w - font
        flat_bars = any(k.tag.startswith("bar") and k.find("barDir") is not None and k.find("barDir").get("val") == "bar" for k in kinds)
        cats = _values(data[0][1].find("cat"))
        if flat_bars:
            left = min(w * 0.35, max((len(c) for c in cats), default=4) * font * 0.55 + font)
            Y, X = (lambda v: left + (v - least) / (most - least) * (right - left)), (lambda i: low - (i + 0.5) / count * (low - top))
        else:
            Y, X = (lambda v: low - (v - least) / (most - least) * (low - top)), (lambda i: left + (i + 0.5) / count * (right - left))
        v = least
        while v <= most + step / 2:
            line = f"M{Y(v):.1f} {top:.1f}V{low:.1f}" if flat_bars else f"M{left:.1f} {Y(v):.1f}H{right:.1f}"
            at = f'x="{Y(v):.1f}" y="{low + font * 1.2:.1f}" text-anchor="middle"' if flat_bars else f'x="{left - 4:.1f}" y="{Y(v) + font / 3:.1f}" text-anchor="end"'
            out.append(f'<path d="{line}" stroke="#8885" stroke-width=".6"/><text {at}>{_short(v)}</text>')
            v += step
        every = max(1, math.ceil(count * font * 3.4 / (right - left))) if not flat_bars else max(1, math.ceil(count * font * 1.2 / (low - top)))
        for i in range(0, count, every):
            text = esc((cats[i] if i < len(cats) else str(i + 1))[:24])
            out.append(f'<text x="{left - 4:.1f}" y="{X(i) + font / 3:.1f}" text-anchor="end">{text}</text>' if flat_bars else
                       f'<text x="{X(i):.1f}" y="{low + font * 1.3:.1f}" text-anchor="middle">{text}</text>')
        bars = [s for k, s, _ in data if k.tag.startswith("bar")]
        room = ((low - top) if flat_bars else (right - left)) / count * 0.7
        ups = [0.0] * count
        for order, (kind, s, vs) in enumerate(data):
            color = paint(s, order)
            names.append((label(s, order), color))
            if kind.tag.startswith("bar"):
                wide = room if stacked else room / len(bars)
                for i, v in enumerate(vs):
                    base = ups[i] if stacked else 0
                    at = X(i) - room / 2 + (0 if stacked else bars.index(s) * wide)
                    a, b = sorted((Y(base), Y(base + v)))
                    ups[i] += v if stacked else 0
                    out.append(f'<rect x="{a:.1f}" y="{at:.1f}" width="{b - a:.1f}" height="{wide * .94:.1f}" fill="{color}"/>' if flat_bars else
                               f'<rect x="{at:.1f}" y="{a:.1f}" width="{wide * .94:.1f}" height="{b - a:.1f}" fill="{color}"/>')
                continue
            xs = [number(v) for v in _values(s.find("xVal"))]
            if xs and kind.tag.startswith(("scatter", "bubble")):
                a, b = min(xs), max(xs)
                place = lambda i: left + (xs[i] - a) / ((b - a) or 1) * (right - left) if i < len(xs) else left
            else:
                place = X
            points = " ".join(f"{place(i):.1f},{Y(v + (ups[i] if stacked else 0)):.1f}" for i, v in enumerate(vs))
            if kind.tag.startswith("area"):
                out.append(f'<polygon points="{place(0):.1f},{Y(least):.1f} {points} {place(len(vs) - 1):.1f},{Y(least):.1f}" fill="{color}" opacity=".75"/>')
                if stacked:
                    ups = [u + v for u, v in zip(ups, vs)] + ups[len(vs):]
            elif kind.tag.startswith(("scatter", "bubble")):
                out += [f'<circle cx="{p.split(",")[0]}" cy="{p.split(",")[1]}" r="2.4" fill="{color}"/>' for p in points.split()]
            else:
                out.append(f'<polyline points="{points}" fill="none" stroke="{color}" stroke-width="2" stroke-linejoin="round"/>')
    if title:
        out.append(f'<text x="{w / 2:.1f}" y="{font * 1.5:.1f}" text-anchor="middle" font-size="{font * 1.3:.1f}" font-weight="600">{esc(title[:120])}</text>')
    x = w / 2 - sum(len(n[:24]) * font * 0.55 + font * 2 for n, _ in names[:8]) / 2
    for name, color in names[:8] if len(names) > 1 else ():
        out.append(f'<rect x="{x:.1f}" y="{h - font * 1.2:.1f}" width="{font * .8:.1f}" height="{font * .8:.1f}" fill="{color}"/>'
                   f'<text x="{x + font * 1.1:.1f}" y="{h - font * .5:.1f}">{esc(name[:24])}</text>')
        x += len(name[:24]) * font * 0.55 + font * 2
    return f'<svg class="chart" viewBox="0 0 {w:.1f} {h:.1f}" font-size="{font:.1f}">{"".join(out)}</svg>'
