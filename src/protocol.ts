import type { CatalogItem, LearningMaterial, ProblemMetadata } from './types'

export type Language = 'javascript' | 'python'
export type LoadSource = 'live' | 'cache' | 'offline'

export interface CatalogResponse {
  items: CatalogItem[]
  source: 'bundled' | 'live' | 'cache'
  fetchedAt: number | null
  notice?: string
}

export interface ProblemDetail {
  id: string
  slug: string
  titleZh: string
  titleEn: string
  difficulty: CatalogItem['difficulty']
  group: string
  tags: string[]
  statement: string
  hints: string[]
  starterJavascript: string
  starterPython: string
  metadata: ProblemMetadata
  learning: LearningMaterial
  sourceUrl: string
  loadedFrom: LoadSource
  notice?: string
}

export interface ProgressEntry {
  attempts: number
  passed: boolean
  passedCount: number
  total: number
  updatedAt: number
}

export interface AuthStatus {
  signedIn: boolean
  site: 'cn'
  username?: string
  avatar?: string
  expired?: boolean
  error?: string
  connectionState?: 'extension-connected' | 'waiting-cookie'
}

export interface TutorConfig {
  configured: boolean
  provider: 'deepseek' | 'openai' | 'custom'
  baseUrl: string
  model: string
  hasKey: boolean
}

export interface TutorResponse {
  configured: boolean
  material?: LearningMaterial
  model?: string
  cached?: boolean
}

export interface TutorSelectionResponse {
  explanation: string
  model: string
  cached: boolean
}

export interface RunCaseResult {
  index: number
  input: string
  expected?: unknown
  actual?: unknown
  passed: boolean
  error?: string
}

export interface RunResult {
  passed: boolean
  passedCount: number
  total: number
  durationMs: number
  cases: RunCaseResult[]
  stderr?: string
  message?: string
  judge: 'run' | 'submit'
  source: 'leetcode-online'
  runtime?: string
  memory?: string
  status?: string
}

export {}

declare module 'orca' {
  interface PluginRequests {
    'auth.status': { output: AuthStatus }
    'auth.save': { input: { session: string }; output: AuthStatus }
    'auth.begin': { output: { url: string; expiresAt: number } }
    'auth.wait': { output: AuthStatus }
    'auth.cancel': { output: { ok: true } }
    'auth.logout': { output: { ok: true } }
    'catalog.list': { output: CatalogResponse }
    'catalog.refresh': { output: CatalogResponse }
    'problem.get': { input: { slug: string }; output: ProblemDetail }
    'progress.list': { output: Record<string, ProgressEntry> }
    'tutor.config.get': { output: TutorConfig }
    'tutor.config.save': {
      input: { provider: TutorConfig['provider']; baseUrl: string; model: string; apiKey?: string }
      output: TutorConfig
    }
    'tutor.get': { input: { slug: string }; output: TutorResponse }
    'tutor.explainSelection': {
      input: { slug: string; selectedCode: string; contextCode: string; language: Language }
      output: TutorSelectionResponse
    }
    'practice.run': {
      input: { slug: string; language: Language; code: string }
      output: RunResult
    }
    'practice.submit': {
      input: { slug: string; language: Language; code: string }
      output: RunResult
    }
    'practice.prepareAutofill': {
      input: { slug: string; language: Language; code: string }
      output: { url: string; expiresAt: number }
    }
  }

  interface PluginPanelEvents {
    'progress.changed': { progress: Record<string, ProgressEntry> }
    'auth.changed': { status: AuthStatus }
  }
}
