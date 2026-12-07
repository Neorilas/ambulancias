# Instrucciones del proyecto

## Antes de buscar nada: el mapa

**`docs/MAPA_CODIGO.md` se lee SIEMPRE antes de abrir ficheros o lanzar
búsquedas.** Es el índice de dónde está cada cosa y cómo se conecta: rutas →
controlador, página → servicio → endpoint, tablas, permisos, migraciones,
entornos, y la tabla «si cambias X toca Y» (§8).

El orden es este y no otro:

1. **Leer el mapa.** Empezar por el §8 y por la sección del área que se toca.
2. **Solo si el mapa no responde**, buscar en el repo (grep, exploración).
3. **Al terminar, actualizar el mapa** en el mismo commit que el cambio.

**No se lanza una búsqueda amplia «por si acaso» en paralelo a leer el mapa.**
Si el mapa ya ha respondido, esa búsqueda es tiempo y tokens tirados —
exactamente lo que el fichero existe para evitar. Si el mapa no responde o se
ha quedado viejo, se busca, y entonces la corrección del mapa forma parte de la
tarea.

Si el mapa contradice al código, manda el código: se corrige el mapa.

## Al terminar: documentar

**Todo cambio de lógica o de funcionalidad se documenta en
`docs/MAPA_CODIGO.md`, en el mismo commit que lo introduce.** La regla completa
—qué entra, qué no, y qué hacer cuando da para más de un párrafo— está en
`docs/README.md` → «Regla de documentación».

Lo que más valor tiene ahí no es el inventario de ficheros, que lo saca
cualquiera con un grep, sino **los porqués y las trampas**: lo que no se deduce
leyendo el código es justo lo que hace falta dentro de seis meses.

Dónde va cada nota:

| Qué | Dónde | Cuándo |
|---|---|---|
| Lo que hay hoy: dónde está, cómo se conecta, reglas y **trampas vigentes** | `docs/MAPA_CODIGO.md` | En el mismo commit que el cambio |
| La historia: incidentes resueltos, decisiones con su porqué, lo descartado | `docs/BITACORA.md` (por áreas, numeración del mapa) | Cuando hay una decisión o un incidente |
| Planes de una tarea en curso | `docs/planes/` (no versionado) | Mientras dura la tarea |
| Estado entre sesiones, preferencias del usuario, lo que está en PRO | Memoria de Claude | Al terminar la tarea |

Si una trampa viene de un incidente: la trampa, en una línea en el mapa; el
relato, en la bitácora, enlazado desde esa línea.

## Git

Puede haber **más de una sesión trabajando sobre este mismo árbol** a la vez.
Por eso:

- **Nunca `git add -A`.** Stagear los ficheros por nombre, o se cuelan los
  cambios sin commitear de la otra sesión.
- Antes de un merge a `master`, comprobar `git log --oneline master..develop`
  **justo antes** del merge, no minutos antes, y avisar si hay commits ajenos.
  `master` despliega a producción en el acto, sin aprobación.

## Versión

La app enseña su versión en el pie del menú lateral. La única fuente es
`frontend/package.json` → `version`, y **se sube en el mismo commit que el
cambio**, según su tamaño:

| Cambio | Qué se sube | Ejemplo |
|---|---|---|
| Feature gorda (un flujo nuevo, una pantalla nueva, algo que cambia cómo trabaja la gente) | **mayor** | 1.4.2 → 2.0.0 |
| Implementación pequeña (`feat` que añade o ajusta algo dentro de lo que ya hay) | **menor** | 1.4.2 → 1.5.0 |
| Fix (`fix`, corrige sin añadir) | **parche** | 1.4.2 → 1.4.3 |

Con `npm version major|minor|patch --no-git-tag-version` dentro de
`frontend/` (toca `package.json` y `package-lock.json`, los dos van al
commit). Lo que no cambia nada que se ejecute (docs, tests, CI, `refactor`,
`chore`) no sube versión. Si un commit mezcla, manda lo más gordo. Si no está
claro si una feature es «gorda», preguntar.
