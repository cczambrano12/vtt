import { m } from './core'

/**
 * Server error messages, keyed by their exact English text (the server stays
 * in English; codes alone are too coarse: `not_found` covers ten cases).
 * Unknown messages fall back to the error code, then to the server's text.
 */
export const serverErrors = {
  'Join the table to read the rules.': m(
    'Join the table to read the rules.',
    'Únete a la mesa para leer las reglas.',
  ),
  'You have no seat in this campaign.': m(
    'You have no seat in this campaign.',
    'No tienes asiento en esta campaña.',
  ),
  'No rules are installed for this system.': m(
    'No rules are installed for this system.',
    'No hay reglas instaladas para este sistema.',
  ),
  'No such rules document.': m('No such rules document.', 'Ese documento de reglas no existe.'),
  'No such image.': m('No such image.', 'Esa imagen no existe.'),
  'The GM removed you from this table.': m(
    'The GM removed you from this table.',
    'El GM te expulsó de esta mesa.',
  ),
  'Your seat is no longer at this table.': m(
    'Your seat is no longer at this table.',
    'Tu plaza ya no está en esta mesa.',
  ),
  'Choose a name to join the table.': m(
    'Choose a name to join the table.',
    'Elige un nombre para unirte a la mesa.',
  ),
  'The file is empty.': m('The file is empty.', 'El archivo está vacío.'),
  'Failed to create the scene.': m('Failed to create the scene.', 'No se pudo crear la escena.'),
  'Failed to create your seat.': m('Failed to create your seat.', 'No se pudo crear tu plaza.'),
  'Failed to load your seat.': m('Failed to load your seat.', 'No se pudo cargar tu plaza.'),
  'Failed to store the asset.': m('Failed to store the asset.', 'No se pudo guardar el archivo.'),
  'campaign.json is not a valid campaign export.': m(
    'campaign.json is not a valid campaign export.',
    'campaign.json no es una exportación de campaña válida.',
  ),
  'This is not a campaign export.': m(
    'This is not a campaign export.',
    'Esto no es una exportación de campaña.',
  ),
  'That asset does not belong to this campaign.': m(
    'That asset does not belong to this campaign.',
    'Ese archivo no pertenece a esta campaña.',
  ),
  'Incorrect password.': m('Incorrect password.', 'Contraseña incorrecta.'),
  'kind must be map, token or handout.': m(
    'kind must be map, token or handout.',
    'El tipo debe ser mapa, ficha o documento.',
  ),
  'That scene does not belong to this campaign.': m(
    'That scene does not belong to this campaign.',
    'Esa escena no pertenece a esta campaña.',
  ),
  'That code does not match.': m('That code does not match.', 'Ese código no coincide.'),
  'That recovery code is not valid or was used.': m(
    'That recovery code is not valid or was used.',
    'Ese código de recuperación no es válido o ya se usó.',
  ),
  'This invite link has expired.': m(
    'This invite link has expired.',
    'Este enlace de invitación ha caducado.',
  ),
  'This invite link has reached its usage limit.': m(
    'This invite link has reached its usage limit.',
    'Este enlace de invitación ha alcanzado su límite de usos.',
  ),
  'That invite link is not valid.': m(
    'That invite link is not valid.',
    'Ese enlace de invitación no es válido.',
  ),
  'This invite link was revoked by the GM.': m(
    'This invite link was revoked by the GM.',
    'El GM revocó este enlace de invitación.',
  ),
  'Choose a campaign export (.zip).': m(
    'Choose a campaign export (.zip).',
    'Elige una exportación de campaña (.zip).',
  ),
  'Attach an image file.': m('Attach an image file.', 'Adjunta una imagen.'),
  'Start the setup again.': m('Start the setup again.', 'Empieza la configuración otra vez.'),
  'Asset file is missing.': m('Asset file is missing.', 'Falta el archivo.'),
  'Asset not found.': m('Asset not found.', 'Archivo no encontrado.'),
  'Campaign not found.': m('Campaign not found.', 'Campaña no encontrada.'),
  'Invite not found.': m('Invite not found.', 'Invitación no encontrada.'),
  'Scene not found.': m('Scene not found.', 'Escena no encontrada.'),
  'Session is orphaned.': m('Session is orphaned.', 'La sesión ya no tiene campaña.'),
  'Session not found.': m('Session not found.', 'Sesión no encontrada.'),
  'This session has ended.': m('This session has ended.', 'Esta sesión ha terminado.'),
  'An account already exists. Please log in.': m(
    'An account already exists. Please log in.',
    'Ya existe una cuenta. Inicia sesión.',
  ),
  'Campaign exports are limited to 500 MB.': m(
    'Campaign exports are limited to 500 MB.',
    'Las exportaciones de campaña están limitadas a 500 MB.',
  ),
  'Two-factor sign-in is already on.': m(
    'Two-factor sign-in is already on.',
    'El acceso en dos pasos ya está activado.',
  ),
  'Enter the code from your authenticator app.': m(
    'Enter the code from your authenticator app.',
    'Introduce el código de tu app de autenticación.',
  ),
  'GM login required.': m('GM login required.', 'Tienes que iniciar sesión como GM.'),
  'Join a session first.': m('Join a session first.', 'Primero únete a una sesión.'),
  'Not allowed to view this asset.': m(
    'Not allowed to view this asset.',
    'No tienes permiso para ver este archivo.',
  ),
  'Sign in first.': m('Sign in first.', 'Inicia sesión primero.'),
  'That file is not a readable image.': m(
    'That file is not a readable image.',
    'Ese archivo no es una imagen legible.',
  ),
  'That image is damaged and could not be read.': m(
    'That image is damaged and could not be read.',
    'La imagen está dañada y no se pudo leer.',
  ),
  'Use a PNG, JPEG, WebP, AVIF, GIF or TIFF image.': m(
    'Use a PNG, JPEG, WebP, AVIF, GIF or TIFF image.',
    'Usa una imagen PNG, JPEG, WebP, AVIF, GIF o TIFF.',
  ),
  'Drawn maps use a square grid.': m(
    'Drawn maps use a square grid.',
    'Los mapas dibujados usan una cuadrícula cuadrada.',
  ),
  'A drawn map cannot have a map image.': m(
    'A drawn map cannot have a map image.',
    'Un mapa dibujado no puede tener una imagen de mapa.',
  ),
  'Clear the drawing before changing its grid.': m(
    'Clear the drawing before changing its grid.',
    'Borra el dibujo antes de cambiar su cuadrícula.',
  ),
  'That wall belongs to the drawing.': m(
    'That wall belongs to the drawing.',
    'Ese muro pertenece al dibujo.',
  ),
  'That changes too many walls at once.': m(
    'That changes too many walls at once.',
    'Eso cambia demasiados muros a la vez.',
  ),
  'This scene is not a drawn map.': m(
    'This scene is not a drawn map.',
    'Esta escena no es un mapa dibujado.',
  ),
  'This map is too detailed to add more.': m(
    'This map is too detailed to add more.',
    'Este mapa tiene demasiado detalle para añadir más.',
  ),
  'Invalid request.': m('Invalid request.', 'Petición no válida.'),
  'The file exceeds the 50 MB limit.': m(
    'The file exceeds the 50 MB limit.',
    'El archivo supera el límite de 50 MB.',
  ),
  'Bad request.': m('Bad request.', 'Petición incorrecta.'),
  'Internal server error.': m('Internal server error.', 'Error interno del servidor.'),
  'Not found.': m('Not found.', 'No encontrado.'),
  'That table is no longer open.': m(
    'That table is no longer open.',
    'Esa mesa ya no está abierta.',
  ),
  'Slow down — too many updates.': m(
    'Slow down — too many updates.',
    'Más despacio: demasiados cambios seguidos.',
  ),
  'Something went wrong applying that change.': m(
    'Something went wrong applying that change.',
    'Algo falló al aplicar ese cambio.',
  ),
  'It is not your turn.': m('It is not your turn.', 'No es tu turno.'),
  'Only the GM can do that.': m('Only the GM can do that.', 'Solo el GM puede hacer eso.'),
  'That token belongs to another player.': m(
    'That token belongs to another player.',
    'Esa ficha es de otro jugador.',
  ),
  'That token is locked.': m('That token is locked.', 'Esa ficha está bloqueada.'),
  'You can only change your token’s appearance.': m(
    'You can only change your token’s appearance.',
    'Solo puedes cambiar el aspecto de tu ficha.',
  ),
  'You can only roll for your own character.': m(
    'You can only roll for your own character.',
    'Solo puedes tirar por tu propio personaje.',
  ),
  'You can only talk to the screen being shared.': m(
    'You can only talk to the screen being shared.',
    'Solo puedes hablar con la pantalla compartida.',
  ),
  'No combat is running.': m('No combat is running.', 'No hay ningún combate en curso.'),
  'No screen is being shared.': m(
    'No screen is being shared.',
    'No se está compartiendo ninguna pantalla.',
  ),
  'Only doors and windows can open.': m(
    'Only doors and windows can open.',
    'Solo se pueden abrir puertas y ventanas.',
  ),
  'Pick the tokens that fight.': m('Pick the tokens that fight.', 'Elige las fichas que combaten.'),
  'That id is already in use.': m('That id is already in use.', 'Ese id ya está en uso.'),
  'Only hex grids can reveal cells.': m(
    'Only hex grids can reveal cells.',
    'Solo las cuadrículas hexagonales pueden revelar celdas.',
  ),
  'The erased area is too detailed to add more.': m(
    'The erased area is too detailed to add more.',
    'La zona borrada es demasiado detallada para añadir más.',
  ),
  'Too many revealed cells.': m('Too many revealed cells.', 'Demasiadas celdas reveladas.'),
  'That image does not belong to this campaign.': m(
    'That image does not belong to this campaign.',
    'Esa imagen no pertenece a esta campaña.',
  ),
  'That player is not seated at this table.': m(
    'That player is not seated at this table.',
    'Ese jugador no está sentado en esta mesa.',
  ),
  'That roll id is taken.': m('That roll id is taken.', 'Ese id de tirada ya existe.'),
  'That table is not in the rules.': m(
    'That table is not in the rules.',
    'Esa tabla no está en las reglas.',
  ),
  'The GM cannot be removed.': m('The GM cannot be removed.', 'No se puede expulsar al GM.'),
  'The same wall appears twice.': m(
    'The same wall appears twice.',
    'El mismo muro aparece dos veces.',
  ),
  'Unknown dice theme.': m('Unknown dice theme.', 'Tema de dados desconocido.'),
  'That combatant is gone.': m('That combatant is gone.', 'Ese combatiente ya no está.'),
  'That door no longer exists.': m('That door no longer exists.', 'Esa puerta ya no existe.'),
  'That light no longer exists.': m('That light no longer exists.', 'Esa luz ya no existe.'),
  'That player is not at this table.': m(
    'That player is not at this table.',
    'Ese jugador no está en esta mesa.',
  ),
  'That token no longer exists.': m('That token no longer exists.', 'Esa ficha ya no existe.'),
  'That token has no light.': m('That token has no light.', 'Esa ficha no tiene luz.'),
  'That wall no longer exists.': m('That wall no longer exists.', 'Ese muro ya no existe.'),
  'You are not seated at this table.': m(
    'You are not seated at this table.',
    'No estás sentado en esta mesa.',
  ),
  'A wall is in the way.': m('A wall is in the way.', 'Hay un muro en medio.'),
  'Enter the 6-digit code.': m('Enter the 6-digit code.', 'Introduce el código de 6 dígitos.'),
  'Invalid payload.': m('Invalid payload.', 'Datos no válidos.'),
  'Malformed socket credentials.': m(
    'Malformed socket credentials.',
    'Credenciales de conexión mal formadas.',
  ),
  'That code does not match. Check the time on your phone.': m(
    'That code does not match. Check the time on your phone.',
    'Ese código no coincide. Comprueba la hora de tu móvil.',
  ),
  'That door is closed.': m('That door is closed.', 'Esa puerta está cerrada.'),
  'That table does not exist.': m('That table does not exist.', 'Esa mesa no existe.'),
  'The GM deleted this scene.': m('The GM deleted this scene.', 'El GM borró esta escena.'),
  'The GM ended the session.': m('The GM ended the session.', 'El GM terminó la sesión.'),
  'The GM has ended this session.': m(
    'The GM has ended this session.',
    'El GM ha terminado esta sesión.',
  ),
  'The GM started a new session.': m(
    'The GM started a new session.',
    'El GM empezó una sesión nueva.',
  ),
  'This asset is not tiled.': m('This asset is not tiled.', 'Este recurso no está en mosaicos.'),
  'Tile file is missing.': m('Tile file is missing.', 'Falta el archivo del mosaico.'),
  'Tile out of range.': m('Tile out of range.', 'Mosaico fuera de rango.'),
  'Your seat token is invalid or expired.': m(
    'Your seat token is invalid or expired.',
    'Tu acceso a la plaza no es válido o ha caducado.',
  ),
  'That map is too large to tile. Use an image under 16k × 16k.': m(
    'That map is too large to tile. Use an image under 16k × 16k.',
    'Ese mapa es demasiado grande para dividirlo en mosaicos. Usa una imagen de menos de 16k × 16k.',
  ),
}

/** Fallbacks by code, for messages with values in them. */
export const errorCodes = {
  'code.invalid_archive': m(
    'That archive is not a valid campaign export.',
    'Ese archivo no es una exportación de campaña válida.',
  ),
  'code.not_found': m('Not found.', 'No encontrado.'),
  'code.unauthorized': m('Sign in first.', 'Inicia sesión primero.'),
  'code.invalid': m('Some fields are not valid.', 'Algunos campos no son válidos.'),
  'code.file_too_large': m('That file is too large.', 'Ese archivo es demasiado grande.'),
  'code.forbidden': m('Not allowed.', 'No está permitido.'),
  'code.validation': m('Some fields are not valid.', 'Algunos campos no son válidos.'),
  'code.rate_limited': m(
    'Too many attempts. Wait a moment and try again.',
    'Demasiados intentos. Espera un momento y vuelve a intentarlo.',
  ),
  'code.too_large': m('That file is too large.', 'Ese archivo es demasiado grande.'),
}
