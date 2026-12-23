"""PowerPoint presentations, drawn as HTML that scales with the window.

Sizes in the file are in EMU, 12700 to a point. On the page they are a share of the
slide's width (cqw), so a slide looks the same at any size without any script."""
import colorsys
import html
import math
import re

from .markup import Package, esc, number, safe_link
from .media import Preview, Unfit
from .pictures import link
from .stream import Stream

NAMES = {"black": "000000", "white": "FFFFFF", "red": "FF0000", "green": "008000", "blue": "0000FF", "yellow": "FFFF00", "gray": "808080",
         "lightGray": "D3D3D3", "darkGray": "A9A9A9", "orange": "FFA500", "navy": "000080"}
MAP = {"bg1": "lt1", "tx1": "dk1", "bg2": "lt2", "tx2": "dk2"}
BODY = ("body", "subTitle", "obj", None)


def first(el, *path):
    """The first element found along a path of names, or None."""
    for name in path:
        if el is None:
            return None
        el = el.find(name)
    return el


class Look:
    """Theme, layout and master: everything a slide takes over when it says nothing itself."""

    def __init__(self, package, slide):
        self.package, self.slide = package, slide
        self.links = package.links(slide)
        self.layout = next((p for t, p in self.links.values() if t == "slideLayout"), None)
        above = package.links(self.layout) if self.layout else {}
        self.master = next((p for t, p in above.values() if t == "slideMaster"), None)
        top = package.links(self.master) if self.master else {}
        theme = package.xml(next((p for t, p in top.values() if t == "theme"), ""))
        self.parts = [p for p in (self.master, self.layout, slide) if p and package.xml(p) is not None]
        self.colors, self.fonts = {}, {}
        for el in first(theme, "themeElements", "clrScheme") if theme is not None else ():
            if len(el):
                self.colors[el.tag] = el[0].get("lastClr") or el[0].get("val") or "000000"
        for kind, key in (("majorFont", "+mj-lt"), ("minorFont", "+mn-lt")):
            font = first(theme, "themeElements", "fontScheme", kind, "latin")
            self.fonts[key] = font.get("typeface", "") if font is not None else ""
        self.map = dict(MAP)
        swap = first(package.xml(self.master), "clrMap") if self.master else None
        if swap is not None:
            self.map.update(swap.attrib)

    def color(self, el, inherit=None):
        """CSS for the colour inside an element such as solidFill, or None."""
        el = next((c for c in el if c.tag.endswith("Clr")), None) if el is not None else None
        if el is None:
            return None
        value = el.get("val", "")
        if el.tag == "srgbClr":
            hexed = value
        elif el.tag == "schemeClr":
            hexed = inherit if value == "phClr" else self.colors.get(self.map.get(value, value), "000000")
        elif el.tag == "sysClr":
            hexed = el.get("lastClr", "000000")
        elif el.tag == "prstClr":
            hexed = NAMES.get(value, "808080")
        else:
            hexed = "808080"
        if not re.fullmatch(r"[0-9a-fA-F]{6}", hexed or ""):
            return None
        r, g, b = (int(hexed[i:i + 2], 16) / 255 for i in (0, 2, 4))
        h, light, s = colorsys.rgb_to_hls(r, g, b)
        alpha = 1
        for change in el:
            by = number(change.get("val")) / 100000
            if change.tag == "lumMod":
                light *= by
            elif change.tag == "lumOff":
                light += by
            elif change.tag == "shade":
                light *= by
            elif change.tag == "tint":
                light = light * by + 1 - by
            elif change.tag == "satMod":
                s *= by
            elif change.tag == "alpha":
                alpha = by
        r, g, b = colorsys.hls_to_rgb(h, min(1, max(0, light)), min(1, max(0, s)))
        return f"rgb({r * 255:.0f} {g * 255:.0f} {b * 255:.0f}{f' / {alpha:.2f}' if alpha < 1 else ''})"

    def fill(self, el, inherit=None):
        """CSS background for a fill inside spPr, bgPr and the like. "none" when it says so, None when it says nothing."""
        for kind in el if el is not None else ():
            if kind.tag == "noFill":
                return "none"
            if kind.tag == "solidFill":
                return self.color(kind, inherit)
            if kind.tag == "gradFill":
                stops = sorted((number(s.get("pos")) / 1000, self.color(s, inherit) or "transparent") for s in kind.findall("gsLst/gs"))
                if stops:
                    turn = number((first(kind, "lin").get("ang") if first(kind, "lin") is not None else 0)) / 60000 + 90
                    return f"linear-gradient({turn:.0f}deg,{','.join(f'{c} {p:.0f}%' for p, c in stops)})"
            if kind.tag == "pattFill":
                return self.color(first(kind, "bgClr"))
        return None

    def font(self, name):
        name = re.sub(r"[^\w .-]", "", self.fonts.get(name, name) or "")
        return f"font-family:'{name}',Calibri,Carlito,'Helvetica Neue',Arial,sans-serif;" if name else ""


def shape_path(kind, w, h, adjust):
    """An SVG path for the shapes that people really use. Others become a rectangle."""
    a = lambda i, other: adjust.get(f"adj{i}" if i else "adj", adjust.get("adj1", other) if not i else other) / 100000
    m = min(w, h)
    poly = lambda *points: "M" + "L".join(f"{x:.1f} {y:.1f}" for x, y in points) + "Z"
    if kind in ("ellipse", "flowChartConnector", "cloud"):
        return f"M0 {h / 2:.1f}A{w / 2:.1f} {h / 2:.1f} 0 1 1 {w:.1f} {h / 2:.1f}A{w / 2:.1f} {h / 2:.1f} 0 1 1 0 {h / 2:.1f}Z"
    if kind in ("roundRect", "flowChartAlternateProcess", "flowChartTerminator", "wedgeRoundRectCallout", "round2SameRect"):
        r = m * (0.5 if kind == "flowChartTerminator" else min(0.5, a(0, 16667)))
        low = 0 if kind == "round2SameRect" else r
        return (f"M{r:.1f} 0H{w - r:.1f}A{r:.1f} {r:.1f} 0 0 1 {w:.1f} {r:.1f}V{h - low:.1f}A{low:.1f} {low:.1f} 0 0 1 {w - low:.1f} {h:.1f}"
                f"H{low:.1f}A{low:.1f} {low:.1f} 0 0 1 0 {h - low:.1f}V{r:.1f}A{r:.1f} {r:.1f} 0 0 1 {r:.1f} 0Z")
    if kind in ("line", "straightConnector1") or "Connector" in kind:
        return f"M0 0L{w:.1f} {h:.1f}"
    if kind in ("triangle", "flowChartExtract"):
        return poly((w * a(0, 50000), 0), (w, h), (0, h))
    if kind == "rtTriangle":
        return poly((0, 0), (w, h), (0, h))
    if kind in ("diamond", "flowChartDecision"):
        return poly((w / 2, 0), (w, h / 2), (w / 2, h), (0, h / 2))
    if kind in ("parallelogram", "flowChartInputOutput"):
        d = m * a(0, 25000)
        return poly((d, 0), (w, 0), (w - d, h), (0, h))
    if kind == "trapezoid":
        d = m * a(0, 25000)
        return poly((d, 0), (w - d, 0), (w, h), (0, h))
    if kind in ("homePlate", "chevron"):
        d = m * a(0, 50000)
        return poly((0, 0), (w - d, 0), (w, h / 2), (w - d, h), (0, h), *([(d, h / 2)] if kind == "chevron" else []))
    if kind in ("hexagon", "octagon"):
        d = m * a(0, 25000 if kind == "hexagon" else 29289)
        e = h / 2 if kind == "hexagon" else d
        return poly((d, 0), (w - d, 0), (w, e), (w, h - e), (w - d, h), (d, h), (0, h - e), (0, e))
    if kind in ("rightArrow", "leftArrow", "upArrow", "downArrow", "leftRightArrow", "upDownArrow"):
        across = kind in ("upArrow", "downArrow", "upDownArrow")
        long, wide = (h, w) if across else (w, h)
        body, head = wide * (1 - a(1, 50000)) / 2, min(long, m * a(2, 50000))
        points = [(0, body), (long - head, body), (long - head, 0), (long, wide / 2), (long - head, wide), (long - head, wide - body), (0, wide - body)]
        if kind in ("leftRightArrow", "upDownArrow"):
            points = [(head, body), *points[1:6], (head, wide - body), (head, wide), (0, wide / 2), (head, 0)]
        if kind in ("leftArrow", "upArrow"):
            points = [(long - x, y) for x, y in points]
        return poly(*[(y, x) if across else (x, y) for x, y in points])
    if kind in ("plus", "mathPlus"):
        d = m * a(0, 25000 if kind == "plus" else 38000)
        return poly((d, 0), (w - d, 0), (w - d, d), (w, d), (w, h - d), (w - d, h - d), (w - d, h), (d, h), (d, h - d), (0, h - d), (0, d), (d, d))
    if kind.startswith("star") and kind[4:].isdigit() or kind == "pentagon":
        n = 5 if kind == "pentagon" else int(kind[4:])
        steps, inner = (n, 1) if kind == "pentagon" else (2 * n, 0.4 if n < 6 else 0.7)
        return poly(*[(w / 2 + w / 2 * r * math.sin(2 * math.pi * i / steps), h / 2 - h / 2 * r * math.cos(2 * math.pi * i / steps))
                      for i in range(steps) for r in [inner if i % 2 and steps != n else 1]])
    if kind == "donut":
        d = m * a(0, 25000)
        ring = lambda x, y, turn: f"M{w / 2 - x:.1f} {h / 2:.1f}A{x:.1f} {y:.1f} 0 1 {turn} {w / 2 + x:.1f} {h / 2:.1f}A{x:.1f} {y:.1f} 0 1 {turn} {w / 2 - x:.1f} {h / 2:.1f}Z"
        return ring(w / 2, h / 2, 1) + ring(max(0, w / 2 - d), max(0, h / 2 - d), 0)
    return poly((0, 0), (w, 0), (w, h), (0, h))


def drawn_path(geometry, w, h):
    """A shape that someone drew point by point."""
    out = []
    for path in geometry.findall("pathLst/path"):
        sx, sy = w / (number(path.get("w")) or w * 12700 or 1), h / (number(path.get("h")) or h * 12700 or 1)
        at = (0, 0)
        for step in path:
            points = [(number(p.get("x")) * sx, number(p.get("y")) * sy) for p in step.iter("pt")]
            if step.tag == "close":
                out.append("Z")
            elif step.tag == "arcTo":
                rx, ry = number(step.get("wR")) * sx, number(step.get("hR")) * sy
                start, sweep = (math.radians(number(step.get(k)) / 60000) for k in ("stAng", "swAng"))
                x, y = (at[0] + rx * (math.cos(start + sweep) - math.cos(start)), at[1] + ry * (math.sin(start + sweep) - math.sin(start)))
                out.append(f"A{rx:.1f} {ry:.1f} 0 {int(abs(sweep) > math.pi)} {int(sweep > 0)} {x:.1f} {y:.1f}")
                at = (x, y)
            elif points:
                letter = {"moveTo": "M", "lnTo": "L", "cubicBezTo": "C", "quadBezTo": "Q"}.get(step.tag, "L")
                out.append(letter + " ".join(f"{x:.1f} {y:.1f}" for x, y in points))
                at = points[-1]
    return "".join(out)


class Slide:
    def __init__(self, ctx, package, part, width):
        self.ctx, self.package, self.width = ctx, package, width
        self.look = Look(package, part)

    def u(self, emu):
        return f"{emu / self.width * 100:.3f}cqw"

    # Finding what a placeholder takes over from the layout and the master

    def models(self, shape):
        """The same placeholder on the layout and the master, nearest first."""
        mine = first(shape, "nvSpPr", "nvPr", "ph")
        if mine is None:
            mine = first(shape, "nvPicPr", "nvPr", "ph")
        if mine is None:
            return None, []
        kind, index, found = mine.get("type"), mine.get("idx"), []
        for part in (self.look.layout, self.look.master):
            tree = first(self.package.xml(part), "cSld", "spTree") if part else None
            best = None
            for other in tree if tree is not None else ():
                ph = first(other, "nvSpPr", "nvPr", "ph")
                if ph is None:
                    continue
                same = ph.get("type") == kind or {ph.get("type"), kind} <= {"title", "ctrTitle"} or part == self.look.master and kind in BODY and ph.get("type") == "body"
                if index is not None and ph.get("idx") == index and part == self.look.layout:
                    best = other
                    break
                if same and best is None:
                    best = other
            if best is not None:
                found.append(best)
        return kind, found

    def place(self, shape, models, group):
        """(x, y, width, height, turn, flips) in EMU of the slide."""
        for source in (shape, *models):
            box = first(source, "spPr", "xfrm")
            if box is None:
                box = first(source, "xfrm")
            if box is not None and first(box, "ext") is not None:
                off, ext = first(box, "off"), first(box, "ext")
                sx, sy, dx, dy = group
                return (number(off.get("x")) * sx + dx, number(off.get("y")) * sy + dy, number(ext.get("cx")) * sx, number(ext.get("cy")) * sy,
                        number(box.get("rot")) / 60000, (box.get("flipH") in ("1", "true"), box.get("flipV") in ("1", "true")))
        return None

    # Drawing

    def background(self):
        for part in reversed(self.look.parts):
            bg = first(self.package.xml(part), "cSld", "bg")
            if bg is None:
                continue
            fill = self.look.fill(first(bg, "bgPr")) or self.look.color(first(bg, "bgRef"))
            blip = first(bg, "bgPr", "blipFill", "blip")
            if blip is not None:
                src = self.picture(part, blip)
                return f'<img class="back" src="{src}" alt="">' if src else "", "#fff"
            if fill:
                return "", fill
        return "", "#fff"

    def picture(self, part, blip):
        better = next((e.get("r:embed") for e in blip.iter("svgBlip")), None)
        for ident in (better, blip.get("r:embed")):
            target = self.package.links(part).get(ident, ("", ""))[1]
            if target in self.package.names and re.search(r"\.(png|jpe?g|gif|webp|bmp|svg)$", target, re.I):
                return link(self.ctx, target)
        return None

    def render(self, number_):
        back, fill = self.background()
        inside = [back]
        slide = self.look.parts[-1]
        hidden = self.package.xml(slide).get("showMasterSp") == "0"
        for part in self.look.parts:
            if part != slide and hidden or part == self.look.master and self.look.layout and self.package.xml(self.look.layout).get("showMasterSp") == "0":
                continue
            tree = first(self.package.xml(part), "cSld", "spTree")
            inside.append(self.tree(tree, part, (1, 1, 0, 0), only_own=part != slide))
        return f'<section class="slide" style="background:{fill}" id="slide-{number_}">{"".join(inside)}</section>'

    def tree(self, tree, part, group, only_own=False):
        out = []
        for shape in tree if tree is not None else ():
            if shape.tag == "AlternateContent":
                out.append(self.tree(first(shape, "Fallback") if first(shape, "Fallback") is not None else first(shape, "Choice"), part, group, only_own))
                continue
            if only_own and next(shape.iter("ph"), None) is not None:
                continue
            props = next(shape.iter("cNvPr"), None)
            if props is not None and props.get("hidden") in ("1", "true"):
                continue
            if shape.tag in ("sp", "cxnSp"):
                out.append(self.shape(shape, part, group))
            elif shape.tag == "pic":
                out.append(self.pic(shape, part, group))
            elif shape.tag == "grpSp":
                box = first(shape, "grpSpPr", "xfrm")
                inner = group
                if box is not None and first(box, "chExt") is not None:
                    get = lambda name, key: number(first(box, name).get(key))
                    sx, sy, dx, dy = group
                    kx, ky = get("ext", "cx") / (get("chExt", "cx") or 1), get("ext", "cy") / (get("chExt", "cy") or 1)
                    inner = (sx * kx, sy * ky, (get("off", "x") - get("chOff", "x") * kx) * sx + dx, (get("off", "y") - get("chOff", "y") * ky) * sy + dy)
                out.append(self.tree(shape, part, inner, only_own))
            elif shape.tag == "graphicFrame":
                out.append(self.frame(shape, part, group))
        return "".join(out)

    def box(self, place, inside, more="", kind="shape"):
        x, y, w, h, turn, _ = place
        spin = f"rotate:{turn:.1f}deg;" if turn else ""
        return (f'<div class="{kind}" style="left:{self.u(x)};top:{self.u(y)};width:{self.u(w)};height:{self.u(h)};{spin}{more}">{inside}</div>')

    def shape(self, shape, part, group):
        kind, models = self.models(shape)
        place = self.place(shape, models, group)
        if not place:
            return ""
        props, style = first(shape, "spPr"), first(shape, "style")
        w, h = place[2] / 12700, place[3] / 12700
        fill = self.look.fill(props)
        for model in models:
            fill = fill or self.look.fill(first(model, "spPr"))
        ref = first(style, "fillRef")
        if fill is None and ref is not None and ref.get("idx") != "0":
            fill = self.look.color(ref)
        line, stroke = first(props, "ln"), None
        if line is not None:
            stroke = self.look.fill(line)
        ref = first(style, "lnRef")
        if stroke is None and ref is not None and ref.get("idx") != "0":
            stroke = self.look.color(ref)
        thick = number(line.get("w"), 9525) / 12700 if line is not None else 0.75
        drawing = ""
        if (fill and fill != "none") or (stroke and stroke != "none"):
            preset, custom = first(props, "prstGeom"), first(props, "custGeom")
            if custom is not None:
                path = drawn_path(custom, w, h)
            else:
                adjust = {g.get("name"): number((g.get("fmla") or "").replace("val ", "")) for g in (preset.iter("gd") if preset is not None else ())}
                path = shape_path(preset.get("prst", "rect") if preset is not None else "rect", w, h, adjust)
            flips = f' style="scale:{-1 if place[5][0] else 1} {-1 if place[5][1] else 1}"' if any(place[5]) else ""
            dash = first(line, "prstDash")
            dashes = f' stroke-dasharray="{thick * 3:.1f} {thick * 2:.1f}"' if dash is not None and dash.get("val") != "solid" else ""
            paint, defs = fill if fill and fill != "none" else "none", ""
            if shape.tag == "cxnSp":
                paint = "none"
            if paint.startswith("linear"):  # as a clipped box, since SVG has its own idea of gradients
                defs = f'<foreignObject width="100%" height="100%" style="clip-path:path(\'{path}\')"><div style="height:100%;background:{paint}"></div></foreignObject>'
                paint = "none"
            pen = f' stroke="{stroke}" stroke-width="{thick:.2f}"{dashes}' if stroke and stroke != "none" else ""
            drawing = f'<svg viewBox="0 0 {max(w, 0.01):.1f} {max(h, 0.01):.1f}" preserveAspectRatio="none"{flips}>{defs}<path d="{path}" fill="{paint}"{pen}/></svg>'
        blip = first(props, "blipFill", "blip")
        if blip is not None and self.picture(part, blip):
            drawing += f'<img class="back" src="{self.picture(part, blip)}" alt="">'
        text = self.text(shape, kind, models, first(style, "fontRef"))
        return self.box(place, drawing + text) if drawing or text else ""

    def pic(self, shape, part, group):
        place = self.place(shape, self.models(shape)[1], group)
        blip = first(shape, "blipFill", "blip")
        src = self.picture(part, blip) if blip is not None else None
        if not place:
            return ""
        if not src:
            return self.box(place, "", "background:#8882;")
        crop = first(shape, "blipFill", "srcRect")
        l, t, r, b = (number(crop.get(k)) / 100000 if crop is not None else 0 for k in "ltrb")
        w, h = max(0.01, 1 - l - r), max(0.01, 1 - t - b)
        cut = f' style="width:{100 / w:.2f}%;height:{100 / h:.2f}%;left:{-l / w * 100:.2f}%;top:{-t / h * 100:.2f}%"' if any((l, t, r, b)) else ""
        geometry = first(shape, "spPr", "prstGeom")
        round_ = {"ellipse": "border-radius:50%;", "roundRect": "border-radius:8%;"}.get(geometry.get("prst") if geometry is not None else "", "")
        flip = f"scale:{-1 if place[5][0] else 1} {-1 if place[5][1] else 1};" if any(place[5]) else ""
        return self.box(place, f'<img src="{src}" alt="" loading="lazy"{cut}>', round_ + flip, "shape pic")

    def frame(self, shape, part, group):
        place = self.place(shape, [], group)
        data = first(shape, "graphic", "graphicData")
        if not place or data is None:
            return ""
        table = first(data, "tbl")
        if table is not None:
            return self.table(table, place)
        links = self.package.links(part)
        chart = first(data, "chart")
        if chart is not None:
            from .charts import draw
            root = self.package.xml(links.get(chart.get("r:id"), ("", ""))[1])
            return self.box(place, draw(root, place[2] / 12700, place[3] / 12700, self.look) if root is not None else "")
        if "diagram" in data.get("uri", ""):  # SmartArt. PowerPoint saves a drawing of it as well.
            drawings = sorted(p for t, p in links.values() if t == "diagramDrawing")
            ids = [i.get("r:dm") for i in data.iter("relIds")]
            number_ = re.search(r"(\d+)\.xml$", links.get(ids[0], ("", ""))[1]) if ids else None
            best = next((d for d in drawings if number_ and d.endswith(f"drawing{number_[1]}.xml")), drawings[0] if drawings else None)
            if best and self.package.xml(best) is not None:
                return self.tree(first(self.package.xml(best), "spTree"), best, (group[0], group[1], place[0], place[1]))
        return self.box(place, "", "background:#8882;")

    def table(self, table, place):
        widths = [number(c.get("w")) for c in table.findall("tblGrid/gridCol")]
        total = sum(widths) or 1
        cols = "".join(f'<col style="width:{w / total * 100:.2f}%">' for w in widths)
        props, rows = first(table, "tblPr"), []
        header = props is not None and props.get("firstRow") == "1"
        bands = props is not None and props.get("bandRow") == "1"
        accent = self.look.colors.get("accent1", "4472C4")
        accent = accent if re.fullmatch(r"[0-9a-fA-F]{6}", accent) else "4472C4"
        for y, row in enumerate(table.findall("tr")):
            cells = []
            for cell in row.findall("tc"):
                if cell.get("hMerge") or cell.get("vMerge"):
                    continue
                fill = self.look.fill(first(cell, "tcPr"))
                shade = f"background:{fill};" if fill and fill != "none" else (f"background:#{accent};color:#fff;font-weight:600;" if header and y == 0 else
                                                                               f"background:#{accent}22;" if bands and y % 2 == header else "")
                span = "".join(f' {k.lower()}="{int(number(cell.get(a), 1))}"' for k, a in (("colspan", "gridSpan"), ("rowspan", "rowSpan")) if cell.get(a))
                cells.append(f'<td{span} style="{shade}">{self.paragraphs(first(cell, "txBody"), [], 18, None)}</td>')
            rows.append(f'<tr style="height:{self.u(number(row.get("h")))}">{"".join(cells)}</tr>')
        return self.box(place, f'<table><colgroup>{cols}</colgroup>{"".join(rows)}</table>', "height:auto;")

    # Text

    def text(self, shape, kind, models, ref):
        body = first(shape, "txBody")
        if body is None or not any((t.text or "") for t in body.iter("t")) and next(body.iter("fld"), None) is None:
            return ""
        props = [p for s in (shape, *models) for p in [first(s, "txBody", "bodyPr")] if p is not None]
        get = lambda key, other: next((p.get(key) for p in props if p.get(key) is not None), other)
        pad = " ".join(self.u(number(get(k, d))) for k, d in (("tIns", 45720), ("rIns", 91440), ("bIns", 45720), ("lIns", 91440)))
        anchor = {"ctr": "center", "b": "flex-end"}.get(get("anchor", "t"), "flex-start")
        fit = first(props[0], "normAutofit") if props else None
        scale = number(fit.get("fontScale"), 100000) / 100000 if fit is not None else 1
        styles = [s for s in (first(body, "lstStyle"), *(first(m, "txBody", "lstStyle") for m in models)) if s is not None]
        name = "titleStyle" if kind in ("title", "ctrTitle") else "bodyStyle" if models and kind in BODY else "otherStyle"
        master = first(self.package.xml(self.look.master), "txStyles", name) if self.look.master else None
        if master is not None:
            styles.append(master)
        turned = {"vert": "writing-mode:vertical-rl;", "vert270": "writing-mode:vertical-rl;rotate:180deg;"}.get(get("vert", ""), "")
        color = self.look.color(ref) if ref is not None else None
        wrap = "white-space:nowrap;" if get("wrap", "square") == "none" else ""
        return (f'<div class="text" style="padding:{pad};justify-content:{anchor};{turned}{wrap}{f"color:{color};" if color else ""}">'
                f'{self.paragraphs(body, styles, 18, color, scale)}</div>')

    def paragraphs(self, body, styles, size, color, scale=1):
        out, counts = [], {}
        for p in body.findall("p") if body is not None else ():
            own = first(p, "pPr")
            level = int(number(own.get("lvl") if own is not None else 0))
            sources = [s for s in (own, *(first(style, f"lvl{level + 1}pPr") for style in styles), *(first(style, "defPPr") for style in styles)) if s is not None]
            get = lambda key: next((s.get(key) for s in sources if s.get(key) is not None), None)
            defaults = [d for s in sources[own is not None:] for d in [first(s, "defRPr")] if d is not None]
            css = {"ctr": "text-align:center;", "r": "text-align:right;", "just": "text-align:justify;"}.get(get("algn"), "")
            before = next((s for s in (first(x, "spcBef", "spcPts") for x in sources) if s is not None), None)
            after = next((s for s in (first(x, "spcAft", "spcPts") for x in sources) if s is not None), None)
            lines = next((s for s in (first(x, "lnSpc", "spcPct") for x in sources) if s is not None), None)
            css += f"margin-top:{self.u(number(before.get('val')) * 127 * scale)};" if before is not None else ""
            css += f"margin-bottom:{self.u(number(after.get('val')) * 127 * scale)};" if after is not None else ""
            css += f"line-height:{number(lines.get('val')) / 100000 * 1.18:.2f};" if lines is not None else ""
            runs, plain = [], False
            for run in p:
                if run.tag == "br":
                    runs.append("<br>")
                elif run.tag in ("r", "fld"):
                    text = first(run, "t")
                    if text is None or not text.text:
                        continue
                    runs.append(self.run(first(run, "rPr"), defaults, size, scale, text.text, color))
                    plain = plain or bool(text.text.strip())
            mark = next((b for s in sources for b in s if b.tag in ("buNone", "buChar", "buAutoNum")), None)
            left, hang = number(get("marL")), number(get("indent"))
            if mark is not None and mark.tag != "buNone" and plain:
                counts[level] = counts.get(level, 0) + 1
                for deeper in [k for k in counts if k > level]:
                    del counts[deeper]
                sign = f"{counts[level]}." if mark.tag == "buAutoNum" else "•" if ord((mark.get("char") or "•")[0]) >= 0xE000 or mark.get("char") in "§Øüv" else mark.get("char")
                first_size = self.size(first(next((r for r in p if r.tag == "r"), None), "rPr"), defaults, size)
                css += f"padding-left:{self.u(left)};text-indent:{self.u(hang)};"
                runs.insert(0, f'<span class="mark" style="min-width:{self.u(-hang if hang < 0 else 0)};font-size:{self.u(first_size * scale * 12700)}">{esc(sign)}</span>')
            elif left:
                css += f"padding-left:{self.u(left)};" + (f"text-indent:{self.u(hang)};" if hang > 0 else "")
            if not runs:
                end = first(p, "endParaRPr")
                runs = [f'<span style="font-size:{self.u(self.size(end, defaults, size) * scale * 12700)}">&#8203;</span>']
            out.append(f'<p style="{css}">{"".join(runs)}</p>')
        return "".join(out)

    @staticmethod
    def size(props, defaults, other):
        return number(next((s.get("sz") for s in (props, *defaults) if s is not None and s.get("sz")), None), other * 100) / 100

    def run(self, props, defaults, size, scale, text, shape_color=None):
        sources = [s for s in (props, *defaults) if s is not None]
        get = lambda key: next((s.get(key) for s in sources if s.get(key) is not None), None)
        css = f"font-size:{self.u(self.size(props, defaults, size) * scale * 12700)};"
        css += "font-weight:700;" if get("b") in ("1", "true") else ""
        css += "font-style:italic;" if get("i") in ("1", "true") else ""
        lines = ("underline " if get("u") not in (None, "none") else "") + ("line-through" if get("strike") not in (None, "noStrike") else "")
        css += f"text-decoration:{lines};" if lines else ""
        css += "text-transform:uppercase;" if get("cap") == "all" else ""
        lift = number(get("baseline"))
        css += f"vertical-align:{'super' if lift > 0 else 'sub'};font-size:.65em;" if lift else ""
        # What the text says itself, then the style of its shape, then what is usual here.
        color = (self.look.fill(props) if props is not None else None) or shape_color or next((c for s in sources for c in [self.look.fill(s)] if c), None)
        if color and color.startswith("linear"):
            css += f"background:{color};background-clip:text;color:transparent;"
        elif color and color != "none":
            css += f"color:{color};"
        face = next((first(s, "latin").get("typeface") for s in sources if first(s, "latin") is not None), None)
        css += self.look.font(face) if face else ""
        click = first(props, "hlinkClick") if props is not None else None
        url = safe_link(self.look.links.get(click.get("r:id"), ("", ""))[1]) if click is not None else ""
        body = esc(text).replace("\v", "<br>")
        return f'<a href="{url}" style="{html.escape(css)}">{body}</a>' if url else f'<span style="{html.escape(css)}">{body}</span>'


def render_pptx(ctx):
    package = Package(ctx.path)
    show = package.xml("ppt/presentation.xml")
    if show is None:
        package.zip.close()
        raise Unfit("it is not a presentation")
    size, links = first(show, "sldSz"), package.links("ppt/presentation.xml")
    width, height = number(size.get("cx"), 12192000), number(size.get("cy"), 6858000)
    parts = [links[s.get("r:id")][1] for s in show.iter("sldId") if s.get("r:id") in links]
    if not parts or not (width > 0 and height > 0):
        raise Unfit("it has no slides")
    default = Slide(ctx, package, parts[0], width).look

    def slides():
        try:
            for i, part in enumerate(parts, 1):
                try:
                    slide = Slide(ctx, package, part, width).render(i)
                except Exception as e:  # one odd slide should not cost the others
                    slide = f'<section class="slide"><p class="problem">Could not draw this slide: {esc(str(e))}</p></section>'
                yield f'<div class="chunk sheetlet"><div class="leaf">{slide}<small>{i}</small></div></div>'
        finally:
            package.zip.close()

    stream = Stream(slides())
    ink = default.colors.get(default.map.get("tx1", "dk1"), "000000")
    ink = f"color:#{ink};" if re.fullmatch(r"[0-9a-fA-F]{6}", ink) else ""
    look = html.escape(f'--ratio:{width / height:.4f};{default.font("+mn-lt")}{ink}')
    return Preview(f'<div class="slides" style="{look}"><div id="stream">{stream.get(0)}</div></div>', "slides", stream)
