import type { ChatMessage, Member, RollResult } from '@vtt/shared'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { sendIntent } from '../app/socket'
import { useDice } from '../dice/state'
import { RollLine } from './DiceTray'
import { useT } from '../i18n'

type Entry =
  | { kind: 'chat'; at: number; message: ChatMessage }
  | { kind: 'roll'; at: number; roll: RollResult }

/**
 * The session log: chat and rolls in one stream, oldest first. Players can
 * whisper to the GM; the GM sees whispers marked as such. Rolls show "rolling…"
 * until their dice land, like the dice tray.
 */
export function ChatPanel({
  chat,
  rolls,
  members,
  isGm,
  sessionId,
}: {
  chat: ChatMessage[]
  rolls: RollResult[]
  members: Record<string, Member>
  isGm: boolean
  sessionId: string
}) {
  const t = useT()
  const revealed = useDice((state) => state.revealed)
  const [body, setBody] = useState('')
  const [whisper, setWhisper] = useState(false)
  const list = useRef<HTMLOListElement | null>(null)

  const entries = useMemo<Entry[]>(
    () =>
      [
        ...chat.map((message): Entry => ({ kind: 'chat', at: message.at, message })),
        ...rolls.map((roll): Entry => ({ kind: 'roll', at: roll.at, roll })),
      ]
        .sort((a, b) => a.at - b.at)
        .slice(-120),
    [chat, rolls],
  )

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight })
  }, [entries.length])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const text = body.trim()
    if (!text) return
    if (sendIntent('chat:send', { body: text, whisper: !isGm && whisper })) setBody('')
  }

  return (
    <section className="sidebar-section chat-panel" data-testid="chat-panel">
      <div className="row">
        <p className="sidebar-title grow">{t('chat.log')}</p>
        {isGm && (
          <a
            className="btn btn-ghost btn-sm"
            href={`/api/sessions/${sessionId}/recap`}
            download
            data-testid="recap-download"
            title={t('chat.recapTitle')}
          >
            {t('chat.recap')}
          </a>
        )}
      </div>
      <ol className="chat-list" ref={list} data-testid="chat-list" aria-live="polite">
        {entries.length === 0 && <li className="muted small">{t('chat.empty')}</li>}
        {entries.map((entry) =>
          entry.kind === 'chat' ? (
            <li
              key={entry.message.id}
              className={`chat-line${entry.message.whisper ? ' whisper' : ''}`}
              data-testid="chat-line"
            >
              <span
                className="member-dot"
                style={{ background: members[entry.message.memberId]?.color ?? '#888' }}
                aria-hidden="true"
              />
              <strong>{members[entry.message.memberId]?.displayName ?? t('chat.someone')}</strong>
              {entry.message.whisper && <span className="roll-secret">{t('chat.toGm')}</span>}
              <span className="chat-body">{entry.message.body}</span>
            </li>
          ) : (
            <li key={entry.roll.id} className="chat-line roll">
              <RollLine
                roll={entry.roll}
                members={members}
                revealed={Boolean(revealed[entry.roll.id])}
              />
            </li>
          ),
        )}
      </ol>
      <form className="dice-form" onSubmit={submit}>
        <input
          value={body}
          onChange={(event) => setBody(event.target.value)}
          placeholder={whisper ? t('chat.whisperPlaceholder') : t('chat.placeholder')}
          maxLength={500}
          aria-label={t('chat.message')}
          data-testid="chat-input"
        />
        <button type="submit" className="btn btn-primary btn-sm" data-testid="chat-send">
          {t('chat.send')}
        </button>
      </form>
      {!isGm && (
        <label className="check">
          <input
            type="checkbox"
            checked={whisper}
            onChange={(event) => setWhisper(event.target.checked)}
            data-testid="chat-whisper"
          />
          {t('chat.whisper')}
        </label>
      )}
    </section>
  )
}
