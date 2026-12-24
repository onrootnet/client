export type Settings = {
  viewer?: string
  subagents?: string[]
  pageSize: number
  messaging: { default: string; aliases: Record<string, string> }
  activity: string | null
  inbox: { event: string; tool: string } | null
}
export type Experience = {
  index: number
  type: 'action' | 'observation' | 'thought'
  content: any
  resolved?: unknown
  metadata: {
    timestamp: string; function?: string; source?: string; to?: string; failed?: boolean; rejected?: boolean
    author?: string; message?: string; asset?: {name: string; path: string}; redacted?: boolean; interrupted?: boolean
  }
}
export type Line = {
  id: number
  kind: 'thought' | 'action' | 'received' | 'detail' | 'error' | 'reward'
  text: string
  createdAt: string
  resolved?: boolean
  experience?: Experience | Conditioning
  author?: string
  asset?: string
  deliveries?: Record<string, 'saved' | 'delivered' | 'failed'>
}
export type ClientConfig = { address: string; settings: Settings; draft: string }
export type Conditioning = { index: number; reward: string; experiences: Experience[] }
export type AgentPage = { stream: Experience[]; attention: Experience[]; conditioning: Conditioning[] }
