# Bitácora

> La historia del proyecto: incidentes ya resueltos, decisiones tomadas con su
> porqué, cosas descartadas y cómo se llegó a lo que hay. **Lo que sigue
> aplicando al código de hoy no va aquí, va en [`MAPA_CODIGO.md`](MAPA_CODIGO.md)**;
> la regla completa está en [`README.md`](README.md) → «Regla de documentación».

Se ordena **por área**, con la misma numeración que el mapa (§2.6, §6.1…), y
dentro de cada área por fecha. Cada entrada lleva un título `### AAAA-MM-DD —
qué pasó` y, si el mapa conserva la trampa vigente, el mapa enlaza aquí con
`→ [Bitácora](BITACORA.md#ancla)`.

Para añadir una entrada: bajo la sección del área (créala si no existe, con su
número del mapa), un `<a id="ancla-corta"></a>` y el título con la fecha. Se
escribe cuando hay una decisión o un incidente, no con cada cambio: el
«qué hay ahora» va al mapa.

Repo público: nada de datos de PRO que no sean ya genéricos (ids de clientes,
recuentos de usuarios, credenciales).

---

## §2.2 Rutas → controlador

### 2026-12-27 — Endpoints retirados por no usarse

Fuera `GET` y `POST /vehicles/:id/images`, `GET /vehicles/tarjeta-transporte/proximas`
y `POST /users/roles`, con sus controladores y `requireVehicleUploadAccess` /
`tieneElVehiculoAsignado` (`ownership.middleware`), que solo servían a la subida suelta.
Ninguna pantalla los llamaba y el log HTTP del backend no tenía ni una petición en los tres
días que cubría (desde el último despliegue). La subida suelta era además una segunda puerta
de escritura a la evidencia fotográfica que había que vigilar aparte.

Se quedan: la tabla `vehicle_images` (es la de las fotos de las asignaciones), las fotos
en `GET /vehicles/:id` e `isOperacional` del backend, que parece sin uso pero lo compara
`scripts/espejos.test.mjs` con la copia del frontend.

## §2.6 Mapa de flota (Cartrack)

<a id="fase-0-sonda-de-cartrack"></a>
### ? — Fase 0: sonda de Cartrack

**Fase 0: `scripts/sonda-cartrack.js`.** Llama a la API de verdad, imprime los
nombres de campo reales y cuenta cuántas matrículas cruzan con la tabla
`vehicles`. Es lo que destapó las tres trampas de arriba, y es lo primero que
hay que correr si el mapa empieza a salir vacío o si Cartrack cambia algo:

    cd backend && node scripts/sonda-cartrack.js       # + --crudo vuelca la 1ª fila


<a id="sonda-de-ruta-que-dio-la-api-de-eventos"></a>
### 2026-10-19 — Sonda de ruta: qué dio la API de eventos

**Ruta de un servicio: la tiene Cartrack, no hace falta guardarla
(2026-10-19).** `--ruta [matrícula] [--desde "AAAA-MM-DD HH:MM"] [--horas N]`
pide `GET /vehicles/events` y mide si los puntos dan para pintar un recorrido.
Contra la cuenta real: el terminal manda un `PERIODIC_EVENT` con coordenadas
**cada ~10 s en marcha** (p90 ~20-40 s), unos 7.000 eventos al día para toda la
flota, y Cartrack los guarda ~5 años. O sea que trazar la ruta de un servicio
activo o pasado es pedírsela a Cartrack con su ventana, sin tabla nuestra —que
es además lo que pide la fila «Sin tabla propia» de arriba. Lo que hay que
saber antes de construirlo:

- La ventana es de **24 h como máximo** por llamada y la página de 1000: un
  servicio largo son varias llamadas. Filtrar por `registration` (el texto
  crudo de Cartrack, no nuestra matrícula) para no bajarse la flota entera.
- `event_ts` llega como `'2026-10-19 10:24:19+02'`: **la zona sin minutos**, que
  `Date.parse` rechaza en silencio (sale `NaN` y el recorrido queda sin orden).
  Hay que completarla a `+02:00`. La ventana que se pide va en hora de la cuenta
  (España).
- Además de los periódicos vienen intermitentes, puertas, marcha atrás,
  contacto… todos con coordenadas: sirven igual como puntos.
- Hay huecos de horas con velocidad > 0 en un extremo (un GPS que pierde
  cobertura conserva la última velocidad): un tramo así no se dibuja como línea
  recta, se corta.
- **`vehicle_id` NO filtra** en `/vehicles/events`: pedida la UVI-3, 280 de
  282 eventos eran de la UVI-5. Se filtra por `registration` (el texto crudo
  de Cartrack, `matriculaOriginal`) y además se descartan en nuestro lado los
  eventos de otro vehículo. Mezclados, un día de 600 km sumaba 174.000.


<a id="lo-anadido-por-la-revision-previa-a-subir"></a>
### 2026-10-20 — Lo añadido por la revisión previa a subir

Lo que añadió la revisión antes de subir (2026-10-20):
- **Caché.** *Single-flight* (`recorridosEnVuelo`), como en `refrescar`: una
  petición tarda hasta ~20 s y se solapaba con el refresco de un minuto. (La
  clave por ventana redondeada al minuto que se puso aquí no bastaba: la
  sustituyó la caché por días.)

<a id="medicion-de-la-cache-por-dias-contra-cartrack"></a>
### 2026-10-20 — Medición de la caché por días contra Cartrack

- Medido contra Cartrack (UVI-3, 14→20-oct): en frío 9 llamadas y 13 s; el
  refresco pasado el minuto, **1 llamada** (la de hoy) y 0,2 s. El 17-oct sigue
  dando 596,9 km.

## §2.7 Informes para administración (2026-09-27)

<a id="tres-iteraciones-del-informe-por-tecnico"></a>
### 2026-10-04 — Tres iteraciones del informe por técnico

Tres iteraciones en el mismo día, para no repetirlas: (1) cambiar solo la cifra
de horas con la pestaña → «no cambia nada, mismas cabeceras»; (2) cada pestaña
con su batería de columnas, medias y medianas → «no se entiende y las medianas
no aportan». Lo que quiere es el **total de horas** con títulos que se lean
solos. El backend manda **minutos** y se pinta «15 h 15 min», no horas
decimales. **Lo abierto no se cuenta hasta ahora**: una asignación o evento sin
cerrar no suma y sale en su columna. **El tiempo cuenta todos los servicios del
técnico, también los de personal** (ese tiempo lo echa aunque no pulse
botones); la puntualidad, solo de responsable. Esto último es decisión mía,
pendiente de que el usuario lo confirme; cambiarlo es una línea en el bucle de
`miembros` de `calcularInforme`. Un archivado v1 no trae los campos y se pinta
«—».

<a id="servicio-abierto-encima-del-informe"></a>
### 2026-10-11 — Servicio abierto encima del informe

- **Cada servicio se abre ENCIMA del informe** (2026-10-11). Primero navegaba
  a su trabajo o a `/asignaciones?id=N` (`rutaAsignacion`), pero al volver
  Informes se remontaba y se perdía dónde se estaba; el usuario pidió «una
  pantalla por encima». Ahora pulsar el título (botón) o la fila abre
  `AsignacionDetalle` —el panel del listado y del trabajo, que ya enseña el
  trabajo y enlaza a él— como hermano del Modal (no hijo: el panel del Modal
  lleva `transform` y encerraría el `fixed`), en `?ver=<id>` con
  `usePanelEnUrl`: «atrás» o su cierre lo quitan e Informes nunca se desmonta
  (scroll, pestaña y panel del técnico siguen; medido). Vale igual para el
  modelo antiguo y para trabajos, y no depende de `menu_asignaciones`. Trampas:
  con `?ver` abierto nada cierra el panel del técnico (`cerrarTecnico`: ni
  Escape ni su «Cerrar», que sigue alcanzable con Tab y deshabilitado), o
  cerrarían los dos y «atrás» retrocedería dos veces o dejaría `?ver`
  huérfano; al cerrar el servicio se recargan las horas del técnico sin vaciar
  la tabla (`cargado`: solo otro técnico u otro mes la vacían) y las cifras de
  Informes con `cargar(true)`, sin spinner (desmontaría la tabla); seleccionar
  texto en una fila no la abre. Un modal dentro del panel (Editar) ya no
  desbloquea el scroll al cerrarse: `Modal.jsx` deja `body.overflow` como
  estaba, no a `''`. Al probarlo con el navegador automatizado, pulsar una fila
  fuera de la vista hace que la herramienta desplace la página: parece que se
  pierde el scroll y no es así (medido con clics sobre filas visibles). El
  título de una suelta es «Asignación #N», también en el PDF.

<a id="informe-sin-km-a-proposito"></a>
### 2026-09-27 — Informe sin km, a propósito

- **Sin km, a propósito** (2026-09-27). La tabla de flota tenía una columna
  «Km» que salía a 0: `km_inicio` es opcional al crear la asignación y casi
  nunca se teclea, y sin él no hay resta. Deducirlo de la lectura anterior del
  vehículo cargaba al servicio los km del taller o de un trabajo intermedio, así
  que se quitó el dato del informe. `VERSION_INFORME` no se subió: la tabla
  `informe_mensual` sigue vacía en todos los entornos. Para volver a medirlo
  habría que obligar a anotar el cuentakilómetros al iniciar el servicio.

## §2.8 Facturas de proveedores y de mantenimiento (2026-10-04, 2026-10-12)

<a id="por-que-no-se-sacan-facturas-de-la-api-de-google-ads"></a>
### 2026-10-04 — Por qué no se sacan facturas de la API de Google Ads

**Por qué no se sacan de la API de Google Ads.** Se miró el 2026-10-04: la
cuenta VAPSS paga en **pospago con tarjeta** (pagos automáticos), y
`InvoiceService` de la API de Google Ads solo devuelve facturas a las cuentas
con **facturación mensual** (línea de crédito). Las facturas existen (una al
mes en Facturación → Documentos), pero la API no las da. La vía automática que
queda es el **correo**: un buzón dedicado, dado de alta en Google Ads →
Facturación → Configuración → Usuarios del perfil de pagos, que el backend lea
para coger los PDF adjuntos. **Comprobado por el usuario el 2026-10-04: Google
NO adjunta el PDF**, solo avisa de que está para descargar en Google Ads. Así
que el buzón no va a traer las de Google; la vía real es la **subida a mano en
dos pasos** (abajo). **Por eso el buzón está APAGADO** (pedido por el
usuario): solo se revisa con `FACTURAS_BUZON_ACTIVO=1`, que por defecto es 0
en `docker-compose.yml`. Las credenciales siguen en el `.env` de PRO; apagado,
`configurado()` da false, no hay cron y la pantalla no pinta el recuadro del
buzón. Se encendería para un proveedor que sí adjunte el PDF (añadiéndolo a
`FACTURAS_REMITENTES`). Lo que se preparó para él: la columna `origen`
(`manual` | `correo`, la pantalla marca las segundas con «llegó por correo») y
el `UNIQUE (proveedor, numero)`, para que la misma factura no entre dos veces,
ni a mano ni por correo.

<a id="lector-de-pdf-primera-version-no-leia-fecha-ni-importe"></a>
### 2026-10-04 — Lector de PDF: primera versión no leía fecha ni importe

- **El texto se rehace por posición (`renglones`), no en el orden del PDF.**
  Las facturas de Google guardan la tabla «Detalles» por columnas (todas las
  etiquetas y luego todos los valores) y con puntos de relleno, así que en el
  orden del PDF «Fecha de la factura» y «30 jun 2026» —y «Total en EUR» y su
  importe— caían en renglones distintos: la primera versión no leía ni fecha ni
  importe de ninguna factura de Google (lo vio el usuario). Se agrupa por altura
  con tolerancia del 30 % de la letra más pequeña (el total va en letra 13,5 a
  1,5 de su etiqueta; el renglón de encima está a 3), se ordena por x y se
  quitan los trozos que son solo puntos. Comprobado con las tres facturas
  reales de PRO (junio-agosto 2026): número, fecha e importe idénticos a los
  guardados a mano. El test de `renglones` usa sus coordenadas con datos
  inventados.

<a id="query-volcaba-el-pdf-entero-al-log-en-un-duplicado"></a>
### ? — query() volcaba el PDF entero al log en un duplicado

- **`query()` (`config/database.js`) escribía en el log TODOS los parámetros de
  una consulta que falla**, y una factura duplicada pasa por ahí antes de que el
  controlador la convierta en 409: el PDF salía byte a byte como JSON (decenas
  de MB por línea). Ahora `paramsParaLog` cambia un Buffer por `[Buffer N B]` y
  recorta los textos de más de 500 caracteres. Vale para cualquier otro BLOB
  que se guarde en el futuro.

<a id="carga-de-facturas-en-la-ficha-efecto-propio"></a>
### 2026-10-12 — Carga de facturas en la ficha: efecto propio

- **Trampa:** la ficha carga las facturas en **su propio efecto**. Dentro del
  efecto que carga vehículo, incidencias y revisiones, el cambio de
  `veFacturas` al terminar de cargar la sesión volvía a pedir la ficha entera
  (lo pilló el test «guarda los cambios»).

## §2.10 Almacén de material (2026-11-18)

<a id="inventario-por-ambulancia-hecho-y-descartado"></a>
### 2026-11-30 — Inventario por ambulancia: hecho y descartado

- **Las ambulancias no tienen inventario** (usuario, 2026-11-18): una
  salida a una ambulancia solo dice a cuál fue (`vehicle_id`). **El inventario
  por ambulancia está descartado de forma definitiva (usuario, 2026-11-30).**
  Se llegó a hacer (`51f4246`, migración v46 `vehiculo_inventario`, pestaña en
  la ficha del vehículo, traslado almacén → ambulancia) y se quitó de develop
  y de master; la v46 nunca se aplicó en PRO y ya no está en el runner (si
  una BD local la tiene, la tabla sobra y no molesta). Trampa que lo coló en
  PRO el 29-nov: el merge `d1a0eeb` quería subir solo `a698026`, pero un merge
  de un SHA se trae todos sus antecesores; para subir algo suelto, cherry-pick.
  Si algún día se retoma, el código está en `51f4246`.

<a id="particularidades-de-la-hoja-del-appsheet-importada"></a>
### 2026-11-18 — Particularidades de la hoja del AppSheet importada

- **`IDStock` no siempre es `producto-MM/DD/YYYY`**: más o menos la mitad
  son un id aleatorio. El producto sale de la columna Producto y la caducidad de la
  columna Caducidad (dd/mm/yyyy), **nunca de la clave** (hay claves que no
  casan con su fecha). Vacío o 01/06/2099 = no caduca.
- Movimientos cuyo lote ya no está en Stock: si la clave es de la forma vieja
  y el producto existe, el lote se rehace desde la clave; los demás se
  descartan (con su fila en el informe), igual que los que no
  tienen lote o traen la cantidad vacía o negativa. Lotes de productos
  borrados de la hoja: fuera.
- El destino de «Retirada UVI» («UVI-03», «UVI-7») se casa con el alias o la
  matrícula de la flota, quitando guiones y ceros (`claveAmbulancia`); si no
  casa, se guarda el texto en `destino` y sale en el informe. En local no casa
  ninguno (la flota del seed es otra). **También casa con ambulancias
  borradas**, pero solo si ninguna activa casa: en PRO hay ambulancias dadas de
  baja y recreadas con el mismo alias, y alguna (la SVB) solo existe borrada; sus
  salidas siguen siendo suyas. Se quita el `__del_N` que el borrado añade a la
  matrícula.
- El usuario es un email de Google: se enlaza con el usuario de la app que
  tenga ese email (activo antes que borrado, sin el `__del_N`, y en Gmail sin
  contar los puntos, `claveEmail`: el AppSheet y la app pueden tener el mismo
  buzón escrito con y sin punto); si no, el email queda en `usuario_origen` y la
  pantalla lo enseña con «del AppSheet».
- Las fechas de la hoja son hora española → UTC con `instanteEnEspana`.
- Ensayado con la hoja real en local (2026-11-18): repetirlo no duplica nada.

<a id="medicacion-por-ambulancia-se-reabre-solo-para-medicacion"></a>
### 2026-12-07 — Medicación por ambulancia: se reabre solo para medicación

El inventario por ambulancia se había descartado el 2026-11-30 (arriba). El
usuario lo reabre **solo para la medicación** de las ambulancias y de
Enfermería, con el foco en **descartar lo caducado y reponerlo**. El material
no cambia: una salida del almacén a una ambulancia sigue siendo solo «a cuál
fue». Tablas y nombres nuevos (`medicamentos`, `medicacion_*`, migración v60);
no se resucita la v46. Funcionamiento actual: mapa §2.13.

Decisiones del usuario (2026-12-07):
1. VAL y VIR, fuera de la lista mínima y de la pantalla por defecto; cualquier
   vehículo se puede añadir como ubicación.
2. «1 BLISTER» de la hoja = tipo Blíster, cantidad 1.
3. Enfermería es una sola ubicación.
4. Nombres corregidos: URBASON 20MG, FLUMAZENILO, OMEPRAZOL.
5. Se puede trasladar entre ambulancias y Enfermería.
6. Una salida del almacén no suma sola en la ambulancia (por ahora).
7. Avisos solo en pantalla, sin push. Enfermería no tiene mínimos.
8. Solo administración descuenta. Los técnicos no tocan nada.
9. El gestor no lo ve.
10. Lo central es controlar el descarte de caducados y su reposición.

Tres detalles que se resolvieron con la recomendación del plan: umbral «por
caducar» de **30 días** fijo en el backend (el material del almacén sigue con
60); los **vehículos nuevos no entran solos** como ubicación; **VAL/VIR
añadidas a mano no cuentan faltas** contra la lista mínima por defecto.

Decisiones de diseño con su porqué:
- **Stock calculado (suma de movimientos), no columna.** La primera versión del
  plan guardaba el stock; se cambió porque el historial es el centro y una
  columna aparte podía descuadrarse de él. Es el modelo del almacén (§2.10).
- **Tabla de ubicaciones, no columna en `vehicles`:** tocar `vehicles` arrastra
  los dos formularios del vehículo y Enfermería es una fila más.
- **Catálogo propio, no `material_productos`:** nombres libres del AppSheet,
  nombres repetidos prohibidos (aquí NOLOTIL inyectable y blíster son dos) y
  stock del almacén.
- **Reposición enlazada al descarte (`repone_id`)** para poder decir en el
  historial si cada descarte se repuso; un descarte se puede cerrar sin reponer
  con motivo.
- **Desvío del plan:** la migración se llama **v60_medicacion** (la v59 ya
  existía: «Descartar» de Reposición); y los helpers de validación se movieron
  a `utils/validacion.utils.js` porque `arquitectura.test.js` prohíbe que un
  controlador importe a otro.
- **«Bajo mínimo» ignora las ubicaciones sin cargar** (decisión al
  implementar): sin eso el contador del menú arrancaría en 46 por cada UVI.

### Gasto durante el servicio (v67)

2026-12-20, v14.0.0. Plan y maquetas aprobados por el usuario el 2026-12-19.

- **Decisiones del usuario:** el coordinador solo mira (apunta solo en la
  ambulancia en la que va); sueros = lo que se llama «suero», con casilla en
  el catálogo; los lotes caducados no salen; cualquiera de la ambulancia
  puede quitar una medicación o corregir un texto; sin red se guarda en el
  móvil y sale sola; sin push al coordinador.
- **Quitado el buscador de productos del cierre (v45)** y su
  `GET /asignaciones/catalogo-material`: el material pasa a texto libre por
  tandas. Solo se cuentan la medicación y los sueros, que son lo que tiene
  stock por ambulancia (§2.13). `asignacion_material` se queda con lo viejo
  y para PWAs en caché.
- **Quitar = marca + `ajuste`**, no DELETE: el stock es la suma de
  movimientos y la auditoría tiene que ver qué se descontó y quién lo
  devolvió.
- **Idempotencia por `cliente_id`** en vez de «deduplicar por contenido»: dos
  tandas iguales seguidas son legítimas (dos ampollas a dos pacientes).
- **La pregunta No/Sí del cierre sale mientras carga** (decisión al
  implementar): esperar a la carga bloqueaba el paso sin red, y el 409 del
  backend cubre el caso de que hubiera tandas.
- **Vista del coordinador: un GET por ambulancia** (`Promise.all`), no un
  endpoint del trabajo: reutiliza los permisos de la asignación; un trabajo
  rara vez pasa de 5 ambulancias.
- **`textoGasto` en un util puro del backend** (`utils/gastoTexto.utils.js`)
  para que `scripts/espejos.test.mjs` pueda compararlo con el del front sin
  `npm ci`.

## §2.15 Botiquines (2026-12-20, v68, v15.0.0)

### 2026-12-20 — Botiquín = stock propio con productos del almacén
Petición: botiquines con nombre para eventos concretos, material opcional,
asignables a las ambulancias de un trabajo sin editarlo, y poder decir de
dónde sale el gasto. Decisiones del usuario: el material del botiquín es
**stock propio**, sale **del almacén general** al añadirlo (traspaso) y
**gastar de un botiquín no resta del almacén**; admin y gestor; en Reposición
lo del botiquín sale **separado**, con su nombre. Descartado: tratar el botiquín
como una ubicación de medicación más (no tiene ampularios ni revisión) y
copiar su stock a mano en texto libre.

### 2026-12-20 — Un botiquín no puede estar en dos sitios a la vez
Al asignar, si el botiquín ya va en otra ambulancia o trabajo que se pisa en
horas, **409 con el texto de dónde está**. Alternativas (avisar y dejar, o dejar
y señalar) descartadas por el usuario. Solo se comprueba al asignar: mover horas
o alargar el trabajo después no lo recomprueba.

---

## §2.11 Reposición del material gastado (2026-11-30, v48, v8.0.0)

<a id="la-v48-clasifico-los-cierres-anteriores"></a>
### 2026-11-30 — La v48 clasificó los cierres anteriores

- **La v48 clasificó los cierres que ya había** con el mismo criterio (JS en la
  migración) y **dio por repuesto todo lo cerrado antes del 2026-11-19**
  (`REPOSICION_PENDIENTE_DESDE`, el día en que el cierre empezó a preguntar
  No / Sí): llenaba la pantalla de avisos de material repuesto hace semanas.
  Esos van con `material_repuesto_por` NULL y la pantalla dice «Anterior a
  esta pantalla». Si cambia el criterio del clasificador, los cierres viejos
  no se reclasifican solos (la migración solo toca `gasto_material IS NULL`).

<a id="la-v51-sustituye-el-criterio-de-vehiculos-de-la-v50"></a>
### 2026-12-06 — La v51 sustituye el criterio de vehículos de la v50

- **Sustituye el criterio de vehículos de la v50** («la última revisión tiene
  faltas, se quita sola»), que el usuario no había confirmado: ahora
  `listVehicles.material_faltan` es la suma de faltas **sin reponer** de ese
  vehículo. Misma regla en `material_faltas` (asignaciones) y
  `asignaciones_falta_material` (trabajos): `AND rm.repuesto_at IS NULL`.
  Las asignaciones borradas (`deleted_at`) no cuentan en ningún sitio.

## §2.9 Mantenimiento cada 15.000 km (2026-10-12)

<a id="al-desplegar-v37-la-referencia-salio-del-multiplo"></a>
### 2026-10-12 — Al desplegar v37 la referencia salió del múltiplo

- **Al desplegar v37** la referencia sale del múltiplo de 15.000, sin saber
  cuándo se hizo el último mantenimiento de verdad: una ambulancia con 44.500
  km avisa «en 500 km» aunque se acabe de revisar. Administración ajusta a mano
  las que no cuadren (campo del Resumen). `scripts/seed-local.js` repite el
  cálculo porque siembra después de las migraciones.

## §2.16 Postulantes: los CV del buzón de RRHH (2026-12-20, v71, v15.0.0)

Funcionamiento actual: mapa §2.15. Decisiones del usuario (2026-12-20), que
mandan sobre el primer plan:

- **Buzón en solo lectura, siempre**: la app nunca borra, mueve ni marca
  correos de `rrhh@`; los originales los gestiona RRHH a mano. Consecuencia
  que se aceptó: la política de 9 meses solo se cumple dentro de la app.
- **Fuera de las copias de Drive**: los dumps no se borran nunca y un CV dentro
  viviría para siempre. Coste: tras restaurar se reimporta del buzón y se
  pierden estados y notas.
- **Sin estado «contratado»** y sin excepción en la retención: se anonimiza
  todo a los 9 meses desde la recepción. No se lleva el control de quién
  acabó contratado.
- **Una lectura al día** (7:00 Madrid) en vez de cada 15 min: no hace falta
  más para unos CV, y un deploy no dispara pasadas (solo si la última tiene
  más de 24 h).
- **Primera importación de 6 meses** (la retención sigue siendo de 9), y solo
  `INBOX`.

Numeración: v68 es de Botiquines y v69/v70 de Presupuestos (otras sesiones). En
esta rama la migración es la **v71**; el runner aplica por nombre, así que el
salto no molesta.

Descartado: guardar los CV en `uploads/` (se sirve estático con URL firmada),
pintar el HTML del correo, push de «nuevo postulante» y contador en el menú
(no se pidieron; se pueden añadir).

**Vista previa del CV y avisos de datos mal sacados (2026-12-20, misma v71).**
Vista previa con pdf.js en `<canvas>` y no con `<iframe>`/`<object>`: la CSP no
tiene `frame-src` (cae en `default-src 'self'`), tiene `object-src 'none'` y
Chrome de Android no pinta PDF en iframe; abrirla para un blob era un riesgo y
no se tocó la CSP. Los datos salen del correo, no del PDF, y el usuario pidió un
sitio donde decir «esto está mal y por qué» para mejorar las reglas: de ahí
`postulante_correcciones`. La app no aprende sola; se revisa a mano.

**Datos de contacto sacados del CV (2026-12-20, misma v71).** El usuario quiere
nombre, email y teléfono del documento, no del correo (el remitente suele ser
otro, p. ej. un portal de empleo). Decisión: el CV primero y el correo de
respaldo, campo a campo, con el origen guardado (`*_origen`) para que la ficha
lo diga y la reextracción respete lo corregido a mano. Reglas puras en un
fichero (`extraccionCv.utils.js`) porque una tarea programada cada lunes revisa
`postulante_correcciones` y las ajusta. DOCX leído a mano con `zlib` en vez de
`mammoth` (solo hace falta texto plano; una dependencia menos que vigilar con
npm 10). Descartado: OCR de PDF escaneados (se quedan con el correo) y
extraer el DOC binario antiguo. El texto extraído se guarda en el adjunto, sin
exponerlo, para poder ver contra qué falló una regla.

## §3.3 Página → servicios que usa → endpoint

<a id="sesion-colgada-con-mala-cobertura-refresco-sin-timeout"></a>
### 2026-09-27 — Sesión colgada con mala cobertura (refresco sin timeout)

**Trampa: con mala cobertura, la sesión se quedaba colgada** (incidente
2026-09-27). El refresco va con `axios.post` directo, no con la instancia,
así que **no hereda su `timeout: 30000`**. Por eso lleva el suyo,
`REFRESH_TIMEOUT_MS`. Sin él, un refresco que no llegaba a ningún sitio dejaba
`isRefreshing` a `true` para siempre y todo lo demás se quedaba en
`failedQueue`: la app no paraba de cargar y tampoco se podía cerrar sesión.

<a id="tras-cerrar-sesion-no-se-recuerda-nada"></a>
### 2026-10-15 — Tras «Cerrar sesión» no se recuerda nada

**Tras «Cerrar sesión» no se recuerda nada** (2026-10-15, lo encontró
probador-local al verificar v3.21.1): el gestor salía en `/perfil` y el técnico
que entraba después en ese móvil aterrizaba en `/perfil`; el admin, en
`/mis-asignaciones` del técnico. `logout` (`AuthContext`) pone
`salidaVoluntaria` a `true` en el mismo render que `user = null`, y
`ProtectedRoute` manda entonces a `/login` **sin** `state.from`; `login` la
vuelve a `false`. Tres trampas: (1) no basta con que Navbar haga
`navigate('/login')` sin state: el router 7 aplica esa navegación en una
transición, el render del `setUser(null)` llega antes con la pantalla vieja
montada y el `replace` de su guardia pisa la entrada limpia; (2) ese
`state.from` vive en `history.state`, así que **recargar el login no lo
quitaba**; (3) en jsdom React pinta en el otro orden (el `replace` del guardia
antes que el `push`), y un test que imite a Navbar pasa sin el arreglo: el de
`LoginTrasLogout.test.jsx` sale solo con `logout()` para dejar al guardia el
último, como en el navegador. La sesión caducada (`?volver=`, recarga entera)
y el enlace abierto sin sesión no cambian: la marca no sobrevive a recargar.

<a id="fotos-no-caben-en-30-s-con-4g-flojo-asignacion-81"></a>
### 2026-10-03 — Fotos no caben en 30 s con 4G flojo (asignación 81)

**Trampa: las fotos no caben en el timeout de 30 s con 4G flojo** (incidente
2026-10-03, asignación 81). Al pulsar «Finalizar asignación» la pantalla sube
las fotos de una en una y después manda el cierre. La primera foto no llegó en
30 s y el técnico vio «timeout of 30000ms exceeded». No subió ninguna foto y la
asignación siguió abierta. Además, el «5 / 5» del resumen cuenta las fotos
**hechas en el móvil**, no las que están en el servidor. Desde entonces, en

## §3.5 Revisión de las fotos de evidencia (calidad y encuadre)

<a id="el-visor-con-zoom-4-3-y-sin-recortar-lados"></a>
### 2026-10-06 — El visor «con zoom»: 4:3 y sin recortar lados

- **El visor «con zoom» (2026-10-06).** Los técnicos tenían que alejarse 3-4 m
  más de lo normal para encuadrar la ambulancia. Dos recortes que se sumaban:
  (1) `useCameraStream` pedía 1920×1080 (16:9) y el sensor del móvil es 4:3:
  en vertical eso tira un 25 % del ancho; (2) el `<video>` iba con
  `object-cover` a pantalla completa, y en una pantalla de 19,5:9 eso recorta
  otro ~18 % por los lados. En vertical (frontal, trasera, niveles), en un
  móvil típico, el visor enseñaba ~60 % del ancho que da la app de cámara:
  como un zoom de 1,6× (las cifras exactas dependen del modelo). La
  foto guardada era el fotograma entero, más ancha que lo que se veía al
  encuadrar. Ahora se pide 4:3 (`aspectRatio` incluido: sin él, 1920×1080
  «encaja mejor» que un 1440×1080 de sensor completo).
  **Regla del visor: nunca recorta los lados.** `useCameraStream` decide el
  ajuste por geometría (`areaVideo.cubre`): si la pantalla es más apaisada que
  la imagen (móvil en horizontal) va con `object-cover` y solo pierde algo de
  arriba y abajo, que la foto sí lleva; si no (vertical), `object-contain`
  con franjas arriba y abajo. Primero se puso `contain` siempre, y en
  horizontal salían franjas negras a los lados que el usuario vio raras
  (2026-10-06); `cover` siempre es lo que causaba el «zoom» en vertical.
  **La silueta se mide sobre la parte visible de la imagen, no sobre el
  visor**: `areaVideo` trae su `width/height` (de `videoWidth/videoHeight` +
  `ResizeObserver` + el evento `resize`) y `PhotoSilhouette` dimensiona la
  silueta dentro de esa caja. Con franjas a los lados, medida sobre la
  pantalla, la de los laterales (88 % del ancho) salía 1,4× más ancha que la
  foto. El texto de instrucción sigue anclado al visor. **Comprobado en un
  Android real (2026-10-06): da 4:3.** iPhone sin comprobar; si algún móvil
  sigue dando 16:9, el visor se adapta igual pero se pierde campo. Las
  fotos pesan algo más (los laterales salen 1280×960 en vez de 1280×720 tras
  `compressImage`); los umbrales de encuadre son fracciones de la foto y no
  dependen del formato.

<a id="calibracion-de-umbrales-con-254-fotos-reales-de-pro"></a>
### 2026-09-24 — Calibración de umbrales con 254 fotos reales de PRO

- **Calibración.** Umbrales ajustados con escenas sintéticas, verificados con
  6 fotos de ambulancias de Wikimedia degradadas a propósito y **revisados con
  254 fotos reales de PRO** (2026-09-24, mirándolas una a una). Lo que cambió
  por las reales:
  - *Oscura* es «no hay nada iluminado» (percentil 98), no «brillo medio
    bajo». Las exteriores de noche buenas tienen brillo medio 12-43 y con el
    criterio inicial daban aviso las 16.
  - *Cortada* solo por los lados. Arriba/abajo daban falsos avisos: el
    recuadro del detector llega al suelo y al techo aunque haya margen. De
    frente/detrás el margen es del 1 % (la foto es vertical y la furgoneta
    llena el ancho); en laterales, del 2 %.
  - *Girada*: 5 de 41 laterales de PRO están guardados de lado (móvil en
    horizontal con la rotación de pantalla bloqueada). Se detecta porque la
    ambulancia sale más alta que ancha, y el consejo habla del bloqueo de
    rotación; decir «cortada» ahí despistaba.
  - *Lisa*: foto sin ningún borde y con luz (el dedo tapando la lente; 3 en
    PRO).
  En PRO muchas fotos son de pruebas (suelo, salón, teclado, negro); ahí los
  avisos aciertan. El análisis no se guarda en BD (de momento solo avisa).

## §4 Base de datos

<a id="v40-limpieza-segura-de-la-revision-de-la-bd"></a>
### 2026-10-18 — v40: limpieza segura de la revisión de la BD

**v40 (2026-10-18), la limpieza segura de la revisión de la BD — EN PRO
`e3a50a4` (v5.0.2).** Borra lo que
no usaba nadie: las dos vistas, el permiso `access_admin` (el panel del
superadmin entra por rol) y el rol `test_rol_api` si no lo lleva nadie; y pasa
`app_features` y `schema_migrations` a `utf8mb4_unicode_ci`, que nacieron con
la de MySQL 8 por defecto (`0900_ai_ci`) y daban «Illegal mix of collations» al
cruzarlas con el resto. Trampas:
- **Las vistas son de `root`** (las creó `schema.sql`) y una vista con DEFINER
  root solo la borra quien tenga `SYSTEM_USER`; el usuario de la app no lo
  tiene, ni en local ni en PRO. Por eso la v40 traga ese error concreto
  (errno 1227), avisa en el log y sigue: en las bases antiguas **las vistas
  siguen ahí** hasta que alguien haga `DROP VIEW` como root. Sin uso no
  molestan. Cualquier otro error al borrarlas sí para la cadena. En PRO se
  borraron a mano como root el mismo 2026-10-18, tras el deploy (la definición
  se guardó antes, fuera del repo): PRO queda con 0 vistas. Si otra base vieja
  (una copia, PRE) da el aviso, se hace igual.
- En el log salen **dos líneas `[ERROR] DB Error → DROP VIEW…`** antes del
  `[WARN]` de la v40: las escribe el wrapper `query` antes de que la migración
  trague el error. Son esperadas; la migración se aplica igual.
- `database/migration_v4.sql` (copia legacy) sigue insertando `access_admin`:
  aplicarlo a mano lo resucitaría. El runner no lo usa.
- `test_api.mjs` (quitado del repo el 2026-12-01; sigue en el historial) creaba
  `test_rol_api` contra la API que le dijeran, **por defecto la de PRO**: si
  alguien lo recupera y lo lanza, el rol reaparece.

<a id="email-de-usuario-borrado-no-se-liberaba-arreglo-y-v24"></a>
### ? — Email de usuario borrado no se liberaba (arreglo y v24)

**`users.email` es `UNIQUE` (`uq_email`) y el borrado lógico se olvidaba de
liberarlo.** `deleteUser` sufija `username` y `dni` con `__del_<id>` para que
el `UNIQUE KEY` no bloquee un alta futura con los mismos datos, pero el email
se quedaba tal cual en la fila borrada — así que recrear un usuario con el
email de uno ya eliminado chocaba contra su propia fila muerta (`ER_DUP_ENTRY`,
409 «Ya existe un registro con ese valor en: uq_email»). Se corrigió sufijando
también el email al borrar, y la migración **v24** repara con el mismo criterio
los usuarios que ya estaban borrados antes del fix.

## §6.1 Quién hace qué en una asignación

### 2026-12-24 — Trabajos con «Fotos opcionales» (v78, v17.11.0)

Se pide poder marcar un trabajo para que quien opera sus ambulancias (también
un técnico) continúe sin las fotos del vehículo. Se amplía la regla de la v77
en lugar de añadir endpoint o permiso. En encadenados manda el trabajo de la
salida (la raíz), porque las fotos son suyas; el encadenado hereda la marca,
que solo tiene efecto en las ambulancias con salida propia.

### 2026-12-24 — Administradores: continuar sin fotos (v77, v17.10.0)

Se pide que un administrador con un trabajo asignado pueda pasar las fotos del
vehículo tras un aviso. Decidido: con permiso propio (no por nombre de rol,
§6.4), solo si va en esa asignación, guardando quién y cuándo (sin ese dato la
llegada y el cierre seguirían dando 400 y gestión no sabría por qué no hay
fotos) y sin tocar el resto de pasos obligatorios.

<a id="trabajos-encadenados"></a>
### 2026-12-13 — De un conductor a 1..N por ambulancia (v12.10.0)

El 2026-12-06 (v10.3.0) se decidió que una ambulancia de trabajo llevara
exactamente un conductor. El usuario pide que puedan ser de 1 a N: todos los
que conducen tienen que poder subir las fotos. La tabla siempre admitió
varios (v23), así que no hay migración: se quita el 400 `MSG_UN_CONDUCTOR`, el
tope `maximo` de `ListaMiembros` y `unSoloConductor`, que al editar mandaba al
Equipo a los demás. Al equipo del trabajo entran todos, no solo el primero.

### 2026-12-07 — Trabajos encadenados: raíz + tramos (v61, v12.0.0)

Varios eventos en una sola salida. Se eligió que cada trabajo encadenado sea una fila de
`asignaciones_libres` con `tramo_de` (hereda estado, visibilidad, chat y cierre) y que la
raíz lleve fotos, km y revisión. Descartado: cerrar el trabajo padre en «Fin evento» (partía
las horas de asignación) y una tabla de tramos aparte (el hijo se quedaba sin estado,
visibilidad, cierre ni chat). El cierre de la raíz no se bloquea con eventos sin marcar:
avisa en pantalla y a la oficina (push + «A revisar»).

<a id="encadenado-alargado-fuera-de-la-salida"></a>
### 2026-12-09 — Encadenado alargado fuera de su salida (v12.7.0)

En local, un hijo (TRB-2026-0002, tramo de la asignación 3) alargado a 23:45 desde
«Editar» movía su tramo pero no la raíz, que se quedaba en 23:15 sin avisar: «Sin cerrar»
(`SQL_FIN_PREVISTO_TRABAJO`) y «ambulancia ocupada» miran la raíz y quedaban cortos. Además
el padre seguía con su fin viejo (23:00) aunque la ambulancia volviera a las 23:15. Decisión
del usuario: retrasar solos (nunca adelantar) la vuelta de la raíz y el fin del padre, al
crear y al editar, y avisar antes de guardar con «Volver» / «Guardar igual» (el texto lo dio
él y saldrá en la guía para el cliente). El fin del padre se toca con un UPDATE directo, no
con el «alargar el trabajo» de PUT, para no arrastrar sus otras ambulancias. Queda fuera:
cambiar el fin del tramo desde la ficha de la asignación (`PUT /asignaciones/:id`).

<a id="nombres-antiguos-de-los-botones-de-inicio-y-fin"></a>
### 2026-10-03 — Nombres antiguos de los botones de inicio y fin

Antes se llamaban «Inicio de servicio», «Inicio/Fin real de servicio» y
«Llegada a evento/servicio», y «servicio» servía para las dos parejas. Las
tarjetas de ayuda del detalle y del asistente de inicio dicen expresamente que
una no es la otra. Los avisos push y la auditoría hablan ya de «asignación
iniciada/finalizada». Solo cambiaron los textos: columnas, rutas, funciones y
acciones de auditoría siguen como estaban (`llegada`, `arrive_asignacion`,
`activate_asignacion`…). En el código, «llegada» = inicio evento/servicio.
**Trabajos (feature oculta) no se tocó**: `TrabajoDetail` sigue diciendo
«Inicio de servicio».

<a id="prueba-local-de-jornadas-por-dia"></a>
### 2026-10-18 — Prueba local de jornadas por día

- **Lo que vio la prueba local del 2026-10-18** (corregido): «Rellenar»
  recorta el primer y el último día a las horas del trabajo (antes proponía un
  tramo que ya se salía de las fechas), no propone un día sin hueco ni un tramo
  de noche que se salga, y **conserva los días que caen fuera de las fechas**
  (antes los borraba en silencio, fichados incluidos; los señala la
  validación); «faltan N días» cuenta los del rango sin tramo; el editor
  valida **en vivo** (`errorHorario` dentro de `HorarioJornadas`), no solo al
  guardar; `AsignacionForm` pide el horario del trabajo (`trabajosService.get`)
  cuando no lo tiene a mano, para que «Igual que el trabajo» enseñe lo que
  heredará con las fechas del formulario (antes, viniendo de horario propio,
  decía que el trabajo no tenía horario). En la ficha: «Finalizar asignación»
  con jornadas sin fichar pide **confirmación** (`ConfirmDialog` «Quedan
  jornadas por fichar»): es fácil pulsarlo el primer día por error; y si la
  anterior quedó abierta al llegar la siguiente, además de «Inicio de jornada»
  sale «Fin de jornada de la anterior», para que quien acabó unos minutos
  tarde la cierre con su hora real. La duración de la jornada se redondea como
  en el informe (`minutosJornada`). La tarjeta dice «En jornada · n de m
  hechas», lo mismo que cuenta la barra.

<a id="trampa-de-react-en-vehiclehistory-km"></a>
### ? — Trampa de React en VehicleHistory (km)

**Trampa en `VehicleHistory`: confirmar la bajada de km desde «Guardar y
continuar» pierde el destino si se lee mal el estado.** Cambiar de pestaña con
ediciones sin guardar abre el aviso «Cambios sin guardar»; si eso incluye
bajar el km, `guardar()` no guarda — abre su propio `ConfirmDialog` y hay que
esperar a que se confirme. La trampa es CÓMO se entera quien llamó a
`guardar()` de que se quedó a la espera: leer `edicion.confirmKm` justo
después del `await` no sirve, porque `edicion` es la foto del render de ANTES
de ese `setConfirmKm` — React no la actualiza a mitad del mismo evento, así
que esa lectura siempre ve `null` y el código de abajo trataba la espera como
un fallo, limpiaba el destino pendiente y el "Guardar y continuar" se quedaba
callado sobre a dónde iba. Se arregla haciendo que `guardar()` devuelva un
sentinel (`PENDIENTE_CONFIRMACION_KM`, no `false`) que sí viaja por el
`await` correctamente, y separando el `ConfirmDialog` del km del modal de
«Cambios sin guardar» (se ocultan mutuamente por condición, no se apilan) para
que confirmar el km complete el cambio de pestaña que quedó a medias.

<a id="verificacion-de-solo-personal-contra-mariadb"></a>
### 2026-11-07 — Verificación de solo personal contra MariaDB

- Verificado de punta a punta contra MariaDB (2026-11-07): la migración (el
  MODIFY a NULL conserva la FK), el alta mixta, el coordinador que inicia y
  finaliza, el cron que la activa a su hora y la alarma de «sin iniciar».

## §6.2 Quién hace qué en un trabajo

<a id="retirado-el-modelo-v25-de-trabajos-migracion-v54"></a>
### 2026-12-06 — Retirado el modelo v25 de trabajos (migración v54)

**Retirado el modelo v25 (v54, 2026-12).** El ciclo por vehículo
(`trabajo_vehiculos`, `trabajo_vehiculo_responsables`, `activarVehiculo`,
`finalizeVehiculo`, `TrabajoV25`, `esV25`, `motivoNoManual`) y las columnas
`trabajos.activado_por/motivo_finalizacion_anticipada`,
`vehicle_images.trabajo_id` y `vehicle_incidencias.trabajo_id` se borraron: en
PRO estaban a 0 filas (conteos comprobados el 2026-12-06). Porqués y trampas:
- **Un trabajo sin coordinador ni asignaciones ya es del modelo nuevo** (el
  previsto, v41): no hay nada que distinga «sin vehículos v25». Por eso
  `motivoNoVuelveAProgramado` ganó la guarda «sin ambulancias vivas» y
  `sincronizarEstadoTrabajo` sin asignaciones devuelve `{estado: null,
  cambia: false}`.
- **Rutas quitadas:** `/:id/vehiculos/:vehicleId/activar|finalize`,
  `/:id/evidencias`, `/:id/activar`, `/:id/finalize`. `PUT /trabajos/:id` da
  400 si llega `vehiculos`. El cron ya no activa trabajos.
- **Vehículos:** los técnicos NO ganan acceso al vehículo de su asignación
  (decisión del usuario): se queda lo de antes, sin acceso a `/vehicles`.
  `listVehicles` devuelve lista vacía a quien no ve la flota (`veFlota`);
  ficha e imágenes dan 403. `deleteVehicle` perdió la comprobación de trabajos
  v25 activos (no había otra por asignaciones, ni antes ni ahora).
  `tieneElVehiculoAsignado` y `buscarVehiculoOcupado` miran solo asignaciones.
- **`FILTRO_PROPIOS`/`FILTRO_CHAT`** pasan de 4 a 3 parámetros (`propios(uid)`,
  `paramsChat(uid)`); quien llame con 4 desplaza los `?`.
- **La migración `v54_retirar_v25`** comprueba TODO antes de lanzar ningún DDL
  (MySQL hace commit implícito en cada uno, no hay rollback): se niega si
  quedan filas en las dos tablas, o `trabajo_id` no nulo en imágenes o
  incidencias. Lee las FK de `information_schema` (los nombres no se
  suponen) y los índices de una columna de `STATISTICS`; es idempotente. No
  hay vuelta atrás tras aplicarla: el backend anterior da 500 en ficha,
  listado, «Mis trabajos», chat y cron. `database/schema.sql` no se toca (solo
  un comentario): las migraciones lo cubren, como v25 lo añadió.
- **Despliegue recomendado en dos tandas:** primero el código sin v54
  (hay que sacar v54 de `MIGRATIONS` para esa tanda) y, pasados unos días,
  v54. Así, si hay que volver al backend anterior, las tablas siguen ahí.

<a id="quien-ve-la-lista-de-isoperacional-a-permisos"></a>
### 2026-09-26 — Quién ve la lista: de isOperacional a permisos

**Quién ve la lista cambió de criterio.** Antes el recorte colgaba de
`isOperacional`, y un usuario **sin ningún rol** —la mayoría de la plantilla—
no era «operacional» y veía todos los trabajos. Ahora sin `view_all_trabajos`
ni `manage_trabajos` solo se ven los propios. **La flota igual (2026-09-26):**
`vehicles.controller` recorta listado, ficha e imágenes con `veFlota`
(`manage_vehicles`, `manage_trabajos` o `view_all_trabajos`); antes colgaba de
`isOperacional` y el mismo usuario sin rol veía toda la flota y sus fotos.
**Regla: un recorte de visibilidad se escribe como lista blanca de permisos,
nunca como «si es operacional, recorta».**

## §7 Feature flags

<a id="anulado-retirar-el-personal-de-asignaciones"></a>
### 2026-09-27 — Anulado retirar el personal de asignaciones

**El `personal` de las asignaciones NO se retira (anulado el 2026-09-27).**
Con el trabajo padre (v33) pasa a ser el EQUIPO de la ambulancia: en BD sigue
`personal` (renombrar el ENUM obligaría a aceptar los dos valores mientras haya
frontends viejos, D8) y en pantalla se llama «Equipo» desde la fase 4
(`AsignacionForm`, `AsignacionDetalle`, `MisAsignaciones`, `AsignacionList`).

<a id="encender-trabajos-como-acto-deliberado"></a>
### ? — Encender Trabajos como acto deliberado

**Encender Trabajos es un acto deliberado**, igual que `menu_flota`: la
migración no toca los flags. Tras desplegar, un superadmin enciende
`menu_trabajos` (lista de gestión) y `menu_mis_trabajos` (lo que ve el personal
de campo, que ahora sí aparece en su menú). Mientras estén apagados, el
backend responde igual: los flags de Trabajos son de menú, no de acceso.

## §9 Entornos y despliegue

<a id="imagen-del-backend-sin-compilador"></a>
### 2026-10-23 — Imagen del backend sin compilador

**La imagen no lleva compilador (desde 2026-10-23): pasó de 1,23 GB a ~0,3–0,4.**
Instalaba `vips-dev`, `build-base` y `python3` «para sharp» (534 MB) y nadie
los usaba: `sharp` ≥0.33 trae libvips ya compilada en `@img/sharp-*`
(`linuxmusl-arm64` en Hetzner, que es ARM), y el proceso carga esa, no la del
sistema. Si una versión futura de `sharp` no trae binario para la plataforma,
no hay compilador que lo salve: por eso el Dockerfile hace
`RUN node -e "require('sharp')"` y el **build** falla en rojo en vez de la
subida de fotos en PRO. Otras dos trampas del Dockerfile:
`chown -R /app` copiaba `node_modules` entero a otra capa (+94 MB); ahora solo
`uploads/` y `logs/` son de `appuser`, y el código queda de root. Y el usuario
va con **uid 100 / gid 101 fijos**: los volúmenes `uploads_data`/`logs_data`
de PRO son de 100:101 y la carpeta de backups del host es del grupo 101; si
el uid cambia, la app deja de poder guardar fotos. Para probar en ARM desde un
PC: `docker build --platform linux/arm64 backend` (emulado, lento).

<a id="csp-de-report-only-a-obligatoria"></a>
### 2026-10-12 — CSP: de Report-Only a obligatoria

**El `.htaccess` de la PWA lleva las cabeceras de seguridad** (nosniff,
X-Frame-Options, Referrer-Policy, Permissions-Policy, HSTS) y la **CSP,
obligatoria desde el 2026-10-12**. Estuvo en `Report-Only` del 26-sep al 12-oct
y en ese tiempo no llegó **ni un aviso** de un navegador real a
`POST /csp-report` (el único del log de PRO es la prueba con curl del 26-sep,
que respondió 204: el endpoint funciona). Antes de pasarla se revisó el build:
no hay `eval` ni `fetch` propios; el único `Function("return this")` es el
polyfill de `globalThis` de core-js (chunk del PDF), que no se ejecuta en
navegadores con `globalThis`. Cada bloqueo sale en el log del backend como
«CSP: <directiva> ha bloqueado <recurso>». Los bloqueos que se sabe que son
esperados están en `docs/NOTAS_SEGURIDAD.md` (local, fuera de git). **Cualquier origen externo nuevo
(una API, un CDN, otras teselas) hay que añadirlo ahí antes de subirlo, o no
carga.** Marcha atrás si algo deja de cargar: volver a llamar a la cabecera
`Content-Security-Policy-Report-Only`. **Trampa al comprobarla:** `curl` y el
navegador integrado de Claude se quedan en la pantalla del antibots de
Hostalia («One moment, please…», servidor `openresty`) y no ven las
cabeceras de la app; hay que mirarlas en un Chrome real (DevTools → Network). Los marcadores `__API_ORIGIN__` y
`__API_URL__` los rellena el plugin `htaccess-con-base` de `vite.config.js`.

## §11 Mantenimiento de este mapa

<a id="historial-de-ultima-revision-del-mapa"></a>
### 2026-12-06 — Historial de «última revisión» del mapa

Última revisión: **2026-12-06** (retirado el modelo v25: migración v54, §1, §2.1, §3, §4, §6.1, §6.2 y §8). Antes, **2026-11-08** (solo personal: sin la marca de «pegado» y textos sin base, §6.1). Antes, **2026-11-07** (asignaciones de solo personal sin ambulancia, v43: §4, §5, §6.1 y §8). Antes, **2026-10-12** (revisión de errores acumulados: §7 con el estado real de los flags en PRO, §9 CSP obligatoria y backups instalados, §2.2 sin el `GET /push/estado`, §10 planes que quedan, §3.1 y §8 Vite 7 para build y tests; antes, ese mismo día, facturas de mantenimiento §2.8 y mantenimiento por km §2.9). Antes, **2026-10-11** (Informes: «Por técnico» arriba, detalle de cada técnico con lo que no cuadra y PDF, y cada servicio se abre encima del informe: §2.2, §2.4, §2.7, §3.2, §3.3, §8). Antes, **2026-10-10** (listado de trabajos ordenado por fecha con las fechas destacadas, y «Añadir otro trabajo» tras un alta: §3.2, §3.3, §8). Antes, **2026-10-04** («Por técnico»: carga de trabajo en pestañas con total de horas: §2.4, §2.7; antes, 2026-09-27: fuera los km del informe mensual: §2.7; antes, informes para administración: §2.1, §2.2, §2.4, §2.7 nueva, §3.2, §3.3, §4, §5 —estaba en v26 y ya iba por v27—, §7 y §8).

Antes, **2026-09-24** (Trabajos multi-vehículo, v25: §1, §2.1,
§2.2, §2.3, §3.2–3.4, §4, §5, §6.2 nueva, §7 y §8 — ciclo de vida por
vehículo, varios responsables, visibilidad del equipo, rutas abiertas al
personal de campo y `ProtectedRoute` esperando a los flags).

Antes, **2026-09-22** (§6.1 y §8: el km al cerrar un servicio no
puede bajar del actual del vehículo — se rechaza en `finalizarAsignacion`,
también desde el Dashboard (`listAsignaciones` trae `vehiculo_km_actual`
igual que el detalle); bajarlo a propósito solo desde la ficha del vehículo,
con aviso. `utils/kmUtils.js` (§3.4, con espejo backend `km.utils.js`): el
"." de los miles se quita antes de parsear kilómetros en los tres sitios
donde se escriben a mano, pero solo cuando de verdad tiene forma de miles —
un decimal mal tecleado («4.5») no se cuela como otro número. Y la trampa del
sentinel en `VehicleHistory` al confirmar una bajada de km desde «Guardar y
continuar» (§6.1): leer el estado del aviso justo tras un `await` no sirve,
React no lo ha actualizado todavía).

Antes, **2026-09-22** (§6.1: editar una asignación ya permite
cambiar vehículo y responsables desde el formulario, no solo fechas/notas; y
orden del listado de asignaciones: §8, por qué el `ORDER BY` va en SQL y no
en el navegador).

Antes, **2026-09-20** (mapa de flota con Cartrack: §2.6, las tres
trampas que destapó la sonda de fase 0, y el flag `menu_flota` que lo abre a
los administradores — el primero que hace de control de acceso también en el
backend).

### 2026-12-18 — Ropa en el Almacén (v66, v13.0.0)

Pestaña Ropa en `/almacen`; funcionamiento actual: mapa §2.14. Decisiones del
usuario: tallas fijas de la XS a la 4XL; entrega al empleado por defecto, con
opción de destino de texto libre; mismo público que el resto del almacén;
devoluciones con tope por empleado (lo entregado menos lo devuelto) y empleado
de baja admitido solo al devolver.

Descartado: reutilizar `material_productos` (sus lotes y tipos no encajan y
arrastra el import del AppSheet) y una tabla de lotes por talla (no hay
caducidad: la clave del stock es prenda + talla).

## §2.17 Presupuestos y clientes (2026-12, v69 + v70, v17.1.0)

### 2026-12-20 — Fase 2: del presupuesto aceptado al trabajo (v70, v17.1.0)

Funcionamiento actual: mapa §2.17 («Del presupuesto aceptado al trabajo»). Decisiones del usuario, a propósito:

- **La salida y la vuelta a base se ponen a mano.** El formulario del trabajo nace sin ellas: el servicio del
  presupuesto (16:30 – 21:30) no es la salida de la ambulancia, que sale antes y vuelve después. Lo del
  presupuesto se enseña al lado como referencia. Se descartó rellenarlas con el horario del servicio.
- **Trabajo largo para varios días:** si el servicio dura varios días, el trabajo va de la salida del primer día a
  la vuelta del último, con el horario por días (el de siempre) y las horas del presupuesto ya puestas en «Rellenar los N días».
- **Ambulancias y coordinador, a mano.** No se copian del presupuesto (que habla de conceptos, no de vehículos);
  nace «Previsto» y pasa solo a programado cuando los tiene.
- **Descripción sin contacto ni importes.** La ve todo el equipo y, a diferencia del presupuesto (anonimizado a los
  2 meses), el trabajo se queda: solo lleva el texto del presupuesto, el número, la razón social y los conceptos.
- **Deshacer la aceptación mantiene el vínculo.** Si un aceptado vuelve a borrador, enviado o rechazado, los
  trabajos NO se tocan ni se desvinculan: se avisa de cuáles son y en Trabajos la marca sale en ámbar con el estado.
  Se descartó borrarlos o desvincularlos solos (borrar un trabajo es una decisión de la oficina, no un efecto lateral).
- **La marca del presupuesto, solo para administradores** (administrador y superadmin; el gestor no). Un gestor puede
  ver y editar el trabajo, pero no el presupuesto del que nació: lo recorta el controlador por permiso, porque
  `vistaParaUsuario` no recorta campos del trabajo.

Numeración: la v70 estaba reservada a esta fase; Postulantes (v71) se mergeó antes, así que en el array `MIGRATIONS`
la v70 va entre la v69 y la v71 (el runner aplica por nombre).

### 2026-12-20 — Presupuestos: decisiones y lo que se descartó

Funcionamiento actual: mapa §2.17. Decisiones del usuario, a propósito:

- **Solo administración** (administrador y superadmin), como Facturas: el gestor no ve
  nada y la ruta le da 404.
- **Número `PR n/aaaa` desde el borrador**, con contador por año editable (`ultimo`) y
  suelo propio (`max_usado`): ya hay presupuestos hechos fuera de la app y la numeración
  debe seguir desde ahí. Un número borrado no se reutiliza.
- **El presupuesto guarda su copia del cliente y de la empresa**: lo enviado no cambia
  porque se edite la ficha después. La ficha es una por documento, no por nombre.
- **Retención de 2 meses** (datos de terceros sin relación laboral); lo aceptado se
  anonimiza, no se borra.
- **El PDF se genera en el navegador** (jsPDF) y copia la maqueta aprobada
  (`docs/planes/presupuestos/presupuesto-maqueta.html`).

Descartado: generar el PDF en el servidor (un binario o Chromium en el contenedor para un
documento que ya se ve en pantalla), enviar el presupuesto por correo desde la app y un
estado «caducado» guardado (se calcula: guardarlo exigiría un proceso que lo actualice y
sería otra fuente de verdad).

Decisión de implementación: la v68 se deja libre (otra rama); la migración es la v69 y
copia el patrón de permisos de la v55 (no resucita un permiso que un rol ya tenga revocado).
