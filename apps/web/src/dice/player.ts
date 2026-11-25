import { SYSTEMS, type DiceTheme, type RollResult } from '@vtt/shared'
import type { DiceOverlay } from './overlay'
import { useDice } from './state'

/**
 * Plays rolls as they arrive. The overlay (and three.js with it) is a dynamic
 * import, so it costs nothing until the first roll; it is created on demand
 * and disposes itself once the dice have rested.
 *
 * This module must not import `./geometry` or `./overlay` statically: that
 * would pull three.js into the initial bundle.
 */

/** Sizes that have a physical die (d100 is shown as two d10s). */
const PHYSICAL = new Set([4, 6, 8, 10, 12, 20, 100])

let overlay: DiceOverlay | null = null
let loading: Promise<typeof import('./overlay')> | null = null

const reducedMotion = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches

const allThemes = (): DiceTheme[] => Object.values(SYSTEMS).flatMap((system) => system.diceThemes)

/** The theme for an id, from any system; unknown ids fall back to the first. */
export function themeById(id: string): DiceTheme {
  const themes = allThemes()
  return themes.find((theme) => theme.id === id) ?? themes[0]!
}

/** Throws the dice for a roll; resolves once they have landed (or at once without motion). */
export async function playRoll(roll: RollResult): Promise<void> {
  const host = document.querySelector<HTMLElement>('.table-stage')
  if (!host || reducedMotion() || !roll.dice.some((die) => PHYSICAL.has(die.sides))) {
    return
  }
  try {
    loading ??= import('./overlay')
    const module = await loading
    overlay ??= new module.DiceOverlay(host, () => {
      overlay?.dispose()
      overlay = null
    })
    await overlay.play(roll, themeById(roll.theme))
    clack(Math.min(6, roll.dice.length))
  } catch (error) {
    // No WebGL, or the chunk failed to load: the result card still appears.
    console.warn('VTT dice: could not animate the roll', error)
  }
}

/** True while the 3D tray is mounted; used by tests to check it tears down. */
export const diceOverlayActive = (): boolean => overlay !== null

/* ---------------------------------- audio --------------------------------- */

// Browsers only allow audio after a user gesture, so the context is created on
// the first tap or click anywhere, never on load.
let audio: AudioContext | null = null
if (typeof window !== 'undefined') {
  window.addEventListener(
    'pointerdown',
    () => {
      try {
        audio ??= new AudioContext()
      } catch {
        audio = null
      }
    },
    { once: true, capture: true },
  )
}

/** A few short filtered-noise clicks: dice landing on wood. No audio files. */
function clack(count: number): void {
  if (!audio || !useDice.getState().sound || audio.state !== 'running') return
  const now = audio.currentTime
  for (let index = 0; index < count; index++) {
    const length = Math.floor(audio.sampleRate * 0.035)
    const buffer = audio.createBuffer(1, length, audio.sampleRate)
    const data = buffer.getChannelData(0)
    for (let sample = 0; sample < length; sample++) {
      data[sample] = (Math.random() * 2 - 1) * Math.pow(1 - sample / length, 3)
    }
    const source = audio.createBufferSource()
    source.buffer = buffer
    const filter = audio.createBiquadFilter()
    filter.type = 'bandpass'
    filter.frequency.value = 1800 + Math.random() * 1400
    const gain = audio.createGain()
    gain.gain.value = 0.25
    source.connect(filter).connect(gain).connect(audio.destination)
    source.start(now + index * 0.045 + Math.random() * 0.02)
  }
}
