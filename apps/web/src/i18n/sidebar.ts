import { m } from './core'

export const sidebar = {
  'sb.controls': m('Table controls', 'Controles de la mesa'),
  'sb.table': m('Table', 'Mesa'),
  'sb.close': m('Close panel', 'Cerrar panel'),
  'sb.playerHint': m(
    'Tap one of your tokens to rename it or mark a condition.',
    'Toca una de tus fichas para renombrarla o marcar un estado.',
  ),
  'sb.gmHint': m(
    'Click a token to edit it. Shift-drag on empty map to select several. Right-click or long-press for the token menu.',
    'Haz clic en una ficha para editarla. Mayús + arrastrar en el mapa vacío selecciona varias. Clic derecho o pulsación larga abre el menú de la ficha.',
  ),

  'hp.label': m(
    (p: { hp: number | null; max: number | null }) =>
      p.hp === null ? 'HP · not tracked' : `HP · ${p.hp} / ${p.max}`,
    (p) => (p.hp === null ? 'PG · sin registrar' : `PG · ${p.hp} / ${p.max}`),
  ),
  'hp.max': m('Max', 'Máx.'),
  'hp.maxLabel': m('Max HP', 'PG máximos'),

  'tl.label': m(
    (p: { feet: number | null }) => (p.feet === null ? 'Light · none' : `Light · ${p.feet} ft`),
    (p) => (p.feet === null ? 'Luz · ninguna' : `Luz · ${p.feet} pies`),
  ),
  'tl.follows': m(
    'The light is part of the token: it moves with it, whoever drags it.',
    'La luz forma parte de la ficha: se mueve con ella, la arrastre quien la arrastre.',
  ),
  'tl.dayGm': m(
    'The scene is in Day lighting, so lights are not drawn. Switch to Dark, Dim or Twilight in Lighting to see it.',
    'La escena tiene iluminación de Día, así que las luces no se dibujan. Cambia a Oscuro, Penumbra o Crepúsculo en Iluminación para verla.',
  ),
  'tl.dayPlayer': m(
    'It is daylight in this scene; your light will show when it gets dark.',
    'Es de día en esta escena; tu luz se verá cuando oscurezca.',
  ),
  'tl.makeDim': m('Make it dim', 'Poner en penumbra'),
  'tl.off': m('Off', 'Apagada'),

  'amb.dark': m('Dark', 'Oscuro'),
  'amb.dim': m('Dim', 'Penumbra'),
  'amb.twilight': m('Twilight', 'Crepúsculo'),
  'amb.day': m('Day', 'Día'),
  'amb.hint.dark': m('Only lights reveal the map', 'Solo las luces revelan el mapa'),
  'amb.hint.dim': m('Shapes in the gloom', 'Formas en la penumbra'),
  'amb.hint.twilight': m('Half light everywhere', 'Media luz en todas partes'),
  'amb.hint.day': m('Lighting off', 'Iluminación desactivada'),
  'amb.title': m('Lighting', 'Iluminación'),
  'amb.ambient': m('Ambient light', 'Luz ambiental'),
  'amb.preview': m('See what players see (L)', 'Ver lo que ven los jugadores (L)'),
  'amb.help': m(
    'You see the map dimmed; players see black outside the light. Give a token a torch in its panel, or place fixed lights with the light tool (I).',
    'Tú ves el mapa atenuado; los jugadores ven negro fuera de la luz. Da una antorcha a una ficha desde su panel o coloca luces fijas con la herramienta de luces (I).',
  ),

  'roster.title': m('Players', 'Jugadores'),
  'roster.empty': m('Nobody has joined yet.', 'Todavía no se ha unido nadie.'),
  'roster.confirm': m('Tap again', 'Toca otra vez'),
  'roster.kick': m('Kick', 'Expulsar'),
  'roster.help': m(
    'A kicked player cannot rejoin from the same device. Revoke the invite to keep them out entirely.',
    'Un jugador expulsado no puede volver desde el mismo dispositivo. Revoca la invitación para dejarlo fuera del todo.',
  ),

  'add.title': m('Add token', 'Añadir ficha'),
  'add.placeholder': m('Ogre', 'Ogro'),
  'add.name': m('New token name', 'Nombre de la nueva ficha'),
  'add.kind': m('Token kind', 'Tipo de ficha'),
  'add.size': m('Token size', 'Tamaño de ficha'),
  'add.owner': m('Token owner', 'Dueño de la ficha'),
  'add.gmOnly': m('GM only', 'Solo GM'),
  'add.submit': m('Add at map centre', 'Añadir en el centro del mapa'),

  'grid.title': m('Grid calibration', 'Calibrar cuadrícula'),
  'grid.type': m('Grid type', 'Tipo de cuadrícula'),
  'grid.opt.square': m('Square', 'Cuadrada'),
  'grid.opt.hex': m('Hex', 'Hexagonal'),
  'grid.opt.none': m('No grid', 'Sin cuadrícula'),
  'grid.rotate': m('⟳ Rotate', '⟳ Girar'),
  'grid.rotateHint': m(
    'Turn the hexes between pointy-top (a corner up) and flat-top (an edge up). Revealed cells are cleared when applied.',
    'Gira los hexágonos entre punta arriba (un vértice arriba) y lado arriba (una arista arriba). Al aplicar se borran las celdas reveladas.',
  ),
  'grid.orient.pointy': m('Pointy top', 'Punta arriba'),
  'grid.orient.flat': m('Flat top', 'Lado arriba'),
  'grid.cell': m('Cell', 'Celda'),
  'grid.cellLabel': m('Cell size in pixels', 'Tamaño de celda en píxeles'),
  'grid.offsetX': m('Offset X', 'Desfase X'),
  'grid.offsetY': m('Offset Y', 'Desfase Y'),
  'grid.offsetXLabel': m('Grid offset X', 'Desfase X de la cuadrícula'),
  'grid.offsetYLabel': m('Grid offset Y', 'Desfase Y de la cuadrícula'),
  'grid.worldW': m('World W', 'Ancho'),
  'grid.worldH': m('World H', 'Alto'),
  'grid.widthLabel': m('Scene width', 'Ancho de la escena'),
  'grid.heightLabel': m('Scene height', 'Alto de la escena'),
  'grid.hidden': m('grid hidden', 'cuadrícula oculta'),
  'grid.cells': m(
    (p: { n: number }) => `${p.n} px cells`,
    (p) => `celdas de ${p.n} px`,
  ),
  'grid.calibrate': m('Calibrate', 'Calibrar'),
  'grid.done': m('Done', 'Listo'),
  'grid.drawnLocked': m(
    'The grid is fixed while something is drawn; clear the drawing to change it. The canvas can still grow or be cropped.',
    'La cuadrícula queda fija mientras haya algo dibujado; borra el dibujo para cambiarla. El lienzo aún puede ampliarse o recortarse.',
  ),
  'grid.drawnHelp': m(
    'Set the cell size before drawing. Resizing the canvas adds rock or crops the map; nothing is stretched.',
    'Elige el tamaño de celda antes de dibujar. Cambiar el lienzo añade roca o recorta el mapa; nada se estira.',
  ),
  'grid.help': m(
    'The cyan lines are your draft, drawn over the map as you type. Line the gold cell up with a square on the map, then match the cell size. If the printed squares are not a whole number of pixels, keep a round cell size and nudge the map scale instead, or count the squares across and press Fit. Apply saves it for everyone.',
    'Las líneas cian son tu borrador, dibujado sobre el mapa mientras escribes. Alinea la celda dorada con una casilla del mapa y ajusta el tamaño de celda. Si las casillas impresas no miden un número entero de píxeles, deja un tamaño de celda redondo y ajusta la escala del mapa, o cuenta las casillas a lo ancho y pulsa Ajustar. Aplicar lo guarda para todos.',
  ),
  'grid.mapScale': m('Map', 'Mapa'),
  'grid.mapScaleLabel': m(
    'Map image scale in percent',
    'Escala de la imagen del mapa en porcentaje',
  ),
  'grid.cellsAcross': m('Cells across', 'Celdas de ancho'),
  'grid.cellsAcrossLabel': m(
    'Number of grid cells printed across the map',
    'Número de celdas impresas a lo ancho del mapa',
  ),
  'grid.fit': m('Fit', 'Ajustar'),
  'grid.fitHint': m(
    'Scale the map so exactly this many cells span its width, at the cell size above',
    'Escala el mapa para que exactamente estas celdas ocupen su ancho, con el tamaño de celda de arriba',
  ),
  'grid.imageSize': m(
    (p: { w: number; h: number }) =>
      `Image: ${p.w}×${p.h} px. Walls, tokens and lights move with the map when you apply.`,
    (p) => `Imagen: ${p.w}×${p.h} px. Los muros, fichas y luces se mueven con el mapa al aplicar.`,
  ),
  'grid.saving': m('Saving…', 'Guardando…'),
  'grid.apply': m('Apply grid', 'Aplicar cuadrícula'),
  'grid.zero': m('Zero offset', 'Desfase a cero'),

  'multi.title': m(
    (p: { n: number }) => `${p.n} tokens selected`,
    (p) => `${p.n} fichas seleccionadas`,
  ),
  'multi.lock': m('Lock all', 'Bloquear todas'),
  'multi.unlock': m('Unlock all', 'Desbloquear todas'),
  'multi.front': m('Bring front', 'Traer al frente'),
  'multi.back': m('Send back', 'Enviar al fondo'),
  'multi.remove': m(
    (p: { n: number }) => `Remove ${p.n}`,
    (p) => `Quitar ${p.n}`,
  ),
  'multi.help': m(
    'Drag any selected token to move the group.',
    'Arrastra cualquier ficha seleccionada para mover el grupo.',
  ),

  'tok.title': m('Token', 'Ficha'),
  'tok.name': m('Name', 'Nombre'),
  'tok.kind': m('Kind', 'Tipo'),
  'tok.rotate': m('Rotate', 'Girar'),
  'tok.rotation': m('Token rotation', 'Rotación de la ficha'),
  'tok.size': m('Size', 'Tamaño'),
  'tok.owner': m('Owner', 'Dueño'),
  'tok.locked': m('Locked', 'Bloqueada'),
  'tok.unlocked': m('Unlocked', 'Desbloqueada'),
  'tok.front': m('Front', 'Delante'),
  'tok.back': m('Back', 'Detrás'),
  'tok.conditions': m('Conditions', 'Estados'),
  'tok.artwork': m('Artwork', 'Imagen'),
  'tok.initials': m('initials', 'iniciales'),
  'tok.noArt': m(
    'Upload token art on the campaign page to use it here.',
    'Sube imágenes de fichas en la página de la campaña para usarlas aquí.',
  ),

  'init.title': m('Initiative', 'Iniciativa'),
  'init.round': m(
    (p: { n: number }) => `Round ${p.n}`,
    (p) => `Asalto ${p.n}`,
  ),
  'init.prev': m('Previous turn', 'Turno anterior'),
  'init.next': m('Next ›', 'Siguiente ›'),
  'init.endMine': m('End my turn', 'Terminar mi turno'),
  'init.foesTitle': m(
    'Shadowdark: the GM rolls once for all the monsters',
    'Shadowdark: el GM tira una vez por todos los monstruos',
  ),
  'init.foes': m('Roll for foes', 'Tirar por los enemigos'),
  'init.addSelected': m(
    (p: { n: number }) => `Add ${p.n} selected`,
    (p) => `Añadir ${p.n} seleccionadas`,
  ),
  'init.end': m('End combat', 'Terminar combate'),
  'init.for': m(
    (p: { name: string }) => `Initiative for ${p.name}`,
    (p) => `Iniciativa de ${p.name}`,
  ),
  'init.set': m('Set initiative', 'Fijar iniciativa'),
  'init.dex': m('DEX', 'DES'),
  'init.roll': m('Roll', 'Tirar'),
  'init.remove': m(
    (p: { name: string }) => `Remove ${p.name}`,
    (p) => `Quitar ${p.name}`,
  ),
}
