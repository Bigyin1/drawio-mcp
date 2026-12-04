import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decompressDiagram, findPage } from "../src/pages.js";
import { viewport } from "../src/image-viewport.js";
import { pageDiagrams } from "./diagram-graph.js";
import { read } from "./files.js";
import { readScene } from "./drc-model.js";
import { MAX_RENDERED_POINTS, MAX_RENDERED_ROUTES } from "./rendered-routes.js";
import browserScript from "./firefox-page.js" with { type: "text" };

const TIMEOUT = 30000;
const MIME_TYPES = {
  ".css": "text/css", ".js": "text/javascript", ".xml": "application/xml", ".svg": "image/svg+xml",
  ".png": "image/png", ".jpg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf",
};
const HTML = `<!doctype html><meta charset="utf-8"><title>Draw.io export</title>
<style>html,body{margin:0;overflow:hidden}#diagram{position:absolute;width:1px;height:1px;overflow:hidden}body>svg{display:block}</style>
<link rel="stylesheet" href="/styles/grapheditor.css">
<script>
window.urlParams = {offline:"1", stealth:"1", local:"1"};
window.DRAWIO_BASE_URL = location.origin;
window.PROXY_URL = "/blocked";
window.STYLE_PATH = "/styles";
window.SHAPES_PATH = "/shapes";
window.STENCIL_PATH = "/stencils";
window.DRAW_MATH_URL = "/math4/es5";
window.GRAPH_IMAGE_PATH = "/img";
window.mxImageBasePath = "/mxgraph/images";
window.mxBasePath = "/mxgraph/";
</script>
<script src="/js/viewer-static.min.js"></script><div id="diagram"></div><script src="/render.js"></script>`;

function timeout(operation, message)
{
  let timer;
  const expiration = new Promise(function(resolve, reject)
  {
    timer = setTimeout(function() { reject(new Error(message)); }, TIMEOUT);
  });
  return Promise.race([operation, expiration]).finally(function() { clearTimeout(timer); });
}

function endpoint(browser)
{
  let logs = "";
  return timeout(new Promise(function(resolve, reject)
  {
    function check(chunk)
    {
      logs = (logs + chunk.toString()).slice(-4000);
      const match = /WebDriver BiDi listening on (ws:\/\/(?:127\.0\.0\.1|localhost):\d+)/.exec(logs);
      if (match) resolve(match[1] + "/session");
    }
    browser.stdout.on("data", check);
    browser.stderr.on("data", check);
    browser.once("error", function(error) { reject(new Error("Cannot start Firefox. " + error.message)); });
    browser.once("close", function(code) { reject(new Error("Firefox closed before rendering (status " + code + ").")); });
  }), "Firefox did not open a local WebDriver BiDi session. Check the installed executable.")
    .catch(function(error) { throw new Error(error.message + (logs.trim() ? " " + logs.trim() : "")); });
}

async function connect(url)
{
  const socket = new WebSocket(url);
  try
  {
    await timeout(new Promise(function(resolve, reject)
    {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", function() { reject(new Error("Cannot connect to Firefox WebDriver BiDi")); }, { once: true });
    }), "Firefox WebDriver BiDi did not connect");
  }
  catch (error)
  {
    socket.close();
    throw error;
  }
  let id = 0;
  function command(method, params)
  {
    const requestId = ++id;
    let receive, close;
    const reply = new Promise(function(resolve, reject)
    {
      receive = function(event)
      {
        const reply = JSON.parse(event.data);
        if (reply.id !== requestId) return;
        if (reply.type === "error" || reply.error) reject(new Error(method + ": " + reply.message));
        else resolve(reply.result);
      };
      close = function() { reject(new Error("Firefox WebDriver BiDi disconnected")); };
      socket.addEventListener("message", receive);
      socket.addEventListener("close", close);
      socket.send(JSON.stringify({ id: requestId, method, params }));
    });
    return timeout(reply, "Firefox timed out during " + method).finally(function()
    {
      socket.removeEventListener("message", receive);
      socket.removeEventListener("close", close);
    });
  }
  return { command, close: function() { socket.close(); } };
}

async function evaluate(command, context, expression)
{
  const result = await command("script.evaluate", { expression, target: { context }, awaitPromise: true });
  if (result.type === "exception") throw new Error(result.exceptionDetails.text);
  return result.result.value;
}

export function firefoxRenderer(archivePath)
{
  let assets;
  return async function render(path, format, options, sourceBytes)
  {
    const diagrams = pageDiagrams(read(path, sourceBytes));
    const { attrs, body, index } = findPage(diagrams, options.page ?? "0");
    const xml = decompressDiagram(body) || "<mxGraphModel><root><mxCell id=\"0\"/><mxCell id=\"1\" parent=\"0\"/></root></mxGraphModel>";
    assets ??= Bun.file(archivePath).arrayBuffer().then(function(bytes) { return new Bun.Archive(bytes).files(); });
    const resources = await assets;
    const profile = await mkdtemp(join(tmpdir(), "drawio-firefox-"));
    let server, browser, client;
    let exited = Promise.resolve();
    try
    {
      server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: function(request)
        {
          const resource = new URL(request.url).pathname;
          const headers = { "X-Content-Type-Options": "nosniff" };
          if (resource === "/")
          {
            headers["Content-Type"] = "text/html";
            headers["Content-Security-Policy"] = "default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-src 'self'";
            return new Response(HTML, { headers });
          }
          if (resource === "/frame")
          {
            headers["Content-Type"] = "text/html";
            headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'self' data:";
            return new Response('<!doctype html><meta charset="utf-8"><body style="margin:0;overflow:hidden"></body>', { headers });
          }
          if (resource === "/render.js")
          {
            return new Response(browserScript, { headers: { ...headers, "Content-Type": "text/javascript" } });
          }
          const file = resources.get(resource.slice(1));
          if (!file) return new Response("Not found", { status: 404 });
          const mime = MIME_TYPES[resource.slice(resource.lastIndexOf("."))] ?? "application/octet-stream";
          return new Response(file, { headers: { ...headers, "Content-Type": mime } });
        },
      });
      await writeFile(join(profile, "user.js"), [
        'user_pref("remote.active-protocols", 1);',
        'user_pref("app.update.enabled", false);',
        'user_pref("browser.safebrowsing.downloads.enabled", false);',
        'user_pref("browser.safebrowsing.malware.enabled", false);',
        'user_pref("browser.safebrowsing.phishing.enabled", false);',
        'user_pref("network.captive-portal-service.enabled", false);',
        'user_pref("network.connectivity-service.enabled", false);',
        'user_pref("datareporting.healthreport.uploadEnabled", false);',
        'user_pref("layout.css.devPixelsPerPx", "1.0");',
        'user_pref("toolkit.telemetry.enabled", false);',
      ].join("\n"));
      browser = spawn(process.env.DRAWIO_FIREFOX || "firefox",
        ["--headless", "--no-remote", "--profile", profile, "--remote-debugging-port", "0", "about:blank"],
        { stdio: ["ignore", "pipe", "pipe"] });
      exited = new Promise(function(resolve) { browser.once("close", resolve); });
      client = await connect(await endpoint(browser));
      const { command } = client;
      const session = await command("session.new", { capabilities: {} });
      const { contexts } = await command("browsingContext.getTree", {});
      const context = contexts[0].context;
      await command("browsingContext.navigate", { context, url: new URL("/", server.url).href, wait: "complete" });
      const bounds = JSON.parse(await evaluate(command, context, "loadDiagram(" + JSON.stringify(xml) + ").then(JSON.stringify)"));
      const region = options.region ?? bounds;
      const { width, height } = viewport(region, options.scale ?? 1, !options.region && options.scale == null);
      const scale = options.scale ?? (options.region ? 1 : Math.min(1, width / region.width, height / region.height));
      let routeGeometry;
      if (options.includeRoutes)
      {
        const scene = readScene(xml, { allCells: true });
        const ids = [...scene.pins.keys()].filter(function(id) { return !scene.cells.get(id).syntheticId; });
        const args = [ids, region, MAX_RENDERED_ROUTES, MAX_RENDERED_POINTS].map(function(value) { return JSON.stringify(value); });
        routeGeometry = JSON.parse(await evaluate(command, context, "diagramRoutes(" + args.join(",") + ")"));
        routeGeometry.anonymous = scene.pins.size - ids.length;
      }
      const params = [region, scale, width, height, format].map(function(value) { return JSON.stringify(value); });
      const { svg, pageToImage, coverage } = JSON.parse(await evaluate(command, context, "exportDiagram(" + params.join(",") + ")"));
      let bytes;
      if (format === "svg") bytes = Buffer.from(svg);
      else
      {
        const frames = await command("browsingContext.getTree", { root: context, maxDepth: 1 });
        const frame = frames.contexts[0]?.children?.at(-1)?.context;
        if (!frame) throw new Error("Firefox did not open the preview frame.");
        bytes = Buffer.from((await command("browsingContext.captureScreenshot", { context: frame })).data, "base64");
      }
      if (format === "png" && (bytes.length < 24 || bytes.readUInt32BE(16) !== width || bytes.readUInt32BE(20) !== height))
      {
        throw new Error("Firefox returned an unexpected screenshot size");
      }
      return { bytes, mimeType: format === "svg" ? "image/svg+xml" : "image/png", width, height, region, pageToImage,
        page: { index, id: attrs.id ?? null, name: attrs.name ?? null }, renderer: "firefox",
        mappingBasis: "drawio", coverage: { ...coverage, browserVersion: session.capabilities.browserVersion },
        ...(routeGeometry ? { routeGeometry } : {}) };
    }
    finally
    {
      client?.close();
      browser?.kill("SIGKILL");
      server?.stop(true);
      await exited;
      await rm(profile, { recursive: true, force: true });
    }
  };
}
