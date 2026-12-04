import { decompressDiagram, findPage, parseDiagrams } from "../src/pages.js";
import { rotatedBounds } from "../../shared/mx-model.js";
import { decodeEntities, edgeLabelPoint, plainText, readScene, usesEditorRouting } from "./drc-model.js";
import { filterGraphPage, pageContentBounds } from "./diagram-region.js";
import { applyRenderedRoutes } from "./rendered-routes.js";

const XML_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const MAX_OVERLAPS = 1000;
const MAX_OVERLAP_COMPARISONS = 2000000;
const GEOMETRY_EPSILON = 1e-8;
const COLOR_KEYS = {
  fill: "fillColor",
  stroke: "strokeColor",
  text: "fontColor",
  gradient: "gradientColor",
  labelBackground: "labelBackgroundColor",
  labelBorder: "labelBorderColor",
};

function geometryOf(cell)
{
  if (!cell.g) return undefined;
  const { x, y, width, height, relative } = cell.g;
  return { x: Number(x ?? 0), y: Number(y ?? 0), width: Number(width ?? 0), height: Number(height ?? 0),
    relative: relative === "1", offset: cell.offset };
}

function labelOf(cell)
{
  return plainText(cell.value, cell.style.html === "1") || undefined;
}

function identity(cell)
{
  const colors = {};
  for (const [name, key] of Object.entries(COLOR_KEYS))
  {
    if (cell.style[key] !== undefined) colors[name] = cell.style[key];
  }
  return { id: cell.id, parentId: cell.a.parent ?? null, layerId: cell.layerId ?? null,
    ...(cell.syntheticId ? { syntheticId: true } : {}), name: cell.name,
    visible: cell.visible ?? null, link: cell.link, colors: Object.keys(colors).length ? colors : undefined };
}

function absolutePoint(origin, point)
{
  if (!origin || !point) return undefined;
  return { x: origin.x + point.x, y: origin.y + point.y };
}

function describeEndpoint(pin, point, cells, portIds)
{
  const terminal = cells.get(pin.cell);
  const portId = pin.port ?? (portIds.has(pin.cell) ? pin.cell : undefined);
  const anchor = pin.X != null && pin.Y != null ? { x: pin.X, y: pin.Y, dx: pin.Dx, dy: pin.Dy, perimeter: pin.Perimeter !== 0 } : undefined;
  const attached = pin.port ? cells.get(pin.port) : terminal;
  if (!point && anchor && !anchor.perimeter && attached?.box && !attached.untransformed && !attached.edgeRelative)
  {
    const { x, y, w, h } = attached.box;
    point = { x: x + w * anchor.x + anchor.dx, y: y + h * anchor.y + anchor.dy };
  }
  return {
    cellId: pin.cell,
    status: pin.missingCell || pin.missingPort ? "missing" : pin.cell == null && pin.port == null ? "free" : "attached",
    portId,
    blockId: portId ? portOwner(cells.get(portId), cells, portIds) ??
      (pin.port && terminal?.vertex && !portIds.has(terminal.id) ? terminal.id : undefined) : undefined,
    ...(pin.missingCell || pin.missingPort ? { unresolved: true } : {}),
    anchor,
    point,
  };
}

function portOwner(port, cells, portIds)
{
  const seen = new Set();
  for (let parent = cells.get(port?.a.parent); parent?.vertex && !seen.has(parent.id); parent = cells.get(parent.a.parent))
  {
    if (!portIds.has(parent.id)) return parent.id;
    seen.add(parent.id);
  }
}

function routeReason(cell, scene, pins)
{
  if (!cell.origin) return "missing-parent";
  if (usesEditorRouting(cell.style)) return "editor-routing";
  if (cell.untransformed || cell.edgeRelative) return "unsupported-transform";
  for (const end of ["source", "target"])
  {
    const pin = pins[end], target = scene.cells.get(pin.port ?? pin.cell);
    if (pin.missingCell || pin.missingPort) return "missing-" + end + "-reference";
    if (target?.edge || target?.edgeRelative) return "edge-terminal";
    if (target?.untransformed) return "transformed-terminal";
    if (pin.cell == null && !cell[end + "Point"]) return "missing-" + end + "-point";
  }
  return "unresolved-geometry";
}

function describeEdge(cell, scene, portIds, textBox)
{
  const pins = scene.pins.get(cell.id);
  const segments = cell.route?.segments;
  const points = segments && [segments[0].a, ...segments.map(function(segment) { return segment.b; })];
  const waypoints = cell.origin ? cell.points.map(function(point) { return absolutePoint(cell.origin, point); }) : undefined;
  const sourcePoint = absolutePoint(cell.origin, cell.sourcePoint);
  const targetPoint = absolutePoint(cell.origin, cell.targetPoint);
  const label = labelOf(cell);
  let basis = usesEditorRouting(cell.style) ? "editor" : "unresolved";
  if (points)
  {
    const fixed = [pins.source, pins.target].every(function(pin)
    {
      return pin.cell == null || (pin.X != null && pin.Y != null && !pin.Perimeter);
    });
    basis = fixed && !cell.route.approximate && (!cell.style.jumpStyle || cell.style.jumpStyle === "none") ? "model" : "estimate";
  }
  return {
    ...identity(cell),
    label,
    labelPosition: segments && label ? edgeLabelPoint(cell.route, cell.g || {}, cell.offset) : undefined,
    labelBounds: textBox && { x: textBox.x, y: textBox.y, width: textBox.w, height: textBox.h },
    labelBoundsBasis: textBox ? "estimate" : undefined,
    labelGeometry: label ? geometryOf(cell) : undefined,
    source: describeEndpoint(pins.source, points?.[0] ?? (pins.source.cell == null ? sourcePoint : undefined), scene.cells, portIds),
    target: describeEndpoint(pins.target, points?.at(-1) ?? (pins.target.cell == null ? targetPoint : undefined), scene.cells, portIds),
    routing: cell.style.noEdgeStyle === "1" ? "none" : cell.style.edgeStyle || undefined,
    startArrow: cell.style.startArrow ?? "none",
    endArrow: cell.style.endArrow ?? "classic",
    path: { basis, points, waypoints, ...(!points ? { reason: routeReason(cell, scene, pins) } : {}),
      ...(!cell.origin ? { localWaypoints: cell.points } : {}) },
  };
}

function isJunction(style)
{
  return style.shape === "waypoint" || style.waypoint === "1" || style.junction === "1";
}

function kindOf(cell, scene, portIds)
{
  const parent = scene.cells.get(cell.a.parent);
  const s = cell.style;
  if (portIds.has(cell.id)) return "port";
  if (parent?.edge || s.text === "1" || s.shape === "text" || s.edgeLabel === "1" || s.shape === "edgeLabel") return "label";
  const containsBlocks = cell.children.some(function(child)
  {
    return child.vertex && !portIds.has(child.id) && child.g?.relative !== "1" &&
      child.style.text !== "1" && child.style.shape !== "text";
  });
  if (s.group === "1" || s.shape === "group" || s.swimlane === "1" || s.shape === "swimlane" ||
      s.container === "1" || containsBlocks)
  {
    return "group";
  }
  return "block";
}

function describeVertex(cell, scene, portIds, textBox)
{
  const owner = scene.cells.get(cell.a.parent);
  const kind = kindOf(cell, scene, portIds);
  const { box, style } = cell;
  const textOnly = kind === "label" || style.text === "1" || style.shape === "text" || style.edgeLabel === "1";
  const relative = cell.g?.relative === "1";
  const position = owner?.route && relative ? edgeLabelPoint(owner.route, cell.g, cell.offset) : undefined;
  let frame = cell.g && box && (!cell.edgeRelative || owner?.edge && !relative && !owner.edgeRelative) ? box : undefined;
  if (position) frame = { ...box, ...position };
  if (frame && textOnly && !relative && cell.offset)
  {
    frame = { ...frame, x: frame.x + cell.offset.x, y: frame.y + cell.offset.y };
  }
  const labelFrame = textOnly && frame && (!frame.w || !frame.h) ? textBox : undefined;
  const display = labelFrame ?? frame;
  const unrotated = display && { x: display.x, y: display.y, width: display.w, height: display.h };
  const rotation = Number(style.rotation ?? 0);
  const rotated = unrotated && Number.isFinite(rotation) && rotation % 360 !== 0;
  const bounds = rotated ? rotatedBounds(unrotated, rotation) : unrotated;
  return {
    ...identity(cell),
    kind,
    blockId: kind === "port" ? portOwner(cell, scene.cells, portIds) : undefined,
    junction: isJunction(style) || undefined,
    zOrder: cell.order,
    label: labelOf(cell),
    shape: style.shape ?? ["swimlane", "group", "ellipse", "rhombus", "triangle", "line", "image"].find(function(s)
    {
      return style[s] === "1";
    }),
    ownerId: owner?.edge ? owner.id : undefined,
    bounds,
    boundsBasis: bounds ? (labelFrame || position ? "estimate" : "model") : "unresolved",
    unrotatedBounds: rotated ? unrotated : undefined,
    position,
    localGeometry: geometryOf(cell),
    geometry: !bounds || cell.g?.relative === "1" ? geometryOf(cell) : undefined,
    rotation: style.rotation == null ? undefined : Number(style.rotation),
    collapsed: cell.a.collapsed === "1" || undefined,
  };
}

function fillOpacity(style, fillColor)
{
  if (fillColor === "none") return 0;
  if (fillColor == null && style.fillOpacity == null && style.opacity == null) return undefined;
  const opacity = Number(style.opacity ?? 100) / 100;
  const fill = Number(style.fillOpacity ?? 100) / 100;
  if (!Number.isFinite(opacity) || !Number.isFinite(fill)) return undefined;
  return Math.max(0, Math.min(1, opacity)) * Math.max(0, Math.min(1, fill));
}

function describeOverlaps(nodes, cells)
{
  const shapes = [], overlaps = [], skippedCells = [];
  for (const { id, bounds, visible, zOrder } of nodes)
  {
    const { style } = cells.get(id);
    if (visible === false || Number(style.opacity) === 0) continue;

    // The named group style supplies neither a fill nor a stroke by default.
    const groupStyle = style.group === "1" || style.shape === "group";
    const fillColor = style.fillColor ?? (groupStyle ? "none" : undefined);
    if (groupStyle && fillColor === "none" && (style.strokeColor ?? "none") === "none") continue;
    if (!bounds)
    {
      skippedCells.push(id);
      continue;
    }
    if (bounds.width <= 0 || bounds.height <= 0) continue;
    shapes.push({ id, zOrder, box: bounds, fillOpacity: fillOpacity(style, fillColor) });
  }

  // Sweep from left to right. Dense pages still need a limit on both pair
  // comparisons and the size of the result sent to the agent.
  shapes.sort(function(a, b) { return a.box.x - b.box.x || a.zOrder - b.zOrder; });
  let comparisons = 0;
  for (let i = 0; i < shapes.length; i++)
  {
    const a = shapes[i];
    for (let j = i + 1; j < shapes.length; j++)
    {
      const b = shapes[j];
      const x = b.box.x, y = Math.max(a.box.y, b.box.y);
      if (x >= a.box.x + a.box.width) break;
      if (++comparisons > MAX_OVERLAP_COMPARISONS)
      {
        return { overlaps, overlapCoverage: { skippedCells, truncated: true } };
      }
      const width = Math.min(a.box.x + a.box.width, b.box.x + b.box.width) - x;
      const height = Math.min(a.box.y + a.box.height, b.box.y + b.box.height) - y;
      if (width <= GEOMETRY_EPSILON || height <= GEOMETRY_EPSILON) continue;
      if (overlaps.length === MAX_OVERLAPS)
      {
        return { overlaps, overlapCoverage: { skippedCells, truncated: true } };
      }
      const [top, bottom] = a.zOrder > b.zOrder ? [a, b] : [b, a];
      overlaps.push({
        topId: top.id,
        bottomId: bottom.id,
        region: { x, y, width, height },
        bottomFraction: Math.min(1, (width / bottom.box.width) * (height / bottom.box.height)),
        topFillOpacity: top.fillOpacity,
      });
    }
  }
  return { overlaps, overlapCoverage: { skippedCells, truncated: false } };
}

function pageGraph(diagram, scene, includeOverlaps)
{
  const { index, attrs } = diagram;
  const { cells, pins, settings } = scene;
  const layers = [], nodes = [], edges = [], labels = [];
  const textBounds = new Map(scene.labels.map(function(label) { return [label.id, label.box]; }));
  const portIds = new Set();
  const terminals = new Set();
  for (const ends of pins.values())
  {
    for (const pin of [ends.source, ends.target])
    {
      if (pin.port) portIds.add(pin.port);
      if (pin.cell) terminals.add(pin.cell);
    }
  }
  for (const cell of cells.values())
  {
    if (cell.vertex && !isJunction(cell.style) && (cell.style.port === "1" || cells.get(cell.a.parent)?.vertex &&
        (terminals.has(cell.id) && kindOf(cell, scene, portIds) === "label" ||
         cell.g?.relative === "1" && kindOf(cell, scene, portIds) !== "label")))
    {
      portIds.add(cell.id);
    }
    if (cell.layerId === cell.id) layers.push({ id: cell.id, name: labelOf(cell) ?? null, visible: cell.visible });
  }
  for (const cell of cells.values())
  {
    if (cell.edge) edges.push(describeEdge(cell, scene, portIds, textBounds.get(cell.id)));
    else if (cell.vertex)
    {
      const node = describeVertex(cell, scene, portIds, textBounds.get(cell.id));
      (node.kind === "label" ? labels : nodes).push(node);
    }
  }
  const size = settings.pageWidth != null && settings.pageHeight != null ?
    { width: Number(settings.pageWidth), height: Number(settings.pageHeight), scale: Number(settings.pageScale ?? 1) } : undefined;
  const page = { index, id: attrs.id ?? null, name: attrs.name ?? null, group: attrs.group, size,
    backgroundPageId: settings.backgroundPage, backgroundColor: settings.background, layers, nodes, edges, labels,
    ...(includeOverlaps ? describeOverlaps(nodes, cells) : {}) };
  page.contentBounds = pageContentBounds(page);
  return page;
}

export function pageDiagrams(xml)
{
  return parseDiagrams(xml).map(function(diagram)
  {
    const attrs = Object.fromEntries(Object.entries(diagram.attrs).map(function([key, value])
    {
      return [key, decodeEntities(value, XML_ENTITIES)];
    }));
    return { ...diagram, attrs };
  });
}

export function* readGraphPages(xml, page, { includeOverlaps = true, routes } = {})
{
  const diagrams = pageDiagrams(xml);
  const selected = page == null ? diagrams : [findPage(diagrams, page)];
  for (const diagram of selected)
  {
    const scene = readScene(decompressDiagram(diagram.body), { allCells: true });
    const graph = pageGraph(diagram, scene, includeOverlaps);
    applyRenderedRoutes(graph, routes);
    yield { page: graph, scene };
  }
}

export function describeGraph(xml, page, options = {})
{
  return { coordinateSpace: "page", pages: Array.from(readGraphPages(xml, page, options), function(result)
  {
    return filterGraphPage(result.page, options);
  }) };
}
