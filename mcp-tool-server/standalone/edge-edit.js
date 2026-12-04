import { SaxesParser } from "saxes";
import { escapeXml } from "../../shared/semantic/xml-writer.js";
import { readScene } from "./drc-model.js";

const ends = ["source", "target"];
const MAX_WAYPOINTS = 1000;
const pointSchema =
{
  type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"],
};
const terminalSchema =
{
  oneOf:
  [
    { type: "object", properties: { point: pointSchema }, required: ["point"], additionalProperties: false },
    {
      type: "object", required: ["cellId"], additionalProperties: false,
      properties:
      {
        cellId: { type: "string", description: "Block, junction or port to attach." },
        portId: { type: "string", description: "Existing descendant port of cellId." },
        anchor: { type: "object", required: ["x", "y"], properties: { ...pointSchema.properties,
          dx: { type: "number" }, dy: { type: "number" }, perimeter: { type: "boolean" } } },
        createPort: { type: "object", required: ["point"], properties:
        {
          point: pointSchema, id: { type: "string" }, name: { type: "string" },
        } },
      },
    },
  ],
};

export const edgeEditSchema =
{
  type: "object", required: ["path", "edgeId"],
  properties:
  {
    path: { type: "string", description: "Editable .drawio, .xml, .drawio.svg or .drawio.png." },
    page: { type: "string", description: "Page index, name or ID. Defaults to 0." },
    edgeId: { type: "string", description: "Saved cell ID of the edge." },
    source: terminalSchema,
    target: terminalSchema,
    waypoints: { type: "array", items: pointSchema, maxItems: MAX_WAYPOINTS,
      description: "Ordered manual bends in page coordinates. An empty array makes a straight route." },
    preserveConnections: { type: "boolean", description: "Reject changes to saved terminals, ports or anchors." },
    apply: { type: "boolean", default: false, description: "Write the edit. The default returns a diff without writing." },
    snapshotId: { type: "string", description: "Optional source snapshot ID from describe_diagram or an edit preview." },
    preview: { type: "object", properties:
    {
      renderer: { type: "string", enum: ["native", "firefox"] },
      region: { type: "object", required: ["x", "y", "width", "height"], properties: { ...pointSchema.properties,
        width: { type: "number", exclusiveMinimum: 0 }, height: { type: "number", exclusiveMinimum: 0 } } },
      scale: { type: "number", exclusiveMinimum: 0 },
    }, description: "Return a PNG of the proposed edit. Region defaults to the edited route." },
  },
};

function isPoint(point)
{
  return Number.isFinite(point?.x) && Number.isFinite(point?.y);
}

function isId(id)
{
  return typeof id === "string" && id.trim().length > 0;
}

function styleWith(style, updates)
{
  const kept = (style ?? "").split(";").filter(function(token) { return !updates.has(token.split("=", 1)[0]); });
  const added = [];
  for (const [key, value] of updates)
  {
    if (value !== undefined) added.push(key + "=" + value);
  }
  const existing = kept.join(";");
  return added.length ? existing + (existing && !existing.endsWith(";") ? ";" : "") + added.join(";") + ";" : existing;
}

function setAttributes(tag, updates)
{
  const unchanged = tag.replace(/\s+([^\s=]+)\s*=\s*(?:"[^"]*"|'[^']*')/g, function(attribute, name)
  {
    return updates.has(name) ? "" : attribute;
  });
  const attrs = [];
  for (const [name, value] of updates)
  {
    if (value !== undefined) attrs.push(" " + name + '="' + escapeXml(value) + '"');
  }
  return unchanged.replace(/\s*\/?>$/, function(closing) { return attrs.join("") + closing; });
}

function findRanges(xml, id)
{
  const stack = [];
  const parser = new SaxesParser();
  let edge, geometry, root;
  const children = [];
  parser.on("opentag", function({ name, attributes, isSelfClosing })
  {
    const openEnd = parser.position;
    const frame = { name, attributes, openEnd, start: xml.lastIndexOf("<", openEnd - 1), isSelfClosing };
    const parent = stack.at(-1);
    if (stack.length === 1 && name === "root") root = frame;
    if (name === "mxCell" && (parent === root || (stack.length === 3 && stack[1] === root)) &&
        (parent === root ? attributes.id : parent.attributes.id || attributes.id) === id) edge = frame;
    if (parent === edge && name === "mxGeometry") geometry = frame;
    if (parent === geometry && ((name === "mxPoint" && ends.some(function(end) { return attributes.as === end + "Point"; })) ||
        (name === "Array" && attributes.as === "points")))
    {
      children.push(frame);
    }
    stack.push(frame);
  });
  parser.on("closetag", function()
  {
    const frame = stack.pop();
    frame.end = parser.position;
    frame.close = frame.isSelfClosing ? frame.end : xml.lastIndexOf("</", frame.end - 1);
  });
  parser.write(xml).close();
  return { root, edge, geometry, children };
}

function applySplices(xml, splices)
{
  splices.sort(function(a, b) { return b.start - a.start; });
  for (const { start, end, value } of splices) xml = xml.slice(0, start) + value + xml.slice(end);
  return xml;
}

function pointXml(point, origin, name)
{
  const x = point.x - origin.x, y = point.y - origin.y;
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("Point is outside the edge's coordinate range.");
  return '<mxPoint x="' + x + '" y="' + y + '"' + (name ? ' as="' + name + '"' : "") + "/>";
}

function portOwner(port, owner, cells)
{
  const seen = new Set([port.id]);
  for (let parent = cells.get(port.a.parent); parent?.vertex && !seen.has(parent.id); parent = cells.get(parent.a.parent))
  {
    if (parent === owner) return true;
    seen.add(parent.id);
  }
  return false;
}

function createPort(options, owner, edge, side, cells, allocated)
{
  const { point, id: requested, name } = options ?? {};
  if (!isPoint(point) || (requested !== undefined && !isId(requested)) || (name !== undefined && typeof name !== "string"))
  {
    throw new Error("createPort needs a page point and an optional port ID and name.");
  }
  const { box } = owner;
  if (!box || owner.edgeRelative || box.w <= 0 || box.h <= 0)
  {
    throw new Error("Choose a block with known bounds for the new port.");
  }
  const angle = -(Number(owner.style.rotation) || 0) * Math.PI / 180;
  const dx = point.x - box.x - box.w / 2, dy = point.y - box.y - box.h / 2;
  const x = 0.5 + (dx * Math.cos(angle) - dy * Math.sin(angle)) / box.w;
  const y = 0.5 + (dx * Math.sin(angle) + dy * Math.cos(angle)) / box.h;
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("Port is outside the block's coordinate range.");

  const base = requested ?? edge.id + "-" + side + "-port";
  for (let i = 1; ; i++)
  {
    const id = i === 1 ? base : base + "-" + i;
    const existing = cells.get(id);
    if (existing?.a.parent === owner.id && existing.style.port === "1" && existing.g?.relative === "1" &&
        !Number(existing.g.width) && !Number(existing.g.height) && !existing.offset &&
        Number(existing.g.x) === x && Number(existing.g.y) === y && existing.name === name)
    {
      return { id };
    }
    if (!existing && !allocated.has(id))
    {
      allocated.add(id);
      return { id, cellId: owner.id, point, name,
        xml: '<mxCell id="' + escapeXml(id) + '" parent="' + escapeXml(owner.id) + '" vertex="1"' +
          (name === undefined ? "" : ' name="' + escapeXml(name) + '"') +
          ' style="port=1;fillColor=none;strokeColor=none;resizable=0;rotatable=0;">' +
          '<mxGeometry x="' + x + '" y="' + y + '" width="0" height="0" relative="1" as="geometry"/></mxCell>' };
    }
    if (requested !== undefined) throw new Error("Port ID already exists: " + id);
  }
}

function editTerminal(options, side, edge, cells, allocated)
{
  if (!options || typeof options !== "object" || Array.isArray(options)) throw new Error("Invalid " + side + " endpoint.");
  const { point, cellId, portId, anchor, createPort: newPort } = options;
  if (point !== undefined)
  {
    if (!isPoint(point) || [cellId, portId, anchor, newPort].some(function(value) { return value !== undefined; }))
    {
      throw new Error("A free " + side + " endpoint takes only a finite page point.");
    }
    return { point };
  }
  const owner = cells.get(cellId);
  if (!isId(cellId) || !owner?.vertex || owner.syntheticId)
  {
    throw new Error("Unknown saved vertex for " + side + ": " + cellId);
  }
  if (anchor !== undefined && (!isPoint(anchor) ||
      [anchor.dx, anchor.dy].some(function(v) { return v !== undefined && !Number.isFinite(v); }) ||
      (anchor.perimeter !== undefined && typeof anchor.perimeter !== "boolean")))
  {
    throw new Error("anchor requires finite x and y, optional finite dx and dy, and a boolean perimeter.");
  }
  if (newPort !== undefined)
  {
    if (portId !== undefined || anchor !== undefined) throw new Error("createPort supplies its own center anchor.");
    const port = createPort(newPort, owner, edge, side, cells, allocated);
    return { cell: port.id, anchor: { x: 0.5, y: 0.5, perimeter: false }, port };
  }
  if (portId !== undefined)
  {
    const port = cells.get(portId);
    if (!isId(portId) || !port?.vertex || port.syntheticId || !portOwner(port, owner, cells))
    {
      throw new Error("portId must belong to the specified block: " + portId);
    }
    return { cell: port.id, portId, anchor: anchor ?? { x: 0.5, y: 0.5, perimeter: false } };
  }
  return { cell: cellId, anchor };
}

export function editEdgeModel(xml, options, before = readScene(xml, { allCells: true }))
{
  const { edgeId, waypoints } = options;
  if (!isId(edgeId)) throw new Error("edgeId must be a non-empty saved cell ID.");
  const edge = before.cells.get(edgeId);
  if (!edge?.edge || edge.syntheticId) throw new Error("No saved edge with ID " + edgeId);
  if (!edge.origin || edge.edgeRelative) throw new Error("The edge's parent coordinate frame is unavailable.");
  if (waypoints !== undefined && (!Array.isArray(waypoints) || waypoints.length > MAX_WAYPOINTS || !waypoints.every(isPoint)))
  {
    throw new Error("waypoints must be an array of up to " + MAX_WAYPOINTS + " finite page points.");
  }
  if (options.source === undefined && options.target === undefined && waypoints === undefined)
  {
    throw new Error("Pass source, target or waypoints to edit.");
  }
  const attrs = new Map(), style = new Map(), parts = new Map(), allocated = new Set(), ports = [];
  for (const cell of before.cells.values())
  {
    for (const id of [cell.a.parent, cell.a.source, cell.a.target, cell.style.sourcePort, cell.style.targetPort])
    {
      if (id) allocated.add(id);
    }
  }
  for (const side of ends)
  {
    if (options[side] === undefined) continue;
    const { cell, point, anchor, port, portId } = editTerminal(options[side], side, edge, before.cells, allocated);
    if (point) parts.set(side + "Point", pointXml(point, edge.origin, side + "Point"));
    // A free-to-free move can retain inactive editor style values and the
    // missing terminal attribute. No attachment changed.
    if (point && edge.a[side] == null && edge.style[side + "Port"] == null) continue;
    if (port?.xml) ports.push(port);
    attrs.set(side, cell);
    style.set(side + "Port", portId);
    const prefix = side === "source" ? "exit" : "entry";
    for (const [key, value] of Object.entries({ X: anchor?.x, Y: anchor?.y, Dx: anchor?.dx, Dy: anchor?.dy,
      Perimeter: anchor?.perimeter === undefined ? undefined : Number(anchor.perimeter) }))
    {
      style.set(prefix + key, value);
    }
    if (!point) parts.set(side + "Point", "");
  }
  if (waypoints !== undefined)
  {
    style.set("noEdgeStyle", 1);
    style.set("loopStyle", "none");
    style.set("libavoidRouting", undefined);
    parts.set("points", waypoints.length ? '<Array as="points">' + waypoints.map(function(point)
    {
      return pointXml(point, edge.origin);
    }).join("") + "</Array>" : "");
  }
  if (style.size) attrs.set("style", styleWith(edge.a.style, style));
  const ranges = findRanges(xml, edgeId);
  const tag = xml.slice(ranges.edge.start, ranges.edge.openEnd);
  let opening = setAttributes(tag, attrs);
  const edits = [];
  if (!ranges.geometry || ranges.geometry.isSelfClosing)
  {
    const body = [...parts.values()].join("");
    const geometry = ranges.geometry;
    const geoTag = geometry ? xml.slice(geometry.start, geometry.openEnd) : '<mxGeometry relative="1" as="geometry"/>';
    const value = body ? geoTag.replace(/\/>$/, ">") + body + "</mxGeometry>" : geoTag;
    if (geometry) edits.push({ start: geometry.start, end: geometry.end, value });
    else if (ranges.edge.isSelfClosing) opening = opening.replace(/\/>$/, ">") + value + "</mxCell>";
    else edits.push({ start: ranges.edge.close, end: ranges.edge.close, value });
  }
  else
  {
    for (const child of ranges.children)
    {
      const key = child.attributes.as;
      if (!parts.has(key)) continue;
      edits.push({ start: child.start, end: child.end, value: parts.get(key) });
      parts.set(key, "");
    }
    edits.push({ start: ranges.geometry.close, end: ranges.geometry.close, value: [...parts.values()].join("") });
  }
  edits.push({ start: ranges.edge.start, end: ranges.edge.openEnd, value: opening });
  if (ports.length)
  {
    edits.push({ start: ranges.root.close, end: ranges.root.close, value: ports.map(function(port) { return port.xml; }).join("\n") + "\n" });
  }
  return { xml: applySplices(xml, edits), createdPorts: ports.map(function({ xml, ...port }) { return port; }) };
}
