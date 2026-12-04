import { decompressDiagram, findPage, parseDiagrams } from "../src/pages.js";
import { decodeEntities, edgeLabelPoint, plainText, readScene, usesEditorRouting } from "./drc-model.js";

const XML_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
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
    portId,
    blockId: portId ? pin.portParent ?? (pin.port ? pin.cell : terminal?.a.parent) : undefined,
    ...(pin.missingCell || pin.missingPort ? { unresolved: true } : {}),
    anchor,
    point,
  };
}

function describeEdge(cell, scene, portIds)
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
    labelGeometry: label ? geometryOf(cell) : undefined,
    source: describeEndpoint(pins.source, points?.[0] ?? (pins.source.cell == null ? sourcePoint : undefined), scene.cells, portIds),
    target: describeEndpoint(pins.target, points?.at(-1) ?? (pins.target.cell == null ? targetPoint : undefined), scene.cells, portIds),
    routing: cell.style.edgeStyle || undefined,
    startArrow: cell.style.startArrow ?? "none",
    endArrow: cell.style.endArrow ?? "classic",
    path: { basis, points, waypoints, ...(!cell.origin ? { localWaypoints: cell.points } : {}) },
  };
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

function describeVertex(cell, scene, portIds)
{
  const owner = scene.cells.get(cell.a.parent);
  const kind = kindOf(cell, scene, portIds);
  const { box, style } = cell;
  const bounds = cell.g && box && !cell.edgeRelative ? { x: box.x, y: box.y, width: box.w, height: box.h } : undefined;
  return {
    ...identity(cell),
    kind,
    label: labelOf(cell),
    shape: style.shape ?? ["swimlane", "group", "ellipse", "rhombus", "triangle", "line", "image"].find(function(s)
    {
      return style[s] === "1";
    }),
    ownerId: owner?.edge ? owner.id : undefined,
    bounds,
    boundsBasis: bounds ? (cell.untransformed ? "untransformed" : "model") : "unresolved",
    position: owner?.route ? edgeLabelPoint(owner.route, cell.g || {}, cell.offset) : undefined,
    geometry: !bounds || cell.g?.relative === "1" ? geometryOf(cell) : undefined,
    rotation: style.rotation == null ? undefined : Number(style.rotation),
    collapsed: cell.a.collapsed === "1" || undefined,
  };
}

function pageGraph(diagram)
{
  const { index, attrs, body } = diagram;
  const scene = readScene(decompressDiagram(body), { allCells: true });
  const { cells, pins, settings } = scene;
  const layers = [], nodes = [], edges = [], labels = [];
  const portIds = new Set();
  for (const ends of pins.values())
  {
    for (const pin of [ends.source, ends.target])
    {
      if (pin.port) portIds.add(pin.port);
    }
  }
  for (const cell of cells.values())
  {
    if (cell.vertex && cells.get(cell.a.parent)?.vertex &&
        (cell.style.port === "1" || cell.g?.relative === "1" && kindOf(cell, scene, portIds) !== "label"))
    {
      portIds.add(cell.id);
    }
    if (cell.layerId === cell.id) layers.push({ id: cell.id, name: labelOf(cell) ?? null, visible: cell.visible });
  }
  for (const cell of cells.values())
  {
    if (cell.edge) edges.push(describeEdge(cell, scene, portIds));
    else if (cell.vertex)
    {
      const node = describeVertex(cell, scene, portIds);
      (node.kind === "label" ? labels : nodes).push(node);
    }
  }
  const size = settings.pageWidth != null && settings.pageHeight != null ?
    { width: Number(settings.pageWidth), height: Number(settings.pageHeight), scale: Number(settings.pageScale ?? 1) } : undefined;
  return { index, id: attrs.id ?? null, name: attrs.name ?? null, group: attrs.group, size,
    backgroundPageId: settings.backgroundPage, backgroundColor: settings.background, layers, nodes, edges, labels };
}

export function describeGraph(xml, page)
{
  const diagrams = parseDiagrams(xml);
  const decoded = diagrams.map(function(diagram)
  {
    const attrs = Object.fromEntries(Object.entries(diagram.attrs).map(function([key, value])
    {
      return [key, decodeEntities(value, XML_ENTITIES)];
    }));
    return { ...diagram, attrs };
  });
  const selected = page == null ? decoded : [findPage(decoded, page)];
  return { coordinateSpace: "page", pages: selected.map(pageGraph) };
}
