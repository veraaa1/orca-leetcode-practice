export interface CatalogItem {
  id: string
  slug: string
  titleZh: string
  titleEn: string
  difficulty: 'Easy' | 'Medium' | 'Hard'
  group: string
  groupOrder: number
  order: number
  tags: string[]
}

export interface ProblemParam {
  name: string
  type: string
}

export interface ProblemMethod {
  name: string
  params: ProblemParam[]
  return: { type: string }
}

export interface ProblemMetadata {
  name?: string
  params?: ProblemParam[]
  return?: { type: string }
  classname?: string
  constructor?: ProblemMethod
  methods?: ProblemMethod[]
  systemdesign?: boolean
}

export interface LearningMaterial {
  explanation: string
  python: string
  javascript: string
  source: string
  origin?: 'ai-tutor' | 'leetcode'
  model?: string
  validation?: 'passed' | 'unavailable'
}
