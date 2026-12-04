# Draw.io MCP tool guide for agents

## Review a connection using the graph, a PNG crop and project context

1. Find the page, block and edge IDs with `list_pages` and `query_diagram`.
   Check the model's saved source, target, port owner, arrowheads and layer.
   Record which parts of the connection are saved and which are inferred.
2. Render a page overview for context, then inspect zoomed PNG crops at both
   ends and at any ambiguous crossing. Include nearby labels, ports and enough
   of the route to tell overlapping wires apart. Follow the line across
   adjacent crops when one crop cannot show both ends. Use a Draw.io render
   with `includeRoutes: true` to match the crop to edge IDs and page coordinates.
3. Check what the line means in the project. Look for an interface definition,
   signal name, legend, accompanying design document, related page or version
   that explains the source, destination and direction. When relevant, inspect
   the nearby implementation or netlist from the same revision. A drawing
   can show data flow, a dependency, an annotation or a boundary crossing.
   Use the surrounding context to decide which relationship it represents.
4. Compare the three sources before changing a binding. A touching endpoint,
   aligned bend or DRC finding is evidence to inspect. Read any junction dot,
   line jump, arrowhead or connector label together with the surrounding
   drawing. Either end can intentionally be free, including annotation arrows
   and off-page links. When the evidence is inconclusive, retain the saved
   connection and report the edge ID, the visible alternatives and what would
   distinguish them.
5. Preview a confirmed change with `edit_diagram_edge` and inspect the
   endpoint diff alongside the PNG. For layout changes, use
   `preserveConnections: true`. Keep the original route where it is readable
   and set manual bends where routes crowd, share a corridor or cross labels.
   After saving, query the edge again and take fresh crops to check both
   the saved binding and the appearance of the edited area.

## Read a saved diagram

Use an absolute path or a path relative to the project. The page, graph
and check tools accept `.drawio`, `.xml`, and `.drawio.svg` or
`.drawio.png` with an embedded draw.io model.

- `list_pages({path})` returns the page IDs, names and indexes. For a page
  selector, use its ID, exact name or zero-based index as a string.
- `get_page({path, page})` returns the exact `mxGraphModel` XML for that page.
- `describe_diagram({path, page})` returns layers, groups, blocks, ports,
  edges and labels with page coordinates and explicit colors. Read
  `zOrder` and `overlaps` to see which figure is on top and where their
  bounds intersect. Use `region` and `layers` to limit the result. Check
  `path.basis` and its reason before relying on route coordinates.

## Find an entity or trace connections

Call `query_diagram` with a `path` and a `mode`.

| Mode | Arguments and result |
|---|---|
| `search` | Pass `text` to match labels or filter by `id`, `kind` or `layer`. Use `kind: "block"` to include unnamed blocks. Omit `page` to search across pages. Continue with `offset: nextOffset` when more matches are available. |
| `get` | Pass `id` to read a complete entity record. Select `page` when IDs repeat. |
| `neighbors` | Pass `id` for a block, group, port or wire. Set `depth` from 1 to 5. Use `direction: "in"`, `"out"` or `"both"`. Add `trace: "visual"` for a drawing with loose endpoints. |
| `contents` | Pass a group or layer `id` for nested entities, internal connections and `boundaryEdges` that cross its scope. |

```json
{"path":"docs/diagram.drawio.svg","mode":"search","text":"ALU"}
```

Use the returned page and entity ID to trace its incoming connections.

```json
{"path":"docs/diagram.drawio.svg","page":"0","mode":"neighbors","id":"alu","direction":"both","depth":2,"trace":"visual"}
```

`trace.transitions` identifies saved and inferred connections by ID.
Inspect `trace.ambiguous` for competing contacts and
`trace.unknownDirection` for loose wires without directional evidence.
`includeVisualCandidates: true` adds nearby contacts to `neighbors`
or to `get` on an edge. Review `candidatePoint`, `reason`, and the saved
endpoint status alongside the crop and signal context.
Follow `blockId` from a port to its owner. Saved junction cells let
`neighbors` follow several wire segments within one block hop.
Check `truncated` before treating a subgraph as complete.

## Inspect the rendering and check the diagram

Use `get_diagram_image` on a saved PNG or SVG, or pass an editable
diagram to render a page. To inspect a detail, set the crop and zoom
together. This renders a 120 by 80 page region at 3× into a 360 by 240 PNG.

```json
{"path":"docs/diagram.drawio.svg","page":"0","format":"png","includeRoutes":true,"region":{"space":"page","x":80,"y":40,"width":120,"height":80},"scale":3}
```

Use `space: "image"` to crop an existing image by its pixel coordinates.
For editable sources, `renderer: "native"` makes a model preview and
`renderer: "firefox"` runs draw.io in the installed headless browser,
including HTML labels. A saved SVG rendered directly to PNG uses its
embedded fallbacks. Read `renderer` and `coverage` for the actual result.

For code workflows, use `delivery: "file"` with a new `outputPath`, or
`delivery: "base64"` to read image bytes from `data`. The JSON includes
dimensions, MIME type and the source snapshot ID. Pass it as
`imageMetadata` to `describe_diagram` along with an image-space region
to locate cells within the crop. When `pageToImage` is unavailable, use
image pixels to crop and page coordinates to query the model.

Set `includeRoutes: true` to read the drawn connector points by edge ID
from Firefox. `routeGeometry` uses page coordinates, which you can map
into the crop with `pageToImage`. Pass the metadata to `describe_diagram`
or `query_diagram` on the same saved snapshot to see `path.basis: "drawio"`.
The points describe the connector centerline. Use pixels to inspect line
jumps, rounded corners, arrowheads and text clearance.

Call `check_diagram({"path":"docs/diagram.drawio.svg","page":"0"})` for
wiring and readability findings. Locate each issue by its cell IDs and
coordinates. Use `offset` for the next page of findings or pass a
zero-based `focus` with the page to receive a highlighted SVG fragment.
Review the finding basis, `coverage.analyzedEdges` and `coverage.skippedCells`.
DRC uses model geometry. Even a report with zero findings describes only
the routes covered by that check. Verify apparent junctions, label clearance
and crossings through background shapes in a PNG crop.

Configure rules in `.drawio-drc.yaml` at the project root. For example,
enable reports on MCP saves and set the parallel wire clearance and
apparent-junction tolerance in page units.

```yaml
onSave: true
profile: manual
excludeLayers: [Background]
rules:
  wire-clearance: { level: warning, minGap: 8, minRun: 24 }
  apparent-junction: { level: warning, tolerance: 2 }
```

In the manual profile, a clear loose-wire join is informational.
Competing contacts remain findings to inspect.

## Create or edit a diagram

- Use `create_drawio_file({path, format, content})` with `format: "xml"`,
  `"mermaid"` or `"csv"`. The local Mermaid converter supports flowcharts,
  ER diagrams and sequence diagrams. Use a new `.drawio` path or omit its
  extension.
- For an existing model, call `get_page`, edit the returned XML, then
  call `set_page({path, page, content})` with one `mxGraphModel`. Set
  `preserveConnections: true` for layout-only changes. For an editable SVG
  or PNG, export a `.drawio` copy in VS Code before using `set_page`.
- Use `edit_diagram_edge` to adjust one existing arrow by `edgeId`.
  Omit an end to preserve it. Pass `{ "point": { "x": 180, "y": 90 } }`
  for a free end, or `{ "cellId": "fifo", "portId": "fifo-in" }`
  for an attachment. Use `createPort: { point, name? }` inside an endpoint
  with `cellId` to create a port in page coordinates. Pass `waypoints`
  for manual bends and `preserveConnections: true` to protect attachments.
  Use `preview: {}` for a cropped PNG. Review the diff before repeating
  the call with `apply: true` and the returned `snapshotId`. Applying to an
  editable SVG or PNG runs Firefox to regenerate the image and embed the model.
- Use `get_drawio_reference({"format":"xml"})` for styles, coordinates,
  groups and connections. Use `format: "mermaid"` for Mermaid syntax.
  Call `search_shapes({query, limit})` when the diagram needs a specialized
  stencil or brand icon. Copy the returned style string into the XML.
- Use `open_drawio_xml`, `open_drawio_mermaid` or `open_drawio_csv` when
  the requested output is a browser link.

After editing, run `check_diagram` again and use a fresh image export
when reviewing the visual result.
