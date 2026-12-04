import { samePin } from "./drc-model.js";

const MAX_COMPARISONS = 2000000;
const MAX_MATCHES = 100;
const knownOutlines = new Set(["rectangle", "ellipse", "rhombus", "group", "swimlane", "image"]);

export function visibleWire(cell)
{
  return cell?.visible === true && cell.style.strokeColor !== "none" && cell.style.strokeOpacity !== "0";
}

export function segmentContact(point, { a, b, length })
{
  const along = Math.min(length, Math.max(0, ((point.x - a.x) * (b.x - a.x) + (point.y - a.y) * (b.y - a.y)) / length));
  const candidatePoint = { x: a.x + along * (b.x - a.x) / length, y: a.y + along * (b.y - a.y) / length };
  return { candidatePoint, along, distance: Math.hypot(point.x - candidatePoint.x, point.y - candidatePoint.y) };
}

function shapeContact(point, { bounds, kind, shape, rotation, unrotatedBounds })
{
  let { x, y } = point;
  let origin, angle;
  if (unrotatedBounds)
  {
    bounds = unrotatedBounds;
    origin = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
    angle = rotation * Math.PI / 180;
    ({ x, y } = rotate(point, origin, -angle));
  }
  let candidatePoint;
  if (["ellipse", "rhombus"].includes(shape) && bounds.width > 0 && bounds.height > 0)
  {
    const rx = bounds.width / 2, ry = bounds.height / 2;
    const cx = bounds.x + rx, cy = bounds.y + ry;
    const dx = Math.abs(x - cx), dy = Math.abs(y - cy);
    if (shape === "rhombus")
    {
      if (kind === "port" && dx / rx + dy / ry <= 1) return { candidatePoint: point, distance: 0 };
      const { candidatePoint: quadrant } = segmentContact({ x: dx, y: dy },
        { a: { x: rx, y: 0 }, b: { x: 0, y: ry }, length: Math.hypot(rx, ry) });
      candidatePoint = { x: cx + (x < cx ? -1 : 1) * quadrant.x, y: cy + (y < cy ? -1 : 1) * quadrant.y };
    }
    else
    {
      const radial = Math.hypot(dx / rx, dy / ry);
      if (kind === "port" && radial <= 1) return { candidatePoint: point, distance: 0 };
      // Radial projection gives a conservative upper bound on the distance.
      candidatePoint = radial ? { x: cx + (x - cx) / radial, y: cy + (y - cy) / radial } :
        rx <= ry ? { x: cx + rx, y: cy } : { x: cx, y: cy + ry };
    }
  }
  else
  {
    const right = bounds.x + bounds.width, bottom = bounds.y + bounds.height;
    candidatePoint = { x: Math.max(bounds.x, Math.min(right, x)), y: Math.max(bounds.y, Math.min(bottom, y)) };
    if (kind !== "port" && candidatePoint.x === x && candidatePoint.y === y)
    {
      const sides = [x - bounds.x, right - x, y - bounds.y, bottom - y];
      switch (sides.indexOf(Math.min(...sides)))
      {
        case 0: candidatePoint.x = bounds.x; break;
        case 1: candidatePoint.x = right; break;
        case 2: candidatePoint.y = bounds.y; break;
        case 3: candidatePoint.y = bottom; break;
      }
    }
  }
  if (origin) candidatePoint = rotate(candidatePoint, origin, angle);
  return { candidatePoint, distance: Math.hypot(candidatePoint.x - point.x, candidatePoint.y - point.y) };
}

export function shapeCandidate(point, shape)
{
  return { candidateId: shape.id, candidateKind: shape.kind, ...shapeContact(point, shape),
    reason: shape.junction ? "junction" : shape.kind === "port" ? "port" : "shape-outline",
    ...(shape.blockId ? { candidateBlockId: shape.blockId } : {}),
    ...(!shape.junction && shape.shape && !knownOutlines.has(shape.shape) ? { geometry: "bounding-box" } : {}) };
}

function rotate(point, origin, angle)
{
  const dx = point.x - origin.x, dy = point.y - origin.y;
  return { x: origin.x + Math.cos(angle) * dx - Math.sin(angle) * dy,
    y: origin.y + Math.sin(angle) * dx + Math.cos(angle) * dy };
}

export function wireSegments(edge, cell)
{
  if (edge.path.basis !== "drawio") return cell.route?.segments ?? [];
  const segments = [];
  const points = edge.path.points;
  for (let i = 1; i < points.length; i++)
  {
    const a = points[i - 1], b = points[i], length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length > 0) segments.push({ a, b, length });
  }
  return segments;
}

function attachedIds(terminal, cells)
{
  const ids = new Set([terminal.cellId, terminal.portId, terminal.blockId]);
  // The perimeter of an enclosing group is not an alternate terminal.
  for (const id of ids)
  {
    const parent = cells.get(id)?.a.parent;
    if (parent != null) ids.add(parent);
  }
  return ids;
}

function compareMatches(a, b)
{
  return a.distance - b.distance;
}

export function candidateShapes(page, scene)
{
  return page.nodes.filter(function(node)
  {
    const { a, style } = scene.cells.get(node.id);
    const emptyGroup = (style.group === "1" || style.shape === "group") &&
      (style.fillColor ?? "none") === "none" && (style.strokeColor ?? "none") === "none";
    return node.visible === true && node.boundsBasis === "model" && !emptyGroup &&
      (node.junction || node.kind === "port" || node.bounds.width > 0 && node.bounds.height > 0) &&
      (a.connectable ?? style.connectable) !== "0" && style.pointerEvents !== "0";
  });
}

export function excludedLayerIds(page, names)
{
  return new Set(page.layers.filter(function(layer)
  {
    return names.includes(layer.id) || names.includes(layer.name);
  }).map(function(layer) { return layer.id; }));
}

export function findVisualConnections(page, scene, nodeIds, edgeIds, direction, tolerance, excludeLayers = [])
{
  const excluded = excludedLayerIds(page, excludeLayers);
  const shapes = candidateShapes(page, scene).filter(function(shape) { return !excluded.has(shape.layerId); });
  const wires = page.edges.flatMap(function(edge)
  {
    const cell = scene.cells.get(edge.id);
    if (!visibleWire(cell) || excluded.has(edge.layerId)) return [];
    const segments = wireSegments(edge, cell);
    return segments.length ? [{ id: edge.id, segments, ends: scene.pins.get(edge.id), path: edge.path }] : [];
  });
  const nearbyShapes = shapes.filter(function(shape)
  {
    return nodeIds.has(shape.id) || nodeIds.has(shape.blockId);
  });
  const nearbyWires = wires.filter(function(wire) { return edgeIds.has(wire.id); });
  const matches = [];
  let comparisons = 0, unresolvedEndpoints = 0, truncated = false;
  const limit = {};
  function tick()
  {
    if (++comparisons > MAX_COMPARISONS) throw limit;
  }

  function* candidates(endpoint, candidateShapes, candidateWires)
  {
    const { edgeId, point, pin, attached, free } = endpoint;
    for (const shape of candidateShapes)
    {
      tick();
      if (attached.has(shape.id)) continue;
      const { candidateId, candidateKind, distance, ...evidence } = shapeCandidate(point, shape);
      if (distance <= tolerance) yield { candidateId, candidateKind, distance, ...(free ? evidence : {}) };
    }
    for (const wire of candidateWires)
    {
      tick();
      if (wire.id === edgeId || attached.has(wire.id)) continue;
      if (["source", "target"].some(function(end)
      {
        const p = end === "source" ? wire.segments[0].a : wire.segments.at(-1).b;
        return samePin(pin, wire.ends[end]) && Math.hypot(point.x - p.x, point.y - p.y) <= tolerance;
      })) continue;
      let closest;
      for (const segment of wire.segments)
      {
        tick();
        const contact = segmentContact(point, segment);
        if (!closest || contact.distance < closest.distance) closest = contact;
        if (closest.distance === 0) break;
      }
      if (closest?.distance <= tolerance) yield { candidateId: wire.id, candidateKind: "edge", distance: closest.distance,
        ...(free ? { candidatePoint: closest.candidatePoint, reason: "wire-segment", geometryBasis: wire.path.basis } : {}) };
    }
  }

  try
  {
    for (const edge of page.edges)
    {
      const cell = scene.cells.get(edge.id);
      if (!visibleWire(cell) || excluded.has(cell.layerId)) continue;
      const inGraph = edgeIds.has(edge.id);
      for (const end of ["source", "target"])
      {
        if (!inGraph && (end === "source" ? direction === "in" : direction === "out")) continue;
        const terminal = edge[end];
        const attachedTo = terminal.portId ?? terminal.cellId;
        const point = terminal.point;
        if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) ||
            (edge.path.basis !== "drawio" && (cell.untransformed || cell.edgeRelative)) ||
            scene.cells.get(attachedTo)?.visible === false)
        {
          if (inGraph) unresolvedEndpoints++;
          continue;
        }
        const endpoint =
        {
          edgeId: edge.id, point, pin: scene.pins.get(edge.id)[end], attached: attachedIds(terminal, scene.cells),
          free: terminal.status === "free",
        };
        // A loose end may touch a queried node even when its wire was absent from the model traversal.
        if (!inGraph && candidates(endpoint, nearbyShapes, nearbyWires).next().done) continue;
        for (const match of candidates(endpoint, shapes, wires))
        {
          matches.push({ edgeId: edge.id, end, point, attachedTo, ...match });
          if (matches.length === 2 * MAX_MATCHES)
          {
            matches.sort(compareMatches);
            matches.length = MAX_MATCHES;
            truncated = true;
          }
        }
      }
    }
  }
  catch (error)
  {
    if (error !== limit) throw error;
    truncated = true;
  }
  matches.sort(compareMatches);
  if (matches.length > MAX_MATCHES)
  {
    matches.length = MAX_MATCHES;
    truncated = true;
  }
  for (const match of matches) match.distance = Math.round(match.distance * 100) / 100;
  return { tolerance, matches, unresolvedEndpoints, truncated };
}
