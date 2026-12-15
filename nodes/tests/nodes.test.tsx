import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'nodes', component: 'Pane', requestId: 'nodes',
  props: { title: 'Nodes', isFocused: true, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const
const ROWS = [
  { node: 'local', name: 'here', status: 'busy', kind: 'interactive', account: 'shared', cwd: '/h', startedAt: 1 },
  { node: 'office', id: 'abc12345', name: 'tests', state: 'blocked', kind: 'background', account: 'work', cwd: '/w', startedAt: 2 },
]

test('lists nodes, opens logs, stops only on the second press, starts an agent', async ($, on) => {
  const ran: string[][] = []
  const agents: string[] = []
  on('process.run', (_, e) => {
    const argv = [...e.argv]
    ran.push(argv)
    const stdout = argv[0] === 'sh' ? 'office\n' : argv[2] === 'agents' ? JSON.stringify(ROWS) : argv[2] === 'logs' ? '> hi\nall done' : ''
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('command.register', () => ({ value: { command: 'nodes' } }))
  on('agent.register', (_, e) => { agents.push(e.name); return { value: { agent: `nodes:${e.name}` } } })
  on('clock.every', () => ({ deny: 'no timers in this test' }))
  on('clock.now', () => ({ value: 5 }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: { listing: 'peers' } }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(agents).toEqual(['office'])
  const listed = await $.tool.call({ tool: 'ListAgents' })
  expect(listed.context?.join('\n')).toContain('office abc12345 blocked')

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /here/ })).toBeDefined()
  await ui.input({ key: 'run-office', text: 'fix -- the "tests"' })
  expect(ran.some(a => a[2] === 'run' && a[3] === 'office' && a.at(-1) === 'fix -- the "tests"')).toBe(true)
  await ui.press({ key: 'office-abc12345' })
  expect(await ui.find({ type: 'Text', text: /all done/ })).toBeDefined()
  await ui.press({ key: 'stop' })
  expect(ran.some(a => a[2] === 'stop')).toBe(false)
  await ui.press({ key: 'stop' })
  expect(ran.some(a => a[2] === 'stop' && a[4] === 'abc12345')).toBe(true)
  await ui.unmount()
})
