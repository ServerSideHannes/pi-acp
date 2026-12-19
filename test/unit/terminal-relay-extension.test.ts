import test from 'node:test'
import assert from 'node:assert/strict'
import terminalRelay, {
  TERMINAL_CHANNEL,
  TERMINAL_WIDGET_KEY,
  createTerminalBatcher
} from '../../src/pi-rpc/terminal-relay-extension.js'

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

test('terminal relay: batches output per terminal and flushes at once on exit', async () => {
  const sent: string[][] = []
  const b = createTerminalBatcher(lines => sent.push(lines), 20)
  b.push({ toolCallId: 'a', data: 'one ' })
  b.push({ toolCallId: 'a', data: 'two' })
  b.push({ toolCallId: 'b', data: 'other' })
  await sleep(40)
  assert.deepEqual(sent, [
    [JSON.stringify({ toolCallId: 'a', data: 'one two' }), JSON.stringify({ toolCallId: 'b', data: 'other' })]
  ])

  b.push({ toolCallId: 'a', data: 'last' })
  b.push({ toolCallId: 'a', exit: { code: 0, signal: null } })
  assert.equal(sent.length, 2, 'exit flushes without waiting')
  assert.deepEqual(
    sent[1].map(l => JSON.parse(l)),
    [
      { toolCallId: 'a', data: 'last' },
      { toolCallId: 'a', exit: { code: 0, signal: null } }
    ]
  )
})

test('terminal relay: a flood keeps the tail and says what it skipped', () => {
  const sent: string[][] = []
  const b = createTerminalBatcher(lines => sent.push(lines))
  b.push({ toolCallId: 'a', data: 'x'.repeat(70 * 1024) + 'END' })
  b.flush()
  const data = JSON.parse(sent[0][0]).data as string
  assert.ok(data.endsWith('END'))
  assert.match(data, /\[… \d+ characters skipped …\]/)
  assert.ok(data.length < 66 * 1024)
})

test('terminal relay: forwards bus events through setWidget once a session started', async () => {
  const handlers = new Map<string, (data: unknown) => void>()
  let onStart: ((e: unknown, ctx: any) => void) | undefined
  const widgets: Array<[string, string[] | undefined]> = []
  terminalRelay({
    events: { on: (channel, h) => handlers.set(channel, h) },
    on: (_event, h) => (onStart = h)
  })
  onStart?.({}, { ui: { setWidget: (key: string, lines: string[] | undefined) => widgets.push([key, lines]) } })
  handlers.get(TERMINAL_CHANNEL)?.({ toolCallId: 'a', exit: { code: 1, signal: null } })
  handlers.get(TERMINAL_CHANNEL)?.({ nonsense: true })
  assert.deepEqual(widgets, [
    [TERMINAL_WIDGET_KEY, [JSON.stringify({ toolCallId: 'a', exit: { code: 1, signal: null } })]]
  ])
})
