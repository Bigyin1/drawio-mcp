import { readGraphPages } from "./diagram-graph.js";
import { DEFAULT_JUNCTION_TOLERANCE } from "./drc-config.js";
import { findVisualConnections } from "./visual-connections.js";

const MAX_ENTITIES = 100;
const MAX_CONNECTIONS = 200;

export const queryDiagramSchema =
{
  type: "object",
  properties:
  {
    path: { type: "string", description: "Local .drawio, .xml, .drawio.svg or .drawio.png file." },
    page: { type: "string", description: "Optional zero-based index as a string, exact page name or page ID." },
    mode: { type: "string", enum: ["search", "get", "neighbors", "contents"] },
    text: { type: "string", description: "Label or layer name substring for search." },
    id: { type: "string", description: "Exact entity ID for get, neighbors or contents." },
    limit: { type: "integer", minimum: 1, maximum: 100, default: 20, description: "Search page size." },
    offset: { type: "integer", minimum: 0, default: 0, description: "Search offset or nextOffset from the previous result." },
    depth: { type: "integer", minimum: 1, maximum: 5, default: 1, description: "Connection hops for neighbors." },
    direction: { type: "string", enum: ["in", "out", "both"], default: "both", description: "Direction of the saved edges to follow in neighbors." },
    includeVisualCandidates: { type: "boolean", default: false, description: "Include geometrically plausible alternate connections in neighbors." },
  },
  required: ["path", "mode"],
};

function pageRef({ index, id, name })
{
  return { index, id, name };
}

function* entities(page)
{
  for (const layer of page.layers) yield { kind: "layer", entity: layer };
  for (const node of page.nodes) yield { kind: node.kind, entity: node };
  for (const edge of page.edges) yield { kind: "edge", entity: edge };
  for (const label of page.labels) yield { kind: "label", entity: label };
}

function normalized(text)
{
  return text.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();
}

function search(pages, text, limit, offset)
{
  const term = normalized(text);
  const matches = [];
  let found = 0;
  for (const { page } of pages)
  {
    const ref = pageRef(page);
    for (const { kind, entity } of entities(page))
    {
      const label = entity.label ?? entity.name;
      if (!label || !normalized(label).includes(term)) continue;
      if (found++ < offset) continue;
      if (matches.length === limit) return { matches, nextOffset: found - 1 };
      const excerpt = label.length > 200 ? label.slice(0, 199).replace(/[\uD800-\uDBFF]$/u, "") + "…" : label;
      matches.push({ page: ref, id: entity.id, kind, label: excerpt });
    }
  }
  return { matches, nextOffset: null };
}

function locate(pages, id)
{
  const matches = [];
  let result;
  for (const { page, scene } of pages)
  {
    for (const entry of entities(page))
    {
      if (entry.entity.id !== id) continue;
      matches.push(pageRef(page));
      result ??= { page, scene, ...entry };
      break;
    }
  }
  if (!result) throw new Error(`No entity with ID ${JSON.stringify(id)} found. Use search to find its page and ID.`);
  if (matches.length > 1)
  {
    throw new Error(`Entity ID ${JSON.stringify(id)} occurs on multiple pages. Set page to a page index or ID from ${JSON.stringify(matches)}.`);
  }
  return result;
}

function terminalIds(terminal)
{
  return [terminal.cellId, terminal.portId, terminal.blockId].filter(function(id) { return id != null; });
}

function collect(map, id, value)
{
  const list = map.get(id);
  if (list) list.push(value);
  else map.set(id, [value]);
}

function selectionFor(id)
{
  return { ids: new Set([id]), edges: [], boundaryEdges: [], truncated: false };
}

function addEntity(selection, id)
{
  if (selection.ids.has(id)) return true;
  if (selection.ids.size === MAX_ENTITIES)
  {
    selection.truncated = true;
    return false;
  }
  selection.ids.add(id);
  return true;
}

function addConnection(selection, connections, edge)
{
  if (selection.edges.length + selection.boundaryEdges.length === MAX_CONNECTIONS)
  {
    selection.truncated = true;
    return false;
  }
  connections.push(edge);
  return true;
}

function subgraph(page, records, rootId, selection, { includeTerminals = false } = {})
{
  const connections = [...selection.edges, ...selection.boundaryEdges];
  const edgeIds = new Set(connections.map(function(edge) { return edge.id; }));
  for (const edge of connections)
  {
    if (edge.layerId && records.has(edge.layerId)) addEntity(selection, edge.layerId);
    if (includeTerminals)
    {
      for (const terminal of [edge.source, edge.target])
      {
        for (const id of terminalIds(terminal))
        {
          const section = records.get(id)?.section;
          if (section === "nodes" || section === "labels") addEntity(selection, id);
        }
      }
    }
  }
  for (const label of page.labels)
  {
    if (edgeIds.has(label.ownerId)) addEntity(selection, label.id);
  }
  // Iterating the set also visits layer IDs added during the loop.
  for (const id of selection.ids)
  {
    const layer = records.get(id)?.entity.layerId;
    if (layer && records.has(layer)) addEntity(selection, layer);
  }
  const graph =
  {
    coordinateSpace: "page", page: pageRef(page), rootId, layers: [], nodes: [], labels: [],
    edges: selection.edges, boundaryEdges: selection.boundaryEdges, truncated: selection.truncated,
  };
  for (const id of selection.ids)
  {
    const { section, entity } = records.get(id);
    graph[section].push(entity);
  }
  return graph;
}

function neighbors(page, scene, records, rootId, { depth, direction, includeVisualCandidates, visualTolerance })
{
  if (records.get(rootId).section !== "nodes")
  {
    throw new Error("neighbors requires the ID of a block, group or port.");
  }
  const incidences = new Map();
  for (const edge of page.edges)
  {
    if (direction !== "in")
    {
      for (const id of new Set(terminalIds(edge.source))) collect(incidences, id, { edge, next: edge.target });
    }
    if (direction !== "out")
    {
      for (const id of new Set(terminalIds(edge.target))) collect(incidences, id, { edge, next: edge.source });
    }
  }

  const selection = selectionFor(rootId);
  const visited = new Set([rootId]);
  const seenEdges = new Set();
  const queue = [{ id: rootId, distance: 0 }];
  walk:
  for (let i = 0; i < queue.length; i++)
  {
    const { id, distance } = queue[i];
    if (distance === depth) break;
    for (const { edge, next } of incidences.get(id) ?? [])
    {
      // When the seed is a port, a round trip to that port must not open
      // all of its owner's other connections.
      const neighbor = terminalIds(next).includes(rootId) ? rootId : [next.blockId, next.cellId, next.portId].find(function(candidate)
      {
        return records.get(candidate)?.section === "nodes";
      });
      // Follow both incidences when a wire runs between ports of the same block.
      // Keep at most one copy of the connector in the result.
      if (!seenEdges.has(edge.id))
      {
        const connections = neighbor == null ? selection.boundaryEdges : selection.edges;
        if (!addConnection(selection, connections, edge)) break walk;
        seenEdges.add(edge.id);
      }
      if (neighbor != null && !visited.has(neighbor) && addEntity(selection, neighbor))
      {
        visited.add(neighbor);
        queue.push({ id: neighbor, distance: distance + 1 });
      }
    }
  }
  const graph = subgraph(page, records, rootId, selection, { includeTerminals: true });
  if (includeVisualCandidates)
  {
    graph.visualCandidates = findVisualConnections(page, scene, visited, seenEdges, direction, visualTolerance);
  }
  return graph;
}

function contents(page, records, rootId, kind)
{
  if (kind !== "layer" && kind !== "group")
  {
    throw new Error("contents requires the ID of a group or layer.");
  }
  const children = new Map();
  for (const { entity } of records.values())
  {
    if (entity.parentId != null) collect(children, entity.parentId, entity.id);
  }

  const scope = new Set([rootId]);
  const selection = selectionFor(rootId);
  for (const parent of scope)
  {
    for (const id of children.get(parent) ?? [])
    {
      if (scope.has(id)) continue;
      scope.add(id);
      const { section, entity } = records.get(id);
      if (section !== "edges" && !entity.ownerId) addEntity(selection, id);
    }
  }

  function terminalIn(terminal, parentId)
  {
    // A free endpoint inherits the scope of the edge's parent.
    return terminalIds(terminal).some(function(id) { return scope.has(id); }) ||
      (terminal.cellId == null && scope.has(parentId));
  }

  for (const edge of page.edges)
  {
    const sourceInside = terminalIn(edge.source, edge.parentId);
    const targetInside = terminalIn(edge.target, edge.parentId);
    if (!sourceInside && !targetInside) continue;
    if (!addConnection(selection, sourceInside && targetInside ? selection.edges : selection.boundaryEdges, edge)) break;
  }
  return subgraph(page, records, rootId, selection);
}

export function queryGraph(xml, options, visualTolerance = DEFAULT_JUNCTION_TOLERANCE)
{
  const { page, mode, text, id, limit = 20, offset = 0, depth = 1, direction = "both", includeVisualCandidates = false } = options;
  if (page !== undefined && (typeof page !== "string" || !page.trim())) throw new Error("page must be a non-empty string.");
  if (!["search", "get", "neighbors", "contents"].includes(mode))
  {
    throw new Error('mode must be "search", "get", "neighbors" or "contents".');
  }

  const pages = readGraphPages(xml, page, { includeOverlaps: false });
  if (mode === "search")
  {
    if (typeof text !== "string" || !text.trim()) throw new Error("search requires non-empty text.");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("limit must be an integer from 1 to 100.");
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("offset must be a non-negative integer.");
    return search(pages, text, limit, offset);
  }

  if (typeof id !== "string" || !id.trim()) throw new Error(`${mode} requires an exact entity ID.`);
  if (mode === "neighbors")
  {
    if (!Number.isSafeInteger(depth) || depth < 1 || depth > 5) throw new Error("depth must be an integer from 1 to 5.");
    if (!["in", "out", "both"].includes(direction)) throw new Error('direction must be "in", "out" or "both".');
    if (typeof includeVisualCandidates !== "boolean") throw new Error("includeVisualCandidates must be a boolean.");
  }
  const { page: matchedPage, scene, kind, entity } = locate(pages, id);
  if (mode === "get") return { coordinateSpace: "page", page: pageRef(matchedPage), kind, entity };

  const records = new Map();
  for (const section of ["layers", "nodes", "edges", "labels"])
  {
    for (const record of matchedPage[section]) records.set(record.id, { section, entity: record });
  }
  if (mode === "neighbors")
  {
    return neighbors(matchedPage, scene, records, id, { depth, direction, includeVisualCandidates, visualTolerance });
  }
  return contents(matchedPage, records, id, kind);
}
