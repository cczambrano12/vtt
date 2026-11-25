import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import {
  createCampaign,
  disableTotp,
  enableTotp,
  getTotp,
  importCampaign,
  setupTotp,
  deleteCampaign,
  getAuth,
  listCampaigns,
  login,
  logout,
  setup,
  ApiError,
} from '../app/api'
import { Link } from '../app/router'
import { useT } from '../i18n'
import { ErrorNote, Field, Loading } from '../ui/common'

export function Home() {
  const t = useT()
  const auth = useQuery({ queryKey: ['auth'], queryFn: getAuth, retry: 0 })

  if (auth.isPending) return <Loading label={t('home.checking')} />
  if (auth.isError) {
    return (
      <div className="page narrow">
        <h1>{t('home.dark')}</h1>
        <ErrorNote error={auth.error} />
        <button className="btn" type="button" onClick={() => void auth.refetch()}>
          {t('home.retry')}
        </button>
      </div>
    )
  }

  if (auth.data.setupRequired) return <SetupCard />
  if (!auth.data.user) return <LoginCard />
  return <Dashboard name={auth.data.user.name} />
}

function SetupCard() {
  const t = useT()
  const queryClient = useQueryClient()
  const [name, setName] = useState(() => t('setup.defaultName'))
  const [password, setPassword] = useState('')

  const mutation = useMutation({
    mutationFn: () => setup({ name: name.trim(), password }),
    onSuccess: (data) => {
      queryClient.setQueryData(['auth'], data)
      void queryClient.invalidateQueries({ queryKey: ['campaigns'] })
    },
  })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    mutation.mutate()
  }

  return (
    <div className="page narrow">
      <div className="hero">
        <span className="hero-mark" aria-hidden="true">
          ◆
        </span>
        <h1>{t('setup.title')}</h1>
        <p className="lede">{t('setup.lede')}</p>
      </div>

      <form className="panel" onSubmit={submit}>
        <Field label={t('setup.gmName')}>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={40}
            required
            autoComplete="username"
          />
        </Field>
        <Field label={t('auth.password')} hint={t('setup.passwordHint')}>
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            minLength={10}
            required
            autoComplete="new-password"
          />
        </Field>
        <ErrorNote error={mutation.error} />
        <button className="btn btn-primary" type="submit" disabled={mutation.isPending}>
          {mutation.isPending ? t('setup.creating') : t('setup.submit')}
        </button>
      </form>
    </div>
  )
}

function LoginCard() {
  const t = useT()
  const queryClient = useQueryClient()
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [useRecovery, setUseRecovery] = useState(false)
  const [needsCode, setNeedsCode] = useState(false)

  const mutation = useMutation({
    mutationFn: () =>
      login(
        password,
        needsCode
          ? useRecovery
            ? { recoveryCode: code.trim() }
            : { code: code.trim() }
          : undefined,
      ),
    onError: (error) => {
      // The password was right; the server wants the second factor.
      if (error instanceof ApiError && error.code === 'totp_required') setNeedsCode(true)
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['auth'], data)
      void queryClient.invalidateQueries({ queryKey: ['campaigns'] })
    },
  })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    mutation.mutate()
  }

  return (
    <div className="page narrow">
      <div className="hero">
        <span className="hero-mark" aria-hidden="true">
          ◆
        </span>
        <h1>{t('login.title')}</h1>
        <p className="lede">{t('login.lede')}</p>
      </div>

      <form className="panel" onSubmit={submit}>
        <Field label={t('auth.password')}>
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
            autoFocus
            autoComplete="current-password"
          />
        </Field>
        {needsCode && (
          <Field
            label={useRecovery ? t('login.recoveryCode') : t('login.authCode')}
            hint={useRecovery ? t('login.recoveryHint') : undefined}
          >
            <input
              value={code}
              onChange={(event) => setCode(event.target.value)}
              inputMode={useRecovery ? 'text' : 'numeric'}
              autoComplete="one-time-code"
              autoFocus
              required
              data-testid="login-code"
            />
          </Field>
        )}
        {mutation.error instanceof ApiError && mutation.error.code === 'totp_required' ? null : (
          <ErrorNote error={mutation.error} />
        )}
        <button className="btn btn-primary" type="submit" disabled={mutation.isPending}>
          {mutation.isPending ? t('login.unlocking') : t('login.unlock')}
        </button>
        {needsCode && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setUseRecovery((value) => !value)
              setCode('')
            }}
          >
            {useRecovery ? t('login.useApp') : t('login.useRecovery')}
          </button>
        )}
      </form>
    </div>
  )
}

function Dashboard({ name }: { name: string }) {
  const t = useT()
  const queryClient = useQueryClient()
  const campaigns = useQuery({ queryKey: ['campaigns'], queryFn: listCampaigns })
  const [showForm, setShowForm] = useState(false)
  const [campaignName, setCampaignName] = useState('')
  const [description, setDescription] = useState('')

  const create = useMutation({
    mutationFn: () =>
      createCampaign({ name: campaignName.trim(), description: description.trim() }),
    onSuccess: () => {
      setCampaignName('')
      setDescription('')
      setShowForm(false)
      void queryClient.invalidateQueries({ queryKey: ['campaigns'] })
    },
  })

  const importing = useMutation({
    mutationFn: (file: File) => importCampaign(file),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['campaigns'] }),
  })

  const remove = useMutation({
    mutationFn: (id: string) => deleteCampaign(id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['campaigns'] }),
  })

  const signOut = useMutation({
    mutationFn: logout,
    onSuccess: () => {
      queryClient.setQueryData(['auth'], { setupRequired: false, user: null })
      queryClient.clear()
    },
  })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    create.mutate()
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="eyebrow">{t('dash.eyebrow')}</p>
          <h1>{t('dash.title', { name })}</h1>
        </div>
        <div className="row">
          <button className="btn btn-primary" type="button" onClick={() => setShowForm((v) => !v)}>
            {showForm ? t('common.cancel') : t('dash.new')}
          </button>
          <label className="btn btn-ghost" title={t('dash.importTitle')}>
            {importing.isPending ? t('dash.importing') : t('dash.import')}
            <input
              type="file"
              accept=".zip,application/zip"
              hidden
              disabled={importing.isPending}
              onChange={(event) => {
                const file = event.target.files?.[0]
                if (file) importing.mutate(file)
                event.target.value = ''
              }}
              data-testid="campaign-import"
            />
          </label>
          <button
            className="btn btn-ghost"
            type="button"
            onClick={() => signOut.mutate()}
            disabled={signOut.isPending}
          >
            {t('dash.signOut')}
          </button>
        </div>
      </header>

      {showForm && (
        <form className="panel" onSubmit={submit}>
          <Field label={t('dash.campaignName')}>
            <input
              value={campaignName}
              onChange={(event) => setCampaignName(event.target.value)}
              maxLength={120}
              placeholder={t('dash.campaignPlaceholder')}
              required
              autoFocus
            />
          </Field>
          <Field label={t('dash.description')} hint={t('dash.descriptionHint')}>
            <textarea
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              rows={2}
              maxLength={2000}
            />
          </Field>
          <ErrorNote error={create.error} />
          <button className="btn btn-primary" type="submit" disabled={create.isPending}>
            {create.isPending ? t('setup.creating') : t('dash.create')}
          </button>
        </form>
      )}

      <ErrorNote error={importing.error} />
      {importing.isSuccess && importing.data.campaign && (
        <p className="note" role="status" data-testid="import-done">
          {t('dash.imported', { name: importing.data.campaign.name })}
        </p>
      )}

      {campaigns.isPending && <Loading label={t('dash.loading')} />}
      {campaigns.isError && <ErrorNote error={campaigns.error} />}

      {campaigns.data?.campaigns.length === 0 && (
        <div className="empty">
          <p>{t('dash.empty')}</p>
          <p className="muted">{t('dash.emptyHint')}</p>
        </div>
      )}

      <div className="cards">
        {campaigns.data?.campaigns.map((campaign) => (
          <article className="card" key={campaign.id}>
            <Link href={`/campaigns/${campaign.id}`} className="card-main">
              <h2>{campaign.name}</h2>
              <p className="muted">{t('dash.scenes', { n: campaign.sceneCount })}</p>
              {campaign.description && <p className="card-desc">{campaign.description}</p>}
            </Link>
            <button
              className="btn btn-ghost btn-sm"
              type="button"
              onClick={() => {
                if (window.confirm(t('dash.confirmDelete', { name: campaign.name }))) {
                  remove.mutate(campaign.id)
                }
              }}
            >
              {t('common.delete')}
            </button>
          </article>
        ))}
      </div>

      {remove.isError && <ErrorNote error={remove.error as ApiError} />}

      <TwoFactorPanel />
    </div>
  )
}

/**
 * Two-factor sign-in: password to start, a first code to prove the app has the
 * secret, then ten recovery codes shown once.
 */
function TwoFactorPanel() {
  const t = useT()
  const queryClient = useQueryClient()
  const status = useQuery({ queryKey: ['totp'], queryFn: getTotp })
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [enrolment, setEnrolment] = useState<{ secret: string; otpauthUrl: string } | null>(null)
  const [codes, setCodes] = useState<string[] | null>(null)

  const done = () => {
    setPassword('')
    setCode('')
    void queryClient.invalidateQueries({ queryKey: ['totp'] })
  }
  const setup = useMutation({ mutationFn: () => setupTotp(password), onSuccess: setEnrolment })
  const enable = useMutation({
    mutationFn: () => enableTotp(code.trim()),
    onSuccess: (data) => {
      setCodes(data.recoveryCodes)
      setEnrolment(null)
      done()
    },
  })
  const disable = useMutation({
    mutationFn: () => disableTotp(password, code.trim()),
    onSuccess: done,
  })

  if (!status.data) return null
  const on = status.data.enabled

  return (
    <section className="panel two-factor" data-testid="two-factor">
      <h2>{t('totp.title', { on })}</h2>
      <p className="muted small">
        {on ? t('totp.onBody', { left: status.data.recoveryCodesLeft }) : t('totp.offBody')}
      </p>

      {codes && (
        <div className="note" role="status" data-testid="recovery-codes">
          <p>
            <strong>{t('totp.saveCodes')}</strong> {t('totp.saveCodesBody')}
          </p>
          <pre>{codes.join('\n')}</pre>
        </div>
      )}

      {!on && !enrolment && (
        <form
          className="row wrap"
          onSubmit={(event) => {
            event.preventDefault()
            setup.mutate()
          }}
        >
          <input
            type="password"
            placeholder={t('totp.yourPassword')}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
            required
            data-testid="totp-password"
          />
          <button className="btn" type="submit" disabled={setup.isPending}>
            {t('totp.turnOn')}
          </button>
        </form>
      )}

      {!on && enrolment && (
        <form
          className="stack-sm"
          onSubmit={(event) => {
            event.preventDefault()
            enable.mutate()
          }}
        >
          <p className="small">{t('totp.addKey')}</p>
          <code className="totp-secret" data-testid="totp-secret">
            {enrolment.secret}
          </code>
          <a className="small" href={enrolment.otpauthUrl}>
            {t('totp.openApp')}
          </a>
          <div className="row">
            <input
              inputMode="numeric"
              placeholder="123456"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              autoComplete="one-time-code"
              required
              data-testid="totp-code"
            />
            <button className="btn btn-primary" type="submit" disabled={enable.isPending}>
              {t('totp.confirm')}
            </button>
          </div>
        </form>
      )}

      {on && (
        <form
          className="row wrap"
          onSubmit={(event) => {
            event.preventDefault()
            disable.mutate()
          }}
        >
          <input
            type="password"
            placeholder={t('auth.password')}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
            required
          />
          <input
            inputMode="numeric"
            placeholder={t('totp.code')}
            value={code}
            onChange={(event) => setCode(event.target.value)}
            autoComplete="one-time-code"
            required
          />
          <button className="btn btn-ghost" type="submit" disabled={disable.isPending}>
            {t('totp.turnOff')}
          </button>
        </form>
      )}
      <ErrorNote error={setup.error ?? enable.error ?? disable.error} />
    </section>
  )
}
