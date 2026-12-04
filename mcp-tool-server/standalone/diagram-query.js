import { readGraphPages } from "./diagram-graph.js";
import { DEFAULT_JUNCTION_TOLERANCE } from "./drc-config.js";
import { findVisualConnections } from "./visual-connections.js";
import { traceDiagram } from "./trace-diagram.js";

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
    text: { type: "string", description: "Search IDs, names, labels and blocks containing a matching text cell. Detached annotations return matchBasis=geometry." },
    id: { type: "string", description: "Exact entity ID for get, neighbors, contents or search." },
    kind: { type: "string", enum: ["layer", "block", "group", "port", "edge", "label"], description: "Entity kind for search." },
    layer: { type: "string", description: "Exact layer ID or name for search." },
    limit: { type: "integer", minimum: 1, maximum: 100, default: 20, description: "Search page size." },
    offset: { type: "integer", minimum: 0, default: 0, description: "Search offset or nextOffset from the previous result." },
    depth: { type: "integer", minimum: 1, maximum: 5, default: 1, description: "Connection hops for neighbors." },
    direction: { type: "string", enum: ["in", "out", "both"], default: "both", description: "Direction of the saved edges to follow in neighbors." },
    includeVisualCandidates: { type: "boolean", default: false, description: "Report nearby shapes, ports and wire segments in neighbors or get on an edge." },
    trace: { type: "string", enum: ["saved", "visual"], default: "saved", description: "In neighbors, follow saved connections or also trace uniquely matched free endpoints." },
    imageMetadata: { type: "object", description: "Use drawn edge routes from get_diagram_image with includeRoutes on the same file snapshot." },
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

function matchingLabels(page, term)
{
  const saved = new Map(), visual = new Map();
  if (!term) return { saved, visual };
  const blocks = page.nodes.filter(function(node)
  {
    return node.kind === "block" && node.visible && node.bounds?.width > 0 && node.bounds.height > 0;
  }).sort(function(a, b) { return a.bounds.width * a.bounds.height - b.bounds.width * b.bounds.height; });
  for (const label of [...page.labels, ...page.nodes.filter(function(node) { return node.kind === "port" && node.blockId; })])
  {
    if (!label.label || !normalized(label.label).includes(term)) continue;
    if (label.blockId || label.parentId !== label.layerId)
    {
      const owner = label.blockId ?? label.parentId;
      if (!saved.has(owner)) saved.set(owner, label);
      continue;
    }
    if (!label.visible || !label.bounds) continue;
    // Text often lives on its own layer. Report the smallest containing
    // block(s) explicitly as visual candidates. Equal footprints stay ambiguous.
    const text = label.bounds;
    let bestArea = Infinity;
    for (const node of blocks)
    {
      const box = node.bounds, area = box.width * box.height;
      if (area > bestArea) break;
      if (box.x > text.x || box.y > text.y || box.x + box.width < text.x + text.width ||
          box.y + box.height < text.y + text.height) continue;
      bestArea = area;
      if (!visual.has(node.id)) visual.set(node.id, label);
    }
  }
  return { saved, visual };
}

function search(pages, options, limit, offset)
{
  const { text, id, layer, kind: requiredKind } = options;
  for (const [field, value] of Object.entries({ text, id, layer }))
  {
    if (value !== undefined && (typeof value !== "string" || !value.trim())) throw new Error("search requires non-empty " + field + ".");
  }
  if (requiredKind !== undefined && !queryDiagramSchema.properties.kind.enum.includes(requiredKind)) throw new Error("Unknown search kind.");
  if ([text, id, layer, requiredKind].every(function(value) { return value === undefined; })) throw new Error("search requires text, id, kind or layer.");
  const term = text && normalized(text);
  const matches = [];
  let found = 0;
  for (const { page } of pages)
  {
    const ref = pageRef(page);
    const layers = new Set(page.layers.filter(function(l) { return l.id === layer || l.name === layer; }).map(function(l) { return l.id; }));
    const owners = matchingLabels(page, term);
    for (const { kind, entity } of entities(page))
    {
      if ((requiredKind && kind !== requiredKind) || (id && id !== entity.id) ||
          (layer && !layers.has(kind === "layer" ? entity.id : entity.layerId))) continue;
      const label = entity.label ?? entity.name;
      const direct = !term || [entity.label, entity.name, entity.id].some(function(field)
      {
        return field && normalized(field).includes(term);
      });
      const associated = !direct ? owners.saved.get(entity.id) ?? owners.visual.get(entity.id) : null;
      if (!direct && !associated) continue;
      if (found++ < offset) continue;
      if (matches.length === limit) return { matches, nextOffset: found - 1 };
      const value = associated?.label ?? label ?? null;
      const excerpt = value?.length > 200 ? value.slice(0, 199).replace(/[\uD800-\uDBFF]$/u, "") + "…" : value;
      const match = { page: ref, id: entity.id, kind, label: excerpt };
      if (associated)
      {
        match.matchedLabelId = associated.id;
        match.matchBasis = owners.saved.has(entity.id) ? "parent" : "geometry";
      }
      if (kind === "label" && entity.parentId !== entity.layerId) match.ownerId = entity.parentId;
      matches.push(match);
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

function neighbors(page, scene, records, rootId, options)
{
  const { depth, direction, includeVisualCandidates, visualTolerance, trace } = options;
  const rootSection = records.get(rootId).section;
  if (rootSection !== "nodes" && rootSection !== "edges")
  {
    throw new Error("neighbors requires a block, group or port ID, or an edge ID.");
  }
  const edgeAttachments = page.edges.some(function(edge)
  {
    return [edge.source, edge.target].some(function(end) { return records.get(end.cellId)?.section === "edges"; });
  });
  if (trace === "visual" || rootSection === "edges" || edgeAttachments)
  {
    const result = traceDiagram(page, scene, records, rootId, options, MAX_ENTITIES, MAX_CONNECTIONS);
    const selection = { ids: result.nodeIds, edges: [], boundaryEdges: [], truncated: result.limited };
    for (const step of result.evidence.transitions)
    {
      if (step.candidateKind === "port") addEntity(selection, step.candidateId);
    }
    for (const id of result.edgeIds)
    {
      const complete = ["source", "target"].every(function(end) { return result.resolved.has(JSON.stringify([id, end])); });
      (complete ? selection.edges : selection.boundaryEdges).push(records.get(id).entity);
    }
    const graph = subgraph(page, records, rootId, selection);
    graph.trace = result.evidence;
    if (includeVisualCandidates)
    {
      graph.visualCandidates = findVisualConnections(page, scene, result.nodeIds, result.edgeIds, direction, visualTolerance, options.excludedLayers);
    }
    return graph;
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
  const visited = new Map([[rootId, 0]]);
  const seenEdges = new Set();
  const queue = [{ id: rootId, distance: 0 }];
  walk:
  for (let i = 0; i < queue.length; i++)
  {
    const { id, distance } = queue[i];
    if (distance >= depth || distance !== visited.get(id)) continue;
    for (const { edge, next } of incidences.get(id) ?? [])
    {
      // When the seed is a port, a round trip to that port must not open
      // all of its owner's other connections.
      const neighbor = next.status !== "attached" ? undefined :
        terminalIds(next).includes(rootId) ? rootId : [next.blockId, next.cellId, next.portId].find(function(candidate)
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
      const hop = records.get(neighbor)?.entity.junction ? 0 : 1;
      if (neighbor != null && (visited.get(neighbor) ?? Infinity) > distance + hop && addEntity(selection, neighbor))
      {
        visited.set(neighbor, distance + hop);
        queue.push({ id: neighbor, distance: distance + hop });
      }
    }
  }
  const graph = subgraph(page, records, rootId, selection, { includeTerminals: true });
  if (includeVisualCandidates)
  {
    graph.visualCandidates = findVisualConnections(page, scene, visited, seenEdges, direction, visualTolerance, options.excludedLayers);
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
      (terminal.status === "free" && scope.has(parentId));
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

export function queryGraph(xml, options, visualTolerance = DEFAULT_JUNCTION_TOLERANCE, excludedLayers = [], routes)
{
  const { page, mode, id, limit = 20, offset = 0, depth = 1, direction = "both", includeVisualCandidates = false } = options;
  if (page !== undefined && (typeof page !== "string" || !page.trim())) throw new Error("page must be a non-empty string.");
  if (!["search", "get", "neighbors", "contents"].includes(mode))
  {
    throw new Error('mode must be "search", "get", "neighbors" or "contents".');
  }

  if (typeof includeVisualCandidates !== "boolean") throw new Error("includeVisualCandidates must be a boolean.");
  const pages = readGraphPages(xml, page, { includeOverlaps: false, routes });
  if (mode === "search")
  {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("limit must be an integer from 1 to 100.");
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("offset must be a non-negative integer.");
    return search(pages, options, limit, offset);
  }

  if (typeof id !== "string" || !id.trim()) throw new Error(`${mode} requires an exact entity ID.`);
  if (mode === "neighbors")
  {
    if (!Number.isSafeInteger(depth) || depth < 1 || depth > 5) throw new Error("depth must be an integer from 1 to 5.");
    if (!["in", "out", "both"].includes(direction)) throw new Error('direction must be "in", "out" or "both".');
    if (!["saved", "visual"].includes(options.trace ?? "saved")) throw new Error('trace must be "saved" or "visual".');
  }
  const { page: matchedPage, scene, kind, entity } = locate(pages, id);
  if (mode === "get")
  {
    const result = { coordinateSpace: "page", page: pageRef(matchedPage), kind, entity };
    if (includeVisualCandidates && kind === "edge")
    {
      result.visualCandidates = findVisualConnections(matchedPage, scene, new Set(), new Set([id]), "both",
        visualTolerance, excludedLayers);
    }
    return result;
  }

  const records = new Map();
  for (const section of ["layers", "nodes", "edges", "labels"])
  {
    for (const record of matchedPage[section]) records.set(record.id, { section, entity: record });
  }
  if (mode === "neighbors")
  {
    return neighbors(matchedPage, scene, records, id, { depth, direction, includeVisualCandidates, visualTolerance,
      trace: options.trace ?? "saved", excludedLayers });
  }
  return contents(matchedPage, records, id, kind);
}
