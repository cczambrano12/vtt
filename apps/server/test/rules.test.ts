import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { RulesDoc, RulesIndex, RulesSearchResult } from '@vtt/shared'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestApp, samplePng, sessionCookie, type TestContext } from './helpers'

/**
 * A made-up vault in the shape of the real one (numbered folders, a GM-only
 * folder, plugin syntax). The real rules are licensed and never committed.
 */
async function writeVault(root: string): Promise<void> {
  const files: Record<string, string> = {
    '1) Intro/Basics.md': [
      '# Basics',
      '',
      'Read [[Combat#Critical Hit|crits]] and [[Combat]]. Also [[Brain Eater]] and [[Missing Note]].',
      '',
      'Roll `dice: 2d6` for ==luck==. %%hidden note%% <script>alert(1)</script>',
      '',
      'Also `dice: d6`, `dice: 2d6*5` and `dice: [[Combat]]^crit-table]]`.',
      '',
      '>[!summary] At a glance',
      '> Short and sharp.',
      '',
      '| Spell | Tier |',
      '| ----- | ---- |',
      '| [[Spark-Bolt\\|Spark Bolt]] | 1 |',
      '',
      'Jump to [[#Basics]]. ^block-id',
    ].join('\n'),
    '2) Gameplay/Combat.md': '## Critical Hit\nA natural 20 doubles the dice. See [[Armor]].\n',
    '2) Gameplay/Gear/Armor.md': 'Leather and chain.\n',
    '3) Magic/Armor/Armor.md': 'Enchanted plates.\n',
    '3) Magic/Spells/Spark-Bolt.md': [
      '---',
      'name: Spark-Bolt',
      'aliases:',
      '  - Spark Bolt',
      'tier: 1',
      'class:',
      '\t- Wizard',
      'tags:',
      '  - spell',
      '---',
      'A crackling bolt.',
    ].join('\n'),
    '3) Magic/Spells/Frost-Ray.md':
      '---\nname: Frost-Ray\naliases:\n  - Frost Ray\ntier: 2\nclass:\n  - Priest\ntags:\n  - spell\n---\nA cold ray.\n',
    '3) Magic/Spells/.md': '---\ntier: 1\n---\n<% tp.file.title %>\n',
    '3) Magic/Wizard Spells.md': [
      '```dataview',
      'TABLE WITHOUT ID',
      'link(file.name, name) AS Spell,',
      'tier AS Tier',
      'FROM #spell',
      'WHERE contains(class,"Wizard")',
      '```',
      '',
      '```dataview',
      'CALENDAR file.day',
      '```',
    ].join('\n'),
    '6) Game Master/Brain Eater.md': [
      '---',
      'aliases:',
      '  - Comecerebros',
      '---',
      '```statblock',
      'image: [[eater.png]]',
      'name: Brain Eater',
      'description: Tentacled horror.',
      'ac: 15',
      'hp: 30',
      'stats: [2,-1,1,4,2,3]',
      'traits:',
      '  - name: Mind Blast',
      '    desc: DC 15 INT or stunned.',
      '%%reactions:',
      '  - <none>%%',
      '```',
    ].join('\n'),
    '6) Game Master/Templated.md': '# [[<% tp.file.title %>]]\n',
  }
  for (const [file, body] of Object.entries(files)) {
    const full = path.join(root, file)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, body)
  }
  mkdirSync(path.join(root, '6) Game Master/img'), { recursive: true })
  writeFileSync(path.join(root, '6) Game Master/img/eater.png'), await samplePng(8, 8))
}

describe('Rules reference', () => {
  let ctx: TestContext
  let app: FastifyInstance
  let contentDir = ''
  let cookie = ''
  let campaignId = ''
  let otherCampaignId = ''
  let player = ''

  const get = (url: string, as: { cookie?: string; token?: string } = { cookie }) =>
    app.inject({
      method: 'GET',
      url,
      headers: {
        ...(as.cookie ? { cookie: as.cookie } : {}),
        ...(as.token ? { 'x-member-token': as.token } : {}),
      },
    })
  const base = () => `/api/campaigns/${campaignId}/rules`
  const doc = async (docPath: string, as?: { cookie?: string; token?: string }) =>
    (await get(`${base()}/doc?path=${encodeURIComponent(docPath)}`, as)).json() as RulesDoc
  const search = async (q: string, as?: { cookie?: string; token?: string }) =>
    (await get(`${base()}/search?q=${encodeURIComponent(q)}`, as)).json() as RulesSearchResult

  beforeAll(async () => {
    contentDir = mkdtempSync(path.join(tmpdir(), 'vtt-rules-'))
    await writeVault(path.join(contentDir, 'systems', 'shadowdark', 'rules'))
    process.env.CONTENT_DIR = contentDir
    ctx = await createTestApp()
    app = ctx.app
    cookie = sessionCookie(
      await app.inject({
        method: 'POST',
        url: '/api/auth/setup',
        payload: { name: 'Keeper', password: 'rules reference test password' },
      }),
    )
    const post = (url: string, payload: object) =>
      app.inject({ method: 'POST', url, headers: { cookie }, payload })
    campaignId = (await post('/api/campaigns', { name: 'Shadows', description: '' })).json()
      .campaign.id
    otherCampaignId = (await post('/api/campaigns', { name: 'Other', description: '' })).json()
      .campaign.id
    const scene = (await post(`/api/campaigns/${campaignId}/scenes`, { name: 'Crypt' })).json()
      .scene
    const created = (
      await post(`/api/campaigns/${campaignId}/sessions`, {
        sceneId: scene.id,
        ttlHours: 24,
        maxUses: 5,
      })
    ).json()
    player = (
      await app.inject({
        method: 'POST',
        url: `/api/join/${created.invite.code}`,
        payload: { displayName: 'Ara', guestKey: 'guest-rules-ara' },
      })
    ).json().memberToken
  })

  afterAll(async () => {
    await ctx.cleanup()
    rmSync(contentDir, { recursive: true, force: true })
  })

  it('lists every document for the GM, minus templates', async () => {
    const index = (await get(base())).json() as RulesIndex
    expect(index).toMatchObject({ available: true, systemName: 'Shadowdark RPG' })
    const paths = index.docs.map((entry) => entry.path)
    expect(paths).toContain('6) Game Master/Brain Eater')
    expect(paths.some((entry) => entry.endsWith('/') || entry.includes('Templated'))).toBe(false)
    const spark = index.docs.find((entry) => entry.path === '3) Magic/Spells/Spark-Bolt')
    // Tab-indented frontmatter still parses; the alias spells the title.
    expect(spark).toMatchObject({
      title: 'Spark Bolt',
      folders: ['Magic', 'Spells'],
      gmOnly: false,
    })
  })

  it('hides GM-only folders from players, as if they did not exist', async () => {
    const index = (await get(base(), { token: player })).json() as RulesIndex
    expect(index.docs.some((entry) => entry.gmOnly)).toBe(false)
    expect(index.docs.map((entry) => entry.path)).toContain('1) Intro/Basics')

    const hidden = await get(
      `${base()}/doc?path=${encodeURIComponent('6) Game Master/Brain Eater')}`,
      {
        token: player,
      },
    )
    expect(hidden.statusCode).toBe(404)
    const image = `${base()}/image?path=${encodeURIComponent('6) Game Master/img/eater.png')}`
    expect((await get(image, { token: player })).statusCode).toBe(404)
    const shown = await get(image)
    expect(shown.statusCode).toBe(200)
    expect(shown.headers['content-type']).toBe('image/png')

    expect((await search('comecerebros')).hits.map((hit) => hit.path)).toEqual([
      '6) Game Master/Brain Eater',
    ])
    expect((await search('comecerebros', { token: player })).hits).toEqual([])
  })

  it('refuses strangers, other campaigns, and paths outside the index', async () => {
    expect((await get(base(), {})).statusCode).toBe(401)
    expect(
      (await get(`/api/campaigns/${otherCampaignId}/rules`, { token: player })).statusCode,
    ).toBe(403)
    expect(
      (await get(`${base()}/doc?path=${encodeURIComponent('../../../.env')}`)).statusCode,
    ).toBe(404)
    expect(
      (await get(`${base()}/image?path=${encodeURIComponent('../rules/1) Intro/Basics.md')}`))
        .statusCode,
    ).toBe(404)
  })

  it('renders Obsidian syntax into links, callouts and safe HTML', async () => {
    const { html, headings } = await doc('1) Intro/Basics')
    expect(html).toContain(
      'data-rule-path="2) Gameplay/Combat" data-rule-heading="critical-hit">crits</a>',
    )
    expect(html).toContain('data-rule-path="6) Game Master/Brain Eater"')
    expect(html).toContain('<span class="rule-link unresolved">Missing Note</span>')
    expect(html).toContain('data-rule-path="3) Magic/Spells/Spark-Bolt">Spark Bolt</a>')
    expect(html).toContain('<span class="rule-dice" data-dice="2d6">2d6</span>')
    // Normalised for the roller; formulas the table can't roll stay display-only.
    expect(html).toContain('<span class="rule-dice" data-dice="1d6">d6</span>')
    expect(html).toContain('<span class="rule-dice">2d6*5</span>')
    // Table rolls link to their note until tables can be rolled.
    expect(html).toContain('data-rule-path="2) Gameplay/Combat">Combat</a>.')
    expect(html).toContain('<mark>luck</mark>')
    expect(html).toContain('<blockquote class="callout callout-summary">')
    expect(html).toContain('<p class="callout-title">At a glance</p>')
    expect(html).toContain('&lt;script&gt;')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('hidden note')
    expect(html).not.toContain('^block-id')
    expect(headings).toEqual([{ level: 1, text: 'Basics', slug: 'basics' }])

    // The same link, read by a player: plain text, no path to the GM folder.
    const forPlayer = await doc('1) Intro/Basics', { token: player })
    expect(forPlayer.html).toContain('<span class="rule-link unresolved">Brain Eater</span>')
    expect(forPlayer.html).not.toContain('Game Master')
  })

  it('resolves colliding names to the nearest note', async () => {
    expect((await doc('2) Gameplay/Combat')).html).toContain(
      'data-rule-path="2) Gameplay/Gear/Armor"',
    )
  })

  it('evaluates the Dataview subset and declines the rest', async () => {
    const { html } = await doc('3) Magic/Wizard Spells')
    expect(html).toContain('<th>Spell</th><th>Tier</th>')
    expect(html).toContain(
      'data-rule-path="3) Magic/Spells/Spark-Bolt">Spark Bolt</a></td><td>1</td>',
    )
    expect(html).not.toContain('Frost')
    expect(html).toContain('Dataview query not supported here')
  })

  it('draws statblocks as stat cards', async () => {
    const { html } = await doc('6) Game Master/Brain Eater')
    expect(html).toContain('<p class="statblock-name">Brain Eater</p>')
    expect(html).toContain('data-rule-image="6) Game Master/img/eater.png"')
    expect(html).toContain('<span><b>AC</b> 15</span>')
    expect(html).toContain('<span><b>I</b> +4</span>')
    expect(html).toContain('<b>Mind Blast.</b> DC 15 INT or stunned.')
    expect(html).not.toContain('reactions')
  })

  it('finds documents by title first, and lands on the matching section', async () => {
    const result = await search('critical')
    expect(result.hits[0]).toMatchObject({
      path: '2) Gameplay/Combat',
      heading: { text: 'Critical Hit', slug: 'critical-hit' },
    })
    expect(result.hits[0]!.snippet).toContain('natural 20')
    expect((await search('spark bolt')).hits[0]!.title).toBe('Spark Bolt')
  })
})
