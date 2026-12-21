/**
 * Teléfono de contacto del trabajo (v75): el de quien gestiona el evento o el
 * del paciente del traslado. Solo cifras, espacios y `+ ( ) . -`, con al menos
 * 6 cifras, porque se enseña como botón «Llamar» (`tel:`).
 *
 * ESPEJO de backend/src/utils/telefono.utils.js (scripts/espejos.test.mjs):
 * sin imports, para que el test corra sin `npm ci`.
 */
export const MAX_TELEFONO_CONTACTO = 30;
const CARACTERES_TELEFONO = /^[+\d\s().-]+$/;
const MIN_CIFRAS_TELEFONO = 6;

export function esTelefonoContacto(valor) {
  if (typeof valor !== 'string') return false;
  const t = valor.trim();
  if (!t || t.length > MAX_TELEFONO_CONTACTO) return false;
  if (!CARACTERES_TELEFONO.test(t)) return false;
  return (t.match(/\d/g) || []).length >= MIN_CIFRAS_TELEFONO;
}

/** El `href` del botón: `tel:` con solo las cifras y un `+` inicial si lo hay. */
export function enlaceTelefono(valor) {
  if (!esTelefonoContacto(valor)) return null;
  const t = valor.trim();
  return `tel:${t.startsWith('+') ? '+' : ''}${t.replace(/\D/g, '')}`;
}
