import { MzMLParseError } from './errors.js';

/**
 * Minimal, namespace-tolerant XML parser, just capable enough for mzML.
 *
 * - Element and attribute names are matched by local name, so a default
 *   namespace (`<mzML xmlns="http://psi.hupo.org/ms/mzml">`), a prefixed
 *   namespace (`<mz:mzML ...>`), and no namespace all parse the same way.
 * - Supports attributes (single- or double-quoted), text, CDATA sections,
 *   comments, processing instructions, self-closing tags, and the five
 *   predefined entities plus numeric character references.
 * - Rejects DOCTYPE declarations that define entities or reference an
 *   external DTD (XXE guard). mzML never needs a DOCTYPE; a bare
 *   `<!DOCTYPE mzML>` with no internal subset and no external identifier is
 *   tolerated and ignored.
 * - Malformed input throws {@link MzMLParseError} with line/column.
 *
 * Node shape: `{ name, localName, attributes, children, text, position }`
 * where `attributes` is a plain object keyed by attribute local name (the
 * raw qualified name is kept too when it differs), `children` are element
 * nodes in document order, `text` is the concatenated character data
 * directly inside the element (entity-decoded, CDATA included verbatim),
 * and `position` is the character offset of the element's `<` in the
 * input (used to validate indexedmzML byte offsets).
 */

const NAME_START = /[A-Za-z_:\u00C0-\uFFFF]/;
const NAME_CHAR = /[A-Za-z0-9_.:\-\u00C0-\uFFFF]/;
const WHITESPACE = /[ \t\r\n]/;

function localNameOf(qualified) {
  const colon = qualified.lastIndexOf(':');
  return colon === -1 ? qualified : qualified.slice(colon + 1);
}

export function parseXml(input) {
  const xml = typeof input === 'string' ? input : String(input);
  let pos = 0;
  const len = xml.length;

  function fail(message, at = pos) {
    let line = 1;
    let column = 1;
    for (let i = 0; i < at && i < len; i++) {
      if (xml[i] === '\n') {
        line++;
        column = 1;
      } else {
        column++;
      }
    }
    throw new MzMLParseError(message, { position: at, line, column });
  }

  function startsWith(text) {
    return xml.startsWith(text, pos);
  }

  function skipWhitespace() {
    while (pos < len && WHITESPACE.test(xml[pos])) pos++;
  }

  function readName() {
    const start = pos;
    if (pos >= len || !NAME_START.test(xml[pos])) {
      fail('Expected an element or attribute name', start);
    }
    pos++;
    while (pos < len && NAME_CHAR.test(xml[pos])) pos++;
    return xml.slice(start, pos);
  }

  function decodeEntities(raw, basePos) {
    if (!raw.includes('&')) return raw;
    let out = '';
    let i = 0;
    while (i < raw.length) {
      const amp = raw.indexOf('&', i);
      if (amp === -1) {
        out += raw.slice(i);
        break;
      }
      out += raw.slice(i, amp);
      const semi = raw.indexOf(';', amp);
      if (semi === -1) fail('Unterminated entity reference', basePos + amp);
      const entity = raw.slice(amp + 1, semi);
      switch (entity) {
        case 'amp':
          out += '&';
          break;
        case 'lt':
          out += '<';
          break;
        case 'gt':
          out += '>';
          break;
        case 'quot':
          out += '"';
          break;
        case 'apos':
          out += "'";
          break;
        default: {
          let codePoint = null;
          if (/^#[0-9]+$/.test(entity)) codePoint = Number(entity.slice(1));
          else if (/^#x[0-9A-Fa-f]+$/.test(entity)) {
            codePoint = parseInt(entity.slice(2), 16);
          }
          if (
            codePoint === null ||
            codePoint <= 0 ||
            codePoint > 0x10ffff ||
            (codePoint >= 0xd800 && codePoint <= 0xdfff)
          ) {
            // Unknown entities are never resolved: without a DTD there is no
            // legitimate definition for them, and resolving them is exactly
            // how XXE / entity-expansion attacks work.
            fail(
              `Unknown entity reference "&${entity};" (entities are not resolved)`,
              basePos + amp,
            );
          }
          out += String.fromCodePoint(codePoint);
        }
      }
      i = semi + 1;
    }
    return out;
  }

  function skipComment() {
    const end = xml.indexOf('-->', pos + 4);
    if (end === -1) fail('Unterminated comment');
    pos = end + 3;
  }

  function skipProcessingInstruction() {
    const end = xml.indexOf('?>', pos + 2);
    if (end === -1) fail('Unterminated processing instruction');
    pos = end + 2;
  }

  function handleDoctype() {
    const start = pos;
    // Scan to the closing '>', honouring an internal subset in [ ... ]
    // which may itself contain '>' characters.
    let i = pos + '<!DOCTYPE'.length;
    let bracketDepth = 0;
    let quote = null;
    while (i < len) {
      const ch = xml[i];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '[') {
        bracketDepth++;
      } else if (ch === ']') {
        bracketDepth--;
      } else if (ch === '>' && bracketDepth === 0) {
        break;
      }
      i++;
    }
    if (i >= len) fail('Unterminated DOCTYPE declaration', start);
    const declaration = xml.slice(start, i + 1);
    if (/<!ENTITY/i.test(declaration) || declaration.includes('[')) {
      fail(
        'DOCTYPE with an internal subset or entity declarations is rejected (XXE guard): mzML does not need one',
        start,
      );
    }
    if (/\b(SYSTEM|PUBLIC)\b/.test(declaration)) {
      fail(
        'DOCTYPE referencing an external DTD is rejected (XXE guard): mzML does not need one',
        start,
      );
    }
    pos = i + 1;
  }

  function readCdata() {
    const start = pos;
    const end = xml.indexOf(']]>', pos + 9);
    if (end === -1) fail('Unterminated CDATA section', start);
    const text = xml.slice(pos + 9, end);
    pos = end + 3;
    return text;
  }

  function parseElement() {
    const start = pos;
    // Caller guarantees xml[pos] === '<' and it is not </, <!, or <?
    pos++; // consume '<'
    const qualified = readName();
    const node = {
      name: qualified,
      localName: localNameOf(qualified),
      attributes: {},
      children: [],
      text: '',
      position: start,
    };

    // Attributes / end of opening tag.
    for (;;) {
      skipWhitespace();
      if (pos >= len) fail(`Unterminated opening tag <${qualified}>`, start);
      if (startsWith('/>')) {
        pos += 2;
        return node;
      }
      if (xml[pos] === '>') {
        pos++;
        break;
      }
      const attrStart = pos;
      const attrQualified = readName();
      skipWhitespace();
      if (xml[pos] !== '=') {
        fail(`Expected "=" after attribute "${attrQualified}"`, attrStart);
      }
      pos++;
      skipWhitespace();
      const quote = xml[pos];
      if (quote !== '"' && quote !== "'") {
        fail(`Attribute "${attrQualified}" value must be quoted`, pos);
      }
      pos++;
      const valueStart = pos;
      const valueEnd = xml.indexOf(quote, pos);
      if (valueEnd === -1) {
        fail(`Unterminated value for attribute "${attrQualified}"`, valueStart);
      }
      const rawValue = xml.slice(valueStart, valueEnd);
      if (rawValue.includes('<')) {
        fail(`Attribute "${attrQualified}" value must not contain "<"`, valueStart);
      }
      pos = valueEnd + 1;
      const value = decodeEntities(rawValue, valueStart);
      const attrLocal = localNameOf(attrQualified);
      // Namespace declarations are noise for a local-name parser.
      if (attrQualified === 'xmlns' || attrQualified.startsWith('xmlns:')) continue;
      if (attrQualified !== attrLocal) node.attributes[attrQualified] = value;
      if (!(attrLocal in node.attributes)) node.attributes[attrLocal] = value;
    }

    // Content until the matching closing tag.
    for (;;) {
      if (pos >= len) fail(`Unterminated element <${qualified}>`, start);
      if (startsWith('</')) {
        const closeStart = pos;
        pos += 2;
        const closing = readName();
        skipWhitespace();
        if (xml[pos] !== '>') fail(`Malformed closing tag </${closing}>`, closeStart);
        pos++;
        if (closing !== qualified) {
          fail(
            `Mismatched closing tag </${closing}> for element <${qualified}>`,
            closeStart,
          );
        }
        return node;
      }
      if (startsWith('<!--')) {
        skipComment();
        continue;
      }
      if (startsWith('<![CDATA[')) {
        node.text += readCdata();
        continue;
      }
      if (startsWith('<!DOCTYPE')) {
        fail('DOCTYPE is only allowed before the root element');
      }
      if (startsWith('<!')) fail('Unsupported markup declaration');
      if (startsWith('<?')) {
        skipProcessingInstruction();
        continue;
      }
      if (xml[pos] === '<') {
        node.children.push(parseElement());
        continue;
      }
      const textStart = pos;
      const nextTag = xml.indexOf('<', pos);
      const textEnd = nextTag === -1 ? len : nextTag;
      const rawText = xml.slice(textStart, textEnd);
      if (rawText.includes(']]>')) {
        fail('"]]>" is not allowed in character data', textStart + rawText.indexOf(']]>'));
      }
      node.text += decodeEntities(rawText, textStart);
      pos = textEnd;
    }
  }

  // Prolog: BOM, whitespace, XML declaration / PIs, comments, DOCTYPE.
  if (xml.charCodeAt(0) === 0xfeff) pos = 1;
  let root = null;
  for (;;) {
    skipWhitespace();
    if (pos >= len) break;
    if (startsWith('<?')) {
      skipProcessingInstruction();
      continue;
    }
    if (startsWith('<!--')) {
      skipComment();
      continue;
    }
    if (startsWith('<!DOCTYPE')) {
      if (root) fail('DOCTYPE must appear before the root element');
      handleDoctype();
      continue;
    }
    if (startsWith('</')) fail('Unexpected closing tag');
    if (startsWith('<!')) fail('Unsupported markup declaration');
    if (xml[pos] === '<') {
      if (root) fail('Document has more than one root element');
      root = parseElement();
      continue;
    }
    fail('Unexpected character data outside the root element');
  }
  if (!root) fail('Document has no root element', 0);
  return root;
}

/** Direct child elements with the given local name. */
export function childrenNamed(node, localName) {
  return node.children.filter((child) => child.localName === localName);
}

/** First direct child element with the given local name, or null. */
export function firstChildNamed(node, localName) {
  return node.children.find((child) => child.localName === localName) ?? null;
}
