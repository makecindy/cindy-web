import { withHostAppSdk } from '@cindy/maker-shared/mcp-app-sdk';
import {
  CINDY_COMPOSER_ATTACHMENT_SDK_PATH,
  CINDY_VIEW_STATE_REACT_SDK_PATH,
  CINDY_VIEW_STATE_SDK_PATH,
  HOST_APP_SDK_PATH,
  MCP_APP_RESOURCE_PRESENTED_SCRIPT,
  type McpAppDocument,
} from '@cindy/maker-shared/mcp-apps';
import { jsDataModuleUrl, rewriteViewPackageToInlineHtml } from './packageSrcdoc';
import type { BrowserViewPackage } from './viewPackage';

export interface McpAppThemeSnapshot {
  theme?: unknown;
  styles?: { variables?: Record<string, unknown> };
}

export interface PreparedSrcdocRender {
  mode: 'srcdoc';
  html: string;
}

export type PreparedMcpAppRender = PreparedSrcdocRender;

export interface SrcdocCspOptions {
  allowDataScripts?: boolean;
  allowDataFonts?: boolean;
}

const ESCAPE_FORWARD_SCRIPT = `<script data-cindy-escape>
window.addEventListener('keydown', (event) => {
  if (!event.defaultPrevented && event.key === 'Escape' && !event.isComposing && !event.repeat && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
    parent.postMessage({ type: 'cindy:sandbox-escape' }, '*');
  }
});
</script>`;

function randomNonce(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}

function buildThemeScript(context: McpAppThemeSnapshot): string {
  const variables = Object.fromEntries(
    Object.entries(context.styles?.variables ?? {}).filter(
      ([name, value]) =>
        name.startsWith('--color-') &&
        /^--[a-zA-Z0-9_-]+$/.test(name) &&
        typeof value === 'string',
    ),
  );
  const encoded = JSON.stringify({
    theme: context.theme === 'dark' || context.theme === 'light' ? context.theme : undefined,
    variables,
  }).replace(/</g, '\\u003c');
  return `<script data-cindy-theme>
(()=>{
const initial=${encoded};
const root=document.documentElement;
const both=()=>{
 const scheme=getComputedStyle(root).colorScheme.toLowerCase().split(/\\s+/);
 if(scheme.includes('light')&&scheme.includes('dark'))return true;
 return [...document.querySelectorAll('meta[name="color-scheme"]')].some(meta=>
  meta.getAttribute('content')?.toLowerCase().split(/\\s+/).includes('light')&&
  meta.getAttribute('content')?.toLowerCase().split(/\\s+/).includes('dark'));
};
let detectedBoth=false;
const supportsBoth=()=>{
 if(detectedBoth)return true;
 if(both()){detectedBoth=true;return true;}
 return false;
};
const colorName=/^--color-[a-zA-Z0-9_-]+$/;
const written=new Set();
const apply=context=>{
 if(!supportsBoth()||(context?.theme!=='light'&&context?.theme!=='dark'))return;
 root.style.colorScheme=context.theme;
 for(const [name,value] of Object.entries(context.variables||{})){
  if(!name.startsWith('--color-')||!colorName.test(name)||typeof value!=='string')continue;
  if(!written.has(name)&&getComputedStyle(root).getPropertyValue(name).trim()!=='')continue;
  root.style.setProperty(name,value);
  written.add(name);
 }
};
const context={theme:initial.theme,variables:initial.variables};
apply(context);
if(document.readyState==='loading'){
 document.addEventListener('DOMContentLoaded',()=>apply(context),{once:true});
}
addEventListener('load',()=>apply(context),{once:true});
addEventListener('message',event=>{
 if(event.source!==parent)return;
 const message=event.data;
 if(message?.jsonrpc==='2.0'&&message.method==='ui/notifications/host-context-changed'&&message.params){
  if(message.params.theme!==undefined)context.theme=message.params.theme;
  if(message.params.styles?.variables)Object.assign(context.variables,message.params.styles.variables);
  apply(context);
 }
});
})();
</script>`;
}

function buildHeadMarker(
  rawHtml: string,
  context: McpAppThemeSnapshot,
  reportDocumentLoad: boolean,
): string {
  let themeInjection = '';
  if (context.theme === 'light' || context.theme === 'dark') {
    const declared = new Set<string>();
    for (const match of rawHtml.matchAll(/color-scheme\s*:\s*([^;}"']+)/gi)) {
      for (const token of match[1]!.toLowerCase().split(/\s+/)) {
        if (token === 'light' || token === 'dark') declared.add(token);
      }
    }
    const metaTags = /<meta\b/gi;
    for (let match = metaTags.exec(rawHtml); match; match = metaTags.exec(rawHtml)) {
      const end = rawHtml.indexOf('>', match.index + match[0].length);
      if (end < 0) break;
      const tag = rawHtml.slice(match.index, end + 1);
      metaTags.lastIndex = end + 1;
      const name = tag.match(/\bname\s*=\s*["']color-scheme["']/i);
      const content = tag.match(/\bcontent\s*=\s*["']([^"']+)/i)?.[1];
      if (!name || !content) continue;
      for (const token of content.toLowerCase().split(/\s+/)) {
        if (token === 'light' || token === 'dark') declared.add(token);
      }
    }
    if (declared.size !== 1) {
      themeInjection = buildThemeScript(context);
    }
  }
  return (
    ESCAPE_FORWARD_SCRIPT +
    (reportDocumentLoad ? MCP_APP_RESOURCE_PRESENTED_SCRIPT : '') +
    themeInjection
  );
}

function addDataSourceToDirective(
  directives: string[],
  directiveName: string,
  fallbackDirective: string,
): string[] {
  const matcher = new RegExp(`^${directiveName}\\b`, 'i');
  let updated = false;
  const next = directives.map((directive) => {
    if (!matcher.test(directive)) return directive;
    updated = true;
    if (/\bdata:/i.test(directive)) return directive;
    const withoutNone = directive.replace(/\s+'none'/gi, '').trim();
    return `${withoutNone} data:`;
  });
  if (!updated) next.push(fallbackDirective);
  return next;
}

export function buildSrcdocMetaCsp(
  rawCsp: string,
  options: boolean | SrcdocCspOptions = false,
): string {
  const allowDataScripts = typeof options === 'boolean' ? options : Boolean(options.allowDataScripts);
  const allowDataFonts = typeof options === 'boolean' ? false : Boolean(options.allowDataFonts);

  let directives = rawCsp
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !/^frame-ancestors\b/i.test(part));

  if (allowDataScripts) {
    directives = addDataSourceToDirective(directives, 'script-src', "script-src 'unsafe-inline' data:");
  }
  if (allowDataFonts) {
    directives = addDataSourceToDirective(directives, 'font-src', 'font-src data:');
  }
  return directives.join('; ');
}

function insertAtHeadStart(rawHtml: string, snippet: string): string {
  if (!snippet) return rawHtml;
  const offset = rawHtml.startsWith('\ufeff') ? 1 : 0;
  const content = rawHtml.slice(offset);
  const scan = /<!--[\s\S]*?-->|(<head\b[^>]*>)|(<html\b[^>]*>)|(<!doctype\b[^>]*>)/gi;
  let headOpenEnd = -1;
  let htmlOpenEnd = -1;
  let doctypeEnd = -1;
  let match: RegExpExecArray | null;
  while ((match = scan.exec(content)) !== null) {
    if (match[1] && headOpenEnd < 0) {
      headOpenEnd = match.index + match[0].length;
      break;
    }
    if (match[2] && htmlOpenEnd < 0) htmlOpenEnd = match.index + match[0].length;
    if (match[3] && doctypeEnd < 0) doctypeEnd = match.index + match[0].length;
  }
  const insertAt =
    headOpenEnd >= 0 ? headOpenEnd : htmlOpenEnd >= 0 ? htmlOpenEnd : doctypeEnd >= 0 ? doctypeEnd : 0;
  return rawHtml.slice(0, offset + insertAt) + snippet + rawHtml.slice(offset + insertAt);
}

function startsWithAsciiIgnoreCase(text: string, pos: number, lowerNeedle: string): boolean {
  if (pos + lowerNeedle.length > text.length) return false;
  for (let i = 0; i < lowerNeedle.length; i += 1) {
    let code = text.charCodeAt(pos + i);
    if (code >= 65 && code <= 90) code += 32;
    if (code !== lowerNeedle.charCodeAt(i)) return false;
  }
  return true;
}

function isHtmlWhitespace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

function isHtmlTagNameBoundary(ch: string | undefined): boolean {
  return ch === '>' || ch === '/' || isHtmlWhitespace(ch);
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function findHtmlStartTagEnd(html: string, from: number): number {
  for (let i = from; i < html.length; i += 1) {
    const ch = html[i];
    if (ch === '"' || ch === "'") {
      const close = html.indexOf(ch, i + 1);
      if (close < 0) return -1;
      i = close;
      continue;
    }
    if (ch === '>') return i;
  }
  return -1;
}

function findHtmlRawTextCloseEnd(
  html: string,
  tagName: 'script' | 'style' | 'title',
  from: number,
): number {
  const needle = `</${tagName}`;
  let search = from;
  while (search < html.length) {
    const idx = html.indexOf('<', search);
    if (idx < 0) return -1;
    if (
      startsWithAsciiIgnoreCase(html, idx, needle) &&
      isHtmlTagNameBoundary(html[idx + needle.length])
    ) {
      const gt = html.indexOf('>', idx + needle.length);
      return gt >= 0 ? gt + 1 : -1;
    }
    search = idx + 1;
  }
  return -1;
}

function insertHeadMarker(rawHtml: string, marker: string): string {
  if (!marker) return rawHtml;
  const offset = rawHtml.startsWith('\ufeff') ? 1 : 0;
  const content = rawHtml.slice(offset);
  let headCloseAt = -1;
  let bodyOpenAt = -1;
  let headOpenEnd = -1;
  let htmlOpenEnd = -1;
  let doctypeEnd = -1;
  let cursor = 0;

  while (cursor < content.length) {
    const lt = content.indexOf('<', cursor);
    if (lt < 0) break;

    if (content.startsWith('<!--', lt)) {
      const end = content.indexOf('-->', lt + 4);
      if (end < 0) break;
      cursor = end + 3;
      continue;
    }

    if (startsWithAsciiIgnoreCase(content, lt, '<script') && isHtmlTagNameBoundary(content[lt + 7])) {
      const openEnd = findHtmlStartTagEnd(content, lt + 7);
      if (openEnd < 0) break;
      const closeEnd = findHtmlRawTextCloseEnd(content, 'script', openEnd + 1);
      if (closeEnd < 0) break;
      cursor = closeEnd;
      continue;
    }

    if (startsWithAsciiIgnoreCase(content, lt, '<style') && isHtmlTagNameBoundary(content[lt + 6])) {
      const openEnd = findHtmlStartTagEnd(content, lt + 6);
      if (openEnd < 0) break;
      const closeEnd = findHtmlRawTextCloseEnd(content, 'style', openEnd + 1);
      if (closeEnd < 0) break;
      cursor = closeEnd;
      continue;
    }

    if (startsWithAsciiIgnoreCase(content, lt, '<title') && isHtmlTagNameBoundary(content[lt + 6])) {
      const openEnd = findHtmlStartTagEnd(content, lt + 6);
      if (openEnd < 0) break;
      const closeEnd = findHtmlRawTextCloseEnd(content, 'title', openEnd + 1);
      if (closeEnd < 0) break;
      cursor = closeEnd;
      continue;
    }

    if (startsWithAsciiIgnoreCase(content, lt, '</head')) {
      let ws = lt + 6;
      while (ws < content.length && isHtmlWhitespace(content[ws])) ws += 1;
      if (content[ws] === '>') {
        headCloseAt = lt;
        break;
      }
    }

    if (startsWithAsciiIgnoreCase(content, lt, '<body') && isHtmlTagNameBoundary(content[lt + 5])) {
      const gt = findHtmlStartTagEnd(content, lt + 5);
      if (gt >= 0) {
        bodyOpenAt = lt;
      }
      break;
    }

    if (startsWithAsciiIgnoreCase(content, lt, '<head') && isHtmlTagNameBoundary(content[lt + 5])) {
      const gt = findHtmlStartTagEnd(content, lt + 5);
      if (gt < 0) break;
      if (headOpenEnd < 0) headOpenEnd = gt + 1;
      cursor = gt + 1;
      continue;
    }

    if (startsWithAsciiIgnoreCase(content, lt, '<html') && isHtmlTagNameBoundary(content[lt + 5])) {
      const gt = findHtmlStartTagEnd(content, lt + 5);
      if (gt < 0) break;
      if (htmlOpenEnd < 0) htmlOpenEnd = gt + 1;
      cursor = gt + 1;
      continue;
    }

    if (startsWithAsciiIgnoreCase(content, lt, '<!doctype') && isHtmlTagNameBoundary(content[lt + 9])) {
      const gt = findHtmlStartTagEnd(content, lt + 9);
      if (gt < 0) break;
      if (doctypeEnd < 0) doctypeEnd = gt + 1;
      cursor = gt + 1;
      continue;
    }

    if (lt + 1 < content.length && isAsciiLetter(content.charCodeAt(lt + 1))) {
      const gt = findHtmlStartTagEnd(content, lt + 2);
      if (gt < 0) break;
      cursor = gt + 1;
      continue;
    }

    cursor = lt + 1;
  }

  const insertAt =
    headCloseAt >= 0
      ? headCloseAt
      : bodyOpenAt >= 0
        ? bodyOpenAt
        : headOpenEnd >= 0
          ? headOpenEnd
          : htmlOpenEnd >= 0
            ? htmlOpenEnd
            : doctypeEnd >= 0
              ? doctypeEnd
              : 0;
  return rawHtml.slice(0, offset + insertAt) + marker + rawHtml.slice(offset + insertAt);
}

function prependMetaCsp(html: string, csp: string): string {
  const escaped = csp.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const trimmed = html.replace(/^\ufeff?/, '');
  const withoutDoctype = trimmed.replace(/^<!doctype\s+html[^>]*>/i, '');
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${escaped}">${withoutDoctype}`;
}

function injectSdkAndMarkers(
  rawHtml: string,
  document: McpAppDocument,
  hostContext: McpAppThemeSnapshot,
  reportDocumentLoad: boolean,
  nonce: string,
): { html: string; hasSdk: boolean } {
  const basePlaceholder = `https://sdk-${nonce}.cindy.invalid`;
  const sdk = document.sdk;
  const hasSdk = typeof sdk?.source === 'string' && sdk.source.length > 0;
  const viewState = sdk?.addons?.['cindy/view-state'];
  const composer = sdk?.addons?.['cindy/composer-attachment'];
  const hasViewState =
    hasSdk &&
    typeof viewState?.source === 'string' &&
    typeof viewState?.reactSource === 'string';
  const hasComposer = hasSdk && typeof composer?.source === 'string';
  const headMarker = buildHeadMarker(rawHtml, hostContext, reportDocumentLoad);

  let html: string;
  if (hasSdk) {
    const sdkUrl = `${basePlaceholder}${HOST_APP_SDK_PATH}`;
    const coreUrl = `${basePlaceholder}${CINDY_VIEW_STATE_SDK_PATH}`;
    const reactUrl = `${basePlaceholder}${CINDY_VIEW_STATE_REACT_SDK_PATH}`;
    const composerUrl = `${basePlaceholder}${CINDY_COMPOSER_ATTACHMENT_SDK_PATH}`;
    html = withHostAppSdk(
      rawHtml,
      sdkUrl,
      hasViewState || hasComposer
        ? {
            coreUrl,
            reactUrl,
            ...(hasComposer ? { composerUrl } : {}),
          }
        : undefined,
      headMarker,
    );
    html = html.replaceAll(sdkUrl, jsDataModuleUrl(sdk!.source));
    if (hasViewState) {
      html = html.replaceAll(coreUrl, jsDataModuleUrl(viewState!.source));
      html = html.replaceAll(reactUrl, jsDataModuleUrl(viewState!.reactSource));
    }
    if (hasComposer) {
      html = html.replaceAll(composerUrl, jsDataModuleUrl(composer!.source));
    }
  } else {
    html = insertHeadMarker(rawHtml, headMarker);
  }

  return { html, hasSdk };
}

export function prepareMcpAppSrcdocRender(
  document: McpAppDocument,
  hostContext: McpAppThemeSnapshot,
  reportDocumentLoad = false,
): PreparedSrcdocRender {
  const nonce = randomNonce();
  const { html, hasSdk } = injectSdkAndMarkers(
    document.html,
    document,
    hostContext,
    reportDocumentLoad,
    nonce,
  );
  const metaCsp = buildSrcdocMetaCsp(document.csp, { allowDataScripts: hasSdk });
  return {
    mode: 'srcdoc',
    html: prependMetaCsp(html, metaCsp),
  };
}

export function prepareMcpAppPackageSrcdocRender(
  document: McpAppDocument,
  viewPackage: BrowserViewPackage,
  hostContext: McpAppThemeSnapshot,
  reportDocumentLoad = false,
): PreparedSrcdocRender {
  const nonce = randomNonce();
  const sdk = document.sdk;
  const hasSdk = typeof sdk?.source === 'string' && sdk.source.length > 0;
  const viewState = sdk?.addons?.['cindy/view-state'];
  const composer = sdk?.addons?.['cindy/composer-attachment'];
  const hasViewState =
    hasSdk &&
    typeof viewState?.source === 'string' &&
    typeof viewState?.reactSource === 'string';
  const hasComposer = hasSdk && typeof composer?.source === 'string';

  const rewritten = rewriteViewPackageToInlineHtml(
    viewPackage,
    { hasSdk, hasViewState, hasComposer },
    nonce,
  );

  const injected = injectSdkAndMarkers(
    rewritten.html,
    document,
    hostContext,
    reportDocumentLoad,
    nonce,
  );

  const withFetchShim = rewritten.fetchShimScript
    ? insertAtHeadStart(injected.html, rewritten.fetchShimScript)
    : injected.html;

  const metaCsp = buildSrcdocMetaCsp(document.csp, {
    allowDataScripts: injected.hasSdk || rewritten.usesScriptData,
    allowDataFonts: rewritten.usesFontData,
  });

  return {
    mode: 'srcdoc',
    html: prependMetaCsp(withFetchShim, metaCsp),
  };
}
