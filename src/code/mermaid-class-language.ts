import { StreamLanguage, type StreamParser } from '@codemirror/language'
import type { Extension } from '@codemirror/state'
import type { Tag } from '@lezer/highlight'
import type { DbmlToken } from './dbml-tokenizer'

type MermaidState = { afterClassKeyword: boolean; inBody: boolean; afterColon: boolean }

const KEYWORDS = new Set([
  'classDiagram',
  'classDiagram-v2',
  'class',
  'namespace',
  'note',
  'for',
  'direction',
  'style',
  'classDef',
  'cssClass',
  'click',
  'link',
  'callback'
])

const ARROW = /^(?:<\||\*|o|<|\(\))?(?:--|\.\.)(?:\|>|\*|o|>|\(\))?/

/** A small highlighter for Mermaid class diagrams, sharing the DBML token colors. */
export const mermaidClassTokenizer: StreamParser<MermaidState> = {
  name: 'mermaid-class',
  startState: () => ({ afterClassKeyword: false, inBody: false, afterColon: false }),
  token(stream, state): DbmlToken | null {
    if (stream.sol()) state.afterColon = false
    if (stream.eatSpace()) return null
    if (stream.match('%%')) {
      stream.skipToEnd()
      return 'comment'
    }
    if (stream.match(/^"(?:[^"\\]|\\.)*"?/)) return 'string'
    if (stream.match(/^<<[^>]*>>/)) return 'setting'
    if (stream.match(/^#[0-9a-fA-F]{3,8}\b/)) return 'color'
    if (stream.match(ARROW)) return 'operator'
    if (stream.match('{')) {
      state.inBody = true
      return 'bracket'
    }
    if (stream.match('}')) {
      state.inBody = false
      return 'bracket'
    }
    if (stream.match(/^[()[\],]/)) return 'bracket'
    if (stream.match(/^:::/) || stream.match(/^[+\-#~$*]/)) return 'operator'
    if (stream.match(':')) {
      state.afterColon = true
      return 'operator'
    }
    if (stream.match(/^\d+(?:\.\.(?:\d+|\*))?/)) return 'number'
    const word = stream.match(/^[\p{L}\p{N}_-]+/u) as RegExpMatchArray | null
    if (word) {
      const text = word[0]
      if (!state.inBody && KEYWORDS.has(text)) {
        state.afterClassKeyword = text === 'class'
        return 'keyword'
      }
      if (state.afterClassKeyword) {
        state.afterClassKeyword = false
        return 'definition'
      }
      if (/^\p{Lu}/u.test(text)) return 'type'
      return state.inBody || state.afterColon ? 'property' : 'name'
    }
    stream.next()
    return null
  }
}

export function mermaidClassLanguage(tokenTable: Record<DbmlToken, Tag>): Extension {
  return StreamLanguage.define({ ...mermaidClassTokenizer, tokenTable })
}
