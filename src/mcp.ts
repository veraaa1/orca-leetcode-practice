import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'

const MCP_PACKAGE = '@jinzcdev/leetcode-mcp-server@1.5.1'
const PROTOCOL_VERSION = '2025-06-18'

interface RpcResponse {
  id?: number
  result?: unknown
  error?: { code?: number; message?: string }
}

interface McpToolResult {
  content?: Array<{ type?: string; text?: string }>
  isError?: boolean
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (reason: Error) => void
  timer: NodeJS.Timeout
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class LeetCodeMcpClient {
  private readonly session: string
  private child: ChildProcessWithoutNullStreams | null = null
  private buffer = ''
  private stderr = ''
  private nextId = 1
  private pending = new Map<number, PendingRequest>()
  private closed = false

  constructor(session: string) {
    this.session = session
  }

  get usable(): boolean {
    return Boolean(this.child && !this.closed && !this.child.killed)
  }

  async connect(): Promise<void> {
    const command = process.env.LEETCODE_MCP_NPX || (process.platform === 'win32' ? 'npx.cmd' : 'npx')
    const child = spawn(command, ['-y', MCP_PACKAGE, '--site', 'cn'], {
      env: { ...process.env, LEETCODE_SITE: 'cn', LEETCODE_SESSION: this.session },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
    this.child = child
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => this.onData(chunk))
    child.stderr.on('data', (chunk: string) => {
      this.stderr = `${this.stderr}${chunk}`.slice(-12_000)
    })
    child.on('error', (error) => this.onExit(`无法启动 LeetCode MCP：${error.message}`))
    child.on('exit', (code, signal) => {
      this.onExit(`LeetCode MCP 已退出（${code ?? signal ?? '未知状态'}）${this.stderr ? `：${this.stderr.trim().split(/\r?\n/).slice(-3).join(' ')}` : ''}`)
    })

    await this.request(
      'initialize',
      {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'orca-leetcode-practice', version: '2.0.0' }
      },
      35_000
    )
    this.notify('notifications/initialized', {})
  }

  private onData(chunk: string): void {
    this.buffer += chunk
    while (this.buffer.includes('\n')) {
      const newline = this.buffer.indexOf('\n')
      const line = this.buffer.slice(0, newline).trim()
      this.buffer = this.buffer.slice(newline + 1)
      if (!line) continue
      let message: RpcResponse
      try {
        message = JSON.parse(line) as RpcResponse
      } catch {
        continue
      }
      if (typeof message.id !== 'number') continue
      const pending = this.pending.get(message.id)
      if (!pending) continue
      this.pending.delete(message.id)
      clearTimeout(pending.timer)
      if (message.error) pending.reject(new Error(message.error.message || 'MCP 请求失败'))
      else pending.resolve(message.result)
    }
  }

  private onExit(message: string): void {
    if (this.closed && !this.pending.size) return
    this.closed = true
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new Error(message))
    }
    this.pending.clear()
  }

  private send(message: Record<string, unknown>): void {
    if (!this.child || this.closed || this.child.killed) throw new Error('LeetCode MCP 当前不可用')
    this.child.stdin.write(`${JSON.stringify(message)}\n`)
  }

  private notify(method: string, params: Record<string, unknown>): void {
    this.send({ jsonrpc: '2.0', method, params })
  }

  private request(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    let id: number
    try {
      id = this.nextId++
      this.send({ jsonrpc: '2.0', id, method, params })
    } catch (error) {
      return Promise.reject(new Error(errorMessage(error)))
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`LeetCode MCP 请求超时（${method}）`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
    })
  }

  async callTool(name: string, args: Record<string, unknown>, timeoutMs = 30_000): Promise<unknown> {
    const response = (await this.request('tools/call', { name, arguments: args }, timeoutMs)) as McpToolResult
    const text = (response.content || [])
      .filter((item) => item.type === 'text' && typeof item.text === 'string')
      .map((item) => item.text || '')
      .join('\n')
    if (!text) throw new Error(`LeetCode MCP 工具 ${name} 没有返回内容`)
    let payload: unknown
    try {
      payload = JSON.parse(text)
    } catch {
      if (response.isError) throw new Error(text)
      return text
    }
    if (response.isError || (payload && typeof payload === 'object' && 'error' in payload)) {
      const record = payload as { error?: unknown; message?: unknown }
      throw new Error(String(record.message || record.error || `LeetCode MCP 工具 ${name} 失败`))
    }
    return payload
  }

  close(): void {
    this.closed = true
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new Error('LeetCode MCP 已断开'))
    }
    this.pending.clear()
    if (this.child && !this.child.killed) this.child.kill('SIGTERM')
    this.child = null
  }
}
