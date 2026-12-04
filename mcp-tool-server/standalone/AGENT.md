# Draw.io MCP guide for agents

## Connect to the server

The archive contains `drawio-mcp-linux-x64` for Linux x86-64 with SSE4.2 and
glibc 2.17 or newer. From the directory containing the downloaded files,
verify and extract the archive.

```sh
sha256sum -c SHA256SUMS
tar -xzf drawio-mcp-linux-x64.tar.gz
./drawio-mcp-linux-x64 --version
```

In VS Code Remote SSH, put the binary on the remote host. Set the command to
its absolute path on that host. Add the server to the remote project's
`.vscode/mcp.json`, or use the equivalent configuration in your MCP client.

```json
{
  "servers": {
    "drawio": {
      "type": "stdio",
      "command": "/home/me/bin/drawio-mcp-linux-x64",
      "args": ["--workspace", "${workspaceFolder}"]
    }
  }
}
```

`--workspace` sets the server's working directory for relative paths and
`.drawio-drc.yaml`. For clients that lack VS Code variable substitution,
pass the absolute project directory in place of `${workspaceFolder}`.

## Work on a diagram

1. Use `create_drawio_file` with `path`, `format` and `content`. Save an editable
   `.drawio` file. For precise placement, get the XML guide with
   `get_drawio_reference({"format":"xml"})`.
2. Use `query_diagram({"path":"docs/diagram.drawio.svg","mode":"search","text":"ALU"})`
   to locate matching labels. Use the returned page and ID with `get` for
   the full record, `neighbors` to follow wires, or `contents` to inspect a
   group or layer. For upstream signals use `direction: "in"` and set
   `depth` from 1 to 5. Inspect `boundaryEdges` for wires that leave a
   group or layer. Check `truncated` before treating a subgraph as complete.
   For hand-drawn wires with doubtful attachment, request
   `includeVisualCandidates: true` in `neighbors`. Compare the saved
   `attachedTo` and possible candidate IDs, then inspect the saved image
   when several candidates fit or the endpoint geometry is unavailable.
   Use `describe_diagram` for the whole page, including coordinates,
   explicitly assigned colors and all layers. Use `zOrder` and
   `overlaps` to see which figure is on top and where their bounds intersect.
   Select a page for a smaller graph. Check the path basis before using route coordinates.
   Use `get_page` to read the selected page's exact
   XML and pass the revised XML to `set_page`. Set
   `preserveConnections: true` for layout-only edits.
3. Call `check_diagram({"path":"docs/diagram.drawio","page":"0"})` to check
   overlaps, clearances and visual connections. Use finding cell IDs and
   coordinates to locate the problem. A call with a `page` and `focus` index
   also returns a highlighted SVG fragment. Re-run the check after editing.
4. Inspect the saved visual export with
   `get_diagram_image({"path":"docs/diagram.drawio.svg","format":"png"})`.
   Omit `format` to return the original image. With SVG input, the PNG
   preview uses the fallback text or images saved inside the SVG.
   For a `.drawio` source, export the current page with
   **Draw.io: Export To…** in VS Code before calling the image tool.

The page, query, graph and check tools read the models in editable `.drawio.svg` and
`.drawio.png` files too. To edit one through MCP, first export a `.drawio`
copy in VS Code and use `set_page` on that copy.

## Configure DRC

Place `.drawio-drc.yaml` in the workspace root. This example enables
findings on MCP saves and configures the parallel wire clearance in diagram
units.

```yaml
onSave: true
rules:
  wire-clearance: { level: warning, minGap: 8, minRun: 24 }
```

Use the reported basis and coverage to interpret findings. Text size and arrow
visibility are estimates, and unsupported routes appear in
`coverage.skippedCells`. Inspect the saved image for the actual rendering
before reporting a visual issue as confirmed.
