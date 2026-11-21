export type Health = {
  ok: boolean
  db: string
  version: string
  startedAt: number
  uptimeSeconds: number
  now: number
}

export async function getHealth(): Promise<Health> {
  const response = await fetch('/api/health', { headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`Health check failed (${response.status})`)
  return (await response.json()) as Health
}
