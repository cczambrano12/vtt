import { m } from './core'

export const rules = {
  'rules.toggle': m('Rules', 'Reglas'),
  'rules.toggleTitle': m('Rules reference', 'Referencia de reglas'),
  'rules.title': m(
    (p: { system: string }) => `Rules · ${p.system}`,
    (p) => `Reglas · ${p.system}`,
  ),
  'rules.close': m('Close rules', 'Cerrar reglas'),
  'rules.index': m('Index', 'Índice'),
  'rules.tabs': m('Open documents', 'Documentos abiertos'),
  'rules.closeTab': m('Close tab', 'Cerrar pestaña'),
  'rules.closeAll': m('Close all tabs', 'Cerrar todas las pestañas'),
  'rules.search': m('Search the rules', 'Buscar en las reglas'),
  'rules.searching': m('Searching…', 'Buscando…'),
  'rules.noResults': m(
    (p: { query: string }) => `Nothing found for “${p.query}”.`,
    (p) => `No se encontró nada para «${p.query}».`,
  ),
  'rules.results': m(
    (p: { n: number }) => (p.n === 1 ? '1 result' : `${p.n} results`),
    (p) => (p.n === 1 ? '1 resultado' : `${p.n} resultados`),
  ),
  'rules.hint': m(
    'Links open in a new tab. Ctrl/⌘-click or middle-click opens it in the background.',
    'Los enlaces se abren en una pestaña nueva. Ctrl/⌘ + clic o clic central la abre en segundo plano.',
  ),
  'rules.roll': m(
    (p: { formula: string }) => `Roll ${p.formula} on the table`,
    (p) => `Tirar ${p.formula} en la mesa`,
  ),
  'rules.rollTable': m(
    (p: { formula: string }) => `Roll ${p.formula} on this table, for everyone at the table`,
    (p) => `Tirar ${p.formula} en esta tabla, a la vista de la mesa`,
  ),
  'rules.sections': m('Jump to section', 'Ir a la sección'),
  'rules.top': m('Top of the page', 'Inicio de la página'),
  'rules.loading': m('Loading…', 'Cargando…'),
  'rules.gone': m(
    'This document is not available any more.',
    'Este documento ya no está disponible.',
  ),
  'rules.gmOnly': m('GM only', 'Solo GM'),
  'rules.resize': m('Drag to resize the panel', 'Arrastra para cambiar el ancho del panel'),
  'rules.docs': m(
    (p: { n: number }) => `${p.n} documents`,
    (p) => `${p.n} documentos`,
  ),
}
