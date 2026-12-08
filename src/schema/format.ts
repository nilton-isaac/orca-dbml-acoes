/** The languages the editor reads: DBML schemas and Mermaid class diagrams. */
export type SourceFormat = 'dbml' | 'mermaid-class' | 'mermaid-other'

const CLASS_DIAGRAM = /^classDiagram(?:-v2)?\b/
const OTHER_MERMAID =
  /^(?:graph|flowchart|sequenceDiagram|stateDiagram(?:-v2)?|erDiagram|journey|gantt|pie|gitGraph|mindmap|timeline|quadrantChart|requirementDiagram|C4\w*|sankey(?:-beta)?|xychart(?:-beta)?|block(?:-beta)?|architecture(?:-beta)?|packet(?:-beta)?|kanban|radar(?:-beta)?|treemap(?:-beta)?)\b/

/**
 * Orca never tells a custom editor the file's path, so the format is read from the text: Mermaid
 * starts with its diagram keyword, after an optional front matter block, directives and comments.
 */
export function detectFormat(source: string): SourceFormat {
  const line = firstMeaningfulLine(source)
  if (line === null) return 'dbml'
  if (CLASS_DIAGRAM.test(line)) return 'mermaid-class'
  if (OTHER_MERMAID.test(line)) return 'mermaid-other'
  return 'dbml'
}

function firstMeaningfulLine(source: string): string | null {
  const lines = source.replace(/^﻿/, '').split(/\r\n|\r|\n/)
  let index = 0
  while (index < lines.length && (lines[index] ?? '').trim() === '') index += 1
  if ((lines[index] ?? '').trim() === '---') {
    index += 1
    while (index < lines.length && (lines[index] ?? '').trim() !== '---') index += 1
    index += 1
  }
  for (; index < lines.length; index += 1) {
    const line = (lines[index] ?? '').trim()
    if (line === '' || line.startsWith('%%')) continue
    return line
  }
  return null
}
