/**
 * Rules reference: an Obsidian vault on the server, read-only. Documents are
 * addressed by their vault path without `.md` (`5) Gameplay/Combat`); the
 * server renders them to HTML, so the client never parses Markdown.
 */

export type RulesDocSummary = {
  /** Vault path without `.md`; stable, used as the tab key. */
  path: string
  title: string
  /** Display folder chain, ordering prefixes removed (`['Characters', 'Class']`). */
  folders: string[]
  aliases: string[]
  gmOnly: boolean
}

export type RulesIndex = {
  /** False when no vault is installed for the campaign's system. */
  available: boolean
  systemName: string
  docs: RulesDocSummary[]
}

export type RulesHeading = { level: number; text: string; slug: string }

export type RulesDoc = RulesDocSummary & {
  /**
   * Sanitised HTML. Links to other documents are `<a data-rule-path data-rule-heading>`,
   * images are `<img data-rule-image>` that the client fetches with its credentials.
   */
  html: string
  headings: RulesHeading[]
}

export type RulesSearchHit = {
  path: string
  title: string
  folders: string[]
  /** The best matching section, when the match is under a heading. */
  heading: RulesHeading | null
  /** Plain text around the first match. */
  snippet: string
}

export type RulesSearchResult = { query: string; hits: RulesSearchHit[] }
