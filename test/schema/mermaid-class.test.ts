import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { compileSource } from '../../src/schema/compile'
import { detectFormat } from '../../src/schema/format'
import { tableKey } from '../../src/schema/keys'
import { parseMember } from '../../src/schema/mermaid-class'
import type { Schema, Table } from '../../src/schema/model'

function compile(source: string): Schema {
  const { schema, diagnostics } = compileSource(source)
  expect(diagnostics).toEqual([])
  if (!schema) throw new Error('expected a schema')
  return schema
}

function table(schema: Schema, name: string): Table {
  const found = schema.tables.find((candidate) => candidate.name === name)
  if (!found) throw new Error(`no class ${name}`)
  return found
}

describe('detectFormat', () => {
  it('reads the format from the first meaningful line', () => {
    expect(detectFormat('Table a { id int }')).toBe('dbml')
    expect(detectFormat('%% comment\nclassDiagram\n  class A')).toBe('mermaid-class')
    expect(detectFormat('---\ntitle: x\n---\n\nclassDiagram')).toBe('mermaid-class')
    expect(detectFormat('flowchart LR\n A --> B')).toBe('mermaid-other')
    expect(detectFormat('')).toBe('dbml')
  })
})

describe('compileSource with a Mermaid class diagram', () => {
  it('maps classes, attributes and methods', () => {
    const schema = compile(`classDiagram
      class BankAccount {
        +String owner
        -balance: Decimal
        +deposit(amount) bool
        +withdraw(amount)$ : bool
        -List~int~ history
      }`)
    const account = table(schema, 'BankAccount')
    expect(account.columns.map((c) => [c.name, c.type, c.action])).toEqual([
      ['+owner', 'String', false],
      ['-balance', 'Decimal', false],
      ['+deposit(amount)', 'bool', true],
      ['+withdraw(amount)', 'bool', true],
      ['-history', 'List<int>', false]
    ])
    expect(account.columns[3]?.note).toBe('público, estático')
    expect(account.range.start.line).toBe(2)
  })

  it('maps relations with their UML heads, multiplicities and labels', () => {
    const schema = compile(`classDiagram
      Animal <|-- Duck
      Customer "1" --> "*" Order : places
      Car *-- Wheel
      Pond o-- Duck
      Shape <|.. Circle`)
    expect(schema.tables.map((t) => t.name)).toEqual([
      'Animal',
      'Duck',
      'Customer',
      'Order',
      'Car',
      'Wheel',
      'Pond',
      'Shape',
      'Circle'
    ])
    const [inherit, places, compose, aggregate, realize] = schema.relations
    expect(inherit?.uml).toEqual({ kind: 'herança', dashed: false })
    expect(inherit?.from).toMatchObject({ tableKey: tableKey(null, 'Animal'), head: 'triangle' })
    expect(inherit?.to).toMatchObject({ tableKey: tableKey(null, 'Duck'), head: 'none' })
    expect(places?.name).toBe('places')
    expect(places?.kind).toBe('many-to-one')
    expect(places?.from).toMatchObject({ tableKey: tableKey(null, 'Order'), label: '*' })
    expect(places?.to).toMatchObject({ head: 'none', label: '1' })
    expect(compose?.from.head).toBe('diamond-filled')
    expect(aggregate?.from.head).toBe('diamond')
    expect(realize?.uml).toEqual({ kind: 'realização', dashed: true })
  })

  it('reads annotations, notes, namespaces, generics, styles and the title', () => {
    const schema = compile(`---
title: Zoo
---
classDiagram
  namespace Animais {
    class Animal~T~
    class Duck["Pato"]
  }
  <<interface>> Animal
  Duck : +swim()
  Duck : +int age
  note for Duck "Nada bem"
  note "Livre"
  style Duck fill:#f9f,stroke:#333
  classDef warm fill:#ff8800
  class Fox:::warm`)
    expect(schema.projectName).toBe('Zoo')
    expect(table(schema, 'Animal').displayName).toBe('«interface» Animal<T>')
    const duck = table(schema, 'Duck')
    expect(duck.displayName).toBe('Pato')
    expect(duck.note).toBe('Nada bem')
    expect(duck.color).toBe('#ff99ff')
    expect(duck.columns.map((c) => c.name)).toEqual(['+swim()', '+age'])
    expect(table(schema, 'Fox').color).toBe('#ff8800')
    expect(schema.groups).toEqual([
      expect.objectContaining({
        name: 'Animais',
        tableKeys: [tableKey(null, 'Animal'), tableKey(null, 'Duck')]
      })
    ])
    expect(schema.notes.map((n) => n.content)).toEqual(['Livre'])
  })

  it('reports lines it cannot read and unclosed classes', () => {
    const result = compileSource('classDiagram\n  ??? what\n  class A {\n    +x')
    expect(result.schema).toBeNull()
    expect(result.diagnostics.map((d) => d.range.start.line)).toEqual([2, 3])
  })

  it('refuses other Mermaid diagrams with a clear message', () => {
    const result = compileSource('sequenceDiagram\n  A->>B: hi')
    expect(result.schema).toBeNull()
    expect(result.diagnostics[0]?.message).toContain('classDiagram')
  })

  it('compiles the bundled template', () => {
    const source = readFileSync(
      new URL('../../templates/class-diagram.mmd', import.meta.url),
      'utf8'
    )
    const schema = compile(source)
    expect(schema.tables).toHaveLength(6)
    expect(schema.relations).toHaveLength(5)
  })
})

describe('parseMember', () => {
  it('keeps names without a type', () => {
    expect(parseMember('PENDENTE')).toMatchObject({ name: 'PENDENTE', type: '', action: false })
    expect(parseMember('#run()')).toMatchObject({ name: '#run()', type: '', action: true })
  })
})
