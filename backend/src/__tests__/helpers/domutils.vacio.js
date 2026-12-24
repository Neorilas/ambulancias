/**
 * Doble de `domutils` para Jest (jest.config.js → moduleNameMapper).
 *
 * domutils 4 (forzado en `overrides` por seguridad) es solo ESM: Node 22 lo
 * carga con require(), Jest no. htmlparser2 lo importa únicamente para
 * reexportar `DomUtils` y `getFeed`, que nadie usa aquí (html-to-text y
 * mailparser solo usan el parser), así que vacío no cambia lo que se prueba.
 */
module.exports = {};
