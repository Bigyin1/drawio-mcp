# MCP Tool Server Tools

Every `open_drawio_*` tool returns the `app.diagrams.net` URL and opens it in the default browser; `DRAWIO_BROWSER=off` only returns it (headless agents, CI, SSH sessions — [#94](https://github.com/jgraph/drawio-mcp/issues/94)). The result ends, like `create_diagram`'s, with a note that the user sees the diagram in draw.io (with `DRAWIO_BROWSER=off`: opens it through the URL) and that a reply of at most two sentences besides the URL will do.

The standalone executable returns the URL by default. Set
`DRAWIO_BROWSER=on` if it runs on a machine with a browser.

## `create_drawio_file` (standalone executable)

Creates a diagram at a project-relative or absolute path and returns the
path and any conversion or preview warnings. Pass `path`, `content`, and
`format` (`xml`, `mermaid`, or `csv`). XML accepts a full `mxfile` or a
single `mxGraphModel`. The local converters cover Mermaid flowcharts, ER and
sequence diagrams, and draw.io CSV. The layout and routing options below
also apply to the converted model.

The tool saves a `.drawio` file and adds the extension if omitted. Creation
fails if the destination already exists. Open the file in VS Code Draw.io
and use **Draw.io: Convert To…** for editable SVG or PNG. This converts the
source file in place, so use a copy to keep the XML file for further MCP edits.

## `get_diagram_image`

Use a saved PNG or SVG, or pass an editable model to the standalone
executable. A saved image call with only `path` returns the original.
Raw `.drawio` and `.xml` default to a PNG model preview of the first
page. Use `page` by index, name or ID, and `format` for PNG or SVG.

```json
{"path":"docs/pipeline.drawio","page":"0","format":"png","region":{"space":"page","x":80,"y":40,"width":120,"height":80},"scale":3,"delivery":"file","outputPath":"docs/detail.png"}
```

The region selects a rectangle, and scale sets its zoom. Model renders
default to page coordinates. Saved images default to image coordinates.
SVG regions render from vector geometry at the requested scale. PNG
regions resize the selected pixels. Generated previews are bounded at
4096 pixels per side. Image attachments and base64 results are limited
to 8 MiB, and file outputs are limited to 64 MiB.

The standalone `renderer: "native"` is an offline preview from model
geometry with coverage for approximated and skipped elements. Use
`renderer: "firefox"` on an editable source to render with the bundled
draw.io viewer and Firefox. The server looks for `firefox` in `PATH`
and accepts an override through `DRAWIO_FIREFOX`. The saved SVG-to-PNG path uses the
SVG's fallback branches for HTML labels.

The default `delivery: "image"` provides an MCP attachment with structured
metadata. With `delivery: "file"`, pass a new `outputPath` with the image
extension. With `delivery: "base64"`, read the image from `data`. The file
and base64 modes provide JSON both as text and in `structuredContent`.
Metadata includes dimensions, MIME type, size, renderer, and `snapshotId`.
Where the mapping is known, `pageToImage` maps each page coordinate by
its scale and offset. Pass the metadata as `imageMetadata` in a
`describe_diagram` image-space query against the same source.

Set `includeRoutes: true` to capture Draw.io's connector points in the
same render. This selects Firefox. The `routeGeometry.routes` records
contain an edge ID and its start, bends and end in page coordinates.
Apply `pageToImage` to locate them in that PNG or SVG crop. Rounded
corners, curves and line jumps can change the painted stroke around the
returned points. The route report counts anonymous, unrendered and
outside-region edges and indicates whether it reached its output limit.
Pass the metadata to `describe_diagram` or `query_diagram` to use these
routes on the matching page and file snapshot.

## `describe_diagram` (standalone executable)

Use `describe_diagram({"path":"docs/pipeline.drawio.svg"})` to read a
diagram as a JSON graph. It accepts `.drawio`, `.xml`, and editable
`.drawio.svg` and `.drawio.png` files. Omit `page` for all pages or pass a
zero-based index as a string, the exact page name or the page ID.
Use `layers` to select layer IDs or names and `region` to retain cells and
route segments that intersect a rectangle. Image-space regions use
verified saved SVG anchors or supplied image metadata. The region
coverage reports elements with incomplete geometry.

Each page has its index, ID, name, optional page group and paper dimensions,
plus `layers`, `nodes`, `edges` and `labels`. Hidden layers and collapsed
groups retain their contents. Cell IDs are scoped to a page. Each record
keeps its cell ID, parent, layer and visibility when known. Nodes describe
blocks, groups and ports. Labels on blocks and edges travel with their
owners. Free text and separate label cells appear in `labels`.

- `bounds` gives a cell's `x`, `y`, `width` and `height` in page units,
  before zoom. Nested cell coordinates include the parent origin. Relative
  ports include their offsets. `localGeometry` keeps raw model values
  separate from computed page-space bounds.
- Edges give the source and target cell IDs, plus known ports, fixed anchors
  and endpoint coordinates. `path.waypoints` preserves authored points in
  page coordinates. `path.points` gives a polyline when available.
  `path.basis` is `model`, `estimate` for approximated perimeters or line
  geometry, `editor` for routing that needs draw.io, `drawio` for supplied
  render geometry, or `unresolved` when the model lacks usable geometry.
  Check the path reason and terminal status. Either endpoint can be
  `free`, even when Draw.io supplies its rendered point. Use `visibleCellId`
  to inspect what the renderer drew when a collapsed group hides the
  saved terminal.
- A label attached to an edge can include an estimated `position`. Its
  stored relative geometry is available even when the editor computes
  the route. Use `get_page` for the underlying XML and `get_diagram_image`
  for the saved rendering.
- `colors` reports explicit fill, stroke, text, gradient, label background
  and label border colors. It preserves values such as `none` and `inherit`.
  The page includes its explicit `backgroundColor`. Inspect the saved image
  for theme colors and per-span HTML text colors.
- `zOrder` is the page-wide model order for figures and separate label
  cells. Higher values are closer to the front. It follows the layer order
  and the sequence of figures inside each group.
- `overlaps` lists intersecting visible shapes on each page. Each entry gives
  `topId`, `bottomId`, the shared `region` in page coordinates and
  `bottomFraction` from 0 to 1. The fraction measures the intersection
  of rectangular bounds, including the enclosing bounds of rotated shapes.
  When available, `topFillOpacity` gives the upper shape's fill opacity
  from 0 to 1. Use the saved image to confirm obscured pixels for transparent
  fills and irregular outlines. `overlapCoverage` lists unresolved cells
  and indicates whether the scan stopped at its comparison or output limit.

## `query_diagram` (standalone executable)

Use this tool to read one entity or a connected part of a saved diagram.
Pass `path`, `mode` and an optional `page` using the same formats and page
selector as `describe_diagram`. When `page` is omitted, search scans all
pages. An ID shared by several pages requires an explicit page selector.

| Mode | Additional arguments | Response |
|---|---|---|
| `search` | One or more of `text`, `id`, `kind`, `layer` | Label, ID, kind and layer lookup. Use `kind: "block"` to find unnamed blocks. Matches include page, ID and kind. Continue with `nextOffset`. |
| `get` | `id` | The full record for a block, group, port, layer, edge or label. |
| `neighbors` | `id`, optional `direction`, `depth`, `trace` and `includeVisualCandidates` | Connections from a block, group, port or wire. Defaults to `both` directions and one hop. Use `trace: "visual"` to follow unambiguous contacts on loose wires. |
| `contents` | `id` | A group or layer, its nested contents, internal `edges` and `boundaryEdges` that cross its scope. |

```json
{"path":"docs/pipeline.drawio.svg","mode":"search","text":"АЛУ"}
```

```json
{"path":"docs/pipeline.drawio.svg","page":"0","mode":"neighbors","id":"alu","direction":"in","depth":2}
```

Each subgraph uses the same page coordinates, colors, hierarchy and route
fields as `describe_diagram`. The traversal uses saved edge endpoints.
A block follows its attached ports, including child signal labels used
as terminals. Each port records its owning `blockId` when it has one. A
port query starts with that port's own connections. Explicit waypoint
and junction cells are transparent to the block hop limit. In
`neighbors`, `boundaryEdges` includes arrows with a free end. In `contents`,
scope follows `parentId` recursively and endpoints determine whether a
wire crosses the scope, regardless of where the wire is stored. Hidden
and collapsed contents retain their visibility flags.

Subgraphs return up to 100 entity records and 200 edges across both edge
arrays. `truncated` indicates that a limit was reached and IDs can refer
to records beyond the returned scope. Use `get` to read a referenced
record. Use `describe_diagram` for shape overlaps.

Set `includeVisualCandidates: true` in `neighbors` or `get` on an edge when hand-drawn
connectors may appear attached. The server checks the ends of returned
edges and scans for other connectors that appear to touch the queried
subgraph. For example, an arrow can appear among the visual candidates
when its tip touches the requested block but the model has no target ID.

`visualCandidates.matches` reports the edge ID and end, endpoint
coordinates, the saved attachment in `attachedTo`, and the candidate ID,
kind and distance in page units. On a free end the report includes
`candidatePoint` and `reason` so the agent can inspect the contact. Set
`imageMetadata` from a render with `includeRoutes` to include wire segments
known only to Draw.io. The tolerance comes from `apparent-junction.tolerance`
in the workspace YAML and defaults to 2. The response includes up to 100
candidates, closest first, and a separate `visualCandidates.truncated` flag.
The graph traversal uses saved connectivity. `unresolvedEndpoints` counts
the visible ends of returned edges with unavailable geometry. Inspect the
saved image for such ends and to check candidate connections.

Visual tracing reports inferred transitions and ambiguous contacts. Use
`both` to trace a detached wire with no arrowhead. Inferred transition
evidence includes the endpoint, candidate ID, contact point and distance.
Anonymous XML cells receive read-only identities scoped to the source
snapshot.

## `edit_diagram_edge` (standalone executable)

Edit one saved edge by `edgeId` and an optional `page`. Omit either
`source` or `target` to preserve it. Set an end to `{ "point": { "x": 80,
"y": 45 } }` for a free endpoint in page space. To connect it, give
`cellId` and optionally an existing `portId`, a fixed `anchor` in the
shape's coordinates, or a `createPort` with a page point and an optional
ID and name. An endpoint can reference an explicit junction.

```json
{"path":"docs/pipeline.drawio.svg","page":"0","edgeId":"wire","target":{"cellId":"fifo","createPort":{"point":{"x":320,"y":110},"name":"Data in"}},"waypoints":[{"x":200,"y":95},{"x":200,"y":110}],"preview":{"renderer":"firefox"}}
```

`waypoints` sets the manual bends in page coordinates and disables
automatic routing for that arrow. An empty array removes the bends.
Read the before and after endpoints and bends in the preview response.
Use `preserveConnections: true` for visual adjustments that should keep
the saved terminals, ports and anchors.

The default call leaves the file untouched. Repeat with `apply: true`
and the returned `snapshotId` to save against the same file version.
Pass `preview: {}` for a cropped PNG, choosing `renderer: "firefox"`
when exact editor rendering matters. The tool can update `.drawio`
and `.xml` offline. For editable `.drawio.svg` and `.drawio.png`, applying
the edit requires Firefox to refresh the image of the selected page and
embed the full updated document. Other embedded pages remain available.

## `check_diagram` (standalone executable)

Run `check_diagram({path, page?})` on a saved `.drawio`, `.xml`, editable
`.drawio.svg` or editable `.drawio.png`. The server checks the embedded model
offline. The page selector accepts the same index, name or ID as `get_page`.
Omitting it checks each page independently.

Copy [the YAML rules](../.drawio-drc.yaml) to `.drawio-drc.yaml` in the
directory selected by `--workspace` (the working directory by default).
The server reads the YAML on each call. A minimal project configuration is

```yaml
onSave: true
profile: manual
excludeLayers: [Background]
rules:
  wire-clearance: { level: error, minGap: 8, minRun: 24 }
  ambiguous-label: { level: warning, radius: 14, maxDifference: 3 }
ignore:
  - rule: shared-trace
    page: pipeline
    cells: [bus-a, bus-b]
```

Distances use page units at 100% zoom. Each rule accepts `off`, `info`,
`warning` or `error` as a scalar or as its `level`. The default profile
is `strict`. The `manual` profile treats a clear loose-wire join as
informational and leaves competing contacts visible. An exception matches a finding
containing all its listed cell IDs and, optionally, the specified page ID.
Quote numeric cell IDs. Missing settings inherit the built-in defaults.

| Rule | What the agent can inspect |
|---|---|
| `wire-clearance` | Gap between stroke boundaries and length of a parallel run. Defaults to a gap of 8 and a run of 24. |
| `shared-trace` | Coincident runs of at least 24 units. A common fixed port can share a trunk up to its first fork. |
| `label-clearance` | A wire passes within 3 units of the estimated text bounds, including detached text. |
| `ambiguous-label` | A second wire competes with the label's owner, or a detached label has two nearby candidates. Reports both IDs and distances. |
| `apparent-junction` | A line ends on an unrelated wire, a loose end touches a shape, or the end coincides with another candidate port. |
| `wire-through-shape` | A segment passes through the interior bounds of an unrelated block. |
| `hidden-arrow` | An arrow tip is covered by a later opaque block or label, or coincides with another arrow at a different port. |
| `text-overflow` | The estimated text extends beyond a box with clipping enabled. |
| `connectivity-change` | Saving an edited page adds or removes an edge, or changes its terminal, port or fixed anchor. |

Each finding includes a rule, level, cell IDs, a page-space region when
available, and its basis (`model` or `estimate`). For example, a parallel run
can report `gap: 4.3` and `run: 53`. Use `page: "0", focus: 0` for a
highlighted schematic SVG of the first finding. The resource uses model
coordinates. The report includes up to 40 findings per page per call. Pass
`offset: 40` for the next group. Focus uses the index in the full page report.

Headless measurements use explicit routes, estimated glyph widths and shape
bounds. Fonts, HTML wrapping, curved edges and editor-generated routes can
change the rendered image. Inspect `coverage.skippedCells` for unsupported
geometry and `coverage.truncated` for a page that reached the comparison or
finding budget. Review estimated findings in the Draw.io editor.

With a project configuration, `create_drawio_file` and `set_page` include
the report after saving. Set `onSave: false` for manual checks only.
Without a configuration, manual checks use the built-in rules. Levels
control the reported severity. For cosmetic edits pass
`preserveConnections: true` to `set_page` to reject a connectivity change
before writing, including when a rule is suppressed or automatic reports
are disabled.

## `open_drawio_xml`

Opens the draw.io editor with XML content.

Mechanical slips are repaired, icon names are resolved, the model is normalized, waypoints a pixel or two off a fixed connection point are snapped onto its line and labels outside the shape get `labelPerimeter=1` on every call (see `create_diagram` in `docs/app-server-tools.md`) — the layout itself never touches the cell hierarchy.

**Parameters:**
- `content` (required): Draw.io XML content
- `lightbox` (optional): Open in read-only lightbox mode (default: false)
- `dark` (optional): Dark mode - "true" or "false" (default: false)
- `postLayout` (optional): `"elk"` runs a server-side ELK re-layout before opening — places the vertices and routes the edges, via the same `drawio-elk` `ElkLayout` bridge the editor and the app server use (loaded from the CDN on first use, cached per user; `DRAWIO_ELK_URL` overrides the source). Use for flowcharts and other directional/hierarchical diagrams. Node sizes are never changed, only positions.
- `direction` (optional): flow direction for `postLayout` — `"vertical"` (default) or `"horizontal"`.
- `routing` (optional): `"libavoid"` runs a server-side obstacle-avoiding orthogonal edge-routing pass before opening — keeps vertex positions, reroutes connectors around shapes. Use for hand-placed diagrams where edges would otherwise cross boxes. Alternative to `postLayout`, not a companion.

**Example XML:**
```xml
<mxGraphModel adaptiveColors="auto">
  <root>
    <mxCell id="0"/>
    <mxCell id="1" parent="0"/>
    <mxCell id="2" value="Hello" style="rounded=1;" vertex="1" parent="1">
      <mxGeometry x="100" y="100" width="120" height="60" as="geometry"/>
    </mxCell>
  </root>
</mxGraphModel>
```

## `open_drawio_csv`

Opens the draw.io editor with CSV data that gets converted to a diagram.

**⚠️ Note:** CSV relies on draw.io's server-side processing and may occasionally fail or be unavailable. Consider using Mermaid for org charts when possible.

**Parameters:**
- `content` (required): CSV content
- `lightbox` (optional): Open in read-only lightbox mode (default: false)
- `dark` (optional): Dark mode - "true" or "false" (default: false)

`%column%` placeholders work in style attributes too (like `fillColor=%color%`): checked on 2026-11-18 in app.diagrams.net with links encoded as the tool server encodes them. "URI malformed" is what draw.io's decompression (`decodeURIComponent` after inflating) throws for CSV that was compressed without being URL-encoded first; the tool server encodes it first.

## `open_drawio_mermaid`

Opens the draw.io editor with a Mermaid.js diagram definition.

**Parameters:**
- `content` (required): Mermaid.js syntax
- `lightbox` (optional): Open in read-only lightbox mode (default: false)
- `dark` (optional): Dark mode - "true" or "false" (default: false)
- `postLayout` (optional): `"elk"` switches a Mermaid **flowchart** to the layered ELK layout. Nothing is computed server-side — it writes the `config: { layout: elk }` frontmatter (`shared/mermaid-elk.js`) and draw.io applies the layout while converting the diagram. Ignored for non-flowchart types, which lay themselves out.

## `search_shapes`

Searches the draw.io shape library by keywords (same tool as the app server's `search_shapes`, sharing `shared/shape-search.js` and `shared/icon-search.js`). The ~4.6 MB index is not bundled in the npm package — it is fetched from the CDN on first use through the same ETag-revalidated per-user disk cache as the ELK bundle (`src/cdn-cache.js`: 20 s timeout, 304 on a warm start, the last cached copy when offline; `DRAWIO_SHAPE_INDEX_URL` overrides with another URL or a local path), or read locally in an in-repo checkout. Results are supplemented live from the draw.io icon service when the local index has no strong match (overridable via `DRAWIO_ICON_SERVICE_URL`, set to `off` to disable).

**Parameters:**
- `query` (required): Space-separated search keywords (e.g. `aws lambda`, `cisco router`, `kubernetes pod`)
- `limit` (optional): Maximum results to return (default: 10, max: 50)

**Output:** Array of matching shapes with `{style, w, h, title}` — style strings can be used directly in `mxCell` style attributes. Use only for diagrams needing industry-specific icons; skip for standard flowcharts, UML, ERD, and org charts.

## `list_pages` / `get_page` / `set_page`

Page-level access to a local multi-page `.drawio` file, so a large file doesn't need to be loaded whole into context just to inspect or edit one page.

- **`list_pages`**: `{ path: string }` → `[{index, id, name, approxSizeBytes}]` for every page, without decompressing page content
- **`get_page`**: `{ path: string, page: string }` (`page` is a zero-based index, exact page name, or page id) → raw `mxGraphModel` XML for that page
- **`set_page`**: `{ path: string, page: string, content: string }` → replaces that page's content with new `mxGraphModel` XML (a single `<mxGraphModel>` element, no `<diagram>` tags), leaving all other pages untouched

Paths must end in `.drawio` or `.xml`. The standalone executable also
supports `.drawio.svg` and `.drawio.png` for `list_pages` and `get_page`.
Use **Draw.io: Export To…** in VS Code to save a `.drawio` copy of an editable
image for `set_page`. For diagrams in cloud storage,
the tool server README documents editing through _Edit Diagram_ in the
open draw.io tab. [Issue #94](https://github.com/jgraph/drawio-mcp/issues/94)

**Use case**: Call `list_pages` first on any large multi-page file to find the page you need by name/index/id, then `get_page`/`set_page` to work on just that page instead of the whole file.

## `get_drawio_reference`

- **Input**: `{ format: "xml" | "mermaid" }`
- **Output**: `shared/xml-reference.md` or `shared/mermaid-reference.md`, verbatim
- **Why a tool**: the full references made the tool descriptions too long — appended, `open_drawio_xml` / `open_drawio_mermaid` were ~35k / 14k characters (the XML one ~16k tokens), and VS Code Copilot's tool search, which embeds descriptions in batches, rejected the whole batch, other servers' tools included ([#76](https://github.com/jgraph/drawio-mcp/issues/76)). `open_drawio_xml` now inlines the condensed `shared/xml-essentials.md` and points here only for layers, tags, metadata, tables, cross-functional grids and dark-mode colors; `open_drawio_mermaid` asks for the Mermaid reference before the first Mermaid diagram. `test/tools.test.js` caps every description at 2048 characters

## Quick Decision Guide

| Need | Use | Reliability |
|------|-----|-------------|
| Flowchart, sequence, ER diagram | `open_drawio_mermaid` | High |
| Custom styling, precise positioning | `open_drawio_xml` | High |
| Org chart from data | `open_drawio_csv` | Medium |

**Default to Mermaid** — it handles most diagram types reliably.

## Best Practices for LLMs

1. **Default to Mermaid**: It handles flowcharts, sequences, ER diagrams, Gantt charts, and more — all reliably
2. **Use XML for precision**: When you need exact positioning, custom colors, or complex layouts
3. **Avoid CSV for critical diagrams**: CSV processing can fail; prefer Mermaid for org charts when possible
4. **Validate syntax**: Ensure Mermaid/CSV/XML syntax is correct before sending
5. **Return the URL to users**: Always provide the generated URL so users can open the diagram in their browser

## Troubleshooting

| Error | Cause | Solution |
|-------|-------|----------|
| XML comments in output | `<!-- -->` comments found in generated XML | Remove all XML comments — they are strictly forbidden |
| "URI malformed" | CSV (or Mermaid) compressed into a `#create=` link without being URL-encoded first, so draw.io's `decodeURIComponent` fails on a `%` | URL-encode before compressing, as `compressData` does |
| "Service nicht verfügbar" | draw.io CSV server unavailable | Retry later or use Mermaid instead |
| Blank diagram | Invalid Mermaid/XML syntax | Check syntax, ensure proper escaping |
| Diagram doesn't match expected | Mermaid version differences | Simplify syntax, avoid edge cases |
