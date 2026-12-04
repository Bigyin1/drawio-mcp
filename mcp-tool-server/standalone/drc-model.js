// Page coordinates for headless diagnostics. Auto-routing, font metrics and
// custom shape perimeters belong to the editor. Expose gaps in coverage.
import { SaxesParser } from "saxes";

function number(value, fallback = 0)
{
  const result = parseFloat(value);
  return Number.isFinite(result) ? result : fallback;
}

function readCells(xml)
{
  const parser = new SaxesParser();
  const cells = new Map();
  const parsed = [], reserved = new Set();
  if (!xml.trim()) return { cells, settings: {} }; // An empty <diagram/> is a blank page.
  let cell, wrapper, geometry, points;
  let settings;
  let rootDepth = 0;
  let wrapperDepth = 0;
  let depth = 0;
  parser.on("doctype", function() { throw new Error("Unexpected diagram document type"); });
  parser.on("opentag", function(tag)
  {
    const a = tag.attributes;
    if (depth++ === 0)
    {
      if (tag.name !== "mxGraphModel") throw new Error("Expected an mxGraphModel page");
      settings = a;
    }
    if (depth === 2 && tag.name === "root") rootDepth = depth;
    if (rootDepth && depth === rootDepth + 1 && tag.name !== "mxCell")
    {
      wrapper = a;
      wrapperDepth = depth;
    }
    switch (tag.name)
    {
      case "mxCell":
      {
        if (!rootDepth || (depth !== rootDepth + 1 && depth !== wrapperDepth + 1)) break;
        const style = Object.create(null);
        for (const token of (a.style || "").split(";"))
        {
          const index = token.indexOf("=");
          if (index >= 0) style[token.slice(0, index)] = token.slice(index + 1);
          else if (token) style[token] = "1";
        }
        cell = { id: wrapper?.id || a.id, value: wrapper?.label ?? a.value ?? "", link: wrapper?.link ?? a.link,
          name: wrapper?.name ?? a.name, a, style,
          edge: a.edge === "1", vertex: a.vertex === "1", children: [], points: [] };
        parsed.push(cell);
        for (const id of [a.parent, a.source, a.target, style.sourcePort, style.targetPort])
        {
          if (id) reserved.add(id);
        }
        if (cell.id)
        {
          if (cells.has(cell.id)) throw new Error("Duplicate cell ID: " + cell.id);
          cells.set(cell.id, cell);
          reserved.add(cell.id);
        }
        break;
      }
      case "mxGeometry":
        geometry = cell;
        if (cell) cell.g = a;
        break;
      case "Array":
        points = geometry && a.as === "points";
        break;
      case "mxPoint":
        if (geometry)
        {
          const p = { x: number(a.x), y: number(a.y) };
          if (points) geometry.points.push(p);
          else if (["sourcePoint", "targetPoint", "offset"].includes(a.as)) geometry[a.as] = p;
        }
        break;
    }
  });
  parser.on("closetag", function(tag)
  {
    if (tag.name === "mxCell") cell = null;
    if (tag.name === "mxGeometry") geometry = null;
    if (tag.name === "Array") points = false;
    if (depth === wrapperDepth)
    {
      wrapper = null;
      wrapperDepth = 0;
    }
    if (depth === rootDepth) rootDepth = 0;
    depth--;
  });
  parser.write(xml).close();
  if (parsed.length !== cells.size)
  {
    // Keep document order and avoid resolving dangling references to an invented ID.
    cells.clear();
    let serial = 0;
    for (const item of parsed)
    {
      if (!item.id)
      {
        do { item.id = "@anonymous:" + (++serial); } while (reserved.has(item.id));
        item.syntheticId = true;
      }
      cells.set(item.id, item);
    }
  }
  for (const item of cells.values()) cells.get(item.a.parent)?.children.push(item);
  return { cells, settings };
}

function endpoint(edge, side, cells)
{
  const prefix = side === "source" ? "exit" : "entry";
  const s = edge.style;
  const port = s[side + "Port"] ?? null;
  const anchor = {};
  for (const key of ["X", "Y", "Dx", "Dy", "Perimeter"])
  {
    const v = s[prefix + key];
    if (key === "Dx" || key === "Dy") anchor[key] = number(v);
    else if (key === "Perimeter") anchor[key] = number(v, 1);
    else anchor[key] = v === undefined ? null : number(v);
  }
  const cell = edge.a[side] ?? null;
  const terminal = cells.get(cell), portCell = cells.get(port);
  return { cell, port, ...anchor, missingCell: cell != null && !terminal, missingPort: port != null && !portCell,
    portParent: portCell?.a.parent ?? (terminal?.g?.relative === "1" ? terminal.a.parent : null) };
}

function terminalPoint(pin, box, towards, loose)
{
  if (pin.cell == null) return loose;
  if (!box) return null;
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  let x = towards?.x, y = towards?.y;
  const fixed = pin.X != null && pin.Y != null;
  if (fixed)
  {
    x = box.x + box.w * pin.X + pin.Dx;
    y = box.y + box.h * pin.Y + pin.Dy;
    if (!pin.Perimeter) return { x, y };
  }
  if (x == null || y == null) return null;
  const ratio = Math.max(Math.abs(x - cx) / (box.w / 2 || 1), Math.abs(y - cy) / (box.h / 2 || 1));
  if (!ratio) return null;
  return { x: cx + (x - cx) / ratio, y: cy + (y - cy) / ratio };
}

function center(box)
{
  return box && { x: box.x + box.w / 2, y: box.y + box.h / 2 };
}

export function decodeEntities(text, entities)
{
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z][a-z\d]*);/gi, function(entity, name)
  {
    if (Object.hasOwn(entities, name)) return entities[name];
    if (!name.startsWith("#")) return entity;
    const hex = name[1].toLowerCase() === "x";
    const code = parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : entity;
  });
}

const HTML_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  ndash: "–", mdash: "—", hellip: "…", middot: "·", rarr: "→", larr: "←", times: "×" };

export function plainText(value, html)
{
  if (!html) return value;
  const text = value.replace(/<br\s*\/?\s*>|<\/(?:p|div|li|tr)>/gi, "\n").replace(/<[^>]*>/g, "");
  return decodeEntities(text, HTML_ENTITIES).replaceAll("\u00a0", " ").trim();
}

export function edgeLabelPoint(edge, g, offset)
{
  if (g.relative !== "1")
  {
    const a = edge.segments[0].a, b = edge.segments.at(-1).b;
    return { x: (a.x + b.x) / 2 + number(offset?.x), y: (a.y + b.y) / 2 + number(offset?.y) };
  }
  const lengths = edge.segments.map(function(s) { return s.length; });
  let remaining = lengths.reduce(function(a, b) { return a + b; }, 0) * (1 + number(g.x)) / 2;
  for (const [i, seg] of edge.segments.entries())
  {
    if (remaining <= lengths[i] || i === lengths.length - 1)
    {
      const dx = (seg.b.x - seg.a.x) / seg.length, dy = (seg.b.y - seg.a.y) / seg.length;
      return { x: seg.a.x + remaining * dx + dy * number(g.y) + number(offset?.x),
        y: seg.a.y + remaining * dy - dx * number(g.y) + number(offset?.y) };
    }
    remaining -= lengths[i];
  }
}

function labelFor(cell, box, owner)
{
  const { style: s, g, offset } = cell;
  const text = plainText(cell.value, s.html === "1");
  if (!text || s.noLabel === "1" || s.textOpacity === "0") return;
  const size = number(s.fontSize, owner ? 11 : 12);
  const lines = text.split("\n");
  const width = lines.reduce(function(w, line) { return Math.max(w, Array.from(line).length * size * 0.55); }, 0);
  const height = size * 1.2 * lines.length;
  if (owner && (cell.edge || g?.relative === "1"))
  {
    const anchor = edgeLabelPoint(owner, g || {}, offset);
    if (!anchor) return;
    box = !cell.edge && box.w > 0 && box.h > 0 ? { ...box, x: anchor.x, y: anchor.y } :
      { x: anchor.x - width / 2, y: anchor.y - height / 2, w: width, h: height };
  }
  else if (offset && g?.relative !== "1") box = { ...box, x: box.x + offset.x, y: box.y + offset.y };
  const free = s.text === "1" || s.shape === "text";
  const wrapped = s.whiteSpace === "wrap" && width > box.w && box.w > 0;
  let lineCount = 0;
  for (const line of lines) lineCount += Math.max(1, Math.ceil(Array.from(line).length * size * 0.55 / (box.w || 1)));
  const w = wrapped ? box.w : width, h = wrapped ? size * 1.2 * lineCount : height;
  const x = s.align === "left" ? box.x : s.align === "right" ? box.x + box.w - w : box.x + (box.w - w) / 2;
  const y = s.verticalAlign === "top" ? box.y : s.verticalAlign === "bottom" ? box.y + box.h - h : box.y + (box.h - h) / 2;
  return { id: cell.id, text, box: { x, y, w, h }, frame: box, owner, free,
    clipped: !owner && (s.overflow === "hidden" || s.overflow === "fill" || s.clipped === "1") &&
      (w > box.w + 1 || h > box.h + 1) };
}

export function usesEditorRouting(style)
{
  return style.curved === "1" || (Boolean(style.edgeStyle) && style.edgeStyle !== "none" &&
    style.noEdgeStyle !== "1" && style.libavoidRouting !== "1");
}

export function pointDistance(p, seg)
{
  const { a, b, length } = seg;
  const t = Math.min(1, Math.max(0, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / (length * length)));
  return Math.hypot(p.x - a.x - t * (b.x - a.x), p.y - a.y - t * (b.y - a.y));
}

export function samePin(a, b)
{
  return a.cell != null && a.cell === b.cell && a.port === b.port && a.X === b.X && a.Y === b.Y &&
    a.Dx === b.Dx && a.Dy === b.Dy && a.Perimeter === b.Perimeter;
}

export function readScene(xml, { allCells = false } = {})
{
  const { cells, settings } = readCells(xml);
  const edges = [], shapes = [], labels = [], order = [], skipped = [];
  const pins = new Map();
  const terminals = new Set();
  const origin = { x: 0, y: 0, w: 0, h: 0 };
  const stack = [];
  for (const cell of cells.values())
  {
    if (cell.edge)
    {
      pins.set(cell.id, { source: endpoint(cell, "source", cells), target: endpoint(cell, "target", cells) });
      terminals.add(cell.a.source);
      terminals.add(cell.a.target);
    }
    if (cell.a.parent == null) stack.push({ cell, origin });
  }
  while (stack.length)
  {
    const { cell, origin } = stack.pop();
    const parent = cells.get(cell.a.parent);
    const s = cell.style, g = cell.g || {};
    cell.visible = cell.a.visible !== "0" && s.opacity !== "0" && parent?.visible !== false && parent?.a.collapsed !== "1";
    if (!allCells && !cell.visible) continue;
    const transformed = Boolean(number(s.rotation) % 360 || s.flipH === "1" || s.flipV === "1" ||
      s.direction && s.direction !== "east");
    cell.untransformed = transformed;
    if (!allCells && transformed)
    {
      skipped.push(cell.id);
      continue;
    }
    const relative = g.relative === "1" && !cell.edge && parent != null;
    cell.box = { x: origin.x + number(g.x) * (relative ? origin.w : 1) + (relative ? number(cell.offset?.x) : 0),
      y: origin.y + number(g.y) * (relative ? origin.h : 1) + (relative ? number(cell.offset?.y) : 0),
      w: number(g.width), h: number(g.height) };
    // mxGraph keeps the model origin for descendants. Only the displayed
    // center of a relative vertex rotates about its immediate non-edge parent.
    const childOrigin = cell.edge ? origin : cell.box;
    if (cell.vertex && relative && !parent.edge && number(parent.style.rotation) % 360)
    {
      const angle = number(parent.style.rotation) * Math.PI / 180;
      const p = center(parent.box), c = center(cell.box), dx = c.x - p.x, dy = c.y - p.y;
      cell.box = { ...cell.box, x: p.x + dx * Math.cos(angle) - dy * Math.sin(angle) - cell.box.w / 2,
        y: p.y + dx * Math.sin(angle) + dy * Math.cos(angle) - cell.box.h / 2 };
    }
    cell.origin = origin;
    cell.layerId = parent?.layerId ?? (parent && parent.a.parent == null && !cell.vertex && !cell.edge ? cell.id : null);
    cell.edgeRelative = parent?.edge || parent?.edgeRelative === true;
    cell.order = order.length;
    order.push(cell);
    if (allCells || cell.a.collapsed !== "1")
    {
      for (let i = cell.children.length - 1; i >= 0; i--)
      {
        stack.push({ cell: cell.children[i], origin: childOrigin });
      }
    }
  }
  for (const cell of order)
  {
    if (!cell.edge) continue;
    const s = cell.style;
    if (!allCells && (s.strokeColor === "none" || s.strokeOpacity === "0")) continue;
    if (usesEditorRouting(s) || cell.untransformed || cell.edgeRelative)
    {
      skipped.push(cell.id);
      continue;
    }
    const addOrigin = function(p)
    {
      return p && { x: p.x + cell.origin.x, y: p.y + cell.origin.y };
    };
    const ends = pins.get(cell.id);
    const src = cells.get(ends.source.port ?? ends.source.cell);
    const tgt = cells.get(ends.target.port ?? ends.target.cell);
    if (src?.edge || tgt?.edge || src?.untransformed || tgt?.untransformed || src?.edgeRelative || tgt?.edgeRelative)
    {
      skipped.push(cell.id);
      continue;
    }
    const points = cell.points.map(addOrigin);
    const from = addOrigin(cell.sourcePoint), to = addOrigin(cell.targetPoint);
    const a = terminalPoint(ends.source, src?.box, points[0] ?? center(tgt?.box) ?? to, from);
    const b = terminalPoint(ends.target, tgt?.box, points.at(-1) ?? center(src?.box) ?? from, to);
    if (!a || !b || (!points.length && src && src === tgt))
    {
      skipped.push(cell.id);
      continue;
    }
    points.unshift(a);
    points.push(b);
    const segments = [];
    for (let i = 1; i < points.length; i++)
    {
      const a = points[i - 1], b = points[i];
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (length <= 0.01) continue;
      const last = segments.at(-1);
      if (last)
      {
        const dx = (last.b.x - last.a.x) / last.length, dy = (last.b.y - last.a.y) / last.length;
        if (Math.abs(dx * (b.y - a.y) - dy * (b.x - a.x)) < 0.001 && dx * (b.x - a.x) + dy * (b.y - a.y) > 0)
        {
          last.b = b;
          last.length = Math.hypot(b.x - last.a.x, b.y - last.a.y);
          continue;
        }
      }
      segments.push({ a, b, length });
    }
    if (!segments.length)
    {
      skipped.push(cell.id);
      continue;
    }
    cell.route = { id: cell.id, cell, ends, segments, width: number(s.strokeWidth, 1),
      approximate: [src, tgt].some(function(c)
      {
        return c && (c.style.ellipse || c.style.rhombus || c.style.triangle || c.style.shape && c.style.shape !== "rectangle");
      }) || s.rounded === "1" || s.libavoidRouting === "1" };
    edges.push(cell.route);
  }
  for (const cell of order)
  {
    const parent = cells.get(cell.a.parent), s = cell.style;
    const owner = cell.edge ? cell.route : parent?.route;
    if ((cell.edge || parent?.edge) && !owner) continue;
    if (!cell.vertex && !cell.edge) continue;
    if (!owner && cell.vertex && cell.box.w > 0 && cell.box.h > 0 && !s.text && s.shape !== "text" &&
        !s.group && s.container !== "1" && !s.swimlane && s.pointerEvents !== "0")
    {
      shapes.push(cell);
    }
    if (s.labelPosition && s.labelPosition !== "center" || s.verticalLabelPosition && s.verticalLabelPosition !== "middle" ||
        s.horizontal === "0")
    {
      if (cell.value) skipped.push(cell.id);
      continue;
    }
    const label = labelFor(cell, cell.box, owner);
    // Text inside a block typically names the block or a port. A detached
    // signal name is normally on the layer, alongside the wire.
    if (label && parent?.vertex && terminals.has(parent.id)) label.free = false;
    if (label) labels.push(label);
  }
  return { cells, settings, shapes, edges, labels, pins, skipped };
}
