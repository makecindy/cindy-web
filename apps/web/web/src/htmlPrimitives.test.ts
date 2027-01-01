// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  escapeCssString,
  parseCssImportModifiers,
  parseHtmlTagAttributes,
  rewriteCssReferences,
  rewriteSrcset,
  scanCssReferences,
  serializeHtmlTag,
  stripLeadingCssCharset,
  withHtmlAttrValue,
} from './htmlAssetRewrite';
import {
  captureHtmlParseStatsForTest,
  collectProtectedHtmlSpans,
  createIncrementalProtectedSpanResolver,
  insertAtHtmlHeadEnd,
  insertAtHtmlHeadStart,
} from './htmlHeadInsert';
import {
  decodeHtmlEntities,
  escapeHtmlAttr,
  findHtmlCommentEnd,
  findHtmlStartTagEnd,
  isValidEntityCodePoint,
  randomHexNonce,
  safeJsonForScript,
} from './htmlPrimitives';

describe('htmlPrimitives', () => {
  it('escapes inline script breakout characters in safeJsonForScript while remaining valid JS', () => {
    const payload = {
      closing: '</script><!-->',
      separators: 'line\u2028para\u2029end',
      plain: 'ok',
    };
    const encoded = safeJsonForScript(payload);
    expect(encoded).not.toContain('<');
    expect(encoded).not.toContain('>');
    expect(encoded).not.toContain('\u2028');
    expect(encoded).not.toContain('\u2029');
    expect(encoded).toContain('\\u003c/script\\u003e\\u003c!--\\u003e');
    expect(encoded).toContain('\\u2028');
    expect(encoded).toContain('\\u2029');
    expect(new Function(`return (${encoded});`)()).toEqual(payload);
  });

  it('escapes double-quoted HTML attributes and generates cryptographic hex nonces', () => {
    expect(escapeHtmlAttr(`a&b "c" <tag> 'd'`)).toBe(`a&amp;b &quot;c&quot; &lt;tag> 'd'`);
    const nonce1 = randomHexNonce();
    const nonce2 = randomHexNonce();
    expect(nonce1).toMatch(/^[0-9a-f]{24}$/);
    expect(nonce2).toMatch(/^[0-9a-f]{24}$/);
    expect(nonce1).not.toBe(nonce2);
    expect(randomHexNonce(8)).toMatch(/^[0-9a-f]{16}$/);
  });

  it('decodes basic HTML entities in a single pass and rejects NUL, surrogate, and out-of-range code points', () => {
    expect(decodeHtmlEntities('&amp;lt;&amp;gt;&amp;#39;&amp;quot;&amp;apos;')).toBe(
      '&lt;&gt;&#39;&quot;&apos;',
    );
    expect(decodeHtmlEntities('&LT;a&GT; &QUOT;hi&QUOT; &APOS;ok&APOS; &AMP; &#65; &#X42; &#x1F600;')).toBe(
      '<a> "hi" \'ok\' & A B 😀',
    );
    expect(decodeHtmlEntities('&#0; &#x0; &#x00;')).toBe('&#0; &#x0; &#x00;');
    expect(decodeHtmlEntities('&#55296; &#57343; &#xD800; &#xDAAA; &#xdfff;')).toBe(
      '&#55296; &#57343; &#xD800; &#xDAAA; &#xdfff;',
    );
    expect(decodeHtmlEntities('&#xD7FF; &#xE000; &#x10FFFF;')).toBe(
      `${String.fromCodePoint(0xd7ff)} ${String.fromCodePoint(0xe000)} ${String.fromCodePoint(0x10ffff)}`,
    );
    expect(decodeHtmlEntities('&#999999999; &#x110000; &unknown;')).toBe(
      '&#999999999; &#x110000; &unknown;',
    );

    expect(isValidEntityCodePoint(0)).toBe(false);
    expect(isValidEntityCodePoint(-1)).toBe(false);
    expect(isValidEntityCodePoint(0xd800)).toBe(false);
    expect(isValidEntityCodePoint(0xdfff)).toBe(false);
    expect(isValidEntityCodePoint(0x110000)).toBe(false);
    expect(isValidEntityCodePoint(Number.NaN)).toBe(false);
    expect(isValidEntityCodePoint(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isValidEntityCodePoint(1)).toBe(true);
    expect(isValidEntityCodePoint(0xd7ff)).toBe(true);
    expect(isValidEntityCodePoint(0xe000)).toBe(true);
    expect(isValidEntityCodePoint(0x10ffff)).toBe(true);
  });

  it('follows HTML5 attribute lexing in findHtmlStartTagEnd without tripping on unquoted quotes or equals', () => {
    const cases: Array<[string, number, string, string]> = [
      ["<html data-owner=Bob's><head>", 5, "<html data-owner=Bob's>", ''],
      ["<meta name=author content=O'Brien><meta>", 5, "<meta name=author content=O'Brien>", ''],
      ["<a href=https://x.com?a='1'>text</a>", 2, "<a href=https://x.com?a='1'>", 'text'],
      ['<div a"b c=">">text</div>', 4, '<div a"b c=">">', 'text'],
      ['<div "a>">text</div>', 4, '<div "a>', '">text'],
      ['<div ="foo>">text</div>', 4, '<div ="foo>', '">text'],
      ['<div ==">">text</div>', 4, '<div ==">">', 'text'],
      ["<a title =   'a > b'>text</a>", 2, "<a title =   'a > b'>", 'text'],
      ['<div a="1"b=">">text</div>', 4, '<div a="1"b=">">', 'text'],
      ['<div a="1"=">">text</div>', 4, '<div a="1"=">', '">text'],
      ['<div a=b/c=">">text</div>', 4, '<div a=b/c=">', '">text'],
      ['<div/a=">">text</div>', 4, '<div/a=">">', 'text'],
      ['<div a/=">">text</div>', 4, '<div a/=">', '">text'],
      ['<div a = >text</div>', 4, '<div a = >', 'text'],
      ['<div"foo>text</div>', 2, '<div"foo>', 'text'],
      ['<a=">">text</a>', 2, '<a=">', '">text'],
      ['<section data-x=">">text</section>', 2, '<section data-x=">">', 'text'],
    ];

    for (const [input, from, expectedTag, expectedBodyText] of cases) {
      const end = findHtmlStartTagEnd(input, from);
      expect(end, input).toBeGreaterThanOrEqual(0);
      expect(input.slice(0, end + 1), input).toBe(expectedTag);

      // Verify our closing `>` boundary agrees with jsdom's HTML5 parser (parse5)
      if (expectedBodyText) {
        const parsed = new DOMParser().parseFromString(`<!doctype html><body>${input}</body>`, 'text/html');
        expect(parsed.body.textContent, input).toBe(expectedBodyText);
      }
    }

    expect(findHtmlStartTagEnd('<div a="unterminated>', 4)).toBe(-1);
    expect(findHtmlStartTagEnd("<div a='unterminated>", 4)).toBe(-1);
    expect(findHtmlStartTagEnd('<div a="ok"', 4)).toBe(-1);
  });

  it('matches WHATWG HTML5 comment termination rules in findHtmlCommentEnd', () => {
    expect(findHtmlCommentEnd('<!-->rest', 0)).toBe(5);
    expect(findHtmlCommentEnd('<!--->rest', 0)).toBe(6);
    expect(findHtmlCommentEnd('<!--!>rest', 0)).toBe(10);
    expect(findHtmlCommentEnd('<!---!>rest', 0)).toBe(11);
    expect(findHtmlCommentEnd('<!----!>rest', 0)).toBe(8);
    expect(findHtmlCommentEnd('<!-- note --!>rest', 0)).toBe(14);
    expect(findHtmlCommentEnd('<!--a--!-->rest', 0)).toBe(11);
    expect(findHtmlCommentEnd('<!--a--!--!>rest', 0)).toBe(12);
    expect(findHtmlCommentEnd('<!--a--!->rest', 0)).toBe(14);
  });
});

describe('htmlAssetRewrite', () => {
  it('preserves untouched attribute source slices while re-escaping modified attributes', () => {
    const parsed = parseHtmlTagAttributes(
      ` placeholder="Type&hellip;" data-json='{"k":"v"}' disabled style="background:url(./a.svg)"`,
    );
    expect(parsed.selfClosing).toBe(false);
    const updated = parsed.attrs.map((attr) =>
      attr.lowerName === 'style'
        ? withHtmlAttrValue(attr, 'background:url("data:image/svg+xml;base64,AA==")')
        : attr,
    );
    expect(serializeHtmlTag('textarea', updated, parsed.selfClosing)).toBe(
      `<textarea placeholder="Type&hellip;" data-json='{"k":"v"}' disabled style="background:url(&quot;data:image/svg+xml;base64,AA==&quot;)">`,
    );

    const unquotedTrailingSlash = parseHtmlTagAttributes(' src="./a.png" data-dir=assets/');
    expect(unquotedTrailingSlash.selfClosing).toBe(false);
    expect(
      serializeHtmlTag(
        'img',
        unquotedTrailingSlash.attrs.map((a) =>
          a.lowerName === 'src' ? withHtmlAttrValue(a, 'data:image/png;base64,AA==') : a,
        ),
        unquotedTrailingSlash.selfClosing,
      ),
    ).toBe('<img src="data:image/png;base64,AA==" data-dir=assets/>');
  });

  it('normalizes CSS @import and url() scanning without drift across comments, braces, @charset, or invalid modifiers', () => {
    expect(stripLeadingCssCharset('\ufeff @charset "utf-8";\n.a{color:red}')).toBe('.a{color:red}');
    expect(parseCssImportModifiers('supports(selector(:has(> img)))')).toEqual({
      prefix: '@supports selector(:has(> img)) {\n',
      suffix: '\n}',
    });
    expect(parseCssImportModifiers('supports(display : grid)')).toEqual({
      prefix: '@supports (display : grid) {\n',
      suffix: '\n}',
    });
    // Per CSS Conditional Rules, spaces before `(` are only valid after `not`, not function tokens.
    expect(parseCssImportModifiers('supports(selector (:has(> img)))')).toEqual({
      prefix: '@supports (selector (:has(> img))) {\n',
      suffix: '\n}',
    });
    expect(parseCssImportModifiers('layer()')).toBeNull();
    expect(parseCssImportModifiers('supports()')).toBeNull();
    expect(parseCssImportModifiers('layer(unclosed')).toBeNull();
    expect(parseCssImportModifiers('layer (min-width: 600px)')).toEqual({
      prefix: '@layer {\n@media (min-width: 600px) {\n',
      suffix: '\n}\n}',
    });

    // Comments after `@import` and trailing comments inside quoted `url("..." /* c */)` are
    // skipped; unquoted `url(/*...)` never skips comments across following declarations; malformed
    // or un-inlined `@import url(...)` never falls through to `onUrl`; top-level `{` terminates scan;
    // EOF terminates valid semicolon-free `@import` rules.
    const css = [
      '@import /* c1 */ url("./a.css" /* c2 */);',
      '@import url("./missing-semi.css") .rule { background: url("./b.png" /* c4 */); }',
    ].join('\n');
    const seenImports: string[] = [];
    const seenUrls: string[] = [];
    scanCssReferences(css, {
      onImport: ({ rawRef }) => {
        seenImports.push(rawRef);
      },
      onUrl: ({ rawRef }) => {
        seenUrls.push(rawRef);
      },
    });
    expect(seenImports).toEqual(['./a.css']);
    expect(seenUrls).toEqual(['./b.png']);

    // Semicolon-free `@import` at EOF is a valid CSS import terminator.
    const eofImport = rewriteCssReferences('@import url(./theme.css)', {
      onImport: ({ rawRef }) => (rawRef === './theme.css' ? 'body{color:red}' : null),
      onUrl: () => 'url("SHOULD_NOT_RUN")',
    });
    expect(eofImport).toBe('body{color:red}');

    const untouchedImportUrl = rewriteCssReferences(
      '@import url("./cycle.css"); @import url("./broken.css" /* c */) layer(broken;',
      {
        onImport: () => null,
        onUrl: () => 'url("SHOULD_NOT_RUN")',
      },
    );
    expect(untouchedImportUrl).toBe(
      '@import url("./cycle.css"); @import url("./broken.css" /* c */) layer(broken;',
    );

    // Unquoted `url(/*tile.png)` must stay bounded to its own `)` and preserve following declarations.
    const unquotedCommentLikeUrl =
      '.a{background:url(/*tile.png);color:red;background-image:image-set(/* label */"a.png")}';
    expect(
      rewriteCssReferences(unquotedCommentLikeUrl, {
        onUrl: ({ rawRef }) => (rawRef === 'a.png' ? 'url("replaced.png")' : null),
      }),
    ).toBe(unquotedCommentLikeUrl);

    // Escaped parentheses inside `supports(selector(...))` must not unbalance delimiters or suppress trailing rules.
    const escapedParenCss = String.raw`@import "theme.css" supports(selector(.a\(b)); .logo { background: url(logo.png) }`;
    const escapedImports: Array<{ rawRef: string; prefix: string | undefined }> = [];
    const escapedUrls: string[] = [];
    scanCssReferences(escapedParenCss, {
      onImport: ({ rawRef, modifiers }) => {
        escapedImports.push({ rawRef, prefix: modifiers?.prefix });
      },
      onUrl: ({ rawRef }) => {
        escapedUrls.push(rawRef);
      },
    });
    expect(escapedImports).toEqual([
      { rawRef: 'theme.css', prefix: String.raw`@supports selector(.a\(b) {` + '\n' },
    ]);
    expect(escapedUrls).toEqual(['logo.png']);

    // Unquoted `url(...)` containing `/*` inside `@import supports(...)` must not enter comment
    // mode, malformed unclosed `@import` must still scan trailing `url(...)`, and `\url(...)` works.
    const urlCommentInSupports =
      '@import "a.css" supports(background: url(icon.svg?filter=/*)); body { background: url(bg.png); }';
    const supportsImports: Array<{ rawRef: string; prefix: string | undefined }> = [];
    const supportsUrls: string[] = [];
    scanCssReferences(urlCommentInSupports, {
      onImport: ({ rawRef, modifiers }) => {
        supportsImports.push({ rawRef, prefix: modifiers?.prefix });
      },
      onUrl: ({ rawRef }) => {
        supportsUrls.push(rawRef);
      },
    });
    expect(supportsImports).toEqual([
      { rawRef: 'a.css', prefix: '@supports (background: url(icon.svg?filter=/*)) {\n' },
    ]);
    expect(supportsUrls).toEqual(['bg.png']);

    const unclosedImportWithTrailingUrl =
      '@import url("./broken.css") layer(broken; body { background: \\url(bg.png); } bad: url(';
    const trailingUrls: string[] = [];
    scanCssReferences(unclosedImportWithTrailingUrl, {
      onUrl: ({ rawRef }) => {
        trailingUrls.push(rawRef);
      },
    });
    expect(trailingUrls).toEqual(['bg.png']);

    // Escaped parentheses inside unquoted `url(...)` within `@import supports(...)` stay balanced.
    expect(
      parseCssImportModifiers(String.raw` supports(background-image: url(foo\(1\).png))`),
    ).toEqual({
      prefix: String.raw`@supports (background-image: url(foo\(1\).png)) {` + '\n',
      suffix: '\n}',
    });

    // CSS escape decoding per CSS Syntax Level 3 §4.3.7 across unquoted URLs and quoted strings:
    // hex escapes (with optional single trailing whitespace, 6-digit cap, invalid code points -> U+FFFD),
    // escaped backslashes, escaped trailing spaces vs unescaped trailing whitespace, and CRLF continuations.
    const cssEscapeSamples = [
      String.raw`a{background:url(image\31.png)}`,
      String.raw`b{background:url(image\31 .png)}`,
      String.raw`c{background:url(image\0000311.png)}`,
      String.raw`d{background:url(image\\31.png)}`,
      String.raw`e{background:url(foo\  )}`,
      String.raw`f{background:url(image\20 )}`,
      String.raw`g{background:url(bad\0-\d800-\110000.png)}`,
      `h{background:url("q\\31 \\\r\n.png")}`,
    ].join('\n');
    const decodedEscapedUrls: string[] = [];
    scanCssReferences(cssEscapeSamples, {
      onUrl: ({ rawRef }) => {
        decodedEscapedUrls.push(rawRef);
      },
    });
    expect(decodedEscapedUrls).toEqual([
      'image1.png',
      'image1.png',
      'image11.png',
      String.raw`image\31.png`,
      'foo ',
      'image ',
      'bad\ufffd-\ufffd-\ufffd.png',
      'q1.png',
    ]);
    expect(escapeCssString('#safe-id')).toBe('#safe-id');
    expect(escapeCssString('#a"b\\c\nd\0e')).toBe('#a\\"b\\\\c\\a d\ufffde');

    // `rewriteSrcset` preserves original spacing when no candidate URL changes.
    expect(rewriteSrcset('https://example.com/a.png   2x', () => null)).toEqual({
      value: 'https://example.com/a.png   2x',
      changed: false,
    });
  });
});

describe('htmlHeadInsert — head insertion semantics', () => {
  const marker = '<script data-test></script>';

  it('handles quoted doctypes, abrupt/unclosed comments, and quoted > inside <head> attributes', () => {
    const doctypeQuoted = '<!doctype html "unclosed><html><head><title>T</title></head><body></body></html>';
    expect(insertAtHtmlHeadEnd(doctypeQuoted, marker)).toBe(
      `<!doctype html "unclosed><html><head><title>T</title>${marker}</head><body></body></html>`,
    );
    expect(insertAtHtmlHeadStart(doctypeQuoted, marker)).toBe(
      `<!doctype html "unclosed><html><head>${marker}<title>T</title></head><body></body></html>`,
    );

    const abrupt1 = '<!doctype html><!--><head><title>T</title></head><body></body>';
    expect(insertAtHtmlHeadEnd(abrupt1, marker)).toBe(
      `<!doctype html><!--><head><title>T</title>${marker}</head><body></body>`,
    );
    expect(insertAtHtmlHeadStart(abrupt1, marker)).toBe(
      `<!doctype html><!--><head>${marker}<title>T</title></head><body></body>`,
    );

    const abrupt2 = '<!doctype html><!---><head><title>T</title></head><body></body>';
    expect(insertAtHtmlHeadEnd(abrupt2, marker)).toBe(
      `<!doctype html><!---><head><title>T</title>${marker}</head><body></body>`,
    );

    const unclosedCommentWithGt = '<!doctype html><html><head><meta name="a"><!-- unclosed >';
    expect(insertAtHtmlHeadEnd(unclosedCommentWithGt, marker)).toBe(
      `<!doctype html><html><head><meta name="a">${marker}<!-- unclosed >`,
    );

    const unclosedCommentDashBang = '<!doctype html><html><head><meta name="a"><!---!>';
    expect(insertAtHtmlHeadEnd(unclosedCommentDashBang, marker)).toBe(
      `<!doctype html><html><head><meta name="a">${marker}<!---!>`,
    );

    const headWithQuotedGt = '<!doctype html><html><head data-x=">"><title>T</title></head></html>';
    expect(insertAtHtmlHeadStart(headWithQuotedGt, marker)).toBe(
      `<!doctype html><html><head data-x=">">${marker}<title>T</title></head></html>`,
    );
  });

  it('handles <noscript>, nested/unclosed <template>, and stray </head> inside inert templates', () => {
    const noscriptHtml =
      '<!doctype html><html><head><noscript></head><body><p>no js</p></NOSCRIPT \t\n><meta name="color-scheme" content="light dark"></head><body></body></html>';
    expect(insertAtHtmlHeadEnd(noscriptHtml, marker)).toBe(
      `<!doctype html><html><head><noscript></head><body><p>no js</p></NOSCRIPT \t\n><meta name="color-scheme" content="light dark">${marker}</head><body></body></html>`,
    );

    const nestedTemplateHtml = [
      '<!doctype html><html><head>',
      '<template>',
      '<!-- </template> -->',
      '<script>const x = "</template>";</script>',
      '<textarea></template></textarea>',
      '<div data-x="</template>"></div>',
      '<svg><text><![CDATA[<template>hello</template>]]></text></svg>',
      '<template></head><body></template>',
      '</head><body>',
      '</template>',
      '<meta name="x" content="1">',
      '</head><body><p>ok</p></body></html>',
    ].join('');
    const afterTemplate = insertAtHtmlHeadEnd(nestedTemplateHtml, marker);
    expect(afterTemplate.indexOf(marker)).toBeGreaterThan(afterTemplate.indexOf('<meta name="x" content="1">'));
    expect(afterTemplate.indexOf(marker)).toBeLessThan(afterTemplate.lastIndexOf('</head><body><p>ok</p>'));

    expect(insertAtHtmlHeadEnd('<!doctype html><html><head><template></head><body>', marker)).toBe(
      `<!doctype html><html><head>${marker}<template></head><body>`,
    );
    expect(insertAtHtmlHeadEnd('<!doctype html><html><head><noscript></head><body>', marker)).toBe(
      `<!doctype html><html><head>${marker}<noscript></head><body>`,
    );

    const templateBeforeHead = '<!doctype html><template><head></head></template><body><p>hi</p></body>';
    expect(insertAtHtmlHeadStart(templateBeforeHead, marker)).toBe(
      `<!doctype html>${marker}<template><head></head></template><body><p>hi</p></body>`,
    );

    const largeTemplateInHead = `<!doctype html><html><head><template><p>${'x'.repeat(6_000)}</p></template><meta name="color-scheme" content="light dark"></head><body>${'y'.repeat(100_000)}</body></html>`;
    expect(insertAtHtmlHeadEnd(largeTemplateInHead, marker).indexOf(marker)).toBe(
      largeTemplateInHead.indexOf('</head>'),
    );

    const leadingLargeTemplate = `<template>${'<span>x</span>'.repeat(10_000)}</template><body><p>ok</p></body>`;
    expect(insertAtHtmlHeadStart(leadingLargeTemplate, marker).startsWith(`${marker}<template>`)).toBe(
      true,
    );

    expect(insertAtHtmlHeadEnd('<head><template>x</template><p>body', marker)).toBe(
      `<head><template>x</template>${marker}<p>body`,
    );

    const largeTableTemplateHead = `<head><template><table>${'<tr><td>1</td><td>2</td></tr>'.repeat(30_000)}</table></template></head><body>ok</body>`;
    expect(insertAtHtmlHeadEnd(largeTableTemplateHead, marker).indexOf(marker)).toBe(
      largeTableTemplateHead.indexOf('</head>'),
    );

    const unclosedNestedTemplate = '<head><template><template>Hi</template>';
    const afterUnclosedNestedTpl = insertAtHtmlHeadEnd(unclosedNestedTemplate, marker);
    expect(afterUnclosedNestedTpl).toBe(`<head>${marker}<template><template>Hi</template>`);
    expect(
      new DOMParser().parseFromString(afterUnclosedNestedTpl, 'text/html').querySelector('head > script[data-test]'),
    ).not.toBeNull();

    for (const badTpl of ['<head><template></head/>', '<head><template><p>x</head>', '<head><template></head>']) {
      const afterBadTpl = insertAtHtmlHeadEnd(badTpl, marker);
      expect(afterBadTpl).toBe(`<head>${marker}${badTpl.slice('<head>'.length)}`);
      expect(
        new DOMParser().parseFromString(afterBadTpl, 'text/html').querySelector('head > script[data-test]'),
      ).not.toBeNull();
    }
  });

  it('handles double-escaped scripts, whitespace char refs, abrupt comments in scripts, large importmaps, and adversarial tags', () => {
    const whitespaceCharRefHead =
      '<!doctype html><head><meta name="color-scheme" content="light dark">&#10;&Tab;<style>:root{--color-accent:red}</style></head>';
    expect(insertAtHtmlHeadEnd(whitespaceCharRefHead, marker)).toBe(
      `<!doctype html><head><meta name="color-scheme" content="light dark">&#10;&Tab;<style>:root{--color-accent:red}</style>${marker}</head>`,
    );

    const doubleEscaped = '<script>const html="<!--<script></script><head>-->";</script><p>ok</p>';
    expect(insertAtHtmlHeadStart(doubleEscaped, marker)).toBe(`${marker}${doubleEscaped}`);

    const headWithDoubleEscaped =
      '<!doctype html><html><head><script>const s="<!--<script></script></head>-->";</script></head><body></body></html>';
    expect(insertAtHtmlHeadEnd(headWithDoubleEscaped, marker)).toBe(
      `<!doctype html><html><head><script>const s="<!--<script></script></head>-->";</script>${marker}</head><body></body></html>`,
    );

    const abruptCommentInScript =
      '<!doctype html><html><head><script>const s="<!--><script>";</script><style>/* </script> </head> */</style></head><body></body></html>';
    const afterAbrupt = insertAtHtmlHeadEnd(abruptCommentInScript, marker);
    expect(afterAbrupt).toBe(
      `<!doctype html><html><head><script>const s="<!--><script>";</script><style>/* </script> </head> */</style>${marker}</head><body></body></html>`,
    );
    expect(
      new DOMParser().parseFromString(afterAbrupt, 'text/html').querySelector('head > script[data-test]'),
    ).not.toBeNull();

    const bigImportMap = `<!doctype html><html><head><script type="importmap">{"imports":{"a":"${'A'.repeat(2_000_000)}"}}</script></head><body><p>ok</p></body></html>`;
    expect(insertAtHtmlHeadEnd(bigImportMap, marker)).toContain(`</script>${marker}</head>`);

    const adversarial =
      '<!doctype html><html><head>' +
      '<meta data-x="ok">'.repeat(2_000) +
      '<script>' +
      '</script a="'.repeat(2_000);
    expect(insertAtHtmlHeadEnd(adversarial, marker)).toContain(`${marker}<script>`);
  });

  it('handles implicit <body> transitions, explicit </head> without <head>, and long whitespace in <head>', () => {
    const omittedBodyTextarea = '<!doctype html><title>Editor</title><textarea><!--><head></head>--></textarea>';
    const textareaHeadStart = insertAtHtmlHeadStart(omittedBodyTextarea, marker);
    expect(textareaHeadStart).toBe(
      `<!doctype html>${marker}<title>Editor</title><textarea><!--><head></head>--></textarea>`,
    );
    expect(
      new DOMParser().parseFromString(textareaHeadStart, 'text/html').querySelector('head > script[data-test]'),
    ).not.toBeNull();

    const textareaHeadEnd = insertAtHtmlHeadEnd(omittedBodyTextarea, marker);
    expect(textareaHeadEnd).toBe(
      `<!doctype html><title>Editor</title>${marker}<textarea><!--><head></head>--></textarea>`,
    );
    expect(
      new DOMParser().parseFromString(textareaHeadEnd, 'text/html').querySelector('head > script[data-test]'),
    ).not.toBeNull();

    const implicitBodyText = '<!doctype html><title>Hello</title>Welcome <strong>back!</strong>';
    const textHeadEnd = insertAtHtmlHeadEnd(implicitBodyText, marker);
    expect(textHeadEnd).toBe(
      `<!doctype html><title>Hello</title>${marker}Welcome <strong>back!</strong>`,
    );
    const parsedTextEnd = new DOMParser().parseFromString(textHeadEnd, 'text/html');
    expect(parsedTextEnd.querySelector('head > script[data-test]')).not.toBeNull();
    expect(parsedTextEnd.querySelector('body > strong:first-child')?.textContent).toBe('back!');
    expect(insertAtHtmlHeadStart(implicitBodyText, marker)).toBe(
      `<!doctype html>${marker}<title>Hello</title>Welcome <strong>back!</strong>`,
    );

    expect(insertAtHtmlHeadEnd('<!doctype html><title>Hello</title>Welcome', marker)).toBe(
      `<!doctype html><title>Hello</title>${marker}Welcome`,
    );
    expect(insertAtHtmlHeadEnd('<!doctype html><title>Hello</title>< 5 <head></head>', marker)).toBe(
      `<!doctype html><title>Hello</title>${marker}< 5 <head></head>`,
    );

    const afterCharRef = insertAtHtmlHeadEnd('<title>Test</title>\n&hellip;Hello', marker);
    expect(afterCharRef).toBe(`<title>Test</title>${marker}\n&hellip;Hello`);
    const parsedCharRef = new DOMParser().parseFromString(afterCharRef, 'text/html');
    expect(parsedCharRef.querySelector('head > script[data-test]')).not.toBeNull();
    expect(parsedCharRef.body.textContent).toBe('…Hello');

    for (const payloadLen of [100, 6_000]) {
      const textThenImg = `<!doctype html><title>X</title>Welcome<img src="data:image/png;base64,${'A'.repeat(payloadLen)}">`;
      const outTextThenImg = insertAtHtmlHeadEnd(textThenImg, marker);
      expect(outTextThenImg.startsWith(`<!doctype html><title>X</title>${marker}Welcome<img `)).toBe(
        true,
      );
      const parsedTextThenImg = new DOMParser().parseFromString(outTextThenImg, 'text/html');
      expect(parsedTextThenImg.querySelector('head > script[data-test]')).not.toBeNull();
      expect(parsedTextThenImg.querySelector('body > script[data-test]')).toBeNull();
    }

    const longHeadWhitespace = `<head>${' '.repeat(90_000)}<meta name="color-scheme" content="light dark"></head><body>ok</body>`;
    expect(insertAtHtmlHeadEnd(longHeadWhitespace, marker).indexOf(marker)).toBe(
      longHeadWhitespace.indexOf('</head>'),
    );

    expect(
      insertAtHtmlHeadEnd(
        '<!doctype html><meta name="color-scheme" content="light dark"></head><script>boot()</script><body>hi',
        marker,
      ),
    ).toBe(
      `<!doctype html><meta name="color-scheme" content="light dark">${marker}</head><script>boot()</script><body>hi`,
    );
    expect(insertAtHtmlHeadEnd('<!doctype html><html></head><script>boot()</script><body>hi', marker)).toBe(
      `<!doctype html><html>${marker}</head><script>boot()</script><body>hi`,
    );
    expect(insertAtHtmlHeadEnd('<!doctype html><body></head><p>hi</p>', marker)).toBe(
      `<!doctype html>${marker}<body></head><p>hi</p>`,
    );
  });
});

describe('htmlHeadInsert — work and memory bounds', () => {
  it('pauses before multi-megabyte body assets and long body text without tokenizing the tail', () => {
    const hugeBody =
      '<!doctype html><html><head><title>App</title></head><body>' +
      `<img src="data:image/png;base64,${'A'.repeat(500_000)}">`.repeat(6) +
      '</body></html>';
    const startRes = captureHtmlParseStatsForTest(() =>
      insertAtHtmlHeadStart(hugeBody, '<script data-start></script>'),
    );
    expect(startRes.stats.headCharsConsumed).toBeLessThan(1_024);
    expect(
      startRes.result.startsWith('<!doctype html><html><head><script data-start></script><title>App</title>'),
    ).toBe(true);

    const endRes = captureHtmlParseStatsForTest(() =>
      insertAtHtmlHeadEnd(hugeBody, '<script data-end></script>'),
    );
    expect(endRes.stats.headCharsConsumed).toBeLessThan(1_024);
    expect(
      endRes.result.startsWith('<!doctype html><html><head><title>App</title><script data-end></script></head>'),
    ).toBe(true);

    const tableBody = `<body><table><tr><td><img src="data:image/png;base64,${'A'.repeat(2_000_000)}"></td></tr></table></body>`;
    const tableRes = captureHtmlParseStatsForTest(() =>
      insertAtHtmlHeadEnd(tableBody, '<script data-end></script>'),
    );
    expect(tableRes.stats.headCharsConsumed).toBeLessThan(1_024);
    expect(tableRes.result.startsWith('<script data-end></script><body><table>')).toBe(true);

    const omittedHeadLargeScript = `<!doctype html><script src="data:text/javascript;base64,${'A'.repeat(2_000_000)}"></script>`;
    const omittedScriptRes = captureHtmlParseStatsForTest(() =>
      insertAtHtmlHeadStart(omittedHeadLargeScript, '<script data-start></script>'),
    );
    expect(omittedScriptRes.stats.headCharsConsumed).toBeLessThan(8_192);
    expect(
      omittedScriptRes.result.startsWith('<!doctype html><script data-start></script><script src='),
    ).toBe(true);

    const omittedHeadLargeImg = `<!doctype html><title>Cover</title><img src="data:image/png;base64,${'A'.repeat(4_000_000)}">`;
    expect(
      insertAtHtmlHeadStart(omittedHeadLargeImg, '<script data-start></script>').startsWith(
        '<!doctype html><script data-start></script><title>Cover</title>',
      ),
    ).toBe(true);
    const omittedImgEndRes = captureHtmlParseStatsForTest(() =>
      insertAtHtmlHeadEnd(omittedHeadLargeImg, '<script data-end></script>'),
    );
    expect(omittedImgEndRes.stats.headCharsConsumed).toBeLessThan(8_192);
    expect(
      omittedImgEndRes.result.startsWith('<!doctype html><title>Cover</title><script data-end></script><img '),
    ).toBe(true);

    const omittedHeadUnterminatedImg = `<!doctype html><title>Cover</title><img src="data:image/png;base64,${'A'.repeat(4_000_000)}`;
    const unterminatedRes = captureHtmlParseStatsForTest(() =>
      insertAtHtmlHeadEnd(omittedHeadUnterminatedImg, '<script data-end></script>'),
    );
    expect(unterminatedRes.stats.headCharsConsumed).toBeLessThan(8_192);
    expect(
      unterminatedRes.result.startsWith('<!doctype html><title>Cover</title><script data-end></script><img '),
    ).toBe(true);

    const longBodyText = `<!doctype html><title>X</title>A${'B'.repeat(2_000_000)}`;
    const longTextRes = captureHtmlParseStatsForTest(() =>
      insertAtHtmlHeadEnd(longBodyText, '<script data-end></script>'),
    );
    expect(longTextRes.stats.headCharsConsumed).toBeLessThan(8_192);
    expect(
      longTextRes.result.startsWith('<!doctype html><title>X</title><script data-end></script>ABBB'),
    ).toBe(true);

    const largeImportMapThenImg =
      `<script type="importmap">{"imports":{"pkg":"data:text/javascript;base64,${'A'.repeat(400_000)}"}}</script>` +
      `<img src="data:image/png;base64,${'B'.repeat(4_000_000)}">`;
    const mapImgRes = captureHtmlParseStatsForTest(() =>
      insertAtHtmlHeadEnd(largeImportMapThenImg, '<script data-end></script>'),
    );
    expect(mapImgRes.stats.headCharsConsumed).toBeLessThan(800_000);
    expect(mapImgRes.result).toContain('</script><script data-end></script><img ');
  });

  it('prunes completed <head> metadata children and whitespace to O(1) retained nodes', () => {
    const manyMetaHead = `<head>${'<meta name="x" content="y">\n'.repeat(20_000)}</head><body>hi</body>`;
    const { result, stats } = captureHtmlParseStatsForTest(() =>
      insertAtHtmlHeadEnd(manyMetaHead, '<!--m-->'),
    );
    expect(result).toContain('<!--m--></head>');
    expect(stats.maxHeadRetainedChildren).toBeLessThanOrEqual(2);
  });
});

describe('collectProtectedHtmlSpans', () => {
  it('skips parse5 via fast pre-filter on ordinary pages, plain scripts, closed foreign trees, and script-embedded lookalikes', () => {
    const ordinaryCases = [
      '<!doctype html><html><head><title>Plain Title</title></head><body><textarea></textarea><textarea>Plain note</textarea><p>ok</p></body></html>',
      `<!doctype html><html><head><title>Grid</title></head><body><textarea></textarea><table>${'<tr><td>cell</td><td>value</td></tr>'.repeat(30_000)}</table></body></html>`,
      `${'<script>x()</script>'.repeat(8_000)}<!-- footer -->`,
      `<script>const s="<!--";</script><table>${'<tr><td>1</td><td>val</td></tr>'.repeat(60_000)}</table><script>const t="<!--";</script>`,
      `<svg><foreignObject><svg></svg></foreignObject></svg><table>${'<tr><td>1</td><td>val</td></tr>'.repeat(60_000)}</table><script>if (a < b && c > d) render();</script>`,
      `<script>const source = "${'<svg '.repeat(4_000)}width='";</script>`,
    ];
    for (const html of ordinaryCases) {
      const { result, stats } = captureHtmlParseStatsForTest(() => collectProtectedHtmlSpans(html));
      expect(result).toBeNull();
      expect(stats.protectedRan).toBe(false);
    }
  });

  it('extracts RCDATA (<title>, <textarea>, <noscript>) boundaries accurately including script-embedded fake tags', () => {
    const mixed =
      '<head><title><img src=a.svg></title></head>' +
      '<noscript><textarea></noscript>' +
      '<svg><textArea/><title><img src=b.svg></title></svg>' +
      '<textarea>unterminated <img src=c.svg>';
    const mixedSpans = collectProtectedHtmlSpans(mixed);
    expect(mixedSpans?.cdataEnds.size).toBe(0);
    expect([...(mixedSpans?.rcdataBodyEnds.entries() ?? [])].map(([s, e]) => mixed.slice(s, e))).toEqual([
      '<img src=a.svg>',
      '<textarea>',
      'unterminated <img src=c.svg>',
    ]);

    const fakeTitleBeforeReal =
      `<script>const tag = '<title lang="';</script><title>How to use <img alt=Bob's src=a.png></title>`;
    const fakeTitleSpans = collectProtectedHtmlSpans(fakeTitleBeforeReal);
    expect(
      [...(fakeTitleSpans?.rcdataBodyEnds.entries() ?? [])].map(([s, e]) =>
        fakeTitleBeforeReal.slice(s, e),
      ),
    ).toEqual([`How to use <img alt=Bob's src=a.png>`]);

    const fakeTitleClosedLater =
      `<script>const a = '<title x="';</script><title><img src=a.png></title><script>const b = '"';</script>`;
    const fakeClosedSpans = collectProtectedHtmlSpans(fakeTitleClosedLater);
    expect(
      [...(fakeClosedSpans?.rcdataBodyEnds.entries() ?? [])].map(([s, e]) =>
        fakeTitleClosedLater.slice(s, e),
      ),
    ).toEqual(['<img src=a.png>']);

    const repeatedNestedTextarea = `${'<textarea><'.repeat(8_000)}</textarea>`;
    expect(collectProtectedHtmlSpans(repeatedNestedTextarea)?.rcdataBodyEnds.size).toBe(1);

    const truncatedTextarea =
      '<svg></svg><textarea><![CDATA[</textarea><textarea>]]></textarea><img src=x.png>';
    const truncSpans = collectProtectedHtmlSpans(truncatedTextarea);
    expect(
      [...(truncSpans?.rcdataBodyEnds.entries() ?? [])].map(([s, e]) => truncatedTextarea.slice(s, e)),
    ).toEqual(['<![CDATA[']);

    const repeatedIncompleteTitles = `<textarea>${'<title '.repeat(8_000)}</textarea>`;
    expect(collectProtectedHtmlSpans(repeatedIncompleteTitles)?.rcdataBodyEnds.size).toBe(1);
  });

  it('tracks double-escaped HTML <script> boundaries and foreign CDATA spans across comments and siblings', () => {
    const doubleEscaped = `<script>const s="<!--<script></script><img alt=Bob's src=a.png>-->";</script>`;
    const doubleEscapedSpans = collectProtectedHtmlSpans(doubleEscaped);
    expect(doubleEscapedSpans?.scriptCloseRanges.get('<script>'.length)).toEqual({
      bodyEnd: doubleEscaped.lastIndexOf('</script>'),
      afterTag: doubleEscaped.length,
      foreign: false,
    });

    const commentBetweenCdata =
      '<svg><text><![CDATA[a]]><!-- <![CDATA[fake]]> --><![CDATA[b]]></text></svg>';
    expect(
      collectProtectedHtmlSpans(commentBetweenCdata)?.cdataRanges.map(([s, e]) =>
        commentBetweenCdata.slice(s, e),
      ),
    ).toEqual(['<![CDATA[a]]>', '<![CDATA[b]]>']);

    const splitCdata = '<svg><text><![CDATA[a]]><g/><![CDATA[b]]></text></svg>';
    expect(
      collectProtectedHtmlSpans(splitCdata)?.cdataRanges.map(([s, e]) => splitCdata.slice(s, e)),
    ).toEqual(['<![CDATA[a]]>', '<![CDATA[b]]>']);

    const nestedForeignCdata =
      '<svg><text><![CDATA["a > <img src=a.png>"]]><tspan><![CDATA[bar]]></tspan><![CDATA[baz]]></text></svg>';
    expect(
      collectProtectedHtmlSpans(nestedForeignCdata)?.cdataRanges.map(([s, e]) =>
        nestedForeignCdata.slice(s, e),
      ),
    ).toEqual(['<![CDATA["a > <img src=a.png>"]]>', '<![CDATA[bar]]>', '<![CDATA[baz]]>']);
  });

  it('tracks foreign <script>/<style> boundaries across self-closing tags, breakouts, MathML integration, and EOF unwinding', () => {
    const selfClosingSvgNoCdata = '<svg><script href="lib.js"/><style/></svg><img src="a.png">';
    const selfClosingNoCdataSpans = collectProtectedHtmlSpans(selfClosingSvgNoCdata);
    const scriptEndOffset = selfClosingSvgNoCdata.indexOf('<style/>');
    const styleEndOffset = selfClosingSvgNoCdata.indexOf('</svg>');
    expect(selfClosingNoCdataSpans?.scriptCloseRanges.get(scriptEndOffset)).toEqual({
      bodyEnd: scriptEndOffset,
      afterTag: scriptEndOffset,
      foreign: true,
    });
    expect(selfClosingNoCdataSpans?.scriptCloseRanges.get(styleEndOffset)).toEqual({
      bodyEnd: styleEndOffset,
      afterTag: styleEndOffset,
      foreign: true,
    });
    expect(collectProtectedHtmlSpans('<svg/><script href="lib.js"/>foo</script>')).toBeNull();

    const svgBreakoutScript = '<svg><script>foo<br><img src=a.png></script></svg>';
    expect(
      collectProtectedHtmlSpans(svgBreakoutScript)?.scriptCloseRanges.get('<svg><script>'.length),
    ).toEqual({
      bodyEnd: svgBreakoutScript.indexOf('<br>'),
      afterTag: svgBreakoutScript.indexOf('<br>'),
      foreign: true,
      foreignText: 'foo',
    });

    const svgAncestorEndScript = '<svg><g><script>foo</g><image href=a.png/></script></svg>';
    expect(
      collectProtectedHtmlSpans(svgAncestorEndScript)?.scriptCloseRanges.get('<svg><g><script>'.length),
    ).toEqual({
      bodyEnd: svgAncestorEndScript.indexOf('</g>'),
      afterTag: svgAncestorEndScript.indexOf('</g>'),
      foreign: true,
      foreignText: 'foo',
    });

    for (const sample of [
      `<script>const start = "<svg width='";</script><svg><style/><image href='logo.svg'/></svg>`,
      `<script>const s = "<svg><!--";</script><svg><svg><!-- end --></svg><style/><image href="logo.svg"/></svg>`,
      `<svg><title><script>const s = "</title></svg>";</script></title><style/><image href="logo.svg"/></svg>`,
    ]) {
      expect(
        collectProtectedHtmlSpans(sample)?.scriptCloseRanges.get(sample.indexOf('<image')),
      ).toMatchObject({ foreign: true });
    }

    const malformedMathMl =
      '<math><annotation-xml =="x>y" encoding="text/html"><img src="a.png"></annotation-xml><style/><mi/></math>';
    expect(collectProtectedHtmlSpans(malformedMathMl)).not.toBeNull();
    const malformedMathMlNoEncoding =
      '<math><annotation-xml =="x>y"><style/><mi/></annotation-xml></math>';
    expect(
      collectProtectedHtmlSpans(malformedMathMlNoEncoding)?.scriptCloseRanges.get(
        malformedMathMlNoEncoding.indexOf('<mi/>'),
      ),
    ).toMatchObject({ foreign: true });

    const mathMglyphStyle = '<math><mi><mglyph><style/><mi/></mglyph></mi></math>';
    expect(
      collectProtectedHtmlSpans(mathMglyphStyle)?.scriptCloseRanges.get(
        mathMglyphStyle.indexOf('<mi/>'),
      ),
    ).toMatchObject({ foreign: true });

    const unclosedDescTitleStyle = '<svg><style>p{background:url(a.png)}<desc><title>foo';
    const eofRange = collectProtectedHtmlSpans(unclosedDescTitleStyle)?.scriptCloseRanges.get(
      unclosedDescTitleStyle.indexOf('p{'),
    );
    expect(eofRange?.foreign).toBe(true);
    expect(eofRange?.foreignTextSegments).toEqual([
      {
        rawStart: unclosedDescTitleStyle.indexOf('p{'),
        rawEnd: unclosedDescTitleStyle.indexOf('<desc>'),
        text: 'p{background:url(a.png)}',
      },
    ]);
  });

  it('pauses early before trailing tables, SVG paths, and multi-megabyte images', () => {
    const trailingTable = `<table>${'<tr><td>1</td><td>val</td></tr>'.repeat(60_000)}</table>`;
    const bigSvgTail = '<path d="M0 0"/>'.repeat(100_000);

    const manyPathsSvg =
      '<svg><style><![CDATA[.p {fill:red}]]></style>\n' +
      '<path class="p" d="M0 0L1 1"/>\n'.repeat(16_000) +
      '</svg>';
    const manyPathsRes = captureHtmlParseStatsForTest(() => collectProtectedHtmlSpans(manyPathsSvg));
    expect(manyPathsRes.stats.protectedCharsConsumed).toBeLessThan(128);
    expect(manyPathsRes.result?.cdataEnds.size).toBe(1);
    expect(manyPathsRes.result?.rcdataBodyEnds.size).toBe(0);

    const svgBeforeBigTable = `<svg><style><![CDATA[.p{fill:red}]]></style></svg>${trailingTable}`;
    expect(collectProtectedHtmlSpans(svgBeforeBigTable)?.cdataEnds.size).toBe(1);

    const titleBeforeBigTable = `<head><title>Sales < 100</title></head><body>${trailingTable}</body>`;
    const titleRes = captureHtmlParseStatsForTest(() =>
      collectProtectedHtmlSpans(titleBeforeBigTable),
    );
    expect(titleRes.stats.protectedCharsConsumed).toBeLessThan(128);
    expect(
      [...(titleRes.result?.rcdataBodyEnds.entries() ?? [])].map(([s, e]) =>
        titleBeforeBigTable.slice(s, e),
      ),
    ).toEqual(['Sales < 100']);

    const fakeTextareaBeforeTable = `<script>let s="<textarea>";</script><table>${'<tr><td>1</td></tr>'.repeat(50_000)}</table>`;
    const fakeTaRes = captureHtmlParseStatsForTest(() =>
      collectProtectedHtmlSpans(fakeTextareaBeforeTable),
    );
    expect(fakeTaRes.result).toBeNull();
    expect(fakeTaRes.stats.protectedCharsConsumed).toBeLessThan(128);

    const svgTextAreaBeforeTable = `<svg><textArea/></svg><table>${'<tr><td>1</td></tr>'.repeat(50_000)}</table>`;
    const svgTaRes = captureHtmlParseStatsForTest(() =>
      collectProtectedHtmlSpans(svgTextAreaBeforeTable),
    );
    expect(svgTaRes.result).toBeNull();
    expect(svgTaRes.stats.protectedCharsConsumed).toBeLessThan(128);

    const directSvgCdataLargeImg = `<svg><![CDATA[foo]]><image href="data:image/png;base64,${'A'.repeat(4_000_000)}"/></svg>`;
    const directImgRes = captureHtmlParseStatsForTest(() =>
      collectProtectedHtmlSpans(directSvgCdataLargeImg),
    );
    expect(directImgRes.stats.protectedCharsConsumed).toBeLessThan(64);
    expect(
      directImgRes.result?.cdataRanges.map(([s, e]) => directSvgCdataLargeImg.slice(s, e)),
    ).toEqual(['<![CDATA[foo]]>']);

    const directSvgCdata = `<svg><![CDATA[hello]]><g>${bigSvgTail}</g></svg>`;
    expect(
      collectProtectedHtmlSpans(directSvgCdata)?.cdataRanges.map(([s, e]) =>
        directSvgCdata.slice(s, e),
      ),
    ).toEqual(['<![CDATA[hello]]>']);

    const svgStyleCdataWithTail = `<svg><style><![CDATA[.a{fill:red}]]></style><image href="a.png"/>${bigSvgTail}</svg>`;
    const svgTailSpans = collectProtectedHtmlSpans(svgStyleCdataWithTail, { includeRcdata: false });
    expect(svgTailSpans?.cdataEnds.size).toBe(1);
    expect(svgTailSpans?.scriptCloseRanges.size).toBe(1);
  });

  it('prunes completed DOM subtrees to O(1) retained children across tables, templates, comments, and foreign <html/>', () => {
    const tableBeforeTextarea = `<table>${'<tr><td>1</td><td>val</td></tr>'.repeat(40_000)}</table><textarea><img src=a.png></textarea>`;
    const tableRes = captureHtmlParseStatsForTest(() =>
      collectProtectedHtmlSpans(tableBeforeTextarea),
    );
    expect(tableRes.stats.maxProtectedRetainedChildren).toBeLessThan(16);
    expect(
      [...(tableRes.result?.rcdataBodyEnds.entries() ?? [])].map(([s, e]) =>
        tableBeforeTextarea.slice(s, e),
      ),
    ).toEqual(['<img src=a.png>']);

    for (const repeatedSibling of [
      `${'<table><tr><td>hi</td></tr></table>'.repeat(10_000)}<textarea><p></textarea>`,
      `${'<table><img></table>'.repeat(10_000)}<textarea><img></textarea>`,
      `${'<template><span>hi</span></template>'.repeat(10_000)}<textarea><p></textarea>`,
      `${'<!-- comment -->'.repeat(10_000)}<textarea><p></textarea>`,
    ]) {
      const siblingRes = captureHtmlParseStatsForTest(() =>
        collectProtectedHtmlSpans(repeatedSibling),
      );
      expect(siblingRes.result?.rcdataBodyEnds.size).toBe(1);
      expect(siblingRes.stats.maxProtectedRetainedChildren).toBeLessThan(16);
    }

    const foreignHtmlTags = `<svg>${'<html/><path/>'.repeat(5_000)}<text><![CDATA[x]]></text></svg>`;
    const foreignHtmlRes = captureHtmlParseStatsForTest(() =>
      collectProtectedHtmlSpans(foreignHtmlTags),
    );
    expect(foreignHtmlRes.result?.cdataEnds.size).toBe(1);
    expect(foreignHtmlRes.stats.maxProtectedRetainedChildren).toBeLessThanOrEqual(4);
  });
});

describe('createIncrementalProtectedSpanResolver', () => {
  it('settles pending character references before CDATA and keeps preprocessor buffering bounded', () => {
    const ampCdata = `<svg><text>AT&T<![CDATA[<img alt=Bob's src="a.png">]]></text></svg>`;
    const ampResolver = createIncrementalProtectedSpanResolver(ampCdata);
    expect(ampResolver.resolveCdataAt(ampCdata.indexOf('<![CDATA['))).toBe(
      ampCdata.indexOf('</text>'),
    );

    const bogusCdataRun = `<svg/>${'<![CDATA['.repeat(4_000)}><img src="a.png">`;
    const bogusStats = captureHtmlParseStatsForTest(() => {
      const bogusResolver = createIncrementalProtectedSpanResolver(bogusCdataRun);
      let pos = 0;
      while ((pos = bogusCdataRun.indexOf('<![CDATA[', pos)) >= 0) {
        expect(bogusResolver.resolveCdataAt(pos)).toBeUndefined();
        pos += 9;
      }
    }).stats;
    expect(bogusStats.maxProtectedBufferChars).toBeLessThan(256);

    const adjacentCdata = `<svg><text>${`<![CDATA[${'x'.repeat(180)}]]>`.repeat(1_000)}</text></svg>`;
    const adjRun = captureHtmlParseStatsForTest(() => {
      const adjResolver = createIncrementalProtectedSpanResolver(adjacentCdata);
      let pos = 0;
      let count = 0;
      while ((pos = adjacentCdata.indexOf('<![CDATA[', pos)) >= 0) {
        const end = adjResolver.resolveCdataAt(pos);
        expect(end).toBeGreaterThan(pos);
        count += 1;
        pos = end!;
      }
      return count;
    });
    expect(adjRun.result).toBe(1_000);
    expect(adjRun.stats.maxProtectedBufferChars).toBeLessThan(16_384);

    const ampAdjacentCdata = `<svg><text>${'AT&T<![CDATA[hello]]>'.repeat(2_000)}</text></svg>`;
    const ampAdjRun = captureHtmlParseStatsForTest(() => {
      const ampAdjResolver = createIncrementalProtectedSpanResolver(ampAdjacentCdata);
      let pos = 0;
      let count = 0;
      while ((pos = ampAdjacentCdata.indexOf('<![CDATA[', pos)) >= 0) {
        const end = ampAdjResolver.resolveCdataAt(pos);
        expect(end).toBeGreaterThan(pos);
        count += 1;
        pos = end!;
      }
      return count;
    });
    expect(ampAdjRun.result).toBe(2_000);
    expect(ampAdjRun.stats.maxProtectedBufferChars).toBeLessThan(16_384);
  });
});
