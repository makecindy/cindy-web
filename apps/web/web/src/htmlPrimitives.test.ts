// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  collectProtectedHtmlSpans,
  createIncrementalProtectedSpanResolver,
  getLastHtmlParseStatsForTest,
  insertAtHtmlHeadEnd,
  insertAtHtmlHeadStart,
  resetLastHtmlParseStatsForTest,
} from './htmlHeadInsert';
import {
  decodeHtmlEntities,
  findHtmlCommentEnd,
  findHtmlStartTagEnd,
  isValidEntityCodePoint,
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

  it('handles abrupt comments, doctype quotes, noscript, nested templates, SVG CDATA, whitespace refs, script escaping, and implicit body in head insertion', () => {
    const marker = '<script data-test></script>';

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

    const unclosedTemplate = '<!doctype html><html><head><template></head><body>';
    expect(insertAtHtmlHeadEnd(unclosedTemplate, marker)).toBe(
      `<!doctype html><html><head>${marker}<template></head><body>`,
    );

    const unclosedNoscript = '<!doctype html><html><head><noscript></head><body>';
    expect(insertAtHtmlHeadEnd(unclosedNoscript, marker)).toBe(
      `<!doctype html><html><head>${marker}<noscript></head><body>`,
    );

    const unclosedCommentWithGt = '<!doctype html><html><head><meta name="a"><!-- unclosed >';
    expect(insertAtHtmlHeadEnd(unclosedCommentWithGt, marker)).toBe(
      `<!doctype html><html><head><meta name="a">${marker}<!-- unclosed >`,
    );

    const unclosedCommentDashBang = '<!doctype html><html><head><meta name="a"><!---!>';
    expect(insertAtHtmlHeadEnd(unclosedCommentDashBang, marker)).toBe(
      `<!doctype html><html><head><meta name="a">${marker}<!---!>`,
    );

    const templateBeforeHead = '<!doctype html><template><head></head></template><body><p>hi</p></body>';
    expect(insertAtHtmlHeadStart(templateBeforeHead, marker)).toBe(
      `<!doctype html>${marker}<template><head></head></template><body><p>hi</p></body>`,
    );

    const headWithQuotedGt = '<!doctype html><html><head data-x=">"><title>T</title></head></html>';
    expect(insertAtHtmlHeadStart(headWithQuotedGt, marker)).toBe(
      `<!doctype html><html><head data-x=">">${marker}<title>T</title></head></html>`,
    );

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
    expect(new DOMParser().parseFromString(afterAbrupt, 'text/html').querySelector('head > script[data-test]')).not.toBeNull();

    const omittedBodyTextarea = '<!doctype html><title>Editor</title><textarea><!--><head></head>--></textarea>';
    const textareaHeadStart = insertAtHtmlHeadStart(omittedBodyTextarea, marker);
    expect(textareaHeadStart).toBe(
      `<!doctype html>${marker}<title>Editor</title><textarea><!--><head></head>--></textarea>`,
    );
    expect(new DOMParser().parseFromString(textareaHeadStart, 'text/html').querySelector('head > script[data-test]')).not.toBeNull();

    const textareaHeadEnd = insertAtHtmlHeadEnd(omittedBodyTextarea, marker);
    expect(textareaHeadEnd).toBe(
      `<!doctype html><title>Editor</title>${marker}<textarea><!--><head></head>--></textarea>`,
    );
    expect(new DOMParser().parseFromString(textareaHeadEnd, 'text/html').querySelector('head > script[data-test]')).not.toBeNull();

    const implicitBodyText = '<!doctype html><title>Hello</title>Welcome <strong>back!</strong>';
    const textHeadEnd = insertAtHtmlHeadEnd(implicitBodyText, marker);
    expect(textHeadEnd).toBe(
      `<!doctype html><title>Hello</title>${marker}Welcome <strong>back!</strong>`,
    );
    const parsedTextEnd = new DOMParser().parseFromString(textHeadEnd, 'text/html');
    expect(parsedTextEnd.querySelector('head > script[data-test]')).not.toBeNull();
    expect(parsedTextEnd.querySelector('body > strong:first-child')?.textContent).toBe('back!');

    const textHeadStart = insertAtHtmlHeadStart(implicitBodyText, marker);
    expect(textHeadStart).toBe(
      `<!doctype html>${marker}<title>Hello</title>Welcome <strong>back!</strong>`,
    );

    const trailingTextOnly = '<!doctype html><title>Hello</title>Welcome';
    expect(insertAtHtmlHeadEnd(trailingTextOnly, marker)).toBe(
      `<!doctype html><title>Hello</title>${marker}Welcome`,
    );

    const strayLtText = '<!doctype html><title>Hello</title>< 5 <head></head>';
    expect(insertAtHtmlHeadEnd(strayLtText, marker)).toBe(
      `<!doctype html><title>Hello</title>${marker}< 5 <head></head>`,
    );

    const charRefBody = '<title>Test</title>\n&hellip;Hello';
    const afterCharRef = insertAtHtmlHeadEnd(charRefBody, marker);
    expect(afterCharRef).toBe(`<title>Test</title>${marker}\n&hellip;Hello`);
    const parsedCharRef = new DOMParser().parseFromString(afterCharRef, 'text/html');
    expect(parsedCharRef.querySelector('head > script[data-test]')).not.toBeNull();
    expect(parsedCharRef.body.textContent).toBe('…Hello');

    const largeTemplateInHead = `<!doctype html><html><head><template><p>${'x'.repeat(6_000)}</p></template><meta name="color-scheme" content="light dark"></head><body>${'y'.repeat(100_000)}</body></html>`;
    const afterLargeTemplate = insertAtHtmlHeadEnd(largeTemplateInHead, marker);
    expect(afterLargeTemplate.indexOf(marker)).toBe(
      largeTemplateInHead.indexOf('</head>'),
    );

    const implicitHeadExplicitClose =
      '<!doctype html><meta name="color-scheme" content="light dark"></head><script>boot()</script><body>hi';
    expect(insertAtHtmlHeadEnd(implicitHeadExplicitClose, marker)).toBe(
      `<!doctype html><meta name="color-scheme" content="light dark">${marker}</head><script>boot()</script><body>hi`,
    );

    const implicitHtmlExplicitClose = '<!doctype html><html></head><script>boot()</script><body>hi';
    expect(insertAtHtmlHeadEnd(implicitHtmlExplicitClose, marker)).toBe(
      `<!doctype html><html>${marker}</head><script>boot()</script><body>hi`,
    );

    const strayCloseInBody = '<!doctype html><body></head><p>hi</p>';
    expect(insertAtHtmlHeadEnd(strayCloseInBody, marker)).toBe(
      `<!doctype html>${marker}<body></head><p>hi</p>`,
    );

    const unclosedNestedTemplate = '<head><template><template>Hi</template>';
    const afterUnclosedNestedTpl = insertAtHtmlHeadEnd(unclosedNestedTemplate, marker);
    expect(afterUnclosedNestedTpl).toBe(`<head>${marker}<template><template>Hi</template>`);
    const parsedUnclosedTpl = new DOMParser().parseFromString(afterUnclosedNestedTpl, 'text/html');
    expect(parsedUnclosedTpl.querySelector('head > script[data-test]')).not.toBeNull();

    // Unclosed <template> containing a stray </head> or </head/> must NOT allow
    // parse5's recovered head endTag location to place markers inside the inert template.
    for (const badTpl of ['<head><template></head/>', '<head><template><p>x</head>', '<head><template></head>']) {
      const afterBadTpl = insertAtHtmlHeadEnd(badTpl, marker);
      expect(afterBadTpl).toBe(`<head>${marker}${badTpl.slice('<head>'.length)}`);
      const parsedBadTpl = new DOMParser().parseFromString(afterBadTpl, 'text/html');
      expect(parsedBadTpl.querySelector('head > script[data-test]')).not.toBeNull();
    }
  });

  it('stops early before large inlined body assets and stays bounded on adversarial inputs', () => {
    const hugeBody =
      '<!doctype html><html><head><title>App</title></head><body>' +
      `<img src="data:image/png;base64,${'A'.repeat(500_000)}">`.repeat(6) +
      '</body></html>';
    const withStart = insertAtHtmlHeadStart(hugeBody, '<script data-start></script>');
    expect(getLastHtmlParseStatsForTest().headCharsConsumed).toBeLessThan(1_024);
    const withEnd = insertAtHtmlHeadEnd(hugeBody, '<script data-end></script>');
    expect(getLastHtmlParseStatsForTest().headCharsConsumed).toBeLessThan(1_024);
    expect(withStart.startsWith('<!doctype html><html><head><script data-start></script><title>App</title>')).toBe(
      true,
    );
    expect(withEnd.startsWith('<!doctype html><html><head><title>App</title><script data-end></script></head>')).toBe(
      true,
    );

    const tableBody = `<body><table><tr><td><img src="data:image/png;base64,${'A'.repeat(2_000_000)}"></td></tr></table></body>`;
    const tableWithEnd = insertAtHtmlHeadEnd(tableBody, '<script data-end></script>');
    expect(getLastHtmlParseStatsForTest().headCharsConsumed).toBeLessThan(1_024);
    expect(tableWithEnd.startsWith('<script data-end></script><body><table>')).toBe(true);

    // Omitted `<head>` with a large first head child attribute stops on the first probe in head-start mode.
    const omittedHeadLargeScript = `<!doctype html><script src="data:text/javascript;base64,${'A'.repeat(2_000_000)}"></script>`;
    const omittedHeadScriptStart = insertAtHtmlHeadStart(
      omittedHeadLargeScript,
      '<script data-start></script>',
    );
    expect(getLastHtmlParseStatsForTest().headCharsConsumed).toBeLessThan(8_192);
    expect(
      omittedHeadScriptStart.startsWith('<!doctype html><script data-start></script><script src='),
    ).toBe(true);

    const omittedHeadLargeImg = `<!doctype html><title>Cover</title><img src="data:image/png;base64,${'A'.repeat(4_000_000)}">`;
    const omittedHeadWithStart = insertAtHtmlHeadStart(omittedHeadLargeImg, '<script data-start></script>');
    expect(getLastHtmlParseStatsForTest().headCharsConsumed).toBeLessThan(8_192);
    const omittedHeadWithEnd = insertAtHtmlHeadEnd(omittedHeadLargeImg, '<script data-end></script>');
    expect(getLastHtmlParseStatsForTest().headCharsConsumed).toBeLessThan(8_192);
    expect(omittedHeadWithStart.startsWith('<!doctype html><script data-start></script><title>Cover</title>')).toBe(
      true,
    );
    expect(
      omittedHeadWithEnd.startsWith('<!doctype html><title>Cover</title><script data-end></script><img '),
    ).toBe(true);

    const omittedHeadUnterminatedImg = `<!doctype html><title>Cover</title><img src="data:image/png;base64,${'A'.repeat(4_000_000)}`;
    const unterminatedImgWithEnd = insertAtHtmlHeadEnd(omittedHeadUnterminatedImg, '<script data-end></script>');
    expect(getLastHtmlParseStatsForTest().headCharsConsumed).toBeLessThan(8_192);
    expect(
      unterminatedImgWithEnd.startsWith('<!doctype html><title>Cover</title><script data-end></script><img '),
    ).toBe(true);

    // Pending body text ahead of a probe-crossing start tag must keep the marker in <head>,
    // matching the exact placement of a short start tag.
    for (const payloadLen of [100, 6_000]) {
      const textThenImg = `<!doctype html><title>X</title>Welcome<img src="data:image/png;base64,${'A'.repeat(payloadLen)}">`;
      const outTextThenImg = insertAtHtmlHeadEnd(textThenImg, '<script data-end></script>');
      expect(
        outTextThenImg.startsWith('<!doctype html><title>X</title><script data-end></script>Welcome<img '),
      ).toBe(true);
      const parsedTextThenImg = new DOMParser().parseFromString(outTextThenImg, 'text/html');
      expect(parsedTextThenImg.querySelector('head > script[data-end]')).not.toBeNull();
      expect(parsedTextThenImg.querySelector('body > script[data-end]')).toBeNull();
    }

    // Long uninterrupted body text (>4 KiB) stops at the first probe without reading the whole body.
    const longBodyText = `<!doctype html><title>X</title>A${'B'.repeat(2_000_000)}`;
    const outLongText = insertAtHtmlHeadEnd(longBodyText, '<script data-end></script>');
    expect(getLastHtmlParseStatsForTest().headCharsConsumed).toBeLessThan(8_192);
    expect(outLongText.startsWith('<!doctype html><title>X</title><script data-end></script>ABBB')).toBe(
      true,
    );

    // Long whitespace run crossing probe boundaries must not produce an empty CHARACTER token
    // that prematurely closes <head> before subsequent <meta> / </head>.
    const longHeadWhitespace = `<head>${' '.repeat(90_000)}<meta name="color-scheme" content="light dark"></head><body>ok</body>`;
    const outLongWs = insertAtHtmlHeadEnd(longHeadWhitespace, '<script data-end></script>');
    expect(outLongWs.indexOf('<script data-end></script>')).toBe(longHeadWhitespace.indexOf('</head>'));

    const leadingLargeTemplate = `<template>${'<span>x</span>'.repeat(10_000)}</template><body><p>ok</p></body>`;
    const leadingTplWithStart = insertAtHtmlHeadStart(leadingLargeTemplate, '<script data-start></script>');
    expect(getLastHtmlParseStatsForTest().headCharsConsumed).toBeLessThan(8_192);
    expect(leadingTplWithStart.startsWith('<script data-start></script><template>')).toBe(true);

    // Top-level `<head><template>` followed by implicit body keeps its closing offset so
    // the marker is placed after `</template>` rather than before it.
    const headTemplateImplicitBody = '<head><template>x</template><p>body';
    const outHeadTplImplicit = insertAtHtmlHeadEnd(headTemplateImplicitBody, '<script data-end></script>');
    expect(outHeadTplImplicit).toBe('<head><template>x</template><script data-end></script><p>body');

    const largeTableTemplateHead = `<head><template><table>${'<tr><td>1</td><td>2</td></tr>'.repeat(30_000)}</table></template></head><body>ok</body>`;
    const largeTableTplOut = insertAtHtmlHeadEnd(largeTableTemplateHead, '<script data-end></script>');
    expect(largeTableTplOut.indexOf('<script data-end></script>')).toBe(
      largeTableTemplateHead.indexOf('</head>'),
    );

    const bigImportMap = `<!doctype html><html><head><script type="importmap">{"imports":{"a":"${'A'.repeat(2_000_000)}"}}</script></head><body><p>ok</p></body></html>`;
    const mapWithEnd = insertAtHtmlHeadEnd(bigImportMap, '<script data-end></script>');
    expect(mapWithEnd.includes('</script><script data-end></script></head>')).toBe(true);

    // Probing continues past 340 KiB so a large importmap followed by an implicit-body
    // image does not tokenize the 4 MB image payload.
    const largeImportMapThenImg =
      `<script type="importmap">{"imports":{"pkg":"data:text/javascript;base64,${'A'.repeat(400_000)}"}}</script>` +
      `<img src="data:image/png;base64,${'B'.repeat(4_000_000)}">`;
    const mapImgOut = insertAtHtmlHeadEnd(largeImportMapThenImg, '<script data-end></script>');
    expect(getLastHtmlParseStatsForTest().headCharsConsumed).toBeLessThan(800_000);
    expect(mapImgOut.includes('</script><script data-end></script><img ')).toBe(true);

    const adversarial =
      '<!doctype html><html><head>' +
      '<meta data-x="ok">'.repeat(2_000) +
      '<script>' +
      '</script a="'.repeat(2_000);
    const out = insertAtHtmlHeadEnd(adversarial, '<script data-test></script>');
    expect(out.includes('<script data-test></script><script>')).toBe(true);
  });

  it('collectProtectedHtmlSpans bounds CDATA scans to each foreign text node and skips ordinary pages', () => {
    resetLastHtmlParseStatsForTest();
    expect(
      collectProtectedHtmlSpans(
        '<!doctype html><html><head><title>Plain Title</title></head><body><textarea></textarea><textarea>Plain note</textarea><p>ok</p></body></html>',
      ),
    ).toBeNull();
    expect(getLastHtmlParseStatsForTest().protectedRan).toBe(false);

    const largeTableWithPlainTextarea =
      '<!doctype html><html><head><title>Grid</title></head><body><textarea></textarea><table>' +
      '<tr><td>cell</td><td>value</td></tr>'.repeat(30_000) +
      '</table></body></html>';
    expect(collectProtectedHtmlSpans(largeTableWithPlainTextarea)).toBeNull();
    expect(getLastHtmlParseStatsForTest().protectedRan).toBe(false);

    const manyPathsSvg =
      '<svg><style><![CDATA[.p {fill:red}]]></style>\n' +
      '<path class="p" d="M0 0L1 1"/>\n'.repeat(16_000) +
      '</svg>';
    const spans = collectProtectedHtmlSpans(manyPathsSvg);
    expect(getLastHtmlParseStatsForTest().protectedCharsConsumed).toBeLessThan(128);
    expect(spans?.cdataEnds.size).toBe(1);
    expect(spans?.rcdataBodyEnds.size).toBe(0);

    const mixed =
      '<head><title><img src=a.svg></title></head>' +
      '<noscript><textarea></noscript>' +
      '<svg><textArea/><title><img src=b.svg></title></svg>' +
      '<textarea>unterminated <img src=c.svg>';
    const mixedSpans = collectProtectedHtmlSpans(mixed);
    expect(mixedSpans?.cdataEnds.size).toBe(0);
    const bodySlices = [...(mixedSpans?.rcdataBodyEnds.entries() ?? [])].map(([s, e]) => mixed.slice(s, e));
    expect(bodySlices).toEqual(['<img src=a.svg>', '<textarea>', 'unterminated <img src=c.svg>']);

    const fakeTitleBeforeReal =
      `<script>const tag = '<title lang="';</script><title>How to use <img alt=Bob's src=a.png></title>`;
    const fakeTitleSpans = collectProtectedHtmlSpans(fakeTitleBeforeReal);
    const fakeTitleBodies = [...(fakeTitleSpans?.rcdataBodyEnds.entries() ?? [])].map(([s, e]) =>
      fakeTitleBeforeReal.slice(s, e),
    );
    expect(fakeTitleBodies).toEqual([`How to use <img alt=Bob's src=a.png>`]);

    const fakeTitleClosedLater =
      `<script>const a = '<title x="';</script><title><img src=a.png></title><script>const b = '"';</script>`;
    const fakeClosedSpans = collectProtectedHtmlSpans(fakeTitleClosedLater);
    const fakeClosedBodies = [...(fakeClosedSpans?.rcdataBodyEnds.entries() ?? [])].map(([s, e]) =>
      fakeTitleClosedLater.slice(s, e),
    );
    expect(fakeClosedBodies).toEqual(['<img src=a.png>']);

    // Isolated SVG CDATA or `<title>Sales < 100</title>` ahead of a large table
    // stops right after the last candidate instead of parsing the trailing table.
    const trailingTable = `<table>${'<tr><td>1</td><td>val</td></tr>'.repeat(60_000)}</table>`;
    const svgBeforeBigTable = `<svg><style><![CDATA[.p{fill:red}]]></style></svg>${trailingTable}`;
    const svgTableSpans = collectProtectedHtmlSpans(svgBeforeBigTable);
    expect(getLastHtmlParseStatsForTest().protectedCharsConsumed).toBeLessThan(128);
    expect(svgTableSpans?.cdataEnds.size).toBe(1);

    const titleBeforeBigTable = `<head><title>Sales < 100</title></head><body>${trailingTable}</body>`;
    const titleTableSpans = collectProtectedHtmlSpans(titleBeforeBigTable);
    expect(getLastHtmlParseStatsForTest().protectedCharsConsumed).toBeLessThan(128);
    expect([...(titleTableSpans?.rcdataBodyEnds.entries() ?? [])].map(([s, e]) => titleBeforeBigTable.slice(s, e))).toEqual([
      'Sales < 100',
    ]);

    const repeatedNestedTextarea = `${'<textarea><'.repeat(8_000)}</textarea>`;
    const nestedTextareaSpans = collectProtectedHtmlSpans(repeatedNestedTextarea);
    expect(nestedTextareaSpans?.rcdataBodyEnds.size).toBe(1);

    // Second plain textarea containing `]]>` after an earlier `<textarea><![CDATA[</textarea>`
    // stops right after the first textarea closes so the trailing `<img>` is never suppressed.
    const truncatedTextarea =
      '<svg></svg><textarea><![CDATA[</textarea><textarea>]]></textarea><img src=x.png>';
    const truncSpans = collectProtectedHtmlSpans(truncatedTextarea);
    expect(
      [...(truncSpans?.rcdataBodyEnds.entries() ?? [])].map(([s, e]) => truncatedTextarea.slice(s, e)),
    ).toEqual(['<![CDATA[']);

    // Large table preceding a protected textarea still parses cleanly and resolves the textarea span
    // while keeping retained child nodes bounded (including sibling tables, templates, and comments).
    const tableBeforeTextarea = `<table>${'<tr><td>1</td><td>val</td></tr>'.repeat(40_000)}</table><textarea><img src=a.png></textarea>`;
    const tableBeforeSpans = collectProtectedHtmlSpans(tableBeforeTextarea);
    expect(getLastHtmlParseStatsForTest().maxProtectedRetainedChildren).toBeLessThan(16);
    expect(
      [...(tableBeforeSpans?.rcdataBodyEnds.entries() ?? [])].map(([s, e]) =>
        tableBeforeTextarea.slice(s, e),
      ),
    ).toEqual(['<img src=a.png>']);

    for (const repeatedSibling of [
      `${'<table><tr><td>hi</td></tr></table>'.repeat(10_000)}<textarea><p></textarea>`,
      `${'<table><img></table>'.repeat(10_000)}<textarea><img></textarea>`,
      `${'<template><span>hi</span></template>'.repeat(10_000)}<textarea><p></textarea>`,
      `${'<!-- comment -->'.repeat(10_000)}<textarea><p></textarea>`,
    ]) {
      const siblingSpans = collectProtectedHtmlSpans(repeatedSibling);
      expect(siblingSpans?.rcdataBodyEnds.size).toBe(1);
      expect(getLastHtmlParseStatsForTest().maxProtectedRetainedChildren).toBeLessThan(16);
    }

    // Foreign comments between two CDATA sections do not merge fake CDATA inside the comment.
    const commentBetweenCdata =
      '<svg><text><![CDATA[a]]><!-- <![CDATA[fake]]> --><![CDATA[b]]></text></svg>';
    const commentBetweenSpans = collectProtectedHtmlSpans(commentBetweenCdata);
    expect(
      commentBetweenSpans?.cdataRanges.map(([s, e]) => commentBetweenCdata.slice(s, e)),
    ).toEqual(['<![CDATA[a]]>', '<![CDATA[b]]>']);

    // Unmatched RCDATA lookalike in a script string or self-closing SVG `<textArea/>` ahead of a
    // large table stops as soon as the lookalike's context closes without parsing the table.
    const fakeTextareaBeforeTable = `<script>let s="<textarea>";</script><table>${'<tr><td>1</td></tr>'.repeat(50_000)}</table>`;
    expect(collectProtectedHtmlSpans(fakeTextareaBeforeTable)).toBeNull();
    expect(getLastHtmlParseStatsForTest().protectedCharsConsumed).toBeLessThan(128);

    const svgTextAreaBeforeTable = `<svg><textArea/></svg><table>${'<tr><td>1</td></tr>'.repeat(50_000)}</table>`;
    expect(collectProtectedHtmlSpans(svgTextAreaBeforeTable)).toBeNull();
    expect(getLastHtmlParseStatsForTest().protectedCharsConsumed).toBeLessThan(128);

    // Self-closing foreign elements inside `<svg>` do not retain unbounded childNodes or split CDATA.
    const splitCdata = '<svg><text><![CDATA[a]]><g/><![CDATA[b]]></text></svg>';
    const splitSpans = collectProtectedHtmlSpans(splitCdata);
    expect(splitSpans?.cdataRanges.map(([s, e]) => splitCdata.slice(s, e))).toEqual([
      '<![CDATA[a]]>',
      '<![CDATA[b]]>',
    ]);

    // Repeated incomplete RCDATA tag lookalikes inside a textarea stay strictly linear O(n).
    const repeatedIncompleteTitles = `<textarea>${'<title '.repeat(8_000)}</textarea>`;
    const incompleteSpans = collectProtectedHtmlSpans(repeatedIncompleteTitles);
    expect(incompleteSpans?.rcdataBodyEnds.size).toBe(1);

    // Double-escaped script data records the true outer `</script>` boundary, while ordinary
    // scripts ahead of a trailing HTML comment skip `parse5` linearly.
    const doubleEscaped = `<script>const s="<!--<script></script><img alt=Bob's src=a.png>-->";</script>`;
    const doubleEscapedSpans = collectProtectedHtmlSpans(doubleEscaped);
    expect(doubleEscapedSpans?.scriptCloseRanges.get('<script>'.length)).toEqual({
      bodyEnd: doubleEscaped.lastIndexOf('</script>'),
      afterTag: doubleEscaped.length,
      foreign: false,
    });

    const manyOrdinaryScripts = `${'<script>x()</script>'.repeat(8_000)}<!-- footer -->`;
    expect(collectProtectedHtmlSpans(manyOrdinaryScripts)).toBeNull();
    expect(getLastHtmlParseStatsForTest().protectedRan).toBe(false);

    // Scripts containing `<!--` without a nested `<script` opener cannot enter double-escaped state.
    const commentOnlyScripts =
      `<script>const s="<!--";</script>` +
      `<table>${'<tr><td>1</td><td>val</td></tr>'.repeat(60_000)}</table>` +
      `<script>const t="<!--";</script>`;
    expect(collectProtectedHtmlSpans(commentOnlyScripts)).toBeNull();
    expect(getLastHtmlParseStatsForTest().protectedRan).toBe(false);

    // Self-closing and implicitly closed SVG `<script>`/`<style>` boundaries (including HTML
    // breakout tags like `<br>` and foreign ancestor end tags like `</g>`) are detected
    // independently of CDATA, while ordinary HTML `<script/>` after `<svg/>` is ignored.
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

    // Closed `<svg></svg>` (including nested `<svg>` inside `<foreignObject>`) ahead of a large
    // table and ordinary HTML `<script>` with `<` and `&&` must not trigger `parse5`.
    const closedSvgBigTableHtmlScript =
      `<svg><foreignObject><svg></svg></foreignObject></svg>` +
      `<table>${'<tr><td>1</td><td>val</td></tr>'.repeat(60_000)}</table>` +
      `<script>if (a < b && c > d) render();</script>`;
    resetLastHtmlParseStatsForTest();
    expect(collectProtectedHtmlSpans(closedSvgBigTableHtmlScript)).toBeNull();
    expect(getLastHtmlParseStatsForTest().protectedRan).toBe(false);

    const svgBreakoutScript = '<svg><script>foo<br><img src=a.png></script></svg>';
    const svgBreakoutSpans = collectProtectedHtmlSpans(svgBreakoutScript);
    expect(svgBreakoutSpans?.scriptCloseRanges.get('<svg><script>'.length)).toEqual({
      bodyEnd: svgBreakoutScript.indexOf('<br>'),
      afterTag: svgBreakoutScript.indexOf('<br>'),
      foreign: true,
      foreignText: 'foo',
    });

    const svgAncestorEndScript = '<svg><g><script>foo</g><image href=a.png/></script></svg>';
    const svgAncestorSpans = collectProtectedHtmlSpans(svgAncestorEndScript);
    expect(svgAncestorSpans?.scriptCloseRanges.get('<svg><g><script>'.length)).toEqual({
      bodyEnd: svgAncestorEndScript.indexOf('</g>'),
      afterTag: svgAncestorEndScript.indexOf('</g>'),
      foreign: true,
      foreignText: 'foo',
    });

    // Direct CDATA child of `<svg>` stops at `]]>` before tokenizing a following 4 MB `<image>` tag,
    // and CDATA inside `<svg><style>` pauses right after `</style>` before 100k trailing paths.
    const directSvgCdataLargeImg = `<svg><![CDATA[foo]]><image href="data:image/png;base64,${'A'.repeat(4_000_000)}"/></svg>`;
    const directImgSpans = collectProtectedHtmlSpans(directSvgCdataLargeImg);
    expect(getLastHtmlParseStatsForTest().protectedCharsConsumed).toBeLessThan(64);
    expect(
      directImgSpans?.cdataRanges.map(([s, e]) => directSvgCdataLargeImg.slice(s, e)),
    ).toEqual(['<![CDATA[foo]]>']);

    const bigSvgTail = '<path d="M0 0"/>'.repeat(100_000);
    const directSvgCdata = `<svg><![CDATA[hello]]><g>${bigSvgTail}</g></svg>`;
    const directCdataSpans = collectProtectedHtmlSpans(directSvgCdata);
    expect(getLastHtmlParseStatsForTest().protectedCharsConsumed).toBeLessThan(64);
    expect(directCdataSpans?.cdataRanges.map(([s, e]) => directSvgCdata.slice(s, e))).toEqual([
      '<![CDATA[hello]]>',
    ]);

    const svgStyleCdataWithTail = `<svg><style><![CDATA[.a{fill:red}]]></style><image href="a.png"/>${bigSvgTail}</svg>`;
    const svgTailSpans = collectProtectedHtmlSpans(svgStyleCdataWithTail, { includeRcdata: false });
    expect(getLastHtmlParseStatsForTest().protectedCharsConsumed).toBeLessThan(128);
    expect(svgTailSpans?.cdataEnds.size).toBe(1);
    expect(svgTailSpans?.scriptCloseRanges.size).toBe(1);

    // Incremental resolver settles pending character references before `<![CDATA[` and keeps
    // preprocessor buffering bounded across thousands of adjacent SVG CDATA sections.
    const ampCdata = `<svg><text>AT&T<![CDATA[<img alt=Bob's src="a.png">]]></text></svg>`;
    const ampResolver = createIncrementalProtectedSpanResolver(ampCdata);
    const ampStart = ampCdata.indexOf('<![CDATA[');
    expect(ampResolver.resolveCdataAt(ampStart)).toBe(ampCdata.indexOf('</text>'));

    // Nested SVG elements popping before their parent still preserve the parent's earlier CDATA.
    const nestedForeignCdata =
      '<svg><text><![CDATA["a > <img src=a.png>"]]><tspan><![CDATA[bar]]></tspan><![CDATA[baz]]></text></svg>';
    const nestedSpans = collectProtectedHtmlSpans(nestedForeignCdata);
    expect(nestedSpans?.cdataRanges.map(([s, e]) => nestedForeignCdata.slice(s, e))).toEqual([
      '<![CDATA["a > <img src=a.png>"]]>',
      '<![CDATA[bar]]>',
      '<![CDATA[baz]]>',
    ]);

    // Repeated non-foreign `<![CDATA[` inside an HTML bogus comment skips the whole bogus
    // comment after classifying the first opener, keeping tokenizer buffer size O(1).
    const bogusCdataRun = `<svg/>${'<![CDATA['.repeat(4_000)}><img src="a.png">`;
    resetLastHtmlParseStatsForTest();
    const bogusResolver = createIncrementalProtectedSpanResolver(bogusCdataRun);
    let bogusPos = 0;
    while ((bogusPos = bogusCdataRun.indexOf('<![CDATA[', bogusPos)) >= 0) {
      expect(bogusResolver.resolveCdataAt(bogusPos)).toBeUndefined();
      bogusPos += 9;
    }
    expect(getLastHtmlParseStatsForTest().maxProtectedBufferChars).toBeLessThan(256);

    const adjacentCdata = `<svg><text>${`<![CDATA[${'x'.repeat(180)}]]>`.repeat(1_000)}</text></svg>`;
    resetLastHtmlParseStatsForTest();
    const adjResolver = createIncrementalProtectedSpanResolver(adjacentCdata);
    let adjPos = 0;
    let adjCount = 0;
    while ((adjPos = adjacentCdata.indexOf('<![CDATA[', adjPos)) >= 0) {
      const end = adjResolver.resolveCdataAt(adjPos);
      expect(end).toBeGreaterThan(adjPos);
      adjCount += 1;
      adjPos = end!;
    }
    expect(adjCount).toBe(1_000);
    expect(getLastHtmlParseStatsForTest().maxProtectedBufferChars).toBeLessThan(16_384);

    // Combining unfinished character references (`AT&T`) with repeated SVG CDATA sections
    // must still flush completed text and keep the incremental tokenizer buffer bounded.
    const ampAdjacentCdata = `<svg><text>${'AT&T<![CDATA[hello]]>'.repeat(2_000)}</text></svg>`;
    resetLastHtmlParseStatsForTest();
    const ampAdjResolver = createIncrementalProtectedSpanResolver(ampAdjacentCdata);
    let ampAdjPos = 0;
    let ampAdjCount = 0;
    while ((ampAdjPos = ampAdjacentCdata.indexOf('<![CDATA[', ampAdjPos)) >= 0) {
      const end = ampAdjResolver.resolveCdataAt(ampAdjPos);
      expect(end).toBeGreaterThan(ampAdjPos);
      ampAdjCount += 1;
      ampAdjPos = end!;
    }
    expect(ampAdjCount).toBe(2_000);
    expect(getLastHtmlParseStatsForTest().maxProtectedBufferChars).toBeLessThan(16_384);

    // Foreign elements sharing HTML document container tag names (`<svg><html/>`) must still
    // be pruned so sibling traversal never degrades quadratically.
    const foreignHtmlTags = `<svg>${'<html/><path/>'.repeat(5_000)}<text><![CDATA[x]]></text></svg>`;
    resetLastHtmlParseStatsForTest();
    const foreignHtmlSpans = collectProtectedHtmlSpans(foreignHtmlTags);
    expect(foreignHtmlSpans?.cdataEnds.size).toBe(1);
    expect(getLastHtmlParseStatsForTest().maxProtectedRetainedChildren).toBeLessThanOrEqual(4);

    // `findHtmlCommentEnd` matches WHATWG HTML5 comment termination rules.
    expect(findHtmlCommentEnd('<!-->rest', 0)).toBe(5);
    expect(findHtmlCommentEnd('<!--->rest', 0)).toBe(6);
    expect(findHtmlCommentEnd('<!--!>rest', 0)).toBe(10);
    expect(findHtmlCommentEnd('<!---!>rest', 0)).toBe(11);
    expect(findHtmlCommentEnd('<!----!>rest', 0)).toBe(8);
    expect(findHtmlCommentEnd('<!-- note --!>rest', 0)).toBe(14);
    expect(findHtmlCommentEnd('<!--a--!-->rest', 0)).toBe(11);
    expect(findHtmlCommentEnd('<!--a--!--!>rest', 0)).toBe(12);
    expect(findHtmlCommentEnd('<!--a--!->rest', 0)).toBe(14);

    // Repeated unterminated `<svg ` lookalikes inside `<script>` must stay O(n)
    // and never trigger quadratic rescanning or miss real foreign `<style/>` later.
    const repeatedUnterminatedSvg = `<script>const source = "${'<svg '.repeat(4_000)}width='";</script>`;
    resetLastHtmlParseStatsForTest();
    expect(collectProtectedHtmlSpans(repeatedUnterminatedSvg)).toBeNull();
    expect(getLastHtmlParseStatsForTest().protectedRan).toBe(false);

    const fakeQuoteThenForeignStyle =
      `<script>const start = "<svg width='";</script><svg><style/><image href='logo.svg'/></svg>`;
    const fakeQuoteSpans = collectProtectedHtmlSpans(fakeQuoteThenForeignStyle);
    expect(
      fakeQuoteSpans?.scriptCloseRanges.get(fakeQuoteThenForeignStyle.indexOf('<image')),
    ).toMatchObject({ foreign: true });

    const fakeCommentThenNestedSvgStyle =
      `<script>const s = "<svg><!--";</script><svg><svg><!-- end --></svg><style/><image href="logo.svg"/></svg>`;
    const fakeCommentSpans = collectProtectedHtmlSpans(fakeCommentThenNestedSvgStyle);
    expect(
      fakeCommentSpans?.scriptCloseRanges.get(fakeCommentThenNestedSvgStyle.indexOf('<image')),
    ).toMatchObject({ foreign: true });

    const integrationScriptWithFakeClose =
      `<svg><title><script>const s = "</title></svg>";</script></title><style/><image href="logo.svg"/></svg>`;
    const integrationSpans = collectProtectedHtmlSpans(integrationScriptWithFakeClose);
    expect(
      integrationSpans?.scriptCloseRanges.get(integrationScriptWithFakeClose.indexOf('<image')),
    ).toMatchObject({ foreign: true });

    // Malformed MathML `<annotation-xml>` attributes with leading `=` and quoted `>` must
    // terminate cleanly and still read a following `encoding` attribute accurately.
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

    // `<mglyph>` and `<malignmark>` inside MathML text integration points remain foreign.
    const mathMglyphStyle = '<math><mi><mglyph><style/><mi/></mglyph></mi></math>';
    expect(
      collectProtectedHtmlSpans(mathMglyphStyle)?.scriptCloseRanges.get(
        mathMglyphStyle.indexOf('<mi/>'),
      ),
    ).toMatchObject({ foreign: true });

    // `HeadStopParser` releases completed `<head>` children incrementally so
    // large metadata heads retain O(1) children instead of accumulating DOM nodes.
    const manyMetaHead = `<head>${'<meta name="x" content="y">\n'.repeat(20_000)}</head><body>hi</body>`;
    resetLastHtmlParseStatsForTest();
    const insertedManyMeta = insertAtHtmlHeadEnd(manyMetaHead, '<!--m-->');
    expect(insertedManyMeta).toContain('<!--m--></head>');
    expect(getLastHtmlParseStatsForTest().maxHeadRetainedChildren).toBeLessThanOrEqual(2);

    // EOF unwinding of an unclosed `<title>` inside `<svg><style><desc>` must
    // preserve the outer foreign `<style>` segments when parse5 re-enters `onEof`.
    const unclosedDescTitleStyle = '<svg><style>p{background:url(a.png)}<desc><title>foo';
    const eofSpans = collectProtectedHtmlSpans(unclosedDescTitleStyle);
    const eofRange = eofSpans?.scriptCloseRanges.get(unclosedDescTitleStyle.indexOf('p{'));
    expect(eofRange?.foreign).toBe(true);
    expect(eofRange?.foreignTextSegments).toEqual([
      {
        rawStart: unclosedDescTitleStyle.indexOf('p{'),
        rawEnd: unclosedDescTitleStyle.indexOf('<desc>'),
        text: 'p{background:url(a.png)}',
      },
    ]);
  });
});
