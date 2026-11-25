import { m } from './core'

export const home = {
  'home.checking': m('Checking the table…', 'Comprobando la mesa…'),
  'home.dark': m('The table is dark', 'La mesa está a oscuras'),
  'home.retry': m('Try again', 'Reintentar'),

  'setup.title': m('Set up your table', 'Prepara tu mesa'),
  'setup.lede': m(
    'One password protects the GM screen. Players never need an account — they join with a link.',
    'Una contraseña protege la pantalla del DJ. Los jugadores no necesitan cuenta: entran con un enlace.',
  ),
  'setup.gmName': m('GM name', 'Nombre del DJ'),
  'setup.defaultName': m('Keeper', 'Guardián'),
  'auth.password': m('Password', 'Contraseña'),
  'setup.passwordHint': m(
    'At least 10 characters. Stored as a scrypt hash.',
    'Al menos 10 caracteres. Se guarda como hash scrypt.',
  ),
  'setup.creating': m('Creating…', 'Creando…'),
  'setup.submit': m('Create the table', 'Crear la mesa'),

  'login.title': m('Welcome back', 'Bienvenido de nuevo'),
  'login.lede': m(
    'Unlock the GM screen to open a campaign.',
    'Desbloquea la pantalla del DJ para abrir una campaña.',
  ),
  'login.recoveryCode': m('Recovery code', 'Código de recuperación'),
  'login.authCode': m('Authenticator code', 'Código del autenticador'),
  'login.recoveryHint': m(
    'One of the codes you saved when turning two-factor on.',
    'Uno de los códigos que guardaste al activar el acceso en dos pasos.',
  ),
  'login.unlocking': m('Unlocking…', 'Desbloqueando…'),
  'login.unlock': m('Unlock', 'Desbloquear'),
  'login.useApp': m('Use the authenticator app', 'Usar la app de autenticación'),
  'login.useRecovery': m('Use a recovery code', 'Usar un código de recuperación'),

  'dash.eyebrow': m('Game master', 'Director de juego'),
  'dash.title': m(
    (p: { name: string }) => `${p.name}’s campaigns`,
    (p) => `Campañas de ${p.name}`,
  ),
  'dash.new': m('New campaign', 'Nueva campaña'),
  'dash.importTitle': m(
    'Import a .vtt.zip campaign export',
    'Importar una campaña exportada (.vtt.zip)',
  ),
  'dash.importing': m('Importing…', 'Importando…'),
  'dash.import': m('Import', 'Importar'),
  'dash.signOut': m('Sign out', 'Cerrar sesión'),
  'dash.campaignName': m('Campaign name', 'Nombre de la campaña'),
  'dash.campaignPlaceholder': m('The Sunken Keep', 'La Fortaleza Hundida'),
  'dash.description': m('Description', 'Descripción'),
  'dash.descriptionHint': m('Optional. Only the GM sees this.', 'Opcional. Solo la ve el DJ.'),
  'dash.create': m('Create campaign', 'Crear campaña'),
  'dash.imported': m(
    (p: { name: string }) => `Imported “${p.name}”.`,
    (p) => `Importada «${p.name}».`,
  ),
  'dash.loading': m('Loading campaigns…', 'Cargando campañas…'),
  'dash.empty': m('No campaigns yet.', 'Todavía no hay campañas.'),
  'dash.emptyHint': m(
    'Create one to get a map on the table.',
    'Crea una para poner un mapa en la mesa.',
  ),
  'dash.scenes': m(
    (p: { n: number }) => `${p.n} scene${p.n === 1 ? '' : 's'}`,
    (p) => `${p.n} escena${p.n === 1 ? '' : 's'}`,
  ),
  'dash.confirmDelete': m(
    (p: { name: string }) => `Delete “${p.name}” and everything in it?`,
    (p) => `¿Borrar «${p.name}» y todo su contenido?`,
  ),

  'totp.title': m(
    (p: { on: boolean }) => `Two-factor sign-in · ${p.on ? 'on' : 'off'}`,
    (p) => `Acceso en dos pasos · ${p.on ? 'activado' : 'desactivado'}`,
  ),
  'totp.onBody': m(
    (p: { left: number }) =>
      `Signing in needs your password and a code from your authenticator app. ${p.left} recovery code(s) left.`,
    (p) =>
      `Para entrar necesitas tu contraseña y un código de tu app de autenticación. Te quedan ${p.left} código(s) de recuperación.`,
  ),
  'totp.offBody': m(
    'Your table is on the internet: a code from an authenticator app (1Password, Aegis, Google Authenticator…) protects the GM login even if the password leaks.',
    'Tu mesa está en internet: un código de una app de autenticación (1Password, Aegis, Google Authenticator…) protege el acceso del DJ aunque se filtre la contraseña.',
  ),
  'totp.saveCodes': m(
    'Save these recovery codes now.',
    'Guarda ahora estos códigos de recuperación.',
  ),
  'totp.saveCodesBody': m(
    'Each works once if you lose your phone; they are not shown again.',
    'Cada uno sirve una vez si pierdes el móvil; no se vuelven a mostrar.',
  ),
  'totp.yourPassword': m('Your password', 'Tu contraseña'),
  'totp.turnOn': m('Turn on', 'Activar'),
  'totp.addKey': m(
    'Add this key to your authenticator app (or open the link on your phone), then enter the 6-digit code it shows.',
    'Añade esta clave a tu app de autenticación (o abre el enlace en el móvil) e introduce el código de 6 dígitos que muestre.',
  ),
  'totp.openApp': m('Open in authenticator app', 'Abrir en la app de autenticación'),
  'totp.confirm': m('Confirm', 'Confirmar'),
  'totp.code': m('Code', 'Código'),
  'totp.turnOff': m('Turn off', 'Desactivar'),
}
