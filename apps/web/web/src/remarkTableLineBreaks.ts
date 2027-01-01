import type { Nodes, Root } from 'mdast';

const LINE_BREAK_TAG = /^<br\s*\/?>$/i;

function breakLines(node: Nodes, inCell: boolean): void {
  if (!('children' in node)) return;
  const within = inCell || node.type === 'tableCell';
  node.children.forEach((child, index) => {
    if (within && child.type === 'html' && LINE_BREAK_TAG.test(child.value)) {
      (node.children as Nodes[])[index] = { type: 'break', position: child.position };
    } else {
      breakLines(child, within);
    }
  });
}

/**
 * A table cell is one line of source, so `<br>` is the only way to write a line break in it.
 * Only that exact tag is read; any other HTML stays the text it was written as.
 */
export function remarkTableLineBreaks() {
  return (tree: Root) => breakLines(tree, false);
}
