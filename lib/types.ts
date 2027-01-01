export type Settings = {
  viewer?: string
  subagents?: string[]
  pageSize: number
  messaging: { default: string; aliases: Record<string, string> }
  inbox: { event: string; tool: string } | null
}
export type Experience = {
  index: number
  type: 'action' | 'observation' | 'thought'
  content: any
  resolved?: unknown
  metadata: {
    timestamp: string; function?: string; source?: string; from?: string; event?: string; to?: string; failed?: boolean; rejected?: boolean
    deliveredTo?: string; via?: string[]
    author?: string; message?: string; asset?: {name: string; path: string}; redacted?: boolean; interrupted?: boolean
  }
}
export type Line = {
  id: number
  kind: 'thought' | 'action' | 'sent' | 'received' | 'detail' | 'error'
  text: string
  createdAt: string
  resolved?: boolean
  author?: string
  recipient?: string
  receiptSource?: number
  asset?: string
  deliveries?: Record<string, 'saved' | 'delivered' | 'failed'>
}
export type ClientConfig = { address: string; settings: Settings; draft: string }
export type AgentPage = { type: 'natural' | 'artificial'; live?: Experience; stream: Experience[]; attention: Experience[] }
