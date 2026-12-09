import { keepPreviousData, useQuery } from '@tanstack/react-query'
import type { RulesDoc, RulesDocSummary, RulesSearchResult } from '@vtt/shared'
import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { getRulesDoc, getRulesIndex, rulesImageUrl, searchRules } from '../app/api'
import { useT } from '../i18n'
import { ErrorNote } from '../ui/common'
import { type RulesTab, useCampaignRules, useRules } from './store'

/**
 * The rules reference: a side panel with an index tab (search and browse) and
 * one tab per open document. Links inside a document open their target in a
 * new tab; Ctrl/⌘-click or middle-click opens it without leaving the current one.
 */

type Reader = { campaignId: string; memberToken?: string }

export function useRulesIndex({ campaignId, memberToken }: Reader, enabled = true) {
  return useQuery({
    queryKey: ['rules-index', campaignId, memberToken ? 'player' : 'gm'],
    queryFn: () => getRulesIndex(campaignId, memberToken),
    staleTime: 5 * 60_000,
    retry: 0,
    enabled,
  })
}

export type RollDice = (
  formula: string,
  label: string,
  table?: { path: string; id: string },
) => void

export type RulesPanelProps = Reader & {
  onClose: () => void
  /**
   * Rolls a dice chip (`2d6`) on the table, labelled with the document it came
   * from, or a random table (`table`; the server picks the label and the row).
   * Without it (no live table) chips are display-only.
   */
  onRollDice?: RollDice
  /** `table`: inside the table stage. `page`: fixed over a regular page. */
  variant: 'table' | 'page'
}

export function RulesPanel({
  campaignId,
  memberToken,
  onClose,
  onRollDice,
  variant,
}: RulesPanelProps) {
  const t = useT()
  const reader = { campaignId, memberToken }
  const index = useRulesIndex(reader)
  const { tabs, active } = useCampaignRules(campaignId)
  const width = useRules((state) => state.width)
  const { activate, close, closeAll } = useRules.getState()
  const byPath = useMemo(
    () => new Map((index.data?.docs ?? []).map((doc) => [doc.path, doc])),
    [index.data],
  )

  // Keep the active tab in view in a crowded tab strip.
  const stripRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    stripRef.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, tabs.length])

  return (
    <aside
      className={`rules-panel rules-${variant}`}
      style={{ width }}
      aria-label={t('rules.toggleTitle')}
      onKeyDown={(event) => {
        // Keys pressed while reading stay here: arrow keys must not move tokens.
        event.stopPropagation()
        if (event.key === 'Escape' && !event.defaultPrevented) onClose()
      }}
      data-testid="rules-panel"
    >
      <header className="rules-head">
        <p className="eyebrow">{t('rules.title', { system: index.data?.systemName ?? '…' })}</p>
        <div className="row">
          {tabs.length > 1 && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => closeAll(campaignId)}
              title={t('rules.closeAll')}
            >
              {t('rules.closeAll')}
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onClose}
            aria-label={t('rules.close')}
            title={t('rules.close')}
            data-testid="rules-close"
          >
            ✕
          </button>
        </div>
      </header>

      <div className="rules-tabs" role="tablist" aria-label={t('rules.tabs')} ref={stripRef}>
        <button
          type="button"
          role="tab"
          aria-selected={active === null}
          className={`rules-tab rules-tab-index${active === null ? ' active' : ''}`}
          onClick={() => activate(campaignId, null)}
          data-testid="rules-tab-index"
        >
          ⌕ {t('rules.index')}
        </button>
        {tabs.map((tab) => {
          const title = byPath.get(tab.path)?.title ?? tab.path.split('/').pop() ?? tab.path
          const selected = tab.id === active
          return (
            <div
              key={tab.id}
              role="tab"
              aria-selected={selected}
              tabIndex={0}
              className={`rules-tab${selected ? ' active' : ''}`}
              title={byPath.get(tab.path)?.folders.concat(title).join(' › ') ?? title}
              onClick={() => activate(campaignId, tab.id)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') activate(campaignId, tab.id)
              }}
              onAuxClick={(event) => {
                if (event.button === 1) {
                  event.preventDefault()
                  close(campaignId, tab.id)
                }
              }}
              data-testid="rules-tab"
            >
              <span className="rules-tab-label">{title}</span>
              <button
                type="button"
                className="rules-tab-close"
                aria-label={t('rules.closeTab')}
                title={t('rules.closeTab')}
                onClick={(event) => {
                  event.stopPropagation()
                  close(campaignId, tab.id)
                }}
              >
                ×
              </button>
            </div>
          )
        })}
      </div>

      <div className="rules-body">
        {index.isError ? (
          <div className="rules-pad">
            <ErrorNote error={index.error} />
          </div>
        ) : (
          <>
            <RulesIndexView
              reader={reader}
              docs={index.data?.docs ?? []}
              hidden={active !== null}
            />
            {tabs.map((tab) => (
              <RulesDocView
                key={tab.id}
                reader={reader}
                tab={tab}
                hidden={tab.id !== active}
                onRollDice={onRollDice}
              />
            ))}
          </>
        )}
      </div>

      <ResizeHandle />
    </aside>
  )
}

/* --------------------------------- links --------------------------------- */

/** Opens a rules link from a click: new tab, or a background tab with a modifier or the middle button. */
function openFromEvent(
  campaignId: string,
  event: ReactMouseEvent,
  path: string,
  heading: string | null,
) {
  event.preventDefault()
  const background = event.metaKey || event.ctrlKey || event.button === 1
  useRules.getState().open(campaignId, path, { heading, background })
}

/* --------------------------------- index --------------------------------- */

function RulesIndexView({
  reader,
  docs,
  hidden,
}: {
  reader: Reader
  docs: RulesDocSummary[]
  hidden: boolean
}) {
  const t = useT()
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(query.trim()), 180)
    return () => window.clearTimeout(timer)
  }, [query])

  useEffect(() => {
    if (!hidden) inputRef.current?.focus({ preventScroll: true })
  }, [hidden])

  const search = useQuery({
    queryKey: ['rules-search', reader.campaignId, reader.memberToken ? 'player' : 'gm', debounced],
    queryFn: () => searchRules(reader.campaignId, debounced, reader.memberToken),
    enabled: debounced.length >= 2,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  })

  const searching = debounced.length >= 2

  return (
    <div className="rules-view rules-index" hidden={hidden}>
      <div className="rules-search">
        <input
          ref={inputRef}
          type="search"
          value={query}
          placeholder={t('rules.search')}
          aria-label={t('rules.search')}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            // Escape clears the search first, then (unhandled) closes the panel.
            if (event.key === 'Escape' && query) {
              event.preventDefault()
              setQuery('')
            }
          }}
          data-testid="rules-search"
        />
        <p className="muted small">
          {searching
            ? search.isFetching && !search.data
              ? t('rules.searching')
              : t('rules.results', { n: search.data?.hits.length ?? 0 })
            : t('rules.docs', { n: docs.length })}
        </p>
      </div>

      {searching ? (
        <SearchResults
          reader={reader}
          query={debounced}
          result={search.data}
          error={search.error}
        />
      ) : (
        <>
          <p className="muted small rules-pad">{t('rules.hint')}</p>
          <RulesTree reader={reader} docs={docs} />
        </>
      )}
    </div>
  )
}

function SearchResults({
  reader,
  query,
  result,
  error,
}: {
  reader: Reader
  query: string
  result: RulesSearchResult | undefined
  error: unknown
}) {
  const t = useT()
  if (error) {
    return (
      <div className="rules-pad">
        <ErrorNote error={error} />
      </div>
    )
  }
  if (!result) return null
  if (result.hits.length === 0) {
    return <p className="muted rules-pad">{t('rules.noResults', { query })}</p>
  }
  return (
    <ul className="rules-results" data-testid="rules-results">
      {result.hits.map((hit) => (
        <li key={hit.path}>
          <a
            href="#"
            className="rules-result"
            onClick={(event) =>
              openFromEvent(reader.campaignId, event, hit.path, hit.heading?.slug ?? null)
            }
            onAuxClick={(event) => {
              if (event.button === 1)
                openFromEvent(reader.campaignId, event, hit.path, hit.heading?.slug ?? null)
            }}
          >
            <span className="rules-result-title">
              {hit.title}
              {hit.heading && hit.heading.text !== hit.title && (
                <span className="rules-result-heading"> › {hit.heading.text}</span>
              )}
            </span>
            <span className="rules-result-path">{hit.folders.join(' › ')}</span>
            <span className="rules-result-snippet">{hit.snippet}</span>
          </a>
        </li>
      ))}
    </ul>
  )
}

type TreeNode = { name: string; docs: RulesDocSummary[]; children: Map<string, TreeNode> }

function buildTree(docs: RulesDocSummary[]): TreeNode {
  const root: TreeNode = { name: '', docs: [], children: new Map() }
  for (const doc of docs) {
    let node = root
    for (const folder of doc.folders) {
      let child = node.children.get(folder)
      if (!child) {
        child = { name: folder, docs: [], children: new Map() }
        node.children.set(folder, child)
      }
      node = child
    }
    node.docs.push(doc)
  }
  return root
}

function RulesTree({ reader, docs }: { reader: Reader; docs: RulesDocSummary[] }) {
  const tree = useMemo(() => buildTree(docs), [docs])
  return (
    <div className="rules-tree" data-testid="rules-tree">
      <TreeLevel reader={reader} node={tree} depth={0} />
    </div>
  )
}

const allDocs = (node: TreeNode): RulesDocSummary[] =>
  node.docs.concat(...[...node.children.values()].map(allDocs))

function TreeLevel({ reader, node, depth }: { reader: Reader; node: TreeNode; depth: number }) {
  const t = useT()
  // A folder's own note (`Ancestry/Ancestry`) leads its folder.
  const docs = [...node.docs].sort(
    (a, b) => Number(b.title === node.name) - Number(a.title === node.name),
  )
  return (
    <ul className="rules-tree-level">
      {docs.map((doc) => (
        <li key={doc.path}>
          <a
            href="#"
            className={`rules-tree-doc${doc.title === node.name ? ' folder-note' : ''}`}
            onClick={(event) => openFromEvent(reader.campaignId, event, doc.path, null)}
            onAuxClick={(event) => {
              if (event.button === 1) openFromEvent(reader.campaignId, event, doc.path, null)
            }}
          >
            {doc.title}
          </a>
        </li>
      ))}
      {[...node.children.values()].map((child) => (
        <li key={child.name}>
          <details>
            <summary>
              <span>{child.name}</span>
              {depth === 0 && allDocs(child).every((doc) => doc.gmOnly) && (
                <span className="rules-gm-badge">{t('rules.gmOnly')}</span>
              )}
            </summary>
            <TreeLevel reader={reader} node={child} depth={depth + 1} />
          </details>
        </li>
      ))}
    </ul>
  )
}

/* ------------------------------- documents ------------------------------- */

/** Rules images need the reader's credentials, so they arrive as blob URLs. */
const imageCache = new Map<string, Promise<string | null>>()

function loadImage(reader: Reader, path: string): Promise<string | null> {
  const key = `${reader.campaignId}:${path}`
  let pending = imageCache.get(key)
  if (!pending) {
    pending = fetch(rulesImageUrl(reader.campaignId, path), {
      credentials: 'include',
      headers: reader.memberToken ? { 'x-member-token': reader.memberToken } : undefined,
    })
      .then(async (response) => (response.ok ? URL.createObjectURL(await response.blob()) : null))
      .catch(() => null)
    imageCache.set(key, pending)
    void pending.then((url) => {
      if (!url) imageCache.delete(key)
    })
  }
  return pending
}

/**
 * What a chip's roll is for: the row's entry when the chip sits in a table row
 * that starts with a link (a spell list), else the document's title.
 */
function rollLabel(chip: HTMLElement, title: string): string {
  const first = chip.closest('tr')?.querySelector('td')
  const entry = first && !first.contains(chip) ? first.querySelector('a.rule-link') : null
  return (entry?.textContent?.trim() || title).slice(0, 60)
}

function RulesDocView({
  reader,
  tab,
  hidden,
  onRollDice,
}: {
  reader: Reader
  tab: RulesTab
  hidden: boolean
  onRollDice?: RollDice
}) {
  const t = useT()
  const scrollRef = useRef<HTMLDivElement>(null)
  const articleRef = useRef<HTMLElement>(null)
  const doc = useQuery({
    queryKey: ['rules-doc', reader.campaignId, reader.memberToken ? 'player' : 'gm', tab.path],
    queryFn: () => getRulesDoc(reader.campaignId, tab.path, reader.memberToken),
    staleTime: 5 * 60_000,
    retry: 0,
  })
  const html = doc.data?.html

  // Images: swap each placeholder's source in once it has loaded.
  useEffect(() => {
    const article = articleRef.current
    if (!article || !html) return
    let live = true
    for (const img of article.querySelectorAll<HTMLImageElement>('img[data-rule-image]')) {
      const path = img.dataset.ruleImage
      if (!path) continue
      void loadImage(reader, path).then((url) => {
        if (live && url) img.src = url
        else if (live) img.classList.add('broken')
      })
    }
    return () => {
      live = false
    }
  }, [html, reader.campaignId, reader.memberToken])

  // Dice chips the server could parse become buttons, when there is a table to roll on.
  const canRoll = Boolean(onRollDice)
  useEffect(() => {
    const article = articleRef.current
    if (!article || !html) return
    for (const chip of article.querySelectorAll<HTMLElement>('.rule-dice[data-dice]')) {
      chip.classList.toggle('rollable', canRoll)
      if (canRoll) {
        chip.setAttribute('role', 'button')
        chip.tabIndex = 0
        chip.title = chip.dataset.rollTable
          ? t('rules.rollTable', { formula: chip.dataset.dice! })
          : t('rules.roll', { formula: chip.dataset.dice! })
      } else {
        chip.removeAttribute('role')
        chip.removeAttribute('tabindex')
        chip.removeAttribute('title')
      }
    }
  }, [html, canRoll, t])

  const rollChip = (target: EventTarget) => {
    const chip = (target as HTMLElement).closest<HTMLElement>('.rule-dice.rollable')
    if (!chip || !onRollDice || !doc.data) return false
    const tableId = chip.dataset.rollTable
    if (tableId) {
      onRollDice(chip.dataset.dice!, '', { path: chip.dataset.rollPath ?? tab.path, id: tableId })
    } else {
      onRollDice(chip.dataset.dice!, rollLabel(chip, doc.data.title))
    }
    chip.classList.remove('rolled')
    void chip.offsetWidth
    chip.classList.add('rolled')
    return true
  }

  // Land on the requested heading once per (re)open; switching back to a tab
  // keeps wherever the reader had scrolled to.
  const landed = useRef('')
  useEffect(() => {
    const scroller = scrollRef.current
    const article = articleRef.current
    if (!scroller || !article || !html || hidden) return
    const request = `${tab.nonce}:${tab.heading ?? ''}`
    if (landed.current === request) return
    landed.current = request
    if (!tab.heading) {
      if (tab.nonce > 0) scroller.scrollTo({ top: 0 })
      return
    }
    const target =
      article.querySelector<HTMLElement>(`[data-heading="${CSS.escape(tab.heading)}"]`) ??
      article.querySelector<HTMLElement>(`[data-heading^="${CSS.escape(tab.heading)}"]`)
    if (!target) return
    const bar = scroller.querySelector<HTMLElement>('.rules-docbar')?.offsetHeight ?? 0
    scroller.scrollTo({ top: target.offsetTop - bar - 8 })
    target.classList.remove('rules-flash')
    void target.offsetWidth
    target.classList.add('rules-flash')
  }, [html, tab.heading, tab.nonce, hidden])

  const onClick = (event: ReactMouseEvent<HTMLElement>) => {
    if (rollChip(event.target)) return
    const anchor = (event.target as HTMLElement).closest<HTMLAnchorElement>('a[data-rule-path]')
    if (anchor) {
      const path = anchor.dataset.rulePath!
      const heading = anchor.dataset.ruleHeading ?? null
      if (path === tab.path) {
        // A link within this document scrolls here instead of opening a copy.
        event.preventDefault()
        useRules.getState().land(reader.campaignId, tab.id, heading)
        return
      }
      openFromEvent(reader.campaignId, event, path, heading)
      return
    }
    // Plain `href="#"` placeholders (unresolved links) must not jump the page.
    const empty = (event.target as HTMLElement).closest('a[href="#"]')
    if (empty) event.preventDefault()
  }

  return (
    <div className="rules-view rules-doc-view" hidden={hidden} ref={scrollRef}>
      {doc.isPending && <p className="muted rules-pad">{t('rules.loading')}</p>}
      {doc.isError && (
        <div className="rules-pad">
          <p className="muted">{t('rules.gone')}</p>
          <ErrorNote error={doc.error} />
        </div>
      )}
      {doc.data && (
        <>
          <DocBar
            doc={doc.data}
            onJump={(slug) => useRules.getState().land(reader.campaignId, tab.id, slug)}
          />
          <article
            ref={articleRef}
            className="rules-doc"
            onClick={onClick}
            onKeyDown={(event) => {
              if ((event.key === 'Enter' || event.key === ' ') && rollChip(event.target)) {
                event.preventDefault()
              }
            }}
            onAuxClick={(event) => {
              const anchor = (event.target as HTMLElement).closest<HTMLAnchorElement>(
                'a[data-rule-path]',
              )
              if (anchor && event.button === 1) {
                openFromEvent(
                  reader.campaignId,
                  event,
                  anchor.dataset.rulePath!,
                  anchor.dataset.ruleHeading ?? null,
                )
              }
            }}
            // Rendered and escaped by the server (apps/server/src/rules/markdown.ts).
            dangerouslySetInnerHTML={{ __html: doc.data.html }}
            data-testid="rules-doc"
          />
        </>
      )}
    </div>
  )
}

function DocBar({ doc, onJump }: { doc: RulesDoc; onJump: (slug: string | null) => void }) {
  const t = useT()
  // Sections worth a menu: more than a couple, without the page title itself.
  const headings = doc.headings.filter((heading, index) => !(index === 0 && heading.level === 1))
  return (
    <div className="rules-docbar">
      <span className="rules-crumbs" title={doc.folders.concat(doc.title).join(' › ')}>
        {doc.folders.join(' › ')}
        {doc.gmOnly && <span className="rules-gm-badge">{t('rules.gmOnly')}</span>}
      </span>
      {headings.length > 2 && (
        <select
          aria-label={t('rules.sections')}
          value=""
          onChange={(event) => onJump(event.target.value === '__top' ? null : event.target.value)}
        >
          <option value="" disabled>
            {t('rules.sections')}
          </option>
          <option value="__top">↑ {t('rules.top')}</option>
          {headings.map((heading) => (
            <option key={heading.slug} value={heading.slug}>
              {' '.repeat(Math.max(0, heading.level - 2))}
              {heading.text}
            </option>
          ))}
        </select>
      )}
    </div>
  )
}

/* --------------------------------- resize -------------------------------- */

function ResizeHandle() {
  const t = useT()
  const start = useRef<{ x: number; width: number } | null>(null)

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    start.current = { x: event.clientX, width: useRules.getState().width }
  }
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!start.current) return
    useRules.getState().setWidth(start.current.width + event.clientX - start.current.x)
  }
  const onPointerUp = () => {
    start.current = null
  }

  return (
    <div
      className="rules-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label={t('rules.resize')}
      title={t('rules.resize')}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    />
  )
}
