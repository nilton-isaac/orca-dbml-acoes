import type { RelationEnd } from '../schema/model'
import { direction, type RouteEnd } from './routing'

export type MarkerShape = {
  readonly lines: string
  readonly circle: { readonly cx: number; readonly cy: number; readonly r: number } | null
  /** How a closed UML head is painted: hollow heads take the canvas color, filled ones the line's. */
  readonly fill?: 'canvas' | 'stroke'
  /** A multiplicity drawn beside the end. */
  readonly label?: { readonly text: string; readonly x: number; readonly y: number } | null
}

const SPREAD = 7
const CROW_LENGTH = 14
const BAR_OFFSET = 10
const CIRCLE_RADIUS = 4
const CIRCLE_GAP = 6

export function markerShape(
  end: RouteEnd,
  cardinality: Pick<RelationEnd, 'many' | 'optional' | 'head' | 'label'>
): MarkerShape {
  if (cardinality.head !== undefined) return umlMarker(end, cardinality.head, cardinality.label)
  const lines = cardinality.many ? crowFoot(end) : bar(end)
  if (!cardinality.optional) return { lines, circle: null }
  const reach = (cardinality.many ? CROW_LENGTH : BAR_OFFSET) + CIRCLE_GAP + CIRCLE_RADIUS
  return {
    lines,
    circle: { cx: end.point.x + direction(end.side) * reach, cy: end.point.y, r: CIRCLE_RADIUS }
  }
}

function crowFoot({ point, side }: RouteEnd): string {
  const tip = point.x + direction(side) * CROW_LENGTH
  return [
    `M ${tip} ${point.y} L ${point.x} ${point.y - SPREAD}`,
    `M ${tip} ${point.y} L ${point.x} ${point.y}`,
    `M ${tip} ${point.y} L ${point.x} ${point.y + SPREAD}`
  ].join(' ')
}

function bar({ point, side }: RouteEnd): string {
  const x = point.x + direction(side) * BAR_OFFSET
  return `M ${x} ${point.y - SPREAD} L ${x} ${point.y + SPREAD}`
}

const HEAD_LENGTH = 13
const HEAD_SPREAD = 7
const LOLLIPOP_RADIUS = 5
const LABEL_OFFSET_X = 18
const LABEL_OFFSET_Y = 10

function umlMarker(
  end: RouteEnd,
  head: NonNullable<RelationEnd['head']>,
  label: RelationEnd['label']
): MarkerShape {
  const { point, side } = end
  const dir = direction(side)
  const at = (distance: number) => point.x + dir * distance
  const text = label
    ? {
        text: label,
        x: at(LABEL_OFFSET_X + (head === 'none' ? 0 : HEAD_LENGTH)),
        y: point.y - LABEL_OFFSET_Y
      }
    : null
  const top = point.y - HEAD_SPREAD
  const bottom = point.y + HEAD_SPREAD
  switch (head) {
    case 'triangle':
      return {
        lines: `M ${point.x} ${point.y} L ${at(HEAD_LENGTH)} ${top} L ${at(HEAD_LENGTH)} ${bottom} Z`,
        circle: null,
        fill: 'canvas',
        label: text
      }
    case 'diamond':
    case 'diamond-filled': {
      const half = HEAD_LENGTH / 2 + 2
      const lines = [
        `M ${point.x} ${point.y}`,
        `L ${at(half)} ${point.y - 6}`,
        `L ${at(half * 2)} ${point.y}`,
        `L ${at(half)} ${point.y + 6} Z`
      ].join(' ')
      return { lines, circle: null, fill: head === 'diamond' ? 'canvas' : 'stroke', label: text }
    }
    case 'arrow':
      return {
        lines: `M ${at(HEAD_LENGTH)} ${top} L ${point.x} ${point.y} L ${at(HEAD_LENGTH)} ${bottom}`,
        circle: null,
        label: text
      }
    case 'lollipop':
      return {
        lines: '',
        circle: { cx: at(LOLLIPOP_RADIUS), cy: point.y, r: LOLLIPOP_RADIUS },
        label: text
      }
    case 'none':
      return { lines: '', circle: null, label: text }
  }
}
