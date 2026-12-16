/** One trajectory for a maximal contiguous run of visible tool-call chat nodes. */

import type { CallLocation, ToolBlock } from './project.ts'
import { visibleToolRun } from './model.ts'

export interface RunMember {
  readonly key: string
  readonly root: ToolBlock
  readonly location: CallLocation
}

export interface ToolRun {
  readonly leader: boolean
  readonly members: readonly RunMember[]
}

export interface RootSnapNode {
  readonly kind?: string
  readonly visibility?: string
  readonly location?: {
    readonly kind?: string
    readonly turn?: { readonly turn?: number }
    readonly step?: { readonly step?: number }
  }
  readonly data?: { readonly root?: ToolBlock }
}

export interface RootSnap {
  readonly order: readonly string[]
  readonly nodes: { get(key: string): RootSnapNode | undefined }
}

export function locationOf(node: RootSnapNode | undefined): CallLocation {
  const location = node?.location
  if (location?.kind === 'step') return { turn: location.turn?.turn, step: location.step?.step }
  if (location?.kind === 'turn') return { turn: location.turn?.turn }
  return {}
}

/**
 * Find the contiguous tool-call run containing `key`. Nodes without a root are
 * omitted from the projection but do not break the chat-node run. A malformed
 * snapshot cannot even identify itself, so the caller renders its own node solo.
 */
export function toolRunFor(snap: RootSnap, key: string): ToolRun {
  if (!Array.isArray(snap?.order) || typeof snap.nodes?.get !== 'function') return { leader: true, members: [] }
  const visible: { key: string; kind: string; hidden: boolean }[] = []
  for (const id of snap.order) {
    const node = snap.nodes.get(id)
    if (!node?.kind || node.visibility === 'hidden') continue
    visible.push({ key: id, kind: node.kind, hidden: false })
  }
  const keys = visibleToolRun(visible, key)
  if (!keys) return { leader: true, members: [] }
  const members: RunMember[] = []
  for (const id of keys) {
    const node = snap.nodes.get(id)
    const root = node?.data?.root
    if (!root) continue
    members.push({ key: id, root, location: locationOf(node) })
  }
  return { leader: keys[0] === key, members }
}

export function toolRunEqual(left: ToolRun, right: ToolRun): boolean {
  if (left.leader !== right.leader || left.members.length !== right.members.length) return false
  return left.members.every((member, index) => {
    const other = right.members[index]
    return other !== undefined
      && member.key === other.key
      && member.root === other.root
      && member.location.turn === other.location.turn
      && member.location.step === other.location.step
  })
}
