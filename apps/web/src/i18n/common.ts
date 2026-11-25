import { m } from './core'

/** App shell, shared widgets, connection and generic errors. */
export const common = {
  'lang.switch': m('Language', 'Idioma'),
  'lang.es': m('Español', 'Español'),
  'lang.en': m('English', 'English'),

  'app.system': m('Shadowdark', 'Shadowdark'),
  'app.tagline': m(
    'self-hosted table · your map, your dice, your data',
    'mesa autoalojada · tu mapa, tus dados, tus datos',
  ),
  'app.openingTable': m('Opening the table…', 'Abriendo la mesa…'),
  'app.notFound.title': m('Nothing here', 'Aquí no hay nada'),
  'app.notFound.body': m(
    (p: { path: string }) => `${p.path} is not a page.`,
    (p) => `${p.path} no es una página.`,
  ),
  'app.notFound.back': m('Back to the lobby', 'Volver al inicio'),

  'common.loading': m('Loading…', 'Cargando…'),
  'common.copyLink': m('Copy link', 'Copiar enlace'),
  'common.copied': m('Copied ✓', 'Copiado ✓'),
  'common.copyPrompt': m('Copy this link', 'Copia este enlace'),
  'common.confirm': m('Tap again to confirm', 'Toca otra vez para confirmar'),
  'common.somethingWrong': m('Something went wrong.', 'Algo salió mal.'),
  'common.expired': m('expired', 'caducado'),
  'common.close': m('Close', 'Cerrar'),
  'common.cancel': m('Cancel', 'Cancelar'),
  'common.save': m('Save', 'Guardar'),
  'common.delete': m('Delete', 'Borrar'),
  'common.remove': m('Remove', 'Quitar'),
  'common.edit': m('Edit', 'Editar'),
  'common.on': m('On', 'Sí'),
  'common.off': m('Off', 'No'),
  'common.ft': m(
    (p: { n: number | string }) => `${p.n} ft`,
    (p) => `${p.n} pies`,
  ),

  'join.checking': m('Checking your invitation…', 'Comprobando tu invitación…'),
  'join.cannot': m('Cannot join this table', 'No puedes unirte a esta mesa'),
  'join.err.invite_not_found': m(
    'That link is not valid. Ask the GM for a fresh one.',
    'Ese enlace no es válido. Pide uno nuevo al GM.',
  ),
  'join.err.invite_expired': m(
    'This invite has expired. Ask the GM to send a new link.',
    'Esta invitación ha caducado. Pide al GM un enlace nuevo.',
  ),
  'join.err.invite_revoked': m('The GM revoked this invite.', 'El GM revocó esta invitación.'),
  'join.err.invite_full': m(
    'This invite has reached its usage limit.',
    'Esta invitación ha alcanzado su límite de usos.',
  ),
  'join.err.session_ended': m('The GM has ended this session.', 'El GM ha terminado esta sesión.'),
  'join.invitedTo': m('You are invited to', 'Te han invitado a'),
  'join.scene': m('Scene:', 'Escena:'),
  'join.timeLeft': m(
    (p: { time: string }) => `${p.time} left`,
    (p) => `quedan ${p.time}`,
  ),
  'join.seatsLeft': m(
    (p: { n: number }) => `${p.n} seat${p.n === 1 ? '' : 's'} left`,
    (p) => (p.n === 1 ? 'queda 1 plaza' : `quedan ${p.n} plazas`),
  ),
  'join.nameLabel': m('Your name at the table', 'Tu nombre en la mesa'),
  'join.nameHint': m(
    'Joining again on this device keeps the same seat and token.',
    'Si vuelves a entrar desde este dispositivo conservas tu plaza y tu ficha.',
  ),
  'join.taking': m('Taking your seat…', 'Ocupando tu plaza…'),
  'join.submit': m('Join the table', 'Unirse a la mesa'),

  'conn.session_ended': m('The GM ended this session.', 'El GM terminó esta sesión.'),
  'conn.not_found': m('This table no longer exists.', 'Esta mesa ya no existe.'),
  'conn.banned': m('The GM removed you from this table.', 'El GM te expulsó de esta mesa.'),
  'conn.unauthorized': m(
    'Your seat is no longer valid. Ask the GM for a fresh invite.',
    'Tu plaza ya no es válida. Pide al GM una invitación nueva.',
  ),
  'conn.invalid': m(
    'The host rejected the connection. Reload and try again.',
    'El servidor rechazó la conexión. Recarga e inténtalo de nuevo.',
  ),
  'conn.unreachable': m(
    'Cannot reach the host. Retrying…',
    'No se encuentra el servidor. Reintentando…',
  ),
  'conn.resyncing': m('Resyncing…', 'Resincronizando…'),
  'conn.malformed': m(
    'Received a malformed table state.',
    'Se recibió un estado de mesa corrupto.',
  ),
  'api.offline': m(
    'The table server is unreachable. Is the host awake?',
    'No se puede contactar con el servidor de la mesa. ¿Está encendido?',
  ),
  'api.failed': m(
    (p: { status: number }) => `Request failed (${p.status}).`,
    (p) => `La petición falló (${p.status}).`,
  ),
  'share.captureFailed': m(
    'The browser could not capture the screen.',
    'El navegador no pudo capturar la pantalla.',
  ),

  // Shadowdark vocabulary (the system module stays in English; these are its labels).
  'kind.pc': m('Player', 'Jugador'),
  'kind.npc': m('NPC', 'PNJ'),
  'kind.monster': m('Monster', 'Monstruo'),
  'kind.object': m('Object', 'Objeto'),
  'condition.blinded': m('Blinded', 'Cegado'),
  'condition.frightened': m('Frightened', 'Asustado'),
  'condition.grappled': m('Grappled', 'Agarrado'),
  'condition.prone': m('Prone', 'Derribado'),
  'condition.restrained': m('Restrained', 'Inmovilizado'),
  'condition.stunned': m('Stunned', 'Aturdido'),
  'condition.poisoned': m('Poisoned', 'Envenenado'),
  'condition.invisible': m('Invisible', 'Invisible'),
  'condition.unconscious': m('Unconscious', 'Inconsciente'),
  'theme.ruby': m('Ruby', 'Rubí'),
  'theme.obsidian': m('Obsidian', 'Obsidiana'),
  'theme.emerald': m('Emerald', 'Esmeralda'),
  'theme.sapphire': m('Sapphire', 'Zafiro'),
  'theme.bone': m('Bone', 'Hueso'),
  'theme.gold': m('Gold', 'Oro'),
  'theme.amethyst': m('Amethyst', 'Amatista'),
  'theme.topaz': m('Topaz', 'Topacio'),
  'theme.amber': m('Amber', 'Ámbar'),
  'theme.coral': m('Coral', 'Coral'),
  'theme.iron': m('Iron', 'Hierro'),
  'theme.copper': m('Copper', 'Cobre'),
  'theme.malachite': m('Malachite', 'Malaquita'),
  'theme.jade': m('Jade', 'Jade'),
  'theme.lapislazuli': m('Lapis Lazuli', 'Lapislázuli'),
  'band.close': m('close', 'cerca'),
  'band.near': m('near', 'próximo'),
  'band.far': m('far', 'lejos'),
  'band.out': m('out of range', 'fuera de alcance'),

  'measure.title': m('Measure', 'Medir'),
  'measure.last': m('Last measure', 'Última medida'),
  'measure.start': m('Drag from a square', 'Arrastra desde una casilla'),
  'measure.hintActive': m(
    'Drag on the map · Esc to clear',
    'Arrastra en el mapa · Esc para borrar',
  ),
  'measure.hintIdle': m(
    'M to measure again · Esc to clear',
    'M para medir otra vez · Esc para borrar',
  ),
  'context.tokenActions': m('Token actions', 'Acciones de ficha'),

  // Dice formula errors (the parser lives in shared and speaks English).
  'formula.cannotRead': m(
    (p: { text: string }) => `Cannot read “${p.text}”.`,
    (p) => `No se entiende «${p.text}».`,
  ),
  'formula.empty': m('Type a formula such as 1d20+2.', 'Escribe una fórmula como 1d20+2.'),
  'formula.atLeastOne': m('Roll at least one die.', 'Tira al menos un dado.'),
  'formula.sides': m(
    (p: { max: string }) => `Dice need 2 to ${p.max} sides.`,
    (p) => `Los dados necesitan de 2 a ${p.max} caras.`,
  ),
  'formula.keep': m(
    (p: { n: string; count: string }) => `Cannot keep ${p.n} of ${p.count} dice.`,
    (p) => `No se pueden conservar ${p.n} de ${p.count} dados.`,
  ),
  'formula.groups': m('Too many dice groups.', 'Demasiados grupos de dados.'),
  'formula.max': m(
    (p: { max: string }) => `At most ${p.max} dice per roll.`,
    (p) => `Como máximo ${p.max} dados por tirada.`,
  ),
  'formula.modifier': m('Modifier too large.', 'Modificador demasiado grande.'),
  'formula.generic': m('Cannot read that formula.', 'No se entiende esa fórmula.'),
}
