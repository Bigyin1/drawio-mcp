# Draw.io MCP tool guide for agents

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
  bounds intersect. Check `path.basis` before relying on route coordinates.

## Find an entity or trace connections

Call `query_diagram` with a `path` and a `mode`.

| Mode | Arguments and result |
|---|---|
| `search` | Pass `text` to match labels and layer names. Omit `page` to search across pages. Continue with `offset: nextOffset` when more matches are available. |
| `get` | Pass `id` to read a complete entity record. Select `page` when IDs repeat. |
| `neighbors` | Pass `id` for a block, group or port. Use `direction: "in"` for upstream, `"out"` for downstream, or `"both"`. Set `depth` from 1 to 5. |
| `contents` | Pass a group or layer `id` for nested entities, internal connections and `boundaryEdges` that cross its scope. |

```json
{"path":"docs/diagram.drawio.svg","mode":"search","text":"ALU"}
```

Use the returned page and entity ID to trace its incoming connections.

```json
{"path":"docs/diagram.drawio.svg","page":"0","mode":"neighbors","id":"alu","direction":"in","depth":2,"includeVisualCandidates":true}
```

`visualCandidates.matches` reports possible connections near an arrow tip,
including the saved `attachedTo`, candidate ID and distance in page units.
Traversal uses the saved connections. Inspect the saved image when several
candidates fit or the endpoint geometry is unavailable. Check `truncated`
before treating a subgraph or candidate list as complete.

## Inspect the rendering and check the diagram

Use `get_diagram_image` on a saved PNG or SVG to receive an MCP image.
For raw `.drawio` files, save the current page as a PNG or SVG using
**Draw.io: Export To…** in VS Code and pass that path.

```json
{"path":"docs/diagram.drawio.svg","format":"png"}
```

Omit `format` to receive the original image. PNG previews of SVG use the
fallback text or images saved inside the SVG.

Call `check_diagram({"path":"docs/diagram.drawio.svg","page":"0"})` for
wiring and readability findings. Locate each issue by its cell IDs and
coordinates. Use `offset` for the next page of findings or pass a
zero-based `focus` with the page to receive a highlighted SVG fragment.
Review the finding basis and `coverage.skippedCells`. Check the image
before reporting an estimated visual issue as confirmed.

Configure rules in `.drawio-drc.yaml` at the project root. For example,
enable reports on MCP saves and set the parallel wire clearance and
apparent-junction tolerance in page units.

```yaml
onSave: true
rules:
  wire-clearance: { level: warning, minGap: 8, minRun: 24 }
  apparent-junction: { level: warning, tolerance: 2 }
```

## Create or edit a diagram

- Use `create_drawio_file({path, format, content})` with `format: "xml"`,
  `"mermaid"` or `"csv"`. The local Mermaid converter supports flowcharts,
  ER diagrams and sequence diagrams. Use a new `.drawio` path or omit its
  extension.
- For an existing model, call `get_page`, edit the returned XML, then
  call `set_page({path, page, content})` with one `mxGraphModel`. Set
  `preserveConnections: true` for layout-only changes. For an editable SVG
  or PNG, export a `.drawio` copy in VS Code before using `set_page`.
- Use `get_drawio_reference({"format":"xml"})` for styles, coordinates,
  groups and connections. Use `format: "mermaid"` for Mermaid syntax.
  Call `search_shapes({query, limit})` when the diagram needs a specialized
  stencil or brand icon. Copy the returned style string into the XML.
- Use `open_drawio_xml`, `open_drawio_mermaid` or `open_drawio_csv` when
  the requested output is a browser link.

After editing, run `check_diagram` again and use a fresh image export
when reviewing the visual result.
