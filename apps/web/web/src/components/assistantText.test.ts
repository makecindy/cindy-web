import { describe, expect, it } from 'vitest';
import { assistantCollapsedExcerptText, assistantPlainText } from './assistantText';

describe('assistantText', () => {
  it('unwraps single-line and collapsed cindy-draft and mixed cindy-ui excerpts', () => {
    const draft = 'Hello **team**,\n\nSee you Friday.';
    expect(assistantPlainText(`\`\`\`cindy-draft title=Invite\n${draft}\n\`\`\``)).toBe(draft);
    expect(assistantPlainText('```cindy-draft Hello team, see you…')).toBe('Hello team, see you…');
    expect(assistantCollapsedExcerptText('```cindy-draft title="Invite" width=narrow align=center Hello team. ```')).toBe('Hello team.');
    expect(assistantPlainText('~~~cindy-draft title="Invite" width=narrow Hello team. ~~~')).toBe('Hello team.');
    expect(assistantCollapsedExcerptText('```cindy-draft {"title":"Invite","width":"narrow"} Hello team. ```')).toBe('Hello team.');
    expect(assistantCollapsedExcerptText('~~~cindy-draft {"title":"Example"} ~~~')).toBe('{"title":"Example"}');
    expect(assistantCollapsedExcerptText('```cindy-draft {"title":"Example"} ```')).toBe('{"title":"Example"}');
    expect(assistantCollapsedExcerptText('~~~cindy-draft {"title":"Example","width":"100%"} Use it as-is. ~~~')).toBe(
      '{"title":"Example","width":"100%"} Use it as-is.',
    );
    expect(assistantPlainText('~~~cindy-draft {} ~~~')).toBe('{}');
    expect(assistantPlainText('~~~cindy-draft {} means an empty object. ~~~')).toBe('{} means an empty object.');
    expect(assistantPlainText('~~~cindy-draft title=Dimensions width=640 height=480 ~~~')).toBe('width=640 height=480');
    expect(assistantPlainText('~~~cindy-draft align=items are aligned ~~~')).toBe('align=items are aligned');
    expect(assistantPlainText('~~~cindy-draft title="Keys" title=Hello world! ~~~')).toBe('title=Hello world!');
    expect(assistantPlainText('~~~cindy-draft title=Post width=100% ~~~')).toBe('width=100%');
    expect(assistantCollapsedExcerptText('~~~cindy-draft title=Post width=100%…')).toBe('width=100%…');
    expect(assistantCollapsedExcerptText('~~~cindy-draft title=Post width=nar…')).toBe('');
    expect(assistantCollapsedExcerptText('~~~cindy-draft title=Post width=nar', { clipped: true })).toBe('');
    expect(assistantCollapsedExcerptText('~~~cindy-draft title=Note The syntax is ` ~~~ ` for a code fence. ~~~')).toBe(
      'The syntax is ` ~~~ ` for a code fence.',
    );
    expect(assistantCollapsedExcerptText('```cindy-draft title=Note Use ` ``` ` for a fence. ```')).toBe(
      'Use ` ``` ` for a fence.',
    );
    expect(assistantCollapsedExcerptText('```cindy-draft title=Invite Hello ````')).toBe('Hello');
    expect(
      assistantCollapsedExcerptText('~~~cindy-draft title=A Hello ~~~ ~~~cindy-draft title=B World ~~~'),
    ).toBe('Hello\nWorld');
    expect(
      assistantCollapsedExcerptText('~~~cindy-draft title="Say ~~~ hello" Welcome team. ~~~'),
    ).toBe('Welcome team.');
    expect(
      assistantCollapsedExcerptText('~~~cindy-draft {"title":"Say ~~~ hello"} Welcome team. ~~~'),
    ).toBe('Welcome team.');
    expect(
      assistantCollapsedExcerptText(
        '~~~cindy-draft title=Note Hello ~~~ ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Done"}} ~~~',
      ),
    ).toBe('Hello\nDone');
    expect(
      assistantCollapsedExcerptText(
        '~~~cindy-draft title=Note Hello ~~~ ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Done"}} ~~~ ~~~cindy-draft title=B World ~~~',
      ),
    ).toBe('Hello\nDone\nWorld');
    expect(
      assistantCollapsedExcerptText(
        'Intro ~~~cindy-draft title=Note Dear {name} ~~~ ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Done"}} ~~~ Note: ~~~cindy-draft title=B Dear {team} ~~~',
      ),
    ).toBe('Intro\nDear {name}\nDone\nNote:\nDear {team}');
    expect(
      assistantCollapsedExcerptText(
        'Summary: ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"r","kind":"row"} {"seq":2,"op":"create","id":"s","kind":"stat","parent":"r","props":{"label":"Pantry","value":2}} ~~~ done',
      ),
    ).toBe('Summary:\nPantry: 2\ndone');
    expect(
      assistantCollapsedExcerptText(
        'Type ` ```cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ``` ` to embed UI.',
      ),
    ).toBe(
      'Type ` ```cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ``` ` to embed UI.',
    );
  });

  it('handles inline, multiline, and Markdown-wrapped cindy-ui and cindy-draft excerpts', () => {
    expect(assistantCollapsedExcerptText('Use ```cindy-ui {}``` for cards.')).toBe(
      'Use ```cindy-ui {}``` for cards.',
    );
    expect(assistantCollapsedExcerptText('Use ```cindy-ui {"version":1}``` to show the schema.')).toBe(
      'Use ```cindy-ui {"version":1}``` to show the schema.',
    );
    expect(
      assistantCollapsedExcerptText(
        'Use ```cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}}``` for cards.',
      ),
    ).toBe(
      'Use ```cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}}``` for cards.',
    );
    expect(
      assistantCollapsedExcerptText(
        'Use ``` cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ``` for cards.',
      ),
    ).toBe(
      'Use ``` cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ``` for cards.',
    );
    expect(assistantCollapsedExcerptText('Use ```cindy-ui {``` as opener.')).toBe(
      'Use ```cindy-ui {``` as opener.',
    );
    expect(assistantCollapsedExcerptText('Use ```cindy-ui {"version":1``` as an example.')).toBe(
      'Use ```cindy-ui {"version":1``` as an example.',
    );
    expect(
      assistantCollapsedExcerptText(
        '```cindy-ui {"version":1,"seq":1,"op":"create","id":"x","kind":"unknown"} ```',
      ),
    ).toBe('');
    expect(
      assistantCollapsedExcerptText('```cindy-ui {"seq":1,"op":"create" ```'),
    ).toBe('');
    expect(
      assistantCollapsedExcerptText('Summary: ~~~cindy-ui {', { clipped: true }),
    ).toBe('Summary:');
    expect(
      assistantCollapsedExcerptText(
        '~~~ ```cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ``` ~~~',
      ),
    ).toBe(
      '~~~ ```cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ``` ~~~',
    );
    expect(
      assistantCollapsedExcerptText(
        'Example:\n\t~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~',
      ),
    ).toBe(
      'Example:\n\t~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~',
    );
    expect(
      assistantCollapsedExcerptText(
        'Use ```cindy-ui\n{"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}}\n``` for cards.',
      ),
    ).toBe(
      'Use ```cindy-ui\n{"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}}\n``` for cards.',
    );
    expect(
      assistantCollapsedExcerptText(
        'Example:\nUse ```cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ``` for cards.',
      ),
    ).toBe(
      'Example:\nUse ```cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ``` for cards.',
    );
    expect(
      assistantCollapsedExcerptText(
        'Use ```cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ```, not a draft.',
      ),
    ).toBe(
      'Use ```cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ```, not a draft.',
    );
    expect(
      assistantCollapsedExcerptText(
        'Use `example\nwith ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~\nhere` for cards.',
      ),
    ).toBe(
      'Use `example\nwith ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~\nhere` for cards.',
    );
    expect(
      assistantCollapsedExcerptText(
        '> Example:\n> ```markdown\n> ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~\n> ```',
      ),
    ).toBe(
      '> Example:\n> ```markdown\n> ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~\n> ```',
    );
    expect(
      assistantCollapsedExcerptText(
        'To type a backtick, write \\`.\nBuy ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~ and `done`',
      ),
    ).toBe('To type a backtick, write \\`.\nBuy\n\nHi\n\nand `done`');
    expect(
      assistantCollapsedExcerptText(
        'Here is `note\n---\nBuy ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~ and `done`',
      ),
    ).toBe('Here is `note\n---\nBuy\n\nHi\n\nand `done`');
    expect(
      assistantCollapsedExcerptText(
        '~~~cindy-ui\n{"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}}\n~~~ after\n\nUse `example\nwith ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t2","kind":"text","props":{"text":"No"}} ~~~\nhere` for cards.',
      ),
    ).toBe(
      'Hi\n\nafter\n\nUse `example\nwith ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t2","kind":"text","props":{"text":"No"}} ~~~\nhere` for cards.',
    );
    expect(
      assistantCollapsedExcerptText(
        '| Kind | Example |\n| --- | --- |\n| tick | ` |\n| ui | `~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~` |',
      ),
    ).toBe(
      '| Kind | Example |\n| --- | --- |\n| tick | ` |\n| ui | `~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~` |',
    );
    expect(
      assistantCollapsedExcerptText(
        'Intro\nStart: ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t1","kind":"text","props":{"text":"A"}} ~~~ - ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t2","kind":"text","props":{"text":"B"}} ~~~',
      ),
    ).toBe('Intro\nStart:\n\nA\n\n-\n\nB');
    expect(
      assistantCollapsedExcerptText(
        'Example:\n![Use `~~~cindy-ui {} ~~~`](image.png)',
      ),
    ).toBe('Example:\n![Use `~~~cindy-ui {} ~~~`](image.png)');
    expect(
      assistantCollapsedExcerptText(
        'Example:\n<pre>Use `~~~cindy-ui {} ~~~` here</pre>',
      ),
    ).toBe('Example:\n<pre>Use `~~~cindy-ui {} ~~~` here</pre>');
    expect(
      assistantCollapsedExcerptText(
        'Example:\n[guide](url "Use `~~~cindy-ui {} ~~~` here")',
      ),
    ).toBe('Example:\n[guide](url "Use `~~~cindy-ui {} ~~~` here")');
    expect(
      assistantCollapsedExcerptText(
        'Intro\nHere ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t1","kind":"text","props":{"text":"The ` key"}} ~~~\nBuy ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t2","kind":"text","props":{"text":"Hi"}} ~~~ and `done`',
      ),
    ).toBe('Intro\nHere\n\nThe ` key\n\nBuy\n\nHi\n\nand `done`');
    expect(
      assistantCollapsedExcerptText(
        'Intro\nBalance: ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t1","kind":"text","props":{"text":"$1"}} ~~~ - ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t2","kind":"text","props":{"text":"5$"}} ~~~',
      ),
    ).toBe('Intro\nBalance:\n\n$1\n\n-\n\n5$');
    expect(
      assistantCollapsedExcerptText(
        'Intro\nPrice $10: ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"5$"}} ~~~',
      ),
    ).toBe('Intro\nPrice $10:\n\n5$');
    expect(
      assistantCollapsedExcerptText(
        'Intro\n[sample][`~~~cindy-ui {} ~~~`]\n\n[`~~~cindy-ui {} ~~~`]: https://example.com',
      ),
    ).toBe('Intro\n[sample][`~~~cindy-ui {} ~~~`]\n\n[`~~~cindy-ui {} ~~~`]: https://example.com');
    expect(
      assistantCollapsedExcerptText(
        '- ~~~cindy-ui\n  {}\n  ~~~\n\n~~~cindy-ui\n{"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}}\n~~~',
      ),
    ).toBe('- ~~~cindy-ui\n  {}\n  ~~~\n\nHi');
    expect(
      assistantCollapsedExcerptText(
        'Example:\n```cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"test ```ts"}}\n```',
      ),
    ).toBe('Example:\n\ntest ```ts');
    expect(
      assistantCollapsedExcerptText(
        'Intro\n```example``` then ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~',
      ),
    ).toBe('Intro\n```example``` then\n\nHi');
    expect(
      assistantCollapsedExcerptText(
        '| Kind | Example |\n| --- | --- |\n| live | ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~ |\n| tick | ` |\n| ui | `~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t2","kind":"text","props":{"text":"No"}} ~~~` |',
      ),
    ).toBe(
      '| Kind | Example |\n| --- | --- |\n| live |\n\nHi\n\n|\n| tick | ` |\n| ui | `~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t2","kind":"text","props":{"text":"No"}} ~~~` |',
    );
    expect(
      assistantCollapsedExcerptText(
        'Intro\n$$\n\\text{`~~~cindy-ui {} ~~~`}\n$$',
      ),
    ).toBe('Intro\n$$\n\\text{`~~~cindy-ui {} ~~~`}\n$$');
    expect(
      assistantCollapsedExcerptText(
        'Here is a `note\n~~~cindy-draft title=Note\nHello\n~~~\nUse `~~~cindy-ui {} ~~~`',
      ),
    ).toBe('Here is a `note\n\nHello\n\nUse `~~~cindy-ui {} ~~~`');
    expect(
      assistantCollapsedExcerptText(
        '- Item\n\n  ```cindy-ui\n  {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}}\n  ```',
      ),
    ).toBe('- Item\n\nHi');
    expect(
      assistantCollapsedExcerptText(
        '<div>Summary</div>\n~~~cindy-ui\n{"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}}\n~~~',
      ),
    ).toBe('<div>Summary</div>\n\nHi');
    expect(
      assistantCollapsedExcerptText(
        '- Item\n\n  ```markdown\n~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~\n  ```',
      ),
    ).toBe(
      '- Item\n\n  ```markdown\n~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~\n  ```',
    );
    expect(
      assistantCollapsedExcerptText(
        'Intro\nUse `~~~cindy-ui {}` here.\n\n~~~js\nfoo\n~~~',
      ),
    ).toBe('Intro\nUse `~~~cindy-ui {}` here.\n\n~~~js\nfoo\n~~~');
    expect(
      assistantCollapsedExcerptText(
        '```cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ``` cindy-draft is next.\nNext line',
      ),
    ).toBe('Hi\n\ncindy-draft is next.\nNext line');
    expect(
      assistantCollapsedExcerptText(
        'Here is a `note\nBuy ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t1","kind":"text","props":{"text":"Hi"}} ~~~\n```cindy-ui {"version":1,"seq":1,"op":"create","id":"t2","kind":"text","props":{"text":"The ` key"}}\n```',
      ),
    ).toBe('Here is a `note\nBuy\n\nHi\n\nThe ` key');
    expect(
      assistantCollapsedExcerptText('Example:\nUse `~~~cindy-ui {"op":"` as a prefix.'),
    ).toBe('Example:\nUse `~~~cindy-ui {"op":"` as a prefix.');
    expect(
      assistantCollapsedExcerptText('Intro\nUse `~~~cindy-ui {"op":"` as a prefix.…', {
        clipped: true,
      }),
    ).toBe('Intro\nUse `~~~cindy-ui {"op":"` as a prefix.…');
    expect(
      assistantCollapsedExcerptText(
        'Intro\nUse `~~~cindy-ui {"op":"` as prefix and "} ~~~ as suffix.',
      ),
    ).toBe('Intro\nUse `~~~cindy-ui {"op":"` as prefix and "} ~~~ as suffix.');
    expect(
      assistantCollapsedExcerptText(
        'Here is a `note\n~~~cindy-ui {} ~~~ \nUse `~~~cindy-ui {} ~~~`',
      ),
    ).toBe('Here is a `note\n\nUse `~~~cindy-ui {} ~~~`');
    expect(
      assistantCollapsedExcerptText(
        '<div>Summary</div>\n~~~cindy-draft title=Note\nHello\n~~~\nBuy ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~',
      ),
    ).toBe('<div>Summary</div>\n\nHello\n\nBuy\n\nHi');
    expect(
      assistantCollapsedExcerptText('    foo\n~~~cindy-draft title=Note\nHello\n~~~'),
    ).toBe('    foo\n\nHello');
    expect(
      assistantCollapsedExcerptText(
        'Intro\n\n    example\n\n~~~cindy-ui\n{"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}}\n~~~',
      ),
    ).toBe('Intro\n\n    example\n\nHi');
  });

  it('protects single-line Markdown metadata and scales linearly on large inputs', () => {
    // Single-line Markdown metadata protection (HTML blocks/raw HTML, images, links, definitions,
    // math, and fenced/indented code) via the shared remark parser.
    expect(
      assistantCollapsedExcerptText(
        '<pre>~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~</pre>',
      ),
    ).toBe(
      '<pre>~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~</pre>',
    );
    expect(
      assistantCollapsedExcerptText(
        'Intro <pre>~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~</pre>',
      ),
    ).toBe(
      'Intro <pre>~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~</pre>',
    );
    expect(
      assistantCollapsedExcerptText(
        '<pre>example</pre> ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~',
      ),
    ).toBe('<pre>example</pre>\nHi');
    expect(
      assistantCollapsedExcerptText(
        'Intro <pre>example</pre> ~~~cindy-draft title=Note Hello ~~~',
      ),
    ).toBe('Intro <pre>example</pre>\nHello');
    expect(
      assistantCollapsedExcerptText(
        'Example: <pre> tag ~~~cindy-draft title="Closing </pre>" Hello ~~~',
      ),
    ).toBe('Example: <pre> tag\nHello');
    expect(
      assistantCollapsedExcerptText(
        'Example: <pre> tag ~~~cindy-draft title=Note Use ` ~~~ ` before </pre> here ~~~',
      ),
    ).toBe('Example: <pre> tag\nUse ` ~~~ ` before </pre> here');
    expect(
      assistantCollapsedExcerptText(
        "[Example](doc 'Use `') \\` ~~~cindy-draft title=Note Hello ~~~ and `done`",
      ),
    ).toBe("[Example](doc 'Use `') \\`\nHello\nand `done`");
    expect(
      assistantCollapsedExcerptText(
        'Example: <pre> tag ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Closing </pre>"}} ~~~',
      ),
    ).toBe('Example: <pre> tag\nClosing </pre>');
    expect(
      assistantCollapsedExcerptText(
        'Example: <pre> tag ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Closing </pre>"}} ~~~\nNext line',
      ),
    ).toBe('Example: <pre> tag\n\nClosing </pre>\n\nNext line');
    expect(
      assistantCollapsedExcerptText(
        'Example: ![ ~~~cindy-draft title="Closing ](img)" Hello ~~~',
      ),
    ).toBe('Example: ![\nHello');
    expect(
      assistantCollapsedExcerptText(
        'Example: <!-- ~~~cindy-draft title="Closing -->" Hello ~~~',
      ),
    ).toBe('Example: <!--\nHello');
    expect(
      assistantCollapsedExcerptText('<pre data-src=/docs/> ~~~cindy-draft A ~~~ </pre>'),
    ).toBe('<pre data-src=/docs/> ~~~cindy-draft A ~~~ </pre>');
    expect(
      assistantCollapsedExcerptText(
        '<pre><span title="<!--">Example</span></pre> ~~~cindy-draft A ~~~',
      ),
    ).toBe('<pre><span title="<!--">Example</span></pre>\nA');
    expect(
      assistantCollapsedExcerptText(
        '<pre><code title="</pre>"> ~~~cindy-draft A ~~~ </code></pre> ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~',
      ),
    ).toBe('<pre><code title="</pre>"> ~~~cindy-draft A ~~~ </code></pre>\nHi');
    expect(
      assistantCollapsedExcerptText('Intro <pre data-src=/docs/> ~~~cindy-draft A ~~~ </pre>'),
    ).toBe('Intro <pre data-src=/docs/> ~~~cindy-draft A ~~~ </pre>');
    expect(
      assistantCollapsedExcerptText(
        '<pre @click="copy">Example</pre> ~~~cindy-draft title=Note Hello ~~~',
      ),
    ).toBe('<pre @click="copy">Example</pre>\nHello');
    expect(
      assistantCollapsedExcerptText('<pre/post> ~~~cindy-draft title=Note Hello ~~~'),
    ).toBe('<pre/post>\nHello');
    expect(
      assistantCollapsedExcerptText('<div> ~~~cindy-draft Hi ~~~ </div>'),
    ).toBe('<div> ~~~cindy-draft Hi ~~~ </div>');
    expect(
      assistantCollapsedExcerptText('<div>Summary</div> ~~~cindy-draft title=Note Hello ~~~'),
    ).toBe('<div>Summary</div>\nHello');
    expect(
      assistantCollapsedExcerptText('- <div>ok</div> ~~~cindy-draft title=Note Hello ~~~'),
    ).toBe('- <div>ok</div>\nHello');
    expect(
      assistantCollapsedExcerptText('• <div>ok</div> ~~~cindy-draft title=Note Hello ~~~'),
    ).toBe('• <div>ok</div>\nHello');
    expect(
      assistantCollapsedExcerptText(
        '◦ <div>ok</div> ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~',
      ),
    ).toBe('◦ <div>ok</div>\nHi');
    expect(
      assistantCollapsedExcerptText(
        '> <div>ok</div> ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~',
      ),
    ).toBe('> <div>ok</div>\nHi');
    expect(
      assistantCollapsedExcerptText('<p>Summary ~~~cindy-draft title=Note Hello ~~~'),
    ).toBe('<p>Summary\nHello');
    expect(
      assistantCollapsedExcerptText('<p>Summary ~~~cindy-draft title="Closing </p>" Hello ~~~'),
    ).toBe('<p>Summary\nHello');
    expect(
      assistantCollapsedExcerptText(
        '<p>Summary ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Closing </p>"}} ~~~',
      ),
    ).toBe('<p>Summary\nClosing </p>');
    expect(
      assistantCollapsedExcerptText('<hr> ~~~cindy-draft title=Note Hello ~~~'),
    ).toBe('<hr>\nHello');
    expect(
      assistantCollapsedExcerptText('<hr>    ~~~cindy-draft title=Note Hello ~~~'),
    ).toBe('<hr>\nHello');
    expect(
      assistantCollapsedExcerptText('<hr>\t~~~cindy-draft title=Note Hello ~~~'),
    ).toBe('<hr>\nHello');
    expect(
      assistantCollapsedExcerptText('<hr>~~~js x ~~~ ~~~cindy-draft B ~~~'),
    ).toBe('<hr>~~~js x ~~~\nB');
    expect(
      assistantCollapsedExcerptText('~~~cindy-draft A ~~~ -     ~~~cindy-draft B ~~~'),
    ).toBe('A\n-     ~~~cindy-draft B ~~~');
    expect(
      assistantCollapsedExcerptText(
        '<!-- ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~ -->',
      ),
    ).toBe(
      '<!-- ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~ -->',
    );
    expect(
      assistantCollapsedExcerptText('<!-- note --> ~~~cindy-draft title=Note Hello ~~~'),
    ).toBe('<!-- note -->\nHello');
    expect(
      assistantCollapsedExcerptText('<!--> ~~~cindy-draft title=Note Hello ~~~'),
    ).toBe('<!-->\nHello');
    expect(
      assistantCollapsedExcerptText(
        '![~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~](img.png)',
      ),
    ).toBe(
      '![~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~](img.png)',
    );
    expect(
      assistantCollapsedExcerptText(
        '![~~~cindy-draft title=Note Hello ~~~](/tmp/my folder/sample.png) ~~~cindy-draft title=Real Done ~~~',
      ),
    ).toBe('![~~~cindy-draft title=Note Hello ~~~](/tmp/my folder/sample.png)\nDone');
    expect(
      assistantCollapsedExcerptText(
        '![Example: ~~~cindy-draft Example ~~~](image.png) ~~~cindy-draft title=Note Hello ~~~',
      ),
    ).toBe('![Example: ~~~cindy-draft Example ~~~](image.png)\nHello');
    expect(
      assistantCollapsedExcerptText(
        '![ ~~~cindy-draft syntax ](img) ~~~cindy-draft title="Use `" Hello ~~~ and `done`',
      ),
    ).toBe('![ ~~~cindy-draft syntax ](img)\nHello\nand `done`');
    expect(
      assistantCollapsedExcerptText(
        'Intro ~~~cindy-draft A ~~~ <pre>Use ~~~cindy-draft here</pre>',
      ),
    ).toBe('Intro\nA\n<pre>Use ~~~cindy-draft here</pre>');
    expect(
      assistantCollapsedExcerptText(
        'Intro ~~~cindy-draft syntax ~~~~cindy-draft title=X Use ~~~cindy-ui {} ~~~ here ~~~~',
      ),
    ).toBe('Intro ~~~cindy-draft syntax\nUse ~~~cindy-ui {} ~~~ here');
    expect(
      assistantCollapsedExcerptText(
        "[ ~~~cindy-draft title=A Hello ~~~ ](url ' ~~~cindy-draft title=B World ~~~ ')",
      ),
    ).toBe("[\nHello\n](url ' ~~~cindy-draft title=B World ~~~ ')");
    expect(
      assistantCollapsedExcerptText(
        `[ref]: https://example.com '~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~'`,
      ),
    ).toBe(
      `[ref]: https://example.com '~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~'`,
    );
    expect(
      assistantCollapsedExcerptText('$$ ~~~cindy-draft A ~~~ $$'),
    ).toBe('$$ ~~~cindy-draft A ~~~ $$');
    expect(
      assistantCollapsedExcerptText('Price $$: ~~~cindy-draft title="$$" Hello ~~~'),
    ).toBe('Price $$:\nHello');
    expect(
      assistantCollapsedExcerptText('$$: ~~~cindy-draft title=Note Hello ~~~'),
    ).toBe('$$:\nHello');
    expect(
      assistantCollapsedExcerptText(
        '$$: ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~',
      ),
    ).toBe('$$:\nHi');
    expect(
      assistantCollapsedExcerptText('Price $$: ~~~cindy-draft title="Report" $$x$$ ~~~'),
    ).toBe('Price $$:\n$$x$$');
    expect(
      assistantCollapsedExcerptText('Price $10: ~~~cindy-draft title=Note 5$ ~~~'),
    ).toBe('Price $10:\n5$');
    expect(
      assistantCollapsedExcerptText(
        'Price: $$ ~~~cindy-draft title="Budget $$ per person" Hello ~~~',
      ),
    ).toBe('Price: $$\nHello');
    expect(
      assistantCollapsedExcerptText(
        'Price: $$ ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Costs $$ more"}} ~~~',
      ),
    ).toBe('Price: $$\nCosts $$ more');
    expect(
      assistantCollapsedExcerptText('</section> ~~~cindy-draft title=Note Hello ~~~'),
    ).toBe('</section>\nHello');
    expect(
      assistantCollapsedExcerptText('```cindy-draft A ``` [r]: url " ~~~cindy-draft A ~~~ "'),
    ).toBe('A\n[r]: url " ~~~cindy-draft A ~~~ "');
    expect(
      assistantCollapsedExcerptText(
        "[ ~~~cindy-draft A ~~~ <hr> ](url ' ~~~cindy-draft B ~~~ ')",
      ),
    ).toBe("[\nA\n<hr> ](url ' ~~~cindy-draft B ~~~ ')");
    expect(
      assistantPlainText('~~~cindy-draft A ~~~ x ~~~cindy-draft B ~~~ <hr> '.repeat(20).trimEnd()),
    ).toBe(`${'A\nx\nB\n<hr>\n'.repeat(19)}A\nx\nB\n<hr>`);
    expect(
      assistantPlainText(
        `~~~cindy-draft A ~~~ text ${'[x]'.repeat(16000)} ~~~cindy-draft B ~~~`,
      ),
    ).toBe(`A\ntext ${'[x]'.repeat(16000)}\nB`);
    expect(assistantPlainText('~~~cindy-draft A ~~~ [x] '.repeat(4000).trimEnd())).toBe(
      `${'A\n[x]\n'.repeat(3999)}A\n[x]`,
    );
    const commentedPre = `<pre>${'<!-- note -->'.repeat(8000)}</pre>`;
    expect(
      assistantCollapsedExcerptText(`~~~cindy-draft A ~~~ ${commentedPre} ~~~cindy-draft B ~~~`),
    ).toBe(`A\n${commentedPre}\nB`);
    const preCodeDraftNoise = `<pre>\`${' ~~~cindy-draft X'.repeat(4000)}~~~ \`</pre>`;
    expect(assistantPlainText(`~~~cindy-draft A ~~~ ${preCodeDraftNoise}`)).toBe(
      `A\n${preCodeDraftNoise}`,
    );
    const longProseWithImage = `~~~cindy-draft A ~~~ ${'a'.repeat(4096)} ![ ~~~cindy-draft Example ~~~ ](img)`;
    expect(assistantPlainText(longProseWithImage)).toBe(
      `A\n${'a'.repeat(4096)} ![ ~~~cindy-draft Example ~~~ ](img)`,
    );
    const longTailAfterImage = `~~~cindy-draft A ~~~ ![ ~~~cindy-draft B ~~~ ](img) ${'x'.repeat(4100)}`;
    expect(assistantPlainText(longTailAfterImage)).toBe(
      `A\n![ ~~~cindy-draft B ~~~ ](img) ${'x'.repeat(4100)}`,
    );
    const repeatedPreCodeWithUi = `~~~cindy-draft A ~~~ ${'<pre>` ~~~cindy-draft X </pre>`'.repeat(2000)} ~~~cindy-ui {} ~~~`;
    expect(assistantPlainText(repeatedPreCodeWithUi)).toBe(
      `A\n${'<pre>` ~~~cindy-draft X </pre>`'.repeat(2000)}`,
    );
    const longProseWithHrAndUi = `~~~cindy-draft A ~~~ ${'a'.repeat(4200)} <hr> ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~`;
    expect(assistantPlainText(longProseWithHrAndUi)).toBe(
      `A\n${'a'.repeat(4200)} <hr>\nHi`,
    );
    const longCodeSpanBeforeUi = `~~~cindy-draft A ~~~ Intro \`${'x'.repeat(4100)}\` ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~ and \`done\``;
    expect(assistantPlainText(longCodeSpanBeforeUi)).toBe(
      `A\nIntro \`${'x'.repeat(4100)}\`\nHi\nand \`done\``,
    );
    const repeatedDraftMentions = `~~~cindy-draft A ~~~ ${'cindy-draft '.repeat(8000).trimEnd()}`;
    expect(assistantPlainText(repeatedDraftMentions)).toBe(
      `A\n${'cindy-draft '.repeat(8000).trimEnd()}`,
    );
    expect(
      assistantCollapsedExcerptText('$$ ~~~cindy-draft A ~~~ $$…', { clipped: true }),
    ).toBe('$$ ~~~cindy-draft A ~~~ $$…');
    expect(
      assistantCollapsedExcerptText(
        `${'~~~cindy-draft A ~~~ <hr> '.repeat(9)}![ ~~~cindy-draft A ~~~ ](img)`,
      ),
    ).toBe(`${'A\n<hr>\n'.repeat(8)}A\n<hr> ![ ~~~cindy-draft A ~~~ ](img)`);
    const repeatedPreBetweenDrafts = `~~~cindy-draft A ~~~ ${'<pre>x</pre>'.repeat(4000)} ~~~cindy-draft B ~~~`;
    expect(assistantPlainText(repeatedPreBetweenDrafts)).toBe(
      `A\n${'<pre>x</pre>'.repeat(4000)}\nB`,
    );
    const repeatedListDrafts = '~~~cindy-draft A ~~~ - '.repeat(800).trimEnd();
    expect(assistantPlainText(repeatedListDrafts)).toBe(
      `${'A\n-\n'.repeat(799)}A\n-`,
    );
    const repeatedBacktickHrDrafts = `~~~cindy-draft A ~~~ ${'<hr> ```cindy-draft B ``` '.repeat(4000).trimEnd()}`;
    expect(assistantPlainText(repeatedBacktickHrDrafts)).toBe(
      `A\n${'<hr>\nB\n'.repeat(3999)}<hr>\nB`,
    );
    expect(
      assistantCollapsedExcerptText(
        '~~~cindy-draft A ~~~ ![ ~~~cindy-draft Example ~~~ ](img.png)',
      ),
    ).toBe('A\n![ ~~~cindy-draft Example ~~~ ](img.png)');
    expect(
      assistantCollapsedExcerptText(
        '~~~cindy-draft A ~~~ ```foo``` ![ ~~~cindy-draft Example ~~~ ](img.png)',
      ),
    ).toBe('A\n```foo``` ![ ~~~cindy-draft Example ~~~ ](img.png)');
    expect(
      assistantCollapsedExcerptText('~~~cindy-draft A ~~~ ```foo``` ~~~cindy-draft B ~~~'),
    ).toBe('A\n```foo```\nB');
    expect(
      assistantCollapsedExcerptText(
        `Summary: ~~~cindy-ui {${' '.repeat(40)}"version":1,"seq":1,"op":"cre…`,
        { clipped: true },
      ),
    ).toBe('Summary:');
    expect(
      assistantCollapsedExcerptText('> ~~~ ~~~cindy-draft secret ~~~ ~~~'),
    ).toBe('> ~~~ ~~~cindy-draft secret ~~~ ~~~');
    expect(
      assistantCollapsedExcerptText('>     ~~~cindy-draft secret ~~~'),
    ).toBe('>     ~~~cindy-draft secret ~~~');
    expect(
      assistantCollapsedExcerptText(
        'Example: ~~~html <!-- ~~~ ~~~cindy-draft title=Note Hello ~~~ <!-- end -->',
      ),
    ).toBe('Example: ~~~html <!-- ~~~\nHello\n<!-- end -->');
    expect(
      assistantCollapsedExcerptText(
        '~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Use ` tick"}} ~~~ ~~~cindy-draft title=B Use ` tick ~~~',
      ),
    ).toBe('Use ` tick\nUse ` tick');
    const repeatedPre = '<pre>x</pre>'.repeat(2000);
    expect(assistantPlainText(`~~~cindy-draft title=Note Hello ~~~ ${repeatedPre}`)).toBe(
      `Hello\n${repeatedPre}`,
    );
    const repeatedOpenDrafts = '~~~cindy-draft { '.repeat(4000).trimEnd();
    expect(assistantPlainText(`~~~cindy-draft A ~~~ Intro ${repeatedOpenDrafts}`)).toBe(
      `A\nIntro ${repeatedOpenDrafts}`,
    );
    const repeatedUnclosedDrafts = '~~~cindy-draft X '.repeat(4000).trimEnd();
    expect(assistantPlainText(`~~~cindy-draft A ~~~ Intro ${repeatedUnclosedDrafts}`)).toBe(
      `A\nIntro ${repeatedUnclosedDrafts}`,
    );
    const repeatedOpenUi = '~~~cindy-ui { '.repeat(4000).trimEnd();
    expect(assistantPlainText(`~~~cindy-draft A ~~~ Intro ${repeatedOpenUi}`)).toBe(
      `A\nIntro ${repeatedOpenUi}`,
    );
    const interleavedPreInLink = `${'[<pre>x</pre>'.repeat(4000)}${']'.repeat(4000)}(url)`;
    expect(assistantPlainText(`~~~cindy-draft A ~~~ Intro ${interleavedPreInLink}`)).toBe(
      `A\nIntro ${interleavedPreInLink}`,
    );
    expect(
      assistantCollapsedExcerptText(
        '~~~markdown ```cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ```…',
        { clipped: true },
      ),
    ).toBe(
      '~~~markdown ```cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ```…',
    );
  });

  it('respects escaped fences, adjacent punctuation, incomplete prefixes, and literal mentions', () => {
    const escapedUi =
      'Write \\~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~ literally.';
    expect(assistantCollapsedExcerptText(escapedUi)).toBe(escapedUi);
    expect(assistantCollapsedExcerptText(`${escapedUi}\nNext line`)).toBe(
      `${escapedUi}\nNext line`,
    );
    const escapedLineStartUi =
      '\\~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~';
    expect(assistantCollapsedExcerptText(escapedLineStartUi)).toBe(escapedLineStartUi);
    const escapedMultilineUi =
      '\\~~~cindy-ui\n{"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}}\n~~~';
    expect(assistantCollapsedExcerptText(escapedMultilineUi)).toBe(escapedMultilineUi);
    const escapedDraft = 'Write \\~~~cindy-draft title=Note Hello ~~~ literally.';
    expect(assistantCollapsedExcerptText(escapedDraft)).toBe(escapedDraft);
    expect(
      assistantCollapsedExcerptText(
        'Use \\~~~cindy-draft for drafts. Example: ~~~cindy-draft title=Note Hello ~~~',
      ),
    ).toBe('Use \\~~~cindy-draft for drafts. Example:\nHello');
    const escapedFourTildeUi =
      'Write \\~~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~~ literally.';
    expect(assistantCollapsedExcerptText(escapedFourTildeUi)).toBe(escapedFourTildeUi);
    const doubleBackslashUi =
      'Write \\\\~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~ literally.';
    expect(assistantCollapsedExcerptText(doubleBackslashUi)).toBe('Write \\\\\nHi\nliterally.');
    expect(assistantCollapsedExcerptText(`${doubleBackslashUi}\nNext line`)).toBe(
      'Write \\\\\n\nHi\n\nliterally.\nNext line',
    );
    const escapedStraddlingLink =
      '[Write \\~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}}](https://example.com) ~~~';
    expect(assistantCollapsedExcerptText(escapedStraddlingLink)).toBe(escapedStraddlingLink);
    const escapedStraddlingPre =
      '<pre>Write \\~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}}</pre> ~~~\nNext line';
    expect(assistantCollapsedExcerptText(escapedStraddlingPre)).toBe(escapedStraddlingPre);
    expect(
      assistantCollapsedExcerptText(
        'Write \\~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Literal"}} ~~~ and ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"u","kind":"text","props":{"text":"Rendered"}} ~~~',
      ),
    ).toBe(
      'Write \\~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Literal"}} ~~~ and\nRendered',
    );
    expect(
      assistantCollapsedExcerptText(
        '```cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"markdown","props":{"text":"test ```ts\\nconsole.log(42)',
      ),
    ).toBe('');
    expect(
      assistantCollapsedExcerptText('Syntax: ~~~cindy-ui {options} starts a component. End.'),
    ).toBe('Syntax: ~~~cindy-ui {options} starts a component. End.');
    expect(
      assistantCollapsedExcerptText(
        '~~~~markdown ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~ ~~~~',
      ),
    ).toBe(
      '~~~~markdown ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~ ~~~~',
    );
    expect(
      assistantCollapsedExcerptText(
        '~~~markdown ```cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ``` ~~~',
      ),
    ).toBe(
      '~~~markdown ```cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ``` ~~~',
    );
    expect(
      assistantCollapsedExcerptText(
        '结果：~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~',
      ),
    ).toBe('结果：\nHi');
    expect(
      assistantCollapsedExcerptText(
        '结果：~~~cindy-ui\n{"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}}\n~~~',
      ),
    ).toBe('结果：\n\nHi');
    expect(
      assistantCollapsedExcerptText(
        '~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}}~~~，继续阅读',
      ),
    ).toBe('Hi\n，继续阅读');
    expect(
      assistantCollapsedExcerptText(
        'Summary: ~~~cindy-ui\n{"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}}\n~~~. Next paragraph',
      ),
    ).toBe('Summary:\n\nHi\n\n. Next paragraph');
    expect(
      assistantCollapsedExcerptText(
        'Here it is: ```cindy-draft title="Invite" width=narrow align=center Hello **team**, See you Friday. ``` Shorter?',
      ),
    ).toBe('Here it is:\nHello **team**, See you Friday.\nShorter?');
    expect(assistantPlainText('```cindy-draft title="Say \\"Hi\\"" width=narrow Hello team, see you…')).toBe('Hello team, see you…');
    expect(assistantPlainText('~~~ cindy-draft Hello team, see you…')).toBe('Hello team, see you…');
    expect(assistantPlainText('```cindy-draft title="Invite" width=narrow')).toBe('');
    expect(assistantCollapsedExcerptText('```cindy-draft title="Invite" width=narrow ```')).toBe('');
    expect(assistantPlainText('```cindy-draft title="Invi')).toBe('');
    expect(assistantPlainText('```cindy-draft {"title":"Invi')).toBe('');
    expect(assistantPlainText('~~~cindy-draft {"title":"Example","body":"A long message…')).toBe('{"title":"Example","body":"A long message…');
    expect(assistantCollapsedExcerptText('```cindy-draft title=Invite Hello ```…')).toBe('Hello…');
    expect(assistantPlainText('```cindy-draft title=Invite ``` is the syntax.')).toBe('```cindy-draft title=Invite ``` is the syntax.');
    expect(assistantCollapsedExcerptText('```cindy-draft title=Invite ```, not the UI fence.')).toBe('```cindy-draft title=Invite ```, not the UI fence.');
    expect(assistantPlainText('Mention cindy-draft and ```cindy-draft``` as plain text')).toBe('Mention cindy-draft and ```cindy-draft``` as plain text');
    expect(assistantPlainText('Type ` ```cindy-draft ` to start a draft.')).toBe('Type ` ```cindy-draft ` to start a draft.');
    expect(assistantPlainText('Use ```cindy-draft title=Invite``` for this.')).toBe('Use ```cindy-draft title=Invite``` for this.');
    expect(assistantPlainText('Use ``` cindy-draft title=Invite ``` to create a draft.')).toBe('Use ``` cindy-draft title=Invite ``` to create a draft.');
    expect(assistantPlainText('``` cindy-draft title=Invite ```')).toBe('``` cindy-draft title=Invite ```');
    expect(assistantCollapsedExcerptText('``` cindy-draft title=Invite ```')).toBe('``` cindy-draft title=Invite ```');
    expect(
      assistantPlainText(
        'Use ~~~cindy-draft for drafts.\n\n```cindy-ui\n{"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}}\n```',
      ),
    ).toBe('Use ~~~cindy-draft for drafts.\n\nHi');
    expect(
      assistantPlainText(
        '```cindy-ui {"version":1,"seq":1,"op":"create","id":"s","kind":"text","props":{"text":"Type ```cindy-draft title=one to create a draft."}} ```',
      ),
    ).toBe('Type ```cindy-draft title=one to create a draft.');
    expect(assistantPlainText('```cindy-ui\n{"version":1,"seq":1,"op":"cre')).toBe('');
  });
});
