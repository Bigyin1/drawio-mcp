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

Pass the path to a saved PNG or SVG to inspect the diagram visually.
Ordinary exports and editable `.drawio.png` and `.drawio.svg` files work.
`get_diagram_image({"path":"docs/pipeline.drawio.svg","format":"png"})`
returns an MCP image block with MIME type `image/png`. Omit `format` to
receive the original image, or specify `format: "svg"` for SVG input.
The displayed page is the one in the saved image.

Paths can be absolute or relative to the server's working directory
(`--workspace` in the standalone executable). The input and result are
limited to 8 MiB each before base64 encoding. Generated PNGs have a
maximum side of 4096 pixels and use a light background for transparent
exports by default. Rendering runs offline with bundled fonts and uses
the SVG's saved fallback branches for HTML labels. A fallback can shorten
rich text. For a `.drawio` source, save an image with **Draw.io: Export To…**
in VS Code and pass the exported file.

## `describe_diagram` (standalone executable)

Use `describe_diagram({"path":"docs/pipeline.drawio.svg"})` to read a
diagram as a JSON graph. It accepts `.drawio`, `.xml`, and editable
`.drawio.svg` and `.drawio.png` files. Omit `page` for all pages or pass a
zero-based index as a string, the exact page name or the page ID.

Each page has its index, ID, name, optional page group and paper dimensions,
plus `layers`, `nodes`, `edges` and `labels`. Hidden layers and collapsed
groups retain their contents. Cell IDs are scoped to a page. Each record
keeps its cell ID, parent, layer and visibility when known. Nodes describe
blocks, groups and ports. Labels on blocks and edges travel with their
owners. Free text and separate label cells appear in `labels`.

- `bounds` gives a cell's `x`, `y`, `width` and `height` in page units,
  before zoom. Nested cell coordinates include the parent origin. Relative
  ports include their offsets. For transforms the server exposes the
  untransformed bounds and marks them as such.
- Edges give the source and target cell IDs, plus known ports, fixed anchors
  and endpoint coordinates. `path.waypoints` preserves authored points in
  page coordinates. `path.points` gives a polyline when available.
  `path.basis` is `model`, `estimate` for approximated perimeters or line
  geometry, `editor` for routing computed by draw.io, or `unresolved` when
  the model lacks usable geometry.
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
| `search` | `text`, optional `limit` and `offset` | Case-insensitive label and layer name matches with page, ID, kind and a short label. Defaults to 20 results and accepts up to 100. Pass `nextOffset` back as `offset` until it is `null`. |
| `get` | `id` | The full record for a block, group, port, layer, edge or label. |
| `neighbors` | `id`, optional `direction`, `depth` and `includeVisualCandidates` | Edges reachable from a block, group or port and the connected entities. Defaults to `both` directions and one hop. Use `in` to follow sources or `out` to follow targets, up to five hops. |
| `contents` | `id` | A group or layer, its nested contents, internal `edges` and `boundaryEdges` that cross its scope. |

```json
{"path":"docs/pipeline.drawio.svg","mode":"search","text":"АЛУ"}
```

```json
{"path":"docs/pipeline.drawio.svg","page":"0","mode":"neighbors","id":"alu","direction":"in","depth":2}
```

Each subgraph uses the same page coordinates, colors, hierarchy and route
fields as `describe_diagram`. The traversal uses saved edge endpoints.
A block follows its attached ports, and a port starts with its own
connections. In `neighbors`, `boundaryEdges` records connections whose
other end cannot be followed as a block, group or port. In `contents`,
scope follows `parentId` recursively and endpoints determine whether a
wire crosses the scope, regardless of where the wire is stored. Hidden
and collapsed contents retain their visibility flags.

Subgraphs return up to 100 entity records and 200 edges across both edge
arrays. `truncated` indicates that a limit was reached and IDs can refer
to records beyond the returned scope. Use `get` to read a referenced
record. Use `describe_diagram` for shape overlaps.

Set `includeVisualCandidates: true` in `neighbors` when hand-drawn
connectors may appear attached. The server checks the ends of returned
edges and scans for other connectors that appear to touch the queried
subgraph. For example, an arrow can appear among the visual candidates
when its tip touches the requested block but the model has no target ID.

`visualCandidates.matches` reports the edge ID and end, endpoint
coordinates, the saved attachment in `attachedTo`, and the candidate ID,
kind and distance in page units. Candidates use shape bounds, port bounds
and known wire segments. The tolerance comes from `apparent-junction.tolerance`
in the workspace YAML and defaults to 2. The response includes up to 100
candidates, closest first, and a separate `visualCandidates.truncated` flag.
The graph traversal uses saved connectivity. `unresolvedEndpoints` counts
the visible ends of returned edges with unavailable geometry. Inspect the
saved image for such ends and to check candidate connections.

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
rules:
  wire-clearance: { level: error, minGap: 8, minRun: 24 }
  ambiguous-label: { level: warning, radius: 14, maxDifference: 3 }
ignore:
  - rule: shared-trace
    page: pipeline
    cells: [bus-a, bus-b]
```

Distances use page units at 100% zoom. Each rule accepts `off`, `warning` or
`error` as a scalar or as its `level`. An exception matches a finding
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
