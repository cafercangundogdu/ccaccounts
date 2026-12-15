export type Row = {
  node: string
  id?: string
  state: string
  kind: string
  account: string
  name: string
  cwd: string
  startedAt: number
}
export type Snapshot = { rows: Row[]; nodes: string[]; error: string; at: number }
export type Detail = { node: string; id: string; name: string; text: string; isStopping: boolean }

declare module 'claude-code' {
  interface PluginState {
    nodes: { snapshot: Shaped<Snapshot>; detail: Shaped<Detail | null> }
  }
}
