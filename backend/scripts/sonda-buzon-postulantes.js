#!/usr/bin/env node
/**
 * Sonda del buzón de RRHH: comprueba host, usuario y contraseña SIN importar
 * nada y en SOLO LECTURA (EXAMINE). Imprime UIDVALIDITY, el número de
 * mensajes y cuántos llegaron en los últimos 30 días y su tamaño total. Ni
 * asuntos ni remitentes en la salida.
 *
 *   docker exec ambulancia-backend node scripts/sonda-buzon-postulantes.js
 */
'use strict';

const { ImapFlow } = require('imapflow');

(async () => {
  const e = process.env;
  const usuario = (e.POSTULANTES_IMAP_USUARIO || '').trim();
  if (!usuario || !e.POSTULANTES_IMAP_CONTRASENA) {
    console.error('Falta POSTULANTES_IMAP_USUARIO o POSTULANTES_IMAP_CONTRASENA en el entorno.');
    process.exit(2);
  }
  const carpeta = e.POSTULANTES_IMAP_CARPETA || 'INBOX';
  const cliente = new ImapFlow({
    host: e.POSTULANTES_IMAP_HOST || 'imap.servidor-correo.net',
    port: parseInt(e.POSTULANTES_IMAP_PORT, 10) || 993,
    secure: true,
    auth: { user: usuario, pass: e.POSTULANTES_IMAP_CONTRASENA },
    logger: false,
    socketTimeout: 60000,
  });
  cliente.on('error', (err) => console.error(`Conexión: ${err.code || err.message}`));
  let codigo = 0;
  try {
    await cliente.connect();
    const candado = await cliente.getMailboxLock(carpeta, { readOnly: true });
    try {
      const desde = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      const uids = (await cliente.search({ since: desde }, { uid: true })) || [];
      let bytes = 0;
      if (uids.length) {
        for await (const m of cliente.fetch(uids, { size: true }, { uid: true })) bytes += Number(m.size) || 0;
      }
      console.log(`Carpeta:       ${carpeta}`);
      console.log(`UIDVALIDITY:   ${cliente.mailbox.uidValidity}`);
      console.log(`Mensajes:      ${cliente.mailbox.exists}`);
      console.log(`Últimos 30 d.: ${uids.length} mensajes, ${(bytes / 1048576).toFixed(1)} MB`);
    } finally {
      candado.release();
    }
  } catch (err) {
    codigo = 1;
    console.error(err.authenticationFailed ? 'Usuario o contraseña incorrectos' : `Error: ${err.responseText || err.code || 'desconocido'}`);
  } finally {
    try { await cliente.logout(); } catch { /* ya cerrada */ }
  }
  process.exit(codigo);
})();
