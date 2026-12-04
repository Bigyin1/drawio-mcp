import { pointDistance, samePin } from "./drc-model.js";

const MAX_COMPARISONS = 2000000;
const MAX_MATCHES = 100;

export function visibleWire(cell)
{
  return cell.visible === true && cell.style.strokeColor !== "none" && cell.style.strokeOpacity !== "0";
}

export function shapeDistance({ x, y }, { bounds, kind, shape, rotation, unrotatedBounds })
{
  if (unrotatedBounds)
  {
    bounds = unrotatedBounds;
    const cx = bounds.x + bounds.width / 2, cy = bounds.y + bounds.height / 2;
    const dx = x - cx, dy = y - cy, angle = -rotation * Math.PI / 180;
    x = cx + Math.cos(angle) * dx - Math.sin(angle) * dy;
    y = cy + Math.sin(angle) * dx + Math.cos(angle) * dy;
  }
  if (["ellipse", "rhombus"].includes(shape) && bounds.width > 0 && bounds.height > 0)
  {
    const rx = bounds.width / 2, ry = bounds.height / 2;
    const dx = Math.abs(x - bounds.x - rx), dy = Math.abs(y - bounds.y - ry);
    if (shape === "rhombus")
    {
      if (kind === "port" && dx / rx + dy / ry <= 1) return 0;
      return pointDistance({ x: dx, y: dy }, { a: { x: rx, y: 0 }, b: { x: 0, y: ry }, length: Math.hypot(rx, ry) });
    }
    const radial = Math.hypot(dx / rx, dy / ry);
    if (kind === "port" && radial <= 1) return 0;
    if (radial === 0) return Math.min(rx, ry);
    // Radial projection gives a conservative upper bound on the distance.
    return Math.hypot(dx, dy) * Math.abs(1 - 1 / radial);
  }
  const right = bounds.x + bounds.width, bottom = bounds.y + bounds.height;
  const dx = Math.max(bounds.x - x, x - right, 0), dy = Math.max(bounds.y - y, y - bottom, 0);
  if (dx || dy) return Math.hypot(dx, dy);
  if (kind === "port") return 0;
  return Math.min(x - bounds.x, right - x, y - bounds.y, bottom - y);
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
      (node.kind === "port" || node.bounds.width > 0 && node.bounds.height > 0) &&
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
  const wires = scene.edges.filter(function(wire) { return visibleWire(wire.cell) && !excluded.has(wire.cell.layerId); });
  const nearbyShapes = shapes.filter(function(shape)
  {
    return nodeIds.has(shape.id) || shape.kind === "port" && nodeIds.has(shape.parentId);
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
    const { edgeId, point, pin, attached } = endpoint;
    for (const shape of candidateShapes)
    {
      tick();
      if (attached.has(shape.id)) continue;
      const distance = shapeDistance(point, shape);
      if (distance <= tolerance) yield { candidateId: shape.id, candidateKind: shape.kind, distance };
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
      let distance = Infinity;
      for (const segment of wire.segments)
      {
        tick();
        distance = Math.min(distance, pointDistance(point, segment));
        if (distance === 0) break;
      }
      if (distance <= tolerance) yield { candidateId: wire.id, candidateKind: "edge", distance };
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
            cell.untransformed || cell.edgeRelative || scene.cells.get(attachedTo)?.visible === false)
        {
          if (inGraph) unresolvedEndpoints++;
          continue;
        }
        const endpoint =
        {
          edgeId: edge.id, point, pin: scene.pins.get(edge.id)[end], attached: attachedIds(terminal, scene.cells),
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
