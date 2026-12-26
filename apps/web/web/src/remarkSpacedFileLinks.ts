import type { Extension as FromMarkdownExtension } from 'mdast-util-from-markdown';
import type { Root } from 'mdast';
import type { Code, Construct, Effects, Extension, State, Token, TokenizeContext } from 'micromark-util-types';
import type { Plugin } from 'unified';
import {
  LOCAL_DESTINATION_START_RE,
  MAX_SPACED_DESTINATION_CHARS,
  findDestinationEnd,
  matchSpacedFileDestination,
  unescapeFileDestination,
} from './spacedFileDestination';

const LEFT_PAREN = 40;
const RIGHT_PAREN = 41;
const RIGHT_BRACKET = 93;

const TOKEN_DESTINATION = 'spacedFileDestination' as Token['type'];
const TOKEN_PENDING = 'spacedFilePending' as Token['type'];
const TOKEN_PADDING = 'spacedFilePadding' as Token['type'];

// Unmistakably a local file even before its closing ")" has arrived.
const PENDING_START_RE = /^ *<?(?:file:\/\/|~\/|\/(?:Users|home|root|Volumes|private|tmp|var|opt|mnt|srv|workspace)\/|(?:\/[^/\s][^/]*){2}\/|[a-z]:[\\/])/i;
const PENDING_SCHEME = 'file://';

function isPending(text: string): boolean {
  return PENDING_START_RE.test(text) || (text.length > 0 && PENDING_SCHEME.startsWith(text));
}

function couldBeLocal(text: string): boolean {
  return (
    text.trimStart().length <= PENDING_SCHEME.length ||
    LOCAL_DESTINATION_START_RE.test(text) ||
    PENDING_START_RE.test(text)
  );
}

/**
 * The standard end of a link label, for destinations the standard one refuses. Turning the pieces
 * into a link or an image is left to the standard construct, so nesting rules stay the same.
 */
function spacedFileLabelEnd(writing: boolean): Construct {
  function tokenize(this: TokenizeContext, effects: Effects, ok: State, nok: State): State {
    const { events } = this;
    let text = '';
    let start = 0;
    let end = 0;
    let close = 0;
    let index = 0;
    let destination: Token['type'] = TOKEN_DESTINATION;

    return (code) => (hasOpenLabel() ? effects.check({ tokenize: tokenizeLook }, labelEnd, nok)(code) : nok(code));

    function hasOpenLabel(): boolean {
      for (let at = events.length - 1; at >= 0; at -= 1) {
        const token = events[at]![1];
        if ((token.type === 'labelImage' || token.type === 'labelLink') && !token._balanced) return !token._inactive;
      }
      return false;
    }

    function tokenizeLook(look: Effects, matched: State, missing: State): State {
      return (code) => {
        look.enter(TOKEN_PADDING);
        look.consume(code);
        return open;
      };

      function open(code: Code): State | undefined {
        if (code !== LEFT_PAREN) return missing(code);
        look.consume(code);
        return inside;
      }

      function inside(code: Code): State | undefined {
        if (code === null || code < 0 || text.length >= MAX_SPACED_DESTINATION_CHARS || !couldBeLocal(text)) {
          return decide(code);
        }
        text += String.fromCharCode(code);
        look.consume(code);
        // The text after the closing ")" is not looked at, unless that ")" may belong to a title.
        if (code === RIGHT_PAREN) {
          const { close: closed, titleOpen } = findDestinationEnd(text);
          if (closed >= 0 && !titleOpen) return decide;
        }
        return inside;
      }

      function decide(code: Code): State | undefined {
        const found = findDestinationEnd(text);
        const unfinished = writing && code === null && (found.close < 0 || found.titleOpen);
        const match = unfinished ? null : matchSpacedFileDestination(text);
        if (match) {
          ({ start, end, close } = match);
        } else if (unfinished && isPending(text)) {
          start = 0;
          end = text.length;
          close = -1;
          destination = TOKEN_PENDING;
        } else {
          return missing(code);
        }
        look.exit(TOKEN_PADDING);
        return matched(code);
      }
    }

    function labelEnd(code: Code): State | undefined {
      effects.enter('labelEnd');
      effects.enter('labelMarker');
      effects.consume(code);
      effects.exit('labelMarker');
      effects.exit('labelEnd');
      return resource;
    }

    function resource(code: Code): State | undefined {
      effects.enter('resource');
      effects.enter('resourceMarker');
      effects.consume(code);
      effects.exit('resourceMarker');
      return start > 0 ? run(TOKEN_PADDING, start, target) : target;
    }

    function target(code: Code): State | undefined {
      return run(destination, end, afterTarget)(code);
    }

    function afterTarget(code: Code): State | undefined {
      if (close < 0) {
        effects.exit('resource');
        return ok(code);
      }
      return index < close ? run(TOKEN_PADDING, close, resourceEnd)(code) : resourceEnd(code);
    }

    function resourceEnd(code: Code): State | undefined {
      effects.enter('resourceMarker');
      effects.consume(code);
      effects.exit('resourceMarker');
      effects.exit('resource');
      return ok;
    }

    /** Consumes up to `until` as one token. */
    function run(type: Token['type'], until: number, next: State): State {
      return (code) => {
        effects.enter(type);
        return more(code);
      };
      function more(code: Code): State | undefined {
        if (index === until) {
          effects.exit(type);
          return next(code);
        }
        index += 1;
        effects.consume(code);
        return more;
      }
    }
  }

  return {
    name: 'spacedFileLabelEnd',
    tokenize,
    resolveTo(events, context) {
      const standard = [context.parser.constructs.text?.[RIGHT_BRACKET] ?? []]
        .flat()
        .find((construct) => construct.name === 'labelEnd');
      return standard?.resolveTo?.(events, context) ?? events;
    },
  };
}

/** Holds the destination read here, so that it is never mistaken for a path on this website. */
export const NARA_LOCAL_FILE_PROP = 'data-nara-local-file';

function setLocalFile(node: unknown, url: string): void {
  Object.assign(node as object, { url, data: { hProperties: { [NARA_LOCAL_FILE_PROP]: url } } });
}

const fromMarkdown: FromMarkdownExtension = {
  exit: {
    [TOKEN_DESTINATION](token) {
      setLocalFile(this.stack[this.stack.length - 1], unescapeFileDestination(this.sliceSerialize(token)));
    },
    // Names no file, so nothing can open half a path: only the label is shown until ")" arrives.
    [TOKEN_PENDING]() {
      setLocalFile(this.stack[this.stack.length - 1], 'file:///');
    },
  },
};

/**
 * Reads links and images whose local file destination has unencoded spaces. With `writing`, a local
 * file link that is still being written at the end of the text already shows as its label.
 */
export const remarkSpacedFileLinks: Plugin<[{ writing?: boolean }?], Root> = function remarkSpacedFileLinks(options) {
  const data = this.data() as {
    micromarkExtensions?: Extension[];
    fromMarkdownExtensions?: (FromMarkdownExtension | FromMarkdownExtension[])[];
  };
  (data.micromarkExtensions ??= []).push({
    text: { [RIGHT_BRACKET]: spacedFileLabelEnd(options?.writing === true) },
  });
  (data.fromMarkdownExtensions ??= []).push(fromMarkdown);
};
