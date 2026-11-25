/**
 * Image loading for the stage. Players have no cookie, so every request carries
 * the member token header; the GM's cookie rides along via `credentials`.
 */
export async function loadBitmap(url: string, memberToken?: string): Promise<ImageBitmap | null> {
  const headers: Record<string, string> = {}
  if (memberToken) headers['x-member-token'] = memberToken
  try {
    const response = await fetch(url, { credentials: 'include', headers })
    if (!response.ok) throw new Error(`image request failed (${response.status})`)
    const blob = await response.blob()
    return await createImageBitmap(blob)
  } catch (error) {
    console.warn('VTT stage: could not load image', url, error)
    return null
  }
}

/** Destroys a GPU resource, tolerating a context that is already gone. */
export function safeDestroy(resource: { destroy: (options?: boolean) => void }): void {
  try {
    resource.destroy(true)
  } catch {
    /* the GL context may already be gone */
  }
}
