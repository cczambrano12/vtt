import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import {
  createCampaign,
  deleteCampaign,
  getAuth,
  listCampaigns,
  login,
  logout,
  setup,
  type ApiError,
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

  const mutation = useMutation({
    mutationFn: () => login(password),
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
        <ErrorNote error={mutation.error} />
        <button className="btn btn-primary" type="submit" disabled={mutation.isPending}>
          {mutation.isPending ? 'Unlocking…' : 'Unlock'}
        </button>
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
    </div>
  )
}
