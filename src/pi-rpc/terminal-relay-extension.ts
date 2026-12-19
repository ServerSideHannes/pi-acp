// Loaded by pi itself (`pi -e`), built as its own file, so it imports nothing from pi-acp.

/**
 * An extension that keeps a tool call's command running after the tool returned (Ocean's
 * bash-background) emits its later output and exit on this pi event bus channel, and marks the
 * tool result with `details._backgroundTerminal: true`. This relay hands them to pi-acp, which
 * streams them into the tool call's terminal in Zed.
 */
export const TERMINAL_CHANNEL = 'pi-acp:terminal'
/** pi has no extension-to-client message, so the relay rides on `setWidget`: one JSON event per line. */
export const TERMINAL_WIDGET_KEY = 'pi-acp:terminal'

export type TerminalEvent =
  | { toolCallId: string; data: string }
  | { toolCallId: string; exit: { code: number | null; signal: string | null } }

type Ui = { setWidget(key: string, lines: string[] | undefined): void }
type ExtensionApi = {
  events: { on(channel: string, handler: (data: unknown) => void): unknown }
  on(event: 'session_start', handler: (event: unknown, ctx: { ui: Ui }) => void): void
}

const FLUSH_MS = 100
// Per terminal and flush. A job that floods its terminal shows the tail; the agent reads the full log.
const MAX_FLUSH_CHARS = 64 * 1024

function isTerminalEvent(value: unknown): value is TerminalEvent {
  const e = value as Partial<{ toolCallId: unknown; data: unknown; exit: unknown }> | null
  return (
    typeof e?.toolCallId === 'string' && (typeof e.data === 'string' || (typeof e.exit === 'object' && e.exit !== null))
  )
}

export function createTerminalBatcher(send: (lines: string[]) => void, flushMs = FLUSH_MS) {
  const queue: TerminalEvent[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = () => {
    if (timer) clearTimeout(timer)
    timer = undefined
    if (!queue.length) return
    const lines = queue.splice(0).map(e => {
      if (!('data' in e) || e.data.length <= MAX_FLUSH_CHARS) return JSON.stringify(e)
      const skipped = e.data.length - MAX_FLUSH_CHARS
      return JSON.stringify({ ...e, data: `\n[… ${skipped} characters skipped …]\n${e.data.slice(-MAX_FLUSH_CHARS)}` })
    })
    send(lines)
  }
  return {
    push(event: TerminalEvent) {
      const last = queue.at(-1)
      if ('data' in event && last && 'data' in last && last.toolCallId === event.toolCallId) last.data += event.data
      else queue.push({ ...event })
      if ('exit' in event) flush()
      else timer ??= setTimeout(flush, flushMs)
    },
    flush
  }
}

export default function terminalRelay(pi: ExtensionApi): void {
  let ui: Ui | undefined
  const batcher = createTerminalBatcher(lines => ui?.setWidget(TERMINAL_WIDGET_KEY, lines))
  pi.on('session_start', (_event, ctx) => {
    ui = ctx.ui
  })
  pi.events.on(TERMINAL_CHANNEL, data => {
    if (isTerminalEvent(data)) batcher.push(data)
  })
}
