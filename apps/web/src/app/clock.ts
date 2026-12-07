/**
 * The server's clock, as best this client knows it. Light timers are stamped
 * in server time; a phone whose clock is a few minutes off must still dim a
 * torch at the right moment. Each snapshot carries the server's `now`.
 */
let offsetMs = 0

export function syncServerClock(serverNow: number | undefined): void {
  if (serverNow !== undefined) offsetMs = serverNow - Date.now()
}

export const serverNow = (): number => Date.now() + offsetMs
