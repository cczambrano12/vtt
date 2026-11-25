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
import { hasMessage, tKey, useT } from '../i18n'
import { ErrorNote, errorMessage, Field, Loading, timeLeft } from '../ui/common'

export function Join({ code }: { code: string }) {
  const t = useT()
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

  if (preview.isPending) return <Loading label={t('join.checking')} />

  if (preview.isError) {
    const code = preview.error instanceof ApiError ? preview.error.code : 'error'
    const key = `join.err.${code}`
    return (
      <div className="page narrow">
        <div className="hero">
          <span className="hero-mark" aria-hidden="true">
            ◆
          </span>
          <h1>{t('join.cannot')}</h1>
          <p className="lede">{hasMessage(key) ? tKey(key) : errorMessage(preview.error)}</p>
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
        <p className="eyebrow">{t('join.invitedTo')}</p>
        <h1>{data.campaignName}</h1>
        <p className="lede">
          {t('join.scene')} <strong>{data.sceneName}</strong>
        </p>
        <div className="row center wrap">
          <span className="tag">{t('join.timeLeft', { time: timeLeft(data.expiresAt) })}</span>
          <span className="tag">{t('join.seatsLeft', { n: data.remainingUses })}</span>
        </div>
      </div>

      <form className="panel" onSubmit={submit}>
        <Field label={t('join.nameLabel')} hint={t('join.nameHint')}>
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
          {join.isPending ? t('join.taking') : t('join.submit')}
        </button>
      </form>
    </div>
  )
}
