import type { RtcSignal, TurnResponse } from '@vtt/shared'
import { t } from '../i18n'
import type { TableSocket } from '../app/socket'
import { getTurn } from '../app/api'
import { useShare } from './state'

/**
 * Screen share (doc 02 §7): the GM sends one peer-to-peer stream per viewer
 * socket; the server only relays signalling. Constraints favour detail over
 * motion: maps and handouts are static, so 5–10 fps keeps the GM's upload at a
 * few Mbps for a whole table.
 *
 *   GM                           server                     viewer
 *   share:start ───────────────▶  share:state ─────────────▶ (shows "connecting")
 *               ◀──────────────── share:viewer {socketId}
 *   offer ──── rtc:signal ──────▶ relay ──── rtc:signal ───▶ answer
 *         ◀─── ICE both ways ────────────────────────────────▶ video
 */

/** Per-viewer ceiling; 5 viewers × 1.1 Mbps stays under the 6 Mbps budget. */
const MAX_BITRATE = 1_100_000
const MAX_FRAMERATE = 10
/** A viewer that has not connected by then gets the fallback message. */
const CONNECT_TIMEOUT_MS = 15_000

let socket: TableSocket | null = null
let memberToken: string | undefined
let iceServers: RTCIceServer[] | null = null

/* host */
let stream: MediaStream | null = null
const hostPeers = new Map<string, RTCPeerConnection>()
const hostQueues = new Map<string, RTCIceCandidateInit[]>()

/* viewer */
let viewerPeer: RTCPeerConnection | null = null
let viewerFrom: string | null = null
let viewerQueue: RTCIceCandidateInit[] = []
let viewerTimer: ReturnType<typeof setTimeout> | null = null

/** Wires the share handlers onto a fresh table socket. */
export function attachShare(next: TableSocket, token?: string): void {
  socket = next
  memberToken = token
  iceServers = null

  next.on('connect', () => {
    // A GM whose socket dropped mid-share announces it again; viewers get new offers.
    if (stream) next.emit('share:start', {})
  })

  next.on('share:state', ({ active, sharer }) => {
    useShare.getState().set({ active, sharer })
    if (!active) closeViewer('idle')
    else if (!stream && sharer !== next.id) {
      useShare.getState().set({ viewer: viewerPeer ? useShare.getState().viewer : 'connecting' })
    }
  })

  next.on('share:viewer', ({ socketId, memberId }) => {
    if (stream) void offerTo(socketId, memberId)
  })

  next.on('share:viewer-left', ({ socketId }) => closeHostPeer(socketId))

  next.on('rtc:signal', ({ from, data }) => {
    if (stream && hostPeers.has(from)) void onHostSignal(from, data)
    else void onViewerSignal(from, data)
  })

  next.on('disconnect', () => {
    // Peer connections may survive a signalling blip, but the server forgets
    // the share when the sharer's socket goes; start clean on reconnect.
    for (const id of [...hostPeers.keys()]) closeHostPeer(id)
    closeViewer('idle')
    useShare.getState().set({ active: false, sharer: null })
  })
}

/** Leaving the table: stop sending, stop watching, forget everything. */
export function detachShare(): void {
  stopShare()
  closeViewer('idle')
  socket = null
  useShare.getState().reset()
}

async function servers(): Promise<RTCIceServer[]> {
  if (iceServers) return iceServers
  try {
    const turn: TurnResponse = await getTurn(memberToken)
    // No public STUN fallback: no third-party services (NFR-6). On a LAN or
    // with port-forwarded TURN that is all a table needs.
    iceServers = turn.enabled ? (turn.iceServers as RTCIceServer[]) : []
  } catch {
    iceServers = []
  }
  return iceServers
}

function signal(to: string, data: RtcSignal): void {
  socket?.emit('rtc:signal', { to, data })
}

const candidateOf = (candidate: RTCIceCandidate | null): RtcSignal => ({
  type: 'ice',
  candidate: candidate
    ? {
        candidate: candidate.candidate,
        sdpMid: candidate.sdpMid,
        sdpMLineIndex: candidate.sdpMLineIndex,
      }
    : null,
})

/* ---------------------------------- host ---------------------------------- */

/** Asks the browser for a screen, window or tab, then shares it. Desktop only. */
export async function startShare(): Promise<void> {
  try {
    const display = await navigator.mediaDevices.getDisplayMedia({
      video: {
        width: { ideal: 1920, max: 1920 },
        height: { ideal: 1080, max: 1080 },
        frameRate: { ideal: 8, max: MAX_FRAMERATE },
      },
      audio: false,
    })
    startShareWithStream(display)
  } catch (error) {
    const denied = error instanceof DOMException && error.name === 'NotAllowedError'
    useShare.getState().set({
      hostError: denied ? null : t('share.captureFailed'),
    })
  }
}

/** Shares an existing stream (the picker's result, or a test canvas). */
export function startShareWithStream(display: MediaStream): void {
  stopShare()
  const track = display.getVideoTracks()[0]
  if (!track || !socket) return
  // Text and map detail matter more than smooth motion.
  track.contentHint = 'detail'
  // The browser's own "Stop sharing" button ends the track.
  track.addEventListener('ended', () => stopShare())
  stream = display
  useShare.getState().set({ hosting: true, paused: false, hostError: null, peers: {} })
  socket.emit('share:start', {})
}

export function stopShare(): void {
  const wasHosting = stream !== null
  for (const id of [...hostPeers.keys()]) closeHostPeer(id)
  stream?.getTracks().forEach((track) => track.stop())
  stream = null
  useShare.getState().set({ hosting: false, paused: false, peers: {} })
  if (wasHosting) socket?.emit('share:stop', {})
}

/**
 * Pausing keeps every connection up and stops sending frames: viewers keep
 * the last frame on screen, and resuming is instant (no renegotiation).
 */
export async function setSharePaused(paused: boolean): Promise<void> {
  const track = stream?.getVideoTracks()[0] ?? null
  for (const peer of hostPeers.values()) {
    for (const sender of peer.getSenders()) await sender.replaceTrack(paused ? null : track)
  }
  useShare.getState().set({ paused })
}

async function offerTo(socketId: string, memberId: string): Promise<void> {
  closeHostPeer(socketId)
  const track = stream?.getVideoTracks()[0]
  if (!stream || !track) return
  const peer = new RTCPeerConnection({ iceServers: await servers() })
  if (!stream) {
    peer.close()
    return
  }
  hostPeers.set(socketId, peer)
  useShare.getState().setPeer(socketId, memberId, 'connecting')

  const sender = peer.addTrack(track, stream)
  // A viewer who joins during a pause gets the connection now, frames on resume.
  if (useShare.getState().paused) await sender.replaceTrack(null)

  peer.onicecandidate = (event) => signal(socketId, candidateOf(event.candidate))
  peer.onconnectionstatechange = () => {
    const state = peer.connectionState
    if (hostPeers.get(socketId) !== peer) return
    const status =
      state === 'connected' ? 'connected' : state === 'failed' ? 'failed' : 'connecting'
    useShare.getState().setPeer(socketId, memberId, status)
  }

  const offer = await peer.createOffer()
  await peer.setLocalDescription(offer)
  signal(socketId, { type: 'offer', sdp: offer.sdp ?? '' })

  // Cap each viewer's stream so the GM's upload scales linearly and predictably.
  try {
    const parameters = sender.getParameters()
    parameters.encodings = (parameters.encodings?.length ? parameters.encodings : [{}]).map(
      (encoding) => ({ ...encoding, maxBitrate: MAX_BITRATE, maxFramerate: MAX_FRAMERATE }),
    )
    parameters.degradationPreference = 'maintain-resolution'
    await sender.setParameters(parameters)
  } catch {
    /* older browsers: the browser's own congestion control still applies */
  }
}

async function onHostSignal(from: string, data: RtcSignal): Promise<void> {
  const peer = hostPeers.get(from)
  if (!peer) return
  if (data.type === 'answer') {
    await peer.setRemoteDescription({ type: 'answer', sdp: data.sdp })
    for (const candidate of hostQueues.get(from) ?? []) await peer.addIceCandidate(candidate)
    hostQueues.delete(from)
  } else if (data.type === 'ice' && data.candidate) {
    if (peer.remoteDescription) await peer.addIceCandidate(data.candidate)
    else hostQueues.set(from, [...(hostQueues.get(from) ?? []), data.candidate])
  }
}

function closeHostPeer(socketId: string): void {
  hostPeers.get(socketId)?.close()
  hostPeers.delete(socketId)
  hostQueues.delete(socketId)
  useShare.getState().dropPeer(socketId)
}

/* --------------------------------- viewer --------------------------------- */

async function onViewerSignal(from: string, data: RtcSignal): Promise<void> {
  if (data.type === 'offer') {
    // A new offer (first one, or after the GM's reconnect) replaces the old peer.
    closeViewer('connecting')
    viewerFrom = from
    const peer = new RTCPeerConnection({ iceServers: await servers() })
    viewerPeer = peer
    peer.ontrack = (event) => {
      const incoming = event.streams[0] ?? new MediaStream([event.track])
      useShare.getState().set({ stream: incoming })
    }
    peer.onicecandidate = (event) => signal(from, candidateOf(event.candidate))
    peer.onconnectionstatechange = () => {
      if (viewerPeer !== peer) return
      if (peer.connectionState === 'connected') {
        if (viewerTimer) clearTimeout(viewerTimer)
        useShare.getState().set({ viewer: 'live' })
      } else if (peer.connectionState === 'failed') {
        useShare.getState().set({ viewer: 'failed' })
      }
    }
    viewerTimer = setTimeout(() => {
      if (viewerPeer === peer && peer.connectionState !== 'connected') {
        useShare.getState().set({ viewer: 'failed' })
      }
    }, CONNECT_TIMEOUT_MS)

    await peer.setRemoteDescription({ type: 'offer', sdp: data.sdp })
    for (const candidate of viewerQueue) await peer.addIceCandidate(candidate)
    viewerQueue = []
    const answer = await peer.createAnswer()
    await peer.setLocalDescription(answer)
    signal(from, { type: 'answer', sdp: answer.sdp ?? '' })
    return
  }
  if (data.type === 'ice' && data.candidate && from === viewerFrom) {
    if (viewerPeer?.remoteDescription) await viewerPeer.addIceCandidate(data.candidate)
    else viewerQueue.push(data.candidate)
  }
}

function closeViewer(next: 'idle' | 'connecting'): void {
  if (viewerTimer) clearTimeout(viewerTimer)
  viewerTimer = null
  viewerPeer?.close()
  viewerPeer = null
  viewerFrom = null
  viewerQueue = []
  useShare.getState().set({ viewer: next, stream: null })
}

/* ---------------------------------- stats --------------------------------- */

/** Numbers for the debug bridge and the E2E run. */
export async function shareStats(): Promise<{
  hosting: boolean
  peers: { socketId: string; state: string; bytesSent: number; framesEncoded: number }[]
  viewer: { state: string; framesDecoded: number; width: number; height: number } | null
}> {
  const peers = []
  for (const [socketId, peer] of hostPeers) {
    let bytesSent = 0
    let framesEncoded = 0
    const report = await peer.getStats()
    report.forEach((entry) => {
      if (entry.type === 'outbound-rtp' && entry.kind === 'video') {
        bytesSent += entry.bytesSent ?? 0
        framesEncoded += entry.framesEncoded ?? 0
      }
    })
    peers.push({ socketId, state: peer.connectionState, bytesSent, framesEncoded })
  }
  let viewer = null
  if (viewerPeer) {
    let framesDecoded = 0
    let width = 0
    let height = 0
    const report = await viewerPeer.getStats()
    report.forEach((entry) => {
      if (entry.type === 'inbound-rtp' && entry.kind === 'video') {
        framesDecoded = entry.framesDecoded ?? 0
        width = entry.frameWidth ?? 0
        height = entry.frameHeight ?? 0
      }
    })
    viewer = { state: viewerPeer.connectionState, framesDecoded, width, height }
  }
  return { hosting: stream !== null, peers, viewer }
}
