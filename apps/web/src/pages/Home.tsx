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
import { ErrorNote, Field, Loading } from '../ui/common'

export function Home() {
  const auth = useQuery({ queryKey: ['auth'], queryFn: getAuth, retry: 0 })

  if (auth.isPending) return <Loading label="Checking the table…" />
  if (auth.isError) {
    return (
      <div className="page narrow">
        <h1>The table is dark</h1>
        <ErrorNote error={auth.error} />
        <button className="btn" type="button" onClick={() => void auth.refetch()}>
          Try again
        </button>
      </div>
    )
  }

  if (auth.data.setupRequired) return <SetupCard />
  if (!auth.data.user) return <LoginCard />
  return <Dashboard name={auth.data.user.name} />
}

function SetupCard() {
  const queryClient = useQueryClient()
  const [name, setName] = useState('Keeper')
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
        <h1>Set up your table</h1>
        <p className="lede">
          One password protects the GM screen. Players never need an account — they join with a
          link.
        </p>
      </div>

      <form className="panel" onSubmit={submit}>
        <Field label="GM name">
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={40}
            required
            autoComplete="username"
          />
        </Field>
        <Field label="Password" hint="At least 10 characters. Stored as a scrypt hash.">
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
          {mutation.isPending ? 'Creating…' : 'Create the table'}
        </button>
      </form>
    </div>
  )
}

function LoginCard() {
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
        <h1>Welcome back</h1>
        <p className="lede">Unlock the GM screen to open a campaign.</p>
      </div>

      <form className="panel" onSubmit={submit}>
        <Field label="Password">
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
            label={useRecovery ? 'Recovery code' : 'Authenticator code'}
            hint={
              useRecovery ? 'One of the codes you saved when turning two-factor on.' : undefined
            }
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
          {mutation.isPending ? 'Unlocking…' : 'Unlock'}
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
            {useRecovery ? 'Use the authenticator app' : 'Use a recovery code'}
          </button>
        )}
      </form>
    </div>
  )
}

function Dashboard({ name }: { name: string }) {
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
          <p className="eyebrow">Game master</p>
          <h1>{name}&rsquo;s campaigns</h1>
        </div>
        <div className="row">
          <button className="btn btn-primary" type="button" onClick={() => setShowForm((v) => !v)}>
            {showForm ? 'Cancel' : 'New campaign'}
          </button>
          <label className="btn btn-ghost" title="Import a .vtt.zip campaign export">
            {importing.isPending ? 'Importing…' : 'Import'}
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
            Sign out
          </button>
        </div>
      </header>

      {showForm && (
        <form className="panel" onSubmit={submit}>
          <Field label="Campaign name">
            <input
              value={campaignName}
              onChange={(event) => setCampaignName(event.target.value)}
              maxLength={120}
              placeholder="The Sunken Keep"
              required
              autoFocus
            />
          </Field>
          <Field label="Description" hint="Optional. Only the GM sees this.">
            <textarea
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              rows={2}
              maxLength={2000}
            />
          </Field>
          <ErrorNote error={create.error} />
          <button className="btn btn-primary" type="submit" disabled={create.isPending}>
            {create.isPending ? 'Creating…' : 'Create campaign'}
          </button>
        </form>
      )}

      <ErrorNote error={importing.error} />
      {importing.isSuccess && importing.data.campaign && (
        <p className="note" role="status" data-testid="import-done">
          Imported “{importing.data.campaign.name}”.
        </p>
      )}

      {campaigns.isPending && <Loading label="Loading campaigns…" />}
      {campaigns.isError && <ErrorNote error={campaigns.error} />}

      {campaigns.data?.campaigns.length === 0 && (
        <div className="empty">
          <p>No campaigns yet.</p>
          <p className="muted">Create one to get a map on the table.</p>
        </div>
      )}

      <div className="cards">
        {campaigns.data?.campaigns.map((campaign) => (
          <article className="card" key={campaign.id}>
            <Link href={`/campaigns/${campaign.id}`} className="card-main">
              <h2>{campaign.name}</h2>
              <p className="muted">
                {campaign.sceneCount} scene{campaign.sceneCount === 1 ? '' : 's'}
              </p>
              {campaign.description && <p className="card-desc">{campaign.description}</p>}
            </Link>
            <button
              className="btn btn-ghost btn-sm"
              type="button"
              onClick={() => {
                if (window.confirm(`Delete “${campaign.name}” and everything in it?`)) {
                  remove.mutate(campaign.id)
                }
              }}
            >
              Delete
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
      <h2>Two-factor sign-in {on ? '· on' : '· off'}</h2>
      <p className="muted small">
        {on
          ? `Signing in needs your password and a code from your authenticator app. ${status.data.recoveryCodesLeft} recovery code(s) left.`
          : 'Your table is on the internet: a code from an authenticator app (1Password, Aegis, Google Authenticator…) protects the GM login even if the password leaks.'}
      </p>

      {codes && (
        <div className="note" role="status" data-testid="recovery-codes">
          <p>
            <strong>Save these recovery codes now.</strong> Each works once if you lose your phone;
            they are not shown again.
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
            placeholder="Your password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
            required
            data-testid="totp-password"
          />
          <button className="btn" type="submit" disabled={setup.isPending}>
            Turn on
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
          <p className="small">
            Add this key to your authenticator app (or open the link on your phone), then enter the
            6-digit code it shows.
          </p>
          <code className="totp-secret" data-testid="totp-secret">
            {enrolment.secret}
          </code>
          <a className="small" href={enrolment.otpauthUrl}>
            Open in authenticator app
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
              Confirm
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
            placeholder="Password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
            required
          />
          <input
            inputMode="numeric"
            placeholder="Code"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            autoComplete="one-time-code"
            required
          />
          <button className="btn btn-ghost" type="submit" disabled={disable.isPending}>
            Turn off
          </button>
        </form>
      )}
      <ErrorNote error={setup.error ?? enable.error ?? disable.error} />
    </section>
  )
}
