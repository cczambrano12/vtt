import { useMutation, useQuery } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import {
  ApiError,
  getGuestKey,
  getJoinPreview,
  getStoredName,
  joinSession,
  setStoredName,
  storeMember,
} from '../app/api'
import { navigate } from '../app/router'
import { ErrorNote, Field, Loading, timeLeft } from '../ui/common'

const INVITE_ERRORS: Record<string, string> = {
  invite_not_found: 'That link is not valid. Ask the GM for a fresh one.',
  invite_expired: 'This invite has expired. Ask the GM to send a new link.',
  invite_revoked: 'The GM revoked this invite.',
  invite_full: 'This invite has reached its usage limit.',
  session_ended: 'The GM has ended this session.',
}

export function Join({ code }: { code: string }) {
  const preview = useQuery({
    queryKey: ['join', code],
    queryFn: () => getJoinPreview(code),
    retry: 0,
  })
  const [name, setName] = useState(getStoredName())

  const join = useMutation({
    mutationFn: () => joinSession(code, { displayName: name.trim(), guestKey: getGuestKey() }),
    onSuccess: (result) => {
      storeMember(result)
      setStoredName(result.member.displayName)
      navigate(`/s/${result.session.id}`)
    },
  })

  if (preview.isPending) return <Loading label="Checking your invitation…" />

  if (preview.isError) {
    const code = preview.error instanceof ApiError ? preview.error.code : 'error'
    return (
      <div className="page narrow">
        <div className="hero">
          <span className="hero-mark" aria-hidden="true">
            ◆
          </span>
          <h1>Cannot join this table</h1>
          <p className="lede">{INVITE_ERRORS[code] ?? preview.error.message}</p>
        </div>
      </div>
    )
  }

  const data = preview.data
  const submit = (event: FormEvent) => {
    event.preventDefault()
    join.mutate()
  }

  return (
    <div className="page narrow">
      <div className="hero">
        <span className="hero-mark" aria-hidden="true">
          ◆
        </span>
        <p className="eyebrow">You are invited to</p>
        <h1>{data.campaignName}</h1>
        <p className="lede">
          Scene: <strong>{data.sceneName}</strong>
        </p>
        <div className="row center wrap">
          <span className="tag">{timeLeft(data.expiresAt)} left</span>
          <span className="tag">
            {data.remainingUses} seat{data.remainingUses === 1 ? '' : 's'} left
          </span>
        </div>
      </div>

      <form className="panel" onSubmit={submit}>
        <Field
          label="Your name at the table"
          hint="Joining again on this device keeps the same seat and token."
        >
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={40}
            required
            autoFocus
            autoComplete="nickname"
            placeholder="Ara"
          />
        </Field>
        <ErrorNote error={join.error} />
        <button
          className="btn btn-primary btn-lg"
          type="submit"
          disabled={join.isPending || name.trim().length === 0}
        >
          {join.isPending ? 'Taking your seat…' : 'Join the table'}
        </button>
      </form>
    </div>
  )
}
