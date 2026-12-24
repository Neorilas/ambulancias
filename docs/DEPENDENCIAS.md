# Dependencias y Dependabot

Cómo se mantienen al día las librerías del backend y del frontend sin romper el
despliegue. Configuración en `.github/dependabot.yml`; el resumen y las trampas
están también en `docs/MAPA_CODIGO.md` §9.

## Qué hace Dependabot aquí

- **Alertas de seguridad** (pestaña *Security* del repo): siempre activas. Si
  sabe arreglarlo, abre una PR **contra `master`**, una por paquete. GitHub no
  deja cambiar su rama, y como las entradas llevan `target-branch`, nada de
  `dependabot.yml` (grupos incluidos) se les aplica.
- **Actualizaciones de versión**: semanales (lunes), **contra `develop`**,
  agrupadas en una PR por carpeta para producción y otra para desarrollo. Las
  versiones mayores llegan cada una en su propia PR.
- Vigila `frontend/` y `backend/` (npm) y los workflows (`github-actions`,
  mensual). `frontend/scripts/publicador/` solo recibe alertas: se va a retirar.

## Regla: no se mergea desde GitHub

Las PR de Dependabot **no se mergean con el botón**, por dos motivos:

1. **Las de seguridad van a `master`**, y `master` despliega a producción en el
   acto, sin pasar por develop ni `/verifica`.
2. **Su `package-lock.json` está escrito con otra versión de npm.** En el
   frontend se pierden las entradas de `lightningcss` y de sus binarios por
   plataforma, y el `npm ci` del deploy (npm 10) falla. El backend sigue en
   verde y producción se queda con el frontend viejo sin avisar (mapa §9,
   «Dependencias y Dependabot»).

Se usan como **lista de lo que hay que subir**: se reproduce el cambio en
develop y luego se cierra la PR.

## Rutina semanal (lunes, ~10 minutos)

1. **Ver qué hay**:
   ```powershell
   gh pr list --author app/dependabot
   ```
   Y la pestaña *Security → Dependabot* para las alertas sin PR: Dependabot no
   sabe arreglarlas solo.
2. **Clasificar**:
   - **Producción** (lo que llega al navegador o al servidor: `dompurify`,
     `react-router`, `express`, `sharp` del backend…): se integra **esa misma
     semana**.
   - **Desarrollo** (build, tests: `vitest`, `terser`, `undici`…): se puede
     juntar y subir una vez al mes, salvo una crítica que afecte a CI.
   - **Mayor** (cambia el primer número): sesión aparte, con lectura del
     changelog.
3. **Integrar en develop, con npm 10** (nunca con el npm de la máquina, que es
   el 11):
   ```powershell
   cd frontend; npx -y npm@10 update <paquetes>
   ```
   Para una dependencia directa:
   `npx -y npm@10 install -D <paquete>@^<versión>` (o sin `-D` si es de
   producción). Lo mismo en `backend/`. Después:
   - `npx -y npm@10 audit --omit=dev` tiene que dar **0** en las dos carpetas.
   - Que el lock **conserve** `node_modules/lightningcss*`
     (`Select-String lightningcss frontend/package-lock.json`).
4. **`/verifica`**, y commit `chore(deps): …` con los dos ficheros por nombre.
   Solo sube versión de la app si cambia una dependencia de producción (parche).
5. **`/a-pro`**. Con el cambio en `master`, Dependabot cierra solo sus PR y sus
   alertas en unas horas. Las que queden se cierran a mano con un comentario
   (`gh pr close <n> --comment "…" --delete-branch`).

## `domutils` forzado a la 4 en el backend (2026-12-24)

`npm audit` paraba el deploy por `domutils` ≤ 4.0.2 (high), que entra por
`mailparser` → `html-to-text` → `htmlparser2@10`. No hay versión de
`mailparser` ni de `html-to-text` que lo arregle, así que va en `overrides`.

- **Trampa:** `domutils` 4 es solo ESM. Node lo carga con `require()` desde la
  22.12 (la imagen va en `node:22-alpine`); **Jest no**, y por eso
  `jest.config.js` lo cambia por `helpers/domutils.vacio.js`. Nadie usa
  `DomUtils` ni `getFeed`, lo único para lo que lo importa `htmlparser2`.
- **Los tests no prueban la carga real:** al tocarlo, comprobar en Node 22 que
  `simpleParser` convierte un correo HTML a texto.
- **Quitarlo** (override y doble) cuando `html-to-text` pase a `htmlparser2` 12.

## Lo que se queda abierto a propósito

| Alerta | Por qué no se arregla | Cuándo revisarla |
|---|---|---|
| `glob` y `minimatch` en el frontend (moderadas) | Vienen de `workbox-build` (`vite-plugin-pwa`), que fija `glob@11`; el arreglo pide `glob@14`. Solo se usan en el build, sobre nuestros propios ficheros | Cuando salga un `vite-plugin-pwa` o un `workbox-build` que suba `glob` |
| `glob` y `minimatch` en el backend (moderadas) | Vienen de `jest` 30 (`glob`, `minimatch`) y `nodemon` (`minimatch`); solo desarrollo | Con la siguiente versión de `jest` |
| `basic-ftp` (publicador) | Solo habla con nuestro propio FTP, desde CI; el publicador se retira | Si la retirada se retrasa, subir a 6.x |
