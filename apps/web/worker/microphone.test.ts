import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { parse as parseHtml } from 'parse5';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { handleProxyRequest } from './index.ts';
import { buildSandboxHostJs } from './routes/sandbox.ts';

const ORIGIN = 'https://cindy.example';
const SANDBOX = 'https://sandbox.cindy.example';
const WEB = path.resolve(import.meta.dirname, '../web');

type EmbeddedIframeKind = 'jsx' | 'dom' | 'html';

interface EmbeddedIframeSite {
  kind: EmbeddedIframeKind;
  file: string;
  line: number;
  deniesMic: boolean;
}

const policyOf = async (url: string) => {
  const response = await handleProxyRequest(new Request(url), {
    PUBLIC_ORIGIN: ORIGIN,
    SANDBOX_ORIGIN: SANDBOX,
    ASSETS: { fetch: async () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }) },
  });
  return response.headers.get('permissions-policy');
};

function deniesMicrophone(allow: string | null): boolean {
  if (!allow) return false;
  return allow
    .split(';')
    .map((directive) => directive.trim().toLowerCase().replace(/\s+/g, ' '))
    .includes("microphone 'none'");
}

function readStaticString(expr: ts.Expression | undefined): string | null {
  if (!expr) return null;
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return expr.text;
  if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) {
    return readStaticString(expr.expression);
  }
  return null;
}

function htmlOfLiteral(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    return `${node.head.text}${node.templateSpans.map((span) => `__expr__${span.literal.text}`).join('')}`;
  }
  return null;
}

function findHtmlIframes(html: string): Array<string | null> {
  const allows: Array<string | null> = [];
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const element = node as {
      nodeName?: string;
      attrs?: Array<{ name: string; value: string }>;
      childNodes?: unknown[];
      content?: unknown;
    };
    if (element.nodeName === 'iframe') {
      const allow = element.attrs?.find((attr) => attr.name.toLowerCase() === 'allow')?.value ?? null;
      allows.push(allow);
    }
    if (Array.isArray(element.childNodes)) {
      for (const child of element.childNodes) visit(child);
    }
    if (element.content) visit(element.content);
  };
  visit(parseHtml(html));
  return allows;
}

function findAssignedIdentifier(call: ts.CallExpression): { name: string; statement: ts.Statement } | null {
  let name: string | null = null;
  if (ts.isVariableDeclaration(call.parent) && ts.isIdentifier(call.parent.name)) {
    name = call.parent.name.text;
  } else if (
    ts.isBinaryExpression(call.parent) &&
    call.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    call.parent.right === call &&
    ts.isIdentifier(call.parent.left)
  ) {
    name = call.parent.left.text;
  }
  if (!name) return null;
  let current: ts.Node | undefined = call;
  while (current && !ts.isStatement(current)) current = current.parent;
  return current && ts.isStatement(current) ? { name, statement: current } : null;
}

function readDomAllowInScope(call: ts.CallExpression): string | null {
  const propsArg = call.arguments[1];
  if (propsArg && ts.isObjectLiteralExpression(propsArg)) {
    for (const prop of propsArg.properties) {
      if (
        ts.isPropertyAssignment(prop) &&
        ((ts.isIdentifier(prop.name) && prop.name.text === 'allow') ||
          (ts.isStringLiteral(prop.name) && prop.name.text === 'allow'))
      ) {
        return readStaticString(prop.initializer);
      }
    }
  }

  const assigned = findAssignedIdentifier(call);
  if (!assigned) return null;
  const container = assigned.statement.parent;
  if (!ts.isBlock(container) && !ts.isSourceFile(container) && !ts.isCaseClause(container)) {
    return null;
  }
  const statements = container.statements;
  const startIndex = statements.indexOf(assigned.statement);
  if (startIndex < 0) return null;

  let allowValue: string | null = null;
  const inspect = (node: ts.Node) => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { expression, name } = node.expression;
      if (
        ts.isIdentifier(expression) &&
        expression.text === assigned.name &&
        name.text === 'setAttribute' &&
        readStaticString(node.arguments[0])?.toLowerCase() === 'allow'
      ) {
        allowValue = readStaticString(node.arguments[1]);
      }
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      ts.isIdentifier(node.left.expression) &&
      node.left.expression.text === assigned.name &&
      node.left.name.text === 'allow'
    ) {
      allowValue = readStaticString(node.right);
    }
    ts.forEachChild(node, inspect);
  };

  for (let i = startIndex + 1; i < statements.length; i += 1) {
    inspect(statements[i]!);
  }
  return allowValue;
}

function findEmbeddedIframes(file: string, source: string): EmbeddedIframeSite[] {
  if (!/iframe/i.test(source)) return [];
  const kind = file.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : file.endsWith('.js')
      ? ts.ScriptKind.JS
      : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const sites: EmbeddedIframeSite[] = [];
  const lineOf = (node: ts.Node) =>
    sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;

  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      if (ts.isIdentifier(node.tagName) && node.tagName.text === 'iframe') {
        let allowValue: string | null = null;
        for (const attr of node.attributes.properties) {
          if (!ts.isJsxAttribute(attr) || !ts.isIdentifier(attr.name) || attr.name.text !== 'allow') {
            continue;
          }
          if (!attr.initializer) continue;
          if (ts.isStringLiteral(attr.initializer)) allowValue = attr.initializer.text;
          else if (ts.isJsxExpression(attr.initializer)) {
            allowValue = readStaticString(attr.initializer.expression);
          }
        }
        sites.push({
          kind: 'jsx',
          file,
          line: lineOf(node),
          deniesMic: deniesMicrophone(allowValue),
        });
      }
    } else if (ts.isCallExpression(node)) {
      const calleeName = ts.isIdentifier(node.expression)
        ? node.expression.text
        : ts.isPropertyAccessExpression(node.expression)
          ? node.expression.name.text
          : null;
      const tagArg =
        calleeName === 'createElement'
          ? node.arguments[0]
          : calleeName === 'createElementNS'
            ? node.arguments[1]
            : undefined;
      if (readStaticString(tagArg)?.toLowerCase() === 'iframe') {
        sites.push({
          kind: 'dom',
          file,
          line: lineOf(node),
          deniesMic: deniesMicrophone(readDomAllowInScope(node)),
        });
      }
    } else {
      const html = htmlOfLiteral(node);
      if (html && /<iframe[\s/>]/i.test(html)) {
        for (const allow of findHtmlIframes(html)) {
          sites.push({
            kind: 'html',
            file,
            line: lineOf(node),
            deniesMic: deniesMicrophone(allow),
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return sites;
}

describe('the microphone', () => {
  it('is open to the app itself and to nothing else', async () => {
    expect(await policyOf(`${ORIGIN}/`)).toContain('microphone=(self)');
    const policies = readFileSync(path.join(WEB, 'public/_headers'), 'utf8').match(/microphone=\S*/g);
    expect(policies).toEqual(['microphone=(self),']);
  });

  it('stays closed on the sandbox', async () => {
    for (const file of ['host.html', 'host.js', 'missing']) {
      expect(await policyOf(`${SANDBOX}/sandbox/${file}`)).toContain('microphone=()');
    }
    const sandboxFrames = findEmbeddedIframes('sandbox-host.js', buildSandboxHostJs(ORIGIN));
    expect(sandboxFrames.length).toBeGreaterThan(0);
    expect(sandboxFrames.filter((frame) => !frame.deniesMic)).toEqual([]);
  });

  it('stays closed in every embedded frame', () => {
    const sites: EmbeddedIframeSite[] = [];
    for (const file of readdirSync(path.join(WEB, 'src'), { recursive: true, encoding: 'utf8' })) {
      if (!/\.tsx?$/.test(file) || /(?:\.test|TestHarness)\.tsx?$/.test(file)) continue;
      const source = readFileSync(path.join(WEB, 'src', file), 'utf8');
      sites.push(...findEmbeddedIframes(file, source));
    }
    expect(new Set(sites.map((site) => site.kind))).toEqual(new Set(['jsx', 'dom', 'html']));
    const open = sites.filter((site) => !site.deniesMic).map((site) => `${site.file}:${site.line}`);
    expect(open).toEqual([]);
  });

  it('excludes test harnesses from production web TypeScript and static scans', () => {
    const configPath = path.join(WEB, 'tsconfig.json');
    const parsed = ts.readConfigFile(configPath, (file) => readFileSync(file, 'utf8'));
    expect(parsed.error).toBeUndefined();
    const config = ts.parseJsonConfigFileContent(parsed.config, ts.sys, WEB);
    expect(config.errors).toEqual([]);

    const resolutionCache = ts.createModuleResolutionCache(
      WEB,
      (fileName) => (ts.sys.useCaseSensitiveFileNames ? fileName : fileName.toLowerCase()),
      config.options,
    );
    const visited = new Set<string>();
    const queue = config.fileNames.map((file) => path.resolve(file));
    const vitestImporters: string[] = [];

    while (queue.length > 0) {
      const file = queue.pop()!;
      if (visited.has(file)) continue;
      visited.add(file);
      const info = ts.preProcessFile(readFileSync(file, 'utf8'), true, true);
      for (const imp of info.importedFiles) {
        if (imp.fileName === 'vitest' || imp.fileName.startsWith('vitest/')) {
          vitestImporters.push(path.relative(WEB, file).replace(/\\/g, '/'));
          continue;
        }
        if (!imp.fileName.startsWith('.')) continue;
        const resolved = ts.resolveModuleName(
          imp.fileName,
          file,
          config.options,
          ts.sys,
          resolutionCache,
        ).resolvedModule;
        if (
          !resolved ||
          resolved.isExternalLibraryImport ||
          !/\.[cm]?tsx?$/.test(resolved.resolvedFileName) ||
          /\.d(?:\.[^./\\]+)?\.[cm]?ts$/.test(resolved.resolvedFileName)
        ) {
          continue;
        }
        const target = path.resolve(resolved.resolvedFileName);
        if (!visited.has(target)) queue.push(target);
      }
    }

    const relativeLocal = [...visited].map((file) => path.relative(WEB, file).replace(/\\/g, '/'));
    expect(relativeLocal.length).toBeGreaterThan(0);
    expect(relativeLocal.filter((file) => /(?:\.test|TestHarness)\.tsx?$/.test(file))).toEqual([]);
    expect(vitestImporters).toEqual([]);
  });

  it('catches missing microphone policies across JSX, DOM, and HTML forms regardless of prop length', () => {
    const longProps = `title="${'x'.repeat(1_200)}"`;
    expect(
      findEmbeddedIframes('ok.tsx', `export const C = () => <iframe ${longProps} allow="microphone 'none'" />;`),
    ).toEqual([{ kind: 'jsx', file: 'ok.tsx', line: 1, deniesMic: true }]);

    expect(
      findEmbeddedIframes('bad-jsx.tsx', 'export const C = () => <iframe src="https://example.com" />;'),
    ).toEqual([{ kind: 'jsx', file: 'bad-jsx.tsx', line: 1, deniesMic: false }]);

    expect(
      findEmbeddedIframes('bad-dom.ts', "export function f() { const el = document.createElement('iframe'); return el; }"),
    ).toEqual([{ kind: 'dom', file: 'bad-dom.ts', line: 1, deniesMic: false }]);

    expect(
      findEmbeddedIframes('bad-html.ts', 'export const doc = (url: string) => `<iframe src="${url}"></iframe>`;'),
    ).toEqual([{ kind: 'html', file: 'bad-html.ts', line: 1, deniesMic: false }]);

    expect(findEmbeddedIframes('comment.ts', '// <iframe> is only mentioned in a comment')).toEqual([]);
  });
});
