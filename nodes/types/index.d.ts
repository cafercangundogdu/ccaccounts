export type Info = {
  model?: string | null
  branch?: string | null
  at?: string | null
  tokens?: number | null
  tool?: string | null
  text?: string | null
  prompt?: string | null
}
export type Row = {
  node: string
  /** Set on background agents: what attach, stop and logs take. */
  id?: string
  session: string
  state: string
  kind: string
  account: string
  name: string
  cwd: string
  startedAt: number
  info: Info
}
export type Node = { name: string; account: string; dir: string }
export type Snapshot = { rows: Row[]; nodes: Node[]; error: string; at: number }
export type View =
  | { kind: 'list' }
  | { kind: 'new'; node: string }
  | { kind: 'agent'; row: Row; text: string; isStopping: boolean }

declare module 'claude-code' {
  interface PluginState {
    nodes: { snapshot: Shaped<Snapshot>; view: Shaped<View>; model: string; note: string }
  }
}
