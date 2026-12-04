import { pointDistance } from "./drc-model.js";
import { candidateShapes, excludedLayerIds, shapeDistance, visibleWire } from "./visual-connections.js";

const ends = ["source", "target"];
const MAX_COMPARISONS = 2000000;
const MAX_CANDIDATES = 100;
const knownOutlines = new Set(["rectangle", "ellipse", "rhombus", "group", "swimlane", "image"]);

function append(map, id, value)
{
  const list = map.get(id);
  if (list) list.push(value);
  else map.set(id, [value]);
}

function sideKey(id, end)
{
  return JSON.stringify([id, end]);
}

function pointGap(a, b)
{
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function usablePoint(point)
{
  return point && Number.isFinite(point.x) && Number.isFinite(point.y);
}

// Each inferred contact starts at a loose endpoint. Two segments that
// merely cross in their interiors never offer an endpoint to this scan.
function visualEnds(page, scene, tolerance, excludedLayers)
{
  const excluded = excludedLayerIds(page, excludedLayers);
  const shapes = candidateShapes(page, scene).filter(function(shape) { return !excluded.has(shape.layerId); });
  const wires = page.edges.filter(function(edge)
  {
    const cell = scene.cells.get(edge.id);
    return visibleWire(cell) && !cell.edgeRelative && !cell.untransformed && !excluded.has(edge.layerId);
  });
  const results = new Map();
  let comparisons = 0, truncated = false;
  scan:
  for (const edge of wires)
  {
    for (const end of ends)
    {
      const { cellId, portId, point } = edge[end];
      if (cellId != null || portId != null || !usablePoint(point)) continue;
      const candidates = [];
      for (const shape of shapes)
      {
        if (++comparisons > MAX_COMPARISONS) break scan;
        const distance = shapeDistance(point, shape);
        if (distance <= tolerance)
        {
          candidates.push({ candidateId: shape.id, candidateKind: shape.kind, distance,
            ...(shape.shape && !knownOutlines.has(shape.shape) ? { geometry: "bounding-box" } : {}) });
        }
      }
      for (const peer of wires)
      {
        if (++comparisons > MAX_COMPARISONS) break scan;
        if (edge === peer) continue;
        let atEnd = false;
        for (const candidateEnd of ends)
        {
          const other = peer[candidateEnd].point;
          if (!usablePoint(other)) continue;
          const distance = pointGap(point, other);
          if (distance > tolerance) continue;
          atEnd = true;
          candidates.push({ candidateId: peer.id, candidateKind: "edge", candidateEnd, distance });
        }
        if (atEnd) continue;
        let distance = Infinity, candidateOffset = null, offset = 0;
        for (const segment of scene.cells.get(peer.id).route?.segments ?? [])
        {
          if (++comparisons > MAX_COMPARISONS) break scan;
          const gap = pointDistance(point, segment);
          if (gap <= distance)
          {
            const { a, b, length } = segment;
            const along = ((point.x - a.x) * (b.x - a.x) + (point.y - a.y) * (b.y - a.y)) / length;
            const position = offset + Math.max(0, Math.min(length, along));
            if (gap < distance) candidateOffset = position;
            else if (position !== candidateOffset) candidateOffset = null;
            distance = gap;
          }
          offset += segment.length;
        }
        if (distance <= tolerance) candidates.push({ candidateId: peer.id, candidateKind: "edge", candidateEnd: "segment", candidateOffset, distance,
          ...(peer.path.basis !== "model" ? { geometry: "estimated-route" } : {}) });
      }
      if (candidates.length === 0) continue;
      candidates.sort(function(a, b) { return a.distance - b.distance; });
      if (candidates.length > MAX_CANDIDATES)
      {
        candidates.length = MAX_CANDIDATES;
        truncated = true;
      }
      results.set(sideKey(edge.id, end), { edgeId: edge.id, end, point, candidates });
    }
  }
  return { results, truncated: truncated || comparisons > MAX_COMPARISONS };
}

export function traceDiagram(page, scene, records, rootId, options, maxNodes, maxEdges)
{
  const { direction, depth, trace, visualTolerance, excludedLayers } = options;
  const visual = trace === "visual";
  const byId = new Map(), stops = new Map(), resolved = new Set();
  const evidence = { mode: trace, transitions: [], ambiguous: [], unknownDirection: [], truncated: false };
  function index(map, id, value)
  {
    append(map, id, value);
    const record = records.get(id)?.entity;
    if (record?.kind === "port" && records.get(record.parentId)?.section === "nodes") append(map, record.parentId, value);
  }
  function link(row)
  {
    resolved.add(sideKey(row.edgeId, row.end));
    append(byId, row.edgeId, { row, at: row.end, next: row.candidateId, enter: row.candidateEnd });
    index(byId, row.candidateId, { row, at: row.candidateEnd, next: row.edgeId, enter: row.end });
  }
  for (const edge of page.edges)
  {
    for (const end of ends)
    {
      const terminal = edge[end];
      const id = [terminal.portId, terminal.cellId, terminal.blockId].find(function(item)
      {
        const section = records.get(item)?.section;
        return section === "nodes" || section === "edges";
      });
      if (id == null) continue;
      const candidateKind = records.get(id).entity.kind ?? "edge";
      link({ edgeId: edge.id, end, candidateId: id, candidateKind,
        ...(candidateKind === "edge" ? { candidateEnd: "segment" } : {}), basis: "saved", point: terminal.point });
    }
  }
  if (visual)
  {
    const scan = visualEnds(page, scene, visualTolerance, excludedLayers);
    evidence.truncated = scan.truncated;
    for (const [key, stop] of scan.results)
    {
      const { edgeId, end, point, candidates } = stop;
      const first = candidates[0];
      // An end-to-end handoff must be unique when inspected from either
      // wire. An incumbent connector on the peer end keeps its attachment.
      const endpoint = first.candidateKind === "edge" && first.candidateEnd !== "segment";
      const reverse = endpoint && scan.results.get(sideKey(first.candidateId, first.candidateEnd));
      const mutual = reverse && reverse.candidates.length === 1 && reverse.candidates[0].candidateId === edgeId &&
        reverse.candidates[0].candidateEnd === end;
      if (candidates.length === 1 && !first.geometry && (!endpoint || mutual))
      {
        if (resolved.has(key)) continue;
        link({ edgeId, end, point, basis: "inferred", ...first });
        if (mutual) resolved.add(sideKey(first.candidateId, first.candidateEnd));
      }
      else
      {
        append(stops, edgeId, stop);
        for (const item of candidates) index(stops, item.candidateId, stop);
        if (reverse && !mutual) append(stops, edgeId, reverse);
      }
    }
  }

  const nodeIds = new Set(), edgeIds = new Set(), unknown = new Set();
  const queue = [], visits = new Map(), used = new Set(), reported = new Set();
  let limited = false, steps = 0;
  function travel(edge, end, entering)
  {
    if (direction === "both" || !end || end === "segment") return true;
    let forward = direction === "out";
    if (visual && (edge.source.cellId == null || edge.target.cellId == null))
    {
      const start = edge.startArrow !== "none", finish = edge.endArrow !== "none";
      if (!start && !finish) return entering;
      if (start && finish) return true;
      if (start) forward = !forward;
    }
    return end === ((entering === forward) ? "source" : "target");
  }
  function enqueue(id, enter, distance, offset)
  {
    if (distance > depth) return false;
    const record = records.get(id), wire = record.section === "edges";
    if (wire && !travel(record.entity, enter, true)) return false;
    const key = JSON.stringify([id, enter, offset]);
    if (visits.has(key) && visits.get(key) <= distance) return true;
    const ids = wire ? edgeIds : nodeIds;
    if (!ids.has(id) && ids.size === (wire ? maxEdges : maxNodes))
    {
      limited = true;
      return false;
    }
    ids.add(id);
    visits.set(key, distance);
    queue.push({ id, enter, distance, wire, offset });
    return true;
  }
  enqueue(rootId, undefined, 0);
  walk:
  for (let i = 0; i < queue.length; i++)
  {
    const { id, enter, distance, wire, offset } = queue[i];
    const entity = records.get(id).entity;
    const undirected = wire && visual && (entity.source.cellId == null || entity.target.cellId == null) &&
      entity.startArrow === "none" && entity.endArrow === "none";
    if (undirected) unknown.add(id);
    for (const stop of stops.get(id) ?? [])
    {
      if (reported.has(stop)) continue;
      if (reported.size === MAX_CANDIDATES) { evidence.truncated = true; break; }
      reported.add(stop);
      evidence.ambiguous.push(stop);
    }
    if (undirected && direction !== "both") continue;
    for (const { row, at, next, enter: nextEnd } of byId.get(id) ?? [])
    {
      if (++steps > MAX_COMPARISONS) { limited = true; break walk; }
      if (wire && (enter && enter === at && at !== "segment" || !travel(entity, at, false))) continue;
      if (wire && direction !== "both" && enter === "segment" && at === "segment")
      {
        // Two branches on the same trunk can only be traversed in the
        // direction of the arrow. A saved edge-to-edge binding may lack a
        // recoverable contact position, in which case ordering is unknown.
        if (offset == null || row.candidateOffset == null) continue;
        if (row.candidateOffset < offset && !travel(entity, "source", false)) continue;
        if (row.candidateOffset > offset && !travel(entity, "target", false)) continue;
      }
      const nextWire = records.get(next).section === "edges";
      if (!enqueue(next, nextEnd, distance + Number(nextWire), nextEnd === "segment" ? row.candidateOffset : undefined)) continue;
      const peer = records.get(next).entity;
      // Entering a block via one of its ports exposes that block's other
      // connections. A round trip to a port seed keeps the original scope.
      if (!nextWire && peer.kind === "port" && next !== rootId && records.get(peer.parentId)?.section === "nodes")
      {
        enqueue(peer.parentId, undefined, distance);
      }
      if (!used.has(row))
      {
        used.add(row);
        evidence.transitions.push(row);
      }
    }
  }
  evidence.unknownDirection = [...unknown];
  evidence.truncated ||= limited;
  return { nodeIds, edgeIds, evidence, limited, resolved };
}
