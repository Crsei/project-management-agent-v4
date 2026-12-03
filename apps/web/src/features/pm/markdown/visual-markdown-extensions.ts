import { Node, mergeAttributes } from '@tiptap/react';

/**
 * `[[ID]]` and `[[ID|Label]]` are inline atoms. Keeping the literal source in
 * `raw` lets the visual editor round-trip the exact wiki syntax even when the
 * label is edited or the target is renamed elsewhere.
 */
export const WikiLink = Node.create({
  name: 'wikiLink',
  inline: true,
  group: 'inline',
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      target: { default: '' },
      label: { default: null },
      raw: { default: '' },
    };
  },
  parseHTML() {
    return [{ tag: 'span[data-wiki-link]' }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, {
      'data-wiki-link': node.attrs.target,
      class: 'doc-wiki-link',
    }), node.attrs.label || node.attrs.target];
  },
  markdownTokenName: 'wikiLink',
  markdownTokenizer: {
    name: 'wikiLink',
    level: 'inline',
    start: source => source.indexOf('[['),
    tokenize(source) {
      const match = /^\[\[([^\]\n]+)\]\]/.exec(source);
      if (!match) return undefined;
      return { type: 'wikiLink', raw: match[0], inner: match[1] };
    },
  },
  parseMarkdown(token) {
    const inner = String(token.inner ?? '');
    const separator = inner.indexOf('|');
    return {
      type: 'wikiLink',
      attrs: {
        raw: `[[${inner}]]`,
        target: (separator < 0 ? inner : inner.slice(0, separator)).trim(),
        label: separator < 0 ? null : inner.slice(separator + 1).trim(),
      },
    };
  },
  renderMarkdown(node) {
    return String(node.attrs?.raw || `[[${node.attrs?.target ?? ''}]]`);
  },
});
