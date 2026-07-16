const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawn } = require("child_process");
const { pathToFileURL } = require("url");

const DEFAULT_MARKDOWN =
  "C:\\Users\\yosuk\\Desktop\\GridDesignStudio.Y_Lab\\GDSY取説データ\\GridDesignStudioY_Manual_v2.0.0_selection_zoom_grid_updated.md";
const DEFAULT_OUTPUT = path.resolve("docs", "GridDesignStudioY_Manual_v2.0.0.pdf");
const DOCUMENT_NAME = "GridDesignStudioY_Manual_v2.0.0";
const REVISION_DATE = "2026-07-16";

const sourcePath = path.resolve(process.argv[2] || DEFAULT_MARKDOWN);
const outputPath = path.resolve(process.argv[3] || DEFAULT_OUTPUT);
const workDir = path.resolve("tmp", "manual-pdf");
const htmlPath = path.join(workDir, "GridDesignStudioY_Manual_v2.0.0_print.html");
const chromePath = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

function escapeHtml(value) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inline(value) {
  return escapeHtml(value)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>");
}

function splitTableRow(row) {
  return row
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function isTableSeparator(row) {
  return /^\|\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(row.trim());
}

function markdownToHtml(markdown) {
  const lines = markdown.replace(/^\uFEFF/, "").split(/\r?\n/);
  let html = "";
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (/^---+$/.test(trimmed)) {
      html += "<hr>\n";
      i += 1;
      continue;
    }

    const heading = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      html += `<h${level}>${inline(heading[2])}</h${level}>\n`;
      i += 1;
      continue;
    }

    if (trimmed.startsWith("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const header = splitTableRow(trimmed);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      html += "<table><thead><tr>";
      html += header.map((cell) => `<th>${inline(cell)}</th>`).join("");
      html += "</tr></thead><tbody>";
      html += rows
        .map((row) => `<tr>${row.map((cell) => `<td>${inline(cell)}</td>`).join("")}</tr>`)
        .join("");
      html += "</tbody></table>\n";
      continue;
    }

    if (/^-\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^-\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^-\s+/, ""));
        i += 1;
      }
      html += `<ul>${items.map((item) => `<li>${inline(item)}</li>`).join("")}</ul>\n`;
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ""));
        i += 1;
      }
      html += `<ol>${items.map((item) => `<li>${inline(item)}</li>`).join("")}</ol>\n`;
      continue;
    }

    if (trimmed.startsWith(">")) {
      const parts = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        parts.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      html += `<blockquote>${parts.map((part) => `<p>${inline(part)}</p>`).join("")}</blockquote>\n`;
      continue;
    }

    const paragraph = [trimmed];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,6})\s+/.test(lines[i].trim()) &&
      !/^---+$/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith("|") &&
      !/^-\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith(">")
    ) {
      paragraph.push(lines[i].trim());
      i += 1;
    }
    html += `<p>${inline(paragraph.join(" "))}</p>\n`;
  }

  return html;
}

function writeHtml() {
  const markdown = fs.readFileSync(sourcePath, "utf8");
  const content = markdownToHtml(markdown);
  const css = fs.readFileSync(path.resolve("tools", "manual-pdf.css"), "utf8");
  const document = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>${DOCUMENT_NAME}</title>
<style>
${css}
</style>
</head>
<body>
${content}
</body>
</html>
`;
  fs.mkdirSync(workDir, { recursive: true });
  fs.writeFileSync(htmlPath, document, "utf8");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForJson(url, timeoutMs = 15000) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return await response.json();
      lastError = new Error(`${response.status} ${response.statusText}`);
    } catch (error) {
      lastError = error;
    }
    await sleep(150);
  }
  throw lastError || new Error(`Timed out waiting for ${url}`);
}

function connectCdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const listeners = new Map();

    ws.onopen = () => {
      resolve({
        send(method, params = {}) {
          const messageId = ++id;
          ws.send(JSON.stringify({ id: messageId, method, params }));
          return new Promise((resolveSend, rejectSend) => {
            pending.set(messageId, { resolve: resolveSend, reject: rejectSend });
          });
        },
        once(method) {
          return new Promise((resolveOnce) => {
            listeners.set(method, resolveOnce);
          });
        },
        close() {
          ws.close();
        },
      });
    };

    ws.onerror = (error) => reject(error);
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id && pending.has(message.id)) {
        const entry = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
        else entry.resolve(message.result);
      } else if (message.method && listeners.has(message.method)) {
        const listener = listeners.get(message.method);
        listeners.delete(message.method);
        listener(message.params || {});
      }
    };
  });
}

function headerTemplate() {
  return `
<div style="width:100%; margin:0 14mm; font-family:Yu Gothic, Meiryo, sans-serif; font-size:8px; color:#333; display:flex; justify-content:space-between; align-items:center;">
  <span>${DOCUMENT_NAME}</span>
  <span>${REVISION_DATE}</span>
</div>`;
}

function footerTemplate() {
  return `
<div style="width:100%; margin:0 14mm; font-family:Yu Gothic, Meiryo, sans-serif; font-size:8px; color:#111; text-align:center;">
  <span class="pageNumber"></span> / <span class="totalPages"></span>
</div>`;
}

async function printPdf() {
  const port = 9322 + Math.floor(Math.random() * 500);
  const profileDir = path.join(os.tmpdir(), `gdsy-manual-chrome-${Date.now()}`);
  const chrome = spawn(chromePath, [
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--disable-software-rasterizer",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    "about:blank",
  ], {
    stdio: "ignore",
    windowsHide: true,
  });

  try {
    const version = await waitForJson(`http://127.0.0.1:${port}/json/version`);
    const cdp = await connectCdp(version.webSocketDebuggerUrl);
    await cdp.send("Target.createTarget", { url: "about:blank" });
    const targets = await waitForJson(`http://127.0.0.1:${port}/json/list`);
    const pageTarget = targets.find((target) => target.type === "page");
    const page = await connectCdp(pageTarget.webSocketDebuggerUrl);
    await page.send("Page.enable");
    const loaded = page.once("Page.loadEventFired");
    await page.send("Page.navigate", { url: pathToFileURL(htmlPath).href });
    await loaded;
    await sleep(500);

    const result = await page.send("Page.printToPDF", {
      displayHeaderFooter: true,
      footerTemplate: footerTemplate(),
      headerTemplate: headerTemplate(),
      landscape: false,
      marginBottom: 0.42,
      marginLeft: 0.58,
      marginRight: 0.58,
      marginTop: 0.52,
      paperHeight: 11.69,
      paperWidth: 8.27,
      preferCSSPageSize: false,
      printBackground: true,
      scale: 1,
    });

    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, Buffer.from(result.data, "base64"));
    page.close();
    cdp.close();
  } finally {
    chrome.kill();
  }
}

async function main() {
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Markdown source not found: ${sourcePath}`);
  }
  writeHtml();
  await printPdf();
  console.log(`source=${sourcePath}`);
  console.log(`html=${htmlPath}`);
  console.log(`pdf=${outputPath}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
