import { messageCodeBlock } from './action-json';
import type { Settings } from './types';
import {expandedPattern, shortAddress, streamPattern, tags} from './stream';

import { Marked } from 'marked';
import DOMPurify from 'dompurify';

const streamLink=new RegExp('^'+streamPattern+'$','u');
const markdown = new Marked({ renderer: {
  // Marked percent-encodes brackets in URLs. Local references stay literal.
  link({href,tokens}) {
    if (!streamLink.test(href)) return false;
    return '<a href="'+href+'">'+this.parser.parseInline(tokens)+'</a>';
  },
  html({ text }) { return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'); },
  image({ text }) { return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;'); },
} });

export const linkPattern = new RegExp(/https?:\/\/[^\s<>"\x60]+/.source+'|'+expandedPattern+'|'+streamPattern,'giu');
export function linkSpans(text: string) {
  return Array.from(text.matchAll(linkPattern), match=>{
    if (match[1]) return {start:match.index, end:match.index+match[0].length, label:match[1], href:match[2]};
    let label=match[0];
    if (!label.startsWith('@')) {
      label=label.replace(/[.,;:!?\]}]+$/, '');
      while(label.endsWith(')') && label.split(')').length>label.split('(').length) label=label.slice(0,-1);
    }
    return {start:match.index!,end:match.index!+label.length,label,href:label};
  });
}
function linkify(root: DocumentFragment, settings: Settings) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  for (const node of nodes) {
    if (node.parentElement?.closest('a, code, pre')) continue;
    const text = node.data, spans = linkSpans(text).map(s => ({ ...s, label: shortAddress(s.label, settings.viewer) }));
    for (const tag of tags(text, settings)) spans.push({...tag, label: shortAddress(tag.label, settings.viewer), href: '/' + tag.to});
    spans.sort((a,b) => a.start - b.start);
    if (!spans.length) continue;
    const parts = document.createDocumentFragment();
    let end = 0;
    for (const span of spans) {
      parts.append(text.slice(end, span.start));
      const link = document.createElement('a'); link.href = span.href; link.textContent = span.label;
      if (span.href.startsWith('/@')) link.className = 'recipient-tag';
      if (span.label !== span.href) link.title = span.href;
      parts.append(link); end = span.end;
    }
    parts.append(text.slice(end)); node.replaceWith(parts);
  }
}
export function messageBody(text: string, settings: Settings) {
  const body = DOMPurify.sanitize(markdown.parse(text, { async: false }), {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ['p', 'br', 'strong', 'em', 'del', 'a', 'ul', 'ol', 'li', 'pre', 'code', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'span', 'table', 'thead', 'tbody', 'th', 'tr', 'td'],
    ALLOWED_ATTR: ['href', 'start'], ALLOWED_URI_REGEXP: /^(?:https?:\/\/|@[\p{L}\d_.\/-]+\/stream\[\d+(?:-\d+)?\]$)/iu,
  });
  linkify(body, settings);
  for (const pre of body.querySelectorAll('pre')) {
    pre.replaceWith(messageCodeBlock(pre.textContent ?? ''));
  }
  return body;
}
