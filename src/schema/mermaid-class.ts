import { tableKey } from './keys'
import type {
  Column,
  CompileResult,
  Diagnostic,
  Relation,
  RelationEnd,
  RelationKind,
  Schema,
  SourceRange,
  StickyNote,
  Table,
  TableGroup,
  UmlHead
} from './model'

/**
 * Reads a Mermaid `classDiagram` into the same schema the DBML compiler produces: classes become
 * cards, attributes become rows, methods go to the actions section, and relations keep their UML
 * heads and multiplicities. Never throws; a line it cannot read is a diagnostic.
 */
export function compileMermaidClass(source: string): CompileResult {
  try {
    return new ClassDiagramReader(source).read()
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    const start = { line: 1, column: 1 }
    return {
      schema: null,
      diagnostics: [
        {
          severity: 'error',
          message: `Não foi possível ler o diagrama de classes: ${reason}`,
          range: { start, end: start }
        }
      ]
    }
  }
}

/** For Mermaid files that are not class diagrams, which this editor cannot draw. */
export function unsupportedMermaid(source: string): CompileResult {
  const index = source.split(/\r\n|\r|\n/).findIndex((line) => /^\s*[A-Za-z]/.test(line))
  const line = Math.max(index, 0) + 1
  return {
    schema: null,
    diagnostics: [
      {
        severity: 'error',
        message:
          'Este editor desenha apenas diagramas Mermaid "classDiagram". Use a visão Source para outros tipos.',
        range: { start: { line, column: 1 }, end: { line, column: 2 } }
      }
    ]
  }
}

type ClassDraft = {
  name: string
  label: string | null
  generic: string | null
  annotations: string[]
  notes: string[]
  members: Column[]
  color: string | null
  cssClasses: string[]
  range: SourceRange
}

type NamespaceDraft = { name: string; classes: string[] }

type Line = { readonly text: string; readonly number: number; readonly indent: number }

const NAME = '(?:`[^`]+`|[\\p{L}\\p{N}_]+)'
const GENERIC = String.raw`(?:~[^~]*~)?`
const CLASS_REF = `${NAME}${GENERIC}`
const LEFT_HEAD = String.raw`(<\||\*|(?<=[\s"])o|<|\(\))`
const RIGHT_HEAD = String.raw`(\|>|\*|o(?=[\s"])|>|\(\))`
const RELATION = new RegExp(
  String.raw`^(${CLASS_REF})\s*(?:"([^"]*)"\s*)?${LEFT_HEAD}?(--|\.\.)${RIGHT_HEAD}?\s*(?:"([^"]*)"\s*)?(${CLASS_REF})\s*(?::\s*(.*))?$`,
  'u'
)
const CLASS_DECLARATION = new RegExp(
  String.raw`^class\s+(${NAME})(~[^~]*~)?\s*(?:\[\s*"([^"]*)"\s*\])?\s*(?::::\s*([\w-]+))?\s*(\{)?\s*(\})?$`,
  'u'
)
const MEMBER_LINE = new RegExp(String.raw`^(${CLASS_REF})\s*:\s*(.*)$`, 'u')
const ANNOTATION_FOR = new RegExp(String.raw`^<<\s*([^>]+?)\s*>>\s*(${CLASS_REF})$`, 'u')
const NAMESPACE = new RegExp(String.raw`^namespace\s+([\p{L}\p{N}_.-]+)\s*\{$`, 'u')
const NOTE_FOR = new RegExp(String.raw`^note\s+for\s+(${CLASS_REF})\s+"((?:[^"\\]|\\.)*)"$`, 'u')
const NOTE = /^note\s+"((?:[^"\\]|\\.)*)"$/
const STYLE = new RegExp(String.raw`^style\s+(${CLASS_REF})\s+(.*)$`, 'u')
const CLASS_DEF = /^classDef\s+([\w-]+(?:\s*,\s*[\w-]+)*)\s+(.*)$/
const CSS_CLASS = /^cssClass\s+"([^"]+)"\s+([\w-]+)$/
const CLASS_SHORTHAND = new RegExp(String.raw`^(${CLASS_REF}):::([\w-]+)$`, 'u')
const IGNORED =
  /^(?:direction\s+(?:TB|BT|LR|RL|TD)|click\s|link\s|callback\s|accTitle\s*:|accDescr\b)/

const HEADS: Readonly<Record<string, UmlHead>> = {
  '<|': 'triangle',
  '|>': 'triangle',
  '*': 'diamond-filled',
  o: 'diamond',
  '<': 'arrow',
  '>': 'arrow',
  '()': 'lollipop'
}

class ClassDiagramReader {
  private readonly classes = new Map<string, ClassDraft>()
  private readonly namespaces: NamespaceDraft[] = []
  private readonly relations: Relation[] = []
  private readonly notes: StickyNote[] = []
  private readonly classDefs = new Map<string, string>()
  private readonly diagnostics: Diagnostic[] = []
  private title: string | null = null
  private openClass: { draft: ClassDraft; line: Line } | null = null
  private openNamespace: { draft: NamespaceDraft; line: Line } | null = null
  private sawHeader = false

  constructor(private readonly source: string) {}

  read(): CompileResult {
    for (const line of this.lines()) this.readLine(line)
    if (this.openClass)
      this.error(
        this.openClass.line,
        `A classe "${this.openClass.draft.name}" não foi fechada com "}".`
      )
    if (this.openNamespace)
      this.error(
        this.openNamespace.line,
        `O namespace "${this.openNamespace.draft.name}" não foi fechado com "}".`
      )
    const errors = this.diagnostics.some((diagnostic) => diagnostic.severity === 'error')
    return { schema: errors ? null : this.schema(), diagnostics: this.diagnostics }
  }

  private *lines(): Generator<Line> {
    const raw = this.source.replace(/^﻿/, ' ').split(/\r\n|\r|\n/)
    let index = 0
    while (index < raw.length && (raw[index] ?? '').trim() === '') index += 1
    if ((raw[index] ?? '').trim() === '---') {
      index += 1
      for (; index < raw.length && (raw[index] ?? '').trim() !== '---'; index += 1) {
        const title = /^\s*title\s*:\s*(.+?)\s*$/.exec(raw[index] ?? '')
        if (title?.[1]) this.title = unquote(title[1])
      }
      index += 1
    }
    for (; index < raw.length; index += 1) {
      const full = raw[index] ?? ''
      const text = full.trim()
      if (text === '' || text.startsWith('%%')) continue
      yield { text, number: index + 1, indent: full.length - full.trimStart().length }
    }
  }

  private readLine(line: Line): void {
    if (!this.sawHeader) {
      if (/^classDiagram(?:-v2)?\b/.test(line.text)) {
        this.sawHeader = true
        return
      }
      this.error(line, 'O arquivo deve começar com "classDiagram".')
      this.sawHeader = true
      return
    }
    if (this.openClass) return this.readClassBody(line, this.openClass.draft)
    if (line.text === '}') return this.closeNamespace(line)
    if (IGNORED.test(line.text)) return
    if (this.readNamespace(line) || this.readClass(line) || this.readRelation(line)) return
    if (this.readAnnotation(line) || this.readNote(line) || this.readStyle(line)) return
    if (this.readMemberLine(line)) return
    this.error(line, `Linha não reconhecida em um classDiagram: "${line.text}"`)
  }

  private readClassBody(line: Line, draft: ClassDraft): void {
    if (line.text === '}') {
      this.openClass = null
      return
    }
    const annotation = /^<<\s*([^>]+?)\s*>>$/.exec(line.text)
    if (annotation?.[1]) {
      draft.annotations.push(annotation[1])
      return
    }
    draft.members.push(parseMember(line.text))
  }

  private readNamespace(line: Line): boolean {
    const match = NAMESPACE.exec(line.text)
    if (!match?.[1]) return false
    if (this.openNamespace) {
      this.error(line, 'Namespaces aninhados não são suportados.')
      return true
    }
    const draft = { name: match[1], classes: [] }
    this.namespaces.push(draft)
    this.openNamespace = { draft, line }
    return true
  }

  private closeNamespace(line: Line): void {
    if (!this.openNamespace) {
      this.error(line, '"}" sem bloco aberto.')
      return
    }
    this.openNamespace = null
  }

  private readClass(line: Line): boolean {
    const match = CLASS_DECLARATION.exec(line.text)
    if (!match?.[1]) return false
    const draft = this.classFor(match[1], line)
    if (match[2]) draft.generic = genericText(match[2].slice(1, -1))
    if (match[3] !== undefined) draft.label = match[3]
    if (match[4]) draft.cssClasses.push(match[4])
    if (match[5] && !match[6]) this.openClass = { draft, line }
    return true
  }

  private readRelation(line: Line): boolean {
    const match = RELATION.exec(line.text)
    if (!match) return false
    const [, left, leftLabel, leftHead, body, rightHead, rightLabel, right, label] = match
    if (!left || !right || !body) return false
    const from = this.relationEnd(left, line, leftHead, leftLabel)
    const to = this.relationEnd(right, line, rightHead, rightLabel)
    const dashed = body === '..'
    this.relations.push({
      id: `relation-${this.relations.length}`,
      name: label?.trim() ? label.trim() : null,
      ...orient(from, to),
      hasForeignKey: false,
      color: null,
      onDelete: null,
      onUpdate: null,
      uml: { kind: relationKind(leftHead, rightHead, dashed), dashed }
    })
    return true
  }

  private relationEnd(
    reference: string,
    line: Line,
    head: string | undefined,
    label: string | undefined
  ): RelationEnd {
    const draft = this.classFor(reference, line)
    const multiplicity = label?.trim() || null
    return {
      tableKey: tableKey(null, draft.name),
      columns: [],
      many: multiplicity !== null && isMany(multiplicity),
      optional: multiplicity !== null && /^0\b/.test(multiplicity),
      head: head ? (HEADS[head] ?? 'none') : 'none',
      label: multiplicity
    }
  }

  private readAnnotation(line: Line): boolean {
    const match = ANNOTATION_FOR.exec(line.text)
    if (!match?.[1] || !match[2]) return false
    this.classFor(match[2], line).annotations.push(match[1])
    return true
  }

  private readNote(line: Line): boolean {
    const forClass = NOTE_FOR.exec(line.text)
    if (forClass?.[1] && forClass[2] !== undefined) {
      this.classFor(forClass[1], line).notes.push(noteText(forClass[2]))
      return true
    }
    const free = NOTE.exec(line.text)
    if (free?.[1] === undefined) return false
    const name = `Nota ${this.notes.length + 1}`
    this.notes.push({
      key: `note:${JSON.stringify(name)}`,
      name,
      content: noteText(free[1]),
      color: null,
      range: lineRange(line)
    })
    return true
  }

  private readStyle(line: Line): boolean {
    const style = STYLE.exec(line.text)
    if (style?.[1] && style[2]) {
      const fill = fillOf(style[2])
      if (fill) this.classFor(style[1], line).color = fill
      return true
    }
    const classDef = CLASS_DEF.exec(line.text)
    if (classDef?.[1] && classDef[2]) {
      const fill = fillOf(classDef[2])
      if (fill) classDef[1].split(',').forEach((name) => this.classDefs.set(name.trim(), fill))
      return true
    }
    const cssClass = CSS_CLASS.exec(line.text)
    if (cssClass?.[1] && cssClass[2]) {
      const css = cssClass[2]
      cssClass[1]
        .split(',')
        .forEach((name) => this.classFor(name.trim(), line).cssClasses.push(css))
      return true
    }
    const shorthand = CLASS_SHORTHAND.exec(line.text)
    if (shorthand?.[1] && shorthand[2]) {
      this.classFor(shorthand[1], line).cssClasses.push(shorthand[2])
      return true
    }
    return false
  }

  private readMemberLine(line: Line): boolean {
    const match = MEMBER_LINE.exec(line.text)
    if (!match?.[1] || match[2] === undefined) return false
    const member = match[2].trim()
    const draft = this.classFor(match[1], line)
    const annotation = /^<<\s*([^>]+?)\s*>>$/.exec(member)
    if (annotation?.[1]) draft.annotations.push(annotation[1])
    else if (member) draft.members.push(parseMember(member))
    return true
  }

  private classFor(reference: string, line: Line): ClassDraft {
    const { name, generic } = splitReference(reference)
    let draft = this.classes.get(name)
    if (!draft) {
      draft = {
        name,
        label: null,
        generic,
        annotations: [],
        notes: [],
        members: [],
        color: null,
        cssClasses: [],
        range: lineRange(line)
      }
      this.classes.set(name, draft)
    } else if (generic && !draft.generic) {
      draft.generic = generic
    }
    const namespace = this.openNamespace?.draft
    if (namespace && !this.namespaceOf(name)) namespace.classes.push(name)
    return draft
  }

  private namespaceOf(name: string): NamespaceDraft | undefined {
    return this.namespaces.find((namespace) => namespace.classes.includes(name))
  }

  private schema(): Schema {
    const tables = [...this.classes.values()].map((draft) => this.toTable(draft))
    const groups: TableGroup[] = this.namespaces.map((namespace, index) => ({
      id: `group-${index}`,
      name: namespace.name,
      color: null,
      note: null,
      tableKeys: namespace.classes.map((name) => tableKey(null, name))
    }))
    return {
      projectName: this.title,
      tables,
      relations: this.relations,
      enums: [],
      groups,
      notes: this.notes
    }
  }

  private toTable(draft: ClassDraft): Table {
    const base = draft.label ?? (draft.generic ? `${draft.name}<${draft.generic}>` : draft.name)
    const stereotypes = draft.annotations.map((annotation) => `«${annotation}»`).join(' ')
    const color =
      draft.color ??
      draft.cssClasses.map((css) => this.classDefs.get(css)).find((fill) => fill !== undefined) ??
      null
    return {
      key: tableKey(null, draft.name),
      name: draft.name,
      displayName: stereotypes ? `${stereotypes} ${base}` : base,
      alias: null,
      color,
      note: draft.notes.length > 0 ? draft.notes.join('\n\n') : null,
      columns: draft.members,
      range: draft.range
    }
  }

  private error(line: Line, message: string): void {
    this.diagnostics.push({
      severity: 'error',
      message,
      range: {
        start: { line: line.number, column: line.indent + 1 },
        end: { line: line.number, column: line.indent + line.text.length + 1 }
      }
    })
  }
}

const VISIBILITY = /^([+\-#~])/
const CLASSIFIER_NOTES: Readonly<Record<string, string>> = { $: 'estático', '*': 'abstrato' }
const VISIBILITY_NOTES: Readonly<Record<string, string>> = {
  '+': 'público',
  '-': 'privado',
  '#': 'protegido',
  '~': 'pacote'
}

/** One member line: a method when it has parentheses, an attribute otherwise. */
export function parseMember(text: string): Column {
  const visibility = VISIBILITY.exec(text)?.[1] ?? ''
  const body = text.slice(visibility.length).trim()
  const method = /^(.*?)\((.*)\)\s*([$*])?\s*(?::\s*)?(.*)$/.exec(body)
  if (method) {
    const [, name = '', parameters = '', classifier = '', returns = ''] = method
    return member({
      name: `${visibility}${name.trim()}(${genericText(parameters.trim())})`,
      type: genericText(returns.trim()),
      note: traits(visibility, classifier),
      action: true
    })
  }
  const classifier = /[$*]$/.exec(body)?.[0] ?? ''
  const attribute = body.slice(0, body.length - classifier.length).trim()
  const { name, type } = splitAttribute(attribute)
  return member({
    name: `${visibility}${name}`,
    type: genericText(type),
    note: traits(visibility, classifier),
    action: false
  })
}

function splitAttribute(attribute: string): { name: string; type: string } {
  const colon = attribute.indexOf(':')
  if (colon !== -1) {
    return { name: attribute.slice(0, colon).trim(), type: attribute.slice(colon + 1).trim() }
  }
  const space = attribute.lastIndexOf(' ')
  if (space === -1) return { name: attribute, type: '' }
  return { name: attribute.slice(space + 1).trim(), type: attribute.slice(0, space).trim() }
}

function traits(visibility: string, classifier: string): string | null {
  const parts = [VISIBILITY_NOTES[visibility], CLASSIFIER_NOTES[classifier]].filter(Boolean)
  return parts.length > 0 ? parts.join(', ') : null
}

function member(fields: {
  name: string
  type: string
  note: string | null
  action: boolean
}): Column {
  return {
    name: fields.name,
    type: fields.type,
    primaryKey: false,
    unique: false,
    notNull: false,
    increment: false,
    foreignKey: false,
    defaultValue: null,
    note: fields.note,
    enumValues: null,
    action: fields.action
  }
}

/** Mermaid writes generics as `List~int~`; the diagram shows `List<int>`. */
function genericText(text: string): string {
  let open = true
  return text.replace(/~/g, () => {
    const bracket = open ? '<' : '>'
    open = !open
    return bracket
  })
}

function splitReference(reference: string): { name: string; generic: string | null } {
  const generic = /~([^~]*)~$/.exec(reference)
  const bare = generic ? reference.slice(0, generic.index) : reference
  return {
    name: bare.startsWith('`') ? bare.slice(1, -1) : bare,
    generic: generic?.[1] ? genericText(generic[1]) : null
  }
}

function orient(
  a: RelationEnd,
  b: RelationEnd
): { kind: RelationKind; from: RelationEnd; to: RelationEnd } {
  if (a.many && b.many) return { kind: 'many-to-many', from: a, to: b }
  if (b.many && !a.many) return { kind: 'many-to-one', from: b, to: a }
  if (a.many) return { kind: 'many-to-one', from: a, to: b }
  return { kind: 'one-to-one', from: a, to: b }
}

function relationKind(
  left: string | undefined,
  right: string | undefined,
  dashed: boolean
): string {
  const heads = [left, right]
  if (heads.includes('<|') || heads.includes('|>')) return dashed ? 'realização' : 'herança'
  if (heads.includes('*')) return 'composição'
  if (heads.includes('o')) return 'agregação'
  if (heads.includes('()')) return 'interface'
  if (heads.includes('<') || heads.includes('>')) return dashed ? 'dependência' : 'associação'
  return dashed ? 'vínculo tracejado' : 'vínculo'
}

function isMany(multiplicity: string): boolean {
  if (/\*|\bn\b|many|muitos/i.test(multiplicity)) return true
  const numbers = multiplicity.match(/\d+/g)?.map(Number) ?? []
  return numbers.some((value) => value > 1)
}

function fillOf(style: string): string | null {
  const fill = /(?:^|[,;\s])fill\s*:\s*(#[0-9a-fA-F]{3,8})/.exec(style)
  return fill?.[1] ? expandHex(fill[1]) : null
}

function expandHex(color: string): string {
  if (color.length === 4) {
    return `#${[...color.slice(1)].map((digit) => digit + digit).join('')}`
  }
  return color.slice(0, 7)
}

function noteText(text: string): string {
  return text.replace(/\\n|<br\s*\/?>/gi, '\n').replace(/\\"/g, '"')
}

function unquote(text: string): string {
  return /^(["']).*\1$/.test(text) ? text.slice(1, -1) : text
}

function lineRange(line: Line): SourceRange {
  return {
    start: { line: line.number, column: line.indent + 1 },
    end: { line: line.number, column: line.indent + line.text.length + 1 }
  }
}
