// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  decodeHtmlEntities,
  findHtmlCommentEnd,
  findHtmlRawTextCloseEnd,
  findHtmlScriptCloseEnd,
  findHtmlStartTagEnd,
  insertAtHtmlHeadEnd,
  insertAtHtmlHeadStart,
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

  it('finds HTML5 comment ends including abrupt empty comments and comment-end-bang syntax', () => {
    const validComments = [
      '<!-->',
      '<!--->',
      '<!---->',
      '<!----!>',
      '<!-- hi -->',
      '<!-- hi --!>',
      '<!-- hi --->',
      '<!--!> -->',
      '<!---!> -->',
      '<!-- --!-> still -->',
      '<!-- --!-->',
    ];
    for (const comment of validComments) {
      const sample = `${comment}<p>ok</p>`;
      expect(findHtmlCommentEnd(sample, 0), comment).toBe(comment.length);
      const parsed = new DOMParser().parseFromString(`<!doctype html><body>${sample}</body>`, 'text/html');
      expect(parsed.body.textContent, comment).toBe('ok');
    }
    expect(findHtmlCommentEnd('<!-- unclosed', 0)).toBe(-1);
    expect(findHtmlCommentEnd('<!--', 0)).toBe(-1);
    expect(findHtmlCommentEnd('<!-- -', 0)).toBe(-1);
    expect(findHtmlCommentEnd('<!-- --!->', 0)).toBe(-1);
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

  it('locates RAWTEXT/RCDATA close tags with uppercase, whitespace, or attribute tails', () => {
    const html = '<style>/* </stylex> </STYLE \t\n> */</STYLE\t\n>after';
    expect(html.slice(findHtmlRawTextCloseEnd(html, 'style', 7))).toBe(' */</STYLE\t\n>after');

    const withAttr = '<script>const x = 1;</script data-x=">">after';
    expect(withAttr.slice(findHtmlRawTextCloseEnd(withAttr, 'script', 8))).toBe('after');

    const unclosedAttr = '<script>const x = 1;</script data-x="unclosed</script>';
    expect(findHtmlRawTextCloseEnd(unclosedAttr, 'script', 8)).toBe(-1);
  });

  it('tracks HTML5 script-data escaped, abrupt-exit, and double-escaped states in agreement with HTML5 parsing', () => {
    const cases: Array<[string, string]> = [
      ['const html="<!--<script></script><head>-->";', '<p>ok</p>'],
      ['const s="<!--><script>";', '<style>/* </script> </head> */</style><p>ok</p>'],
      ['const s="<!---><script>";', '<style>/* </script> </head> */</style><p>ok</p>'],
      ['const s="<!----><script>";', '<p>ok</p>'],
      ['<!--x<SCRIPT></SCRIPT>alert(1)', '<p>ok</p>'],
      ['<!--<script></script>', '<p>ok</p>'],
      ['<!--<script><!-->', '<p>ok</p>'],
      ['<!--</script--><script>', '<p>ok</p>'],
      ['<!--a->b<script></script>c', '<p>ok</p>'],
      ['<!--<<script></script>x', '<p>ok</p>'],
    ];

    for (const [body, tail] of cases) {
      const sample = `<script>${body}</script>${tail}`;
      const closeEnd = findHtmlScriptCloseEnd(sample, '<script>'.length);
      expect(closeEnd, body).toBeGreaterThan(0);
      expect(sample.slice(closeEnd), body).toBe(tail);

      const parsed = new DOMParser().parseFromString(
        `<!doctype html><html><head>${sample}</head><body></body></html>`,
        'text/html',
      );
      expect(parsed.querySelector('script')?.textContent, body).toBe(body);
      expect(parsed.body.textContent, body).toBe('ok');
    }

    const marker = '<script data-test></script>';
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
    const parsedAbrupt = new DOMParser().parseFromString(afterAbrupt, 'text/html');
    expect(parsedAbrupt.querySelector('head > script[data-test]')).not.toBeNull();
  });

  it('handles abrupt comments, doctype quotes, noscript, and nested templates in head scanners', () => {
    const marker = '<script data-test></script>';

    const doctypeQuoted = '<!doctype html "unclosed><html><head><title>T</title></head><body></body></html>';
    const afterDoctype = insertAtHtmlHeadEnd(doctypeQuoted, marker);
    expect(afterDoctype).toBe(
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
    const afterNoscript = insertAtHtmlHeadEnd(noscriptHtml, marker);
    expect(afterNoscript).toBe(
      `<!doctype html><html><head><noscript></head><body><p>no js</p></NOSCRIPT \t\n><meta name="color-scheme" content="light dark">${marker}</head><body></body></html>`,
    );

    const nestedTemplateHtml = [
      '<!doctype html><html><head>',
      '<template>',
      '<!-- </template> -->',
      '<script>const x = "</template>";</script>',
      '<textarea></template></textarea>',
      '<div data-x="</template>"></div>',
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

    const templateBeforeHead = '<!doctype html><template><head></head></template><body><p>hi</p></body>';
    expect(insertAtHtmlHeadStart(templateBeforeHead, marker)).toBe(
      `<!doctype html>${marker}<template><head></head></template><body><p>hi</p></body>`,
    );

    const headWithQuotedGt = '<!doctype html><html><head data-x=">"><title>T</title></head></html>';
    expect(insertAtHtmlHeadStart(headWithQuotedGt, marker)).toBe(
      `<!doctype html><html><head data-x=">">${marker}<title>T</title></head></html>`,
    );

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
  });

  it('stays linear on large adversarial inputs without quadratic backtracking', () => {
    const adversarial =
      '<!doctype html><html><head>' +
      '<meta data-x="ok">'.repeat(2_000) +
      '<script>' +
      '</script a="'.repeat(2_000);
    const start = performance.now();
    const out = insertAtHtmlHeadEnd(adversarial, '<script data-test></script>');
    expect(performance.now() - start).toBeLessThan(500);
    expect(out.startsWith('<!doctype html><html><head><script data-test></script>')).toBe(true);
  });
});
