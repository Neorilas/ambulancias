#!/bin/bash
# Backup diario de ambulancia: la BD (mysqldump) y las fotos, a Google Drive.
# Procedimiento completo, instalación y restauración: docs/BACKUPS.md.
#
#   backup-ambulancia.sh [fichero.conf]      (por defecto /etc/ambulancia-backup.conf)
#
# - BD: dump comprimido en ${BACKUP_DIR}/db, se guardan RETENCION_DIAS días en
#   local y se sube a DESTINO_REMOTO/db.
# - PDF de las facturas: fuera del dump; cada uno se saca UNA vez a
#   ${BACKUP_DIR}/facturas/factura_<id>.pdf y se sube a DESTINO_REMOTO/facturas.
# - Fotos: NO se copian en local (duplicaría el disco y no protege de perderlo);
#   van directas a DESTINO_REMOTO/uploads, solo las nuevas.
# - La subida es con rclone a un remoto cifrado (crypt sobre Drive): en Drive
#   solo hay ficheros ilegibles. `rclone copy --ignore-existing` nunca borra ni
#   sobrescribe nada en el remoto: una foto borrada en el servidor sigue en la
#   copia, y el remoto es además el archivo de la retención (§8).
#
# Sale con 0 solo si la BD está copiada Y verificada Y todo ha llegado al
# remoto. Sin DESTINO_REMOTO sale con 2: la copia local sola no es un backup.

set -euo pipefail

CONF=${1:-/etc/ambulancia-backup.conf}
# shellcheck source=/dev/null
[ -f "$CONF" ] && . "$CONF"

STACK_NAME=${STACK_NAME:-ambulancia}
BACKUP_DIR=${BACKUP_DIR:-/root/ambulancia-backups}
RETENCION_DIAS=${RETENCION_DIAS:-14}
DESTINO_REMOTO=${DESTINO_REMOTO:-}
RCLONE_CONF=${RCLONE_CONF:-/etc/ambulancia-rclone.conf}
AVISO_URL=${AVISO_URL:-}

MYSQL_C="${STACK_NAME}-mysql"
BACKEND_C="${STACK_NAME}-backend"
TS=$(date -u +%Y%m%d_%H%M%S)
DUMP="${BACKUP_DIR}/db/${STACK_NAME}_${TS}.sql.gz"

log()   { echo "$(date -Iseconds) $*"; }
aviso() { # Ping opcional a un monitor tipo healthchecks.io: start | fail | (vacío = OK)
  [ -n "$AVISO_URL" ] || return 0
  curl -fsS -m 10 --retry 3 "${AVISO_URL}${1:+/$1}" >/dev/null 2>&1 || true
}
fallo() {
  trap - ERR
  log "ERROR: $*" >&2
  rm -f "${DUMP}.parcial"
  aviso fail
  exit 1
}
trap 'fallo "comando fallido en la línea $LINENO"' ERR

# Dos ejecuciones a la vez (cron + una a mano) se pisarían el dump.
exec 9>"/tmp/${STACK_NAME}-backup.lock"
flock -n 9 || fallo "ya hay otro backup de ${STACK_NAME} en marcha"

aviso start
umask 077   # el dump lleva datos personales: solo root (y lectura al grupo del backend, abajo)
mkdir -p "${BACKUP_DIR}/db"
log "=== backup de ${STACK_NAME} ==="

# ── 1. BD ──────────────────────────────────────────────────────────────────
# Como root del contenedor: el usuario de la app no tiene PROCESS y mysqldump
# se queja sin él. La contraseña va por MYSQL_PWD dentro del contenedor, así no
# sale en `ps` ni en el log. --single-transaction: copia coherente sin
# bloquear la app (todas las tablas son InnoDB).
#
# El chat (tablas chat_*) NO va en el backup (decisión del usuario,
# 2026-12-06: son mensajes de trabajo, algunos con datos que no deben
# conservarse años en Drive). El dump principal las ignora con
# --ignore-table y un segundo mysqldump --no-data deja su ESTRUCTURA en el
# mismo fichero: al restaurar quedan creadas y vacías. La lista sale de
# information_schema, así que las tablas chat_* futuras entran solas.
#
# Las facturas van SIN el PDF (decisión del usuario, 2026-12-06): el PDF está
# en facturas.contenido (MEDIUMBLOB) y era casi todo el peso de cada dump. Van
# las filas (proveedor, número, fecha, importe, vehículo…) con `contenido`
# vacío, para que el listado tenga sentido tras restaurar; el PDF se sube
# aparte, una sola vez por factura (1b, docs/BACKUPS.md §1.2). mysqldump no sabe saltarse
# una columna: la tabla se ignora en el dump principal y va ANTES, como
# estructura (--no-data) + INSERTs hechos con QUOTE() columna a columna. La
# lista de columnas sale de information_schema: las nuevas entran solas.
# Va antes y no después porque el fichero tiene que acabar en el «Dump
# completed» de un mysqldump (comprobación de abajo); FOREIGN_KEY_CHECKS=0
# porque al restaurar aún no existen vehicles ni users.
#
# El script del contenedor va por un heredoc con comillas: el host no expande
# nada, las variables ($MYSQL_DATABASE…) son las del contenedor.
docker exec -i "$MYSQL_C" sh -s <<'EN_EL_CONTENEDOR' | gzip > "${DUMP}.parcial"
set -e
export MYSQL_PWD="$MYSQL_ROOT_PASSWORD"
BD="$MYSQL_DATABASE"
tablas() { # tablas de la BD que cumplen la condición $1
  mysql -uroot -N -e "SELECT table_name FROM information_schema.tables
    WHERE table_schema = '$BD' AND table_type = 'BASE TABLE' AND $1
    ORDER BY table_name"
}
CHAT=$(tablas "LEFT(table_name, 5) = 'chat_'")
# Postulantes (v71): CV y datos personales con retención de 9 meses. Los dumps de
# Drive no se borran nunca, así que irían fuera: solo la estructura (docs/BACKUPS.md §1.3).
POSTULANTES=$(tablas "LEFT(table_name, 10) = 'postulante'")
FACTURAS=$(tablas "table_name = 'facturas'")

if [ -n "$FACTURAS" ]; then
  mysqldump -uroot --no-data --no-tablespaces --set-gtid-purged=OFF "$BD" facturas
  echo "-- Filas de facturas SIN el PDF (contenido vacío): docs/BACKUPS.md §1.2"
  echo "SET NAMES utf8mb4;"
  echo "SET @FK_ANTES = @@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS = 0;"
  # --raw: QUOTE() ya escapa; sin él, el cliente volvería a escapar las \.
  mysql -uroot -N -B --raw --default-character-set=utf8mb4 "$BD" <<'SQL'
SET SESSION group_concat_max_len = 65536;
SELECT CONCAT(
         'SELECT CONCAT(''INSERT INTO `facturas` (',
         GROUP_CONCAT(CONCAT('`', column_name, '`') ORDER BY ordinal_position SEPARATOR ', '),
         ') VALUES ('', ',
         GROUP_CONCAT(IF(column_name = 'contenido', 'QUOTE('''')', CONCAT('QUOTE(`', column_name, '`)'))
                      ORDER BY ordinal_position SEPARATOR ', '', '', '),
         ', '');'') FROM `facturas` ORDER BY id')
  INTO @q
  FROM information_schema.columns
 WHERE table_schema = DATABASE() AND table_name = 'facturas';
PREPARE filas FROM @q;
EXECUTE filas;
DEALLOCATE PREPARE filas;
SQL
  echo "SET FOREIGN_KEY_CHECKS = @FK_ANTES;"
fi

IGNORAR=""
for t in $CHAT $POSTULANTES $FACTURAS; do IGNORAR="$IGNORAR --ignore-table=$BD.$t"; done
# $IGNORAR sin comillas a propósito: son varios argumentos
mysqldump -uroot \
  --single-transaction --quick --routines --triggers --events \
  --no-tablespaces --set-gtid-purged=OFF $IGNORAR "$BD"
if [ -n "$CHAT$POSTULANTES" ]; then
  # --no-data de las dos familias: la estructura entra, las filas no
  mysqldump -uroot --no-data --no-tablespaces --set-gtid-purged=OFF "$BD" $CHAT $POSTULANTES
fi
EN_EL_CONTENEDOR

# Comprobaciones antes de darlo por bueno. Ojo: nada de `| grep -q` sobre el
# gzip -dc — con pipefail, grep corta, gzip recibe SIGPIPE y la tubería "falla"
# aunque el dump esté bien (le pasa al backup de maraya 1 día de cada 10).
gzip -t "${DUMP}.parcial" || fallo "gzip corrupto"
FINAL=$(gzip -dc "${DUMP}.parcial" | tail -n 1)
case "$FINAL" in
  *"Dump completed"*) ;;
  *) fallo "el dump no termina en «Dump completed» (cortado a medias)" ;;
esac
TABLAS_DUMP=$(gzip -dc "${DUMP}.parcial" | grep -c '^CREATE TABLE' || true)
TABLAS_BD=$(docker exec "$MYSQL_C" sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot -N -e \
  "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = \"$MYSQL_DATABASE\" AND table_type = \"BASE TABLE\""')
[ "$TABLAS_DUMP" -eq "$TABLAS_BD" ] \
  || fallo "el dump tiene ${TABLAS_DUMP} tablas y la BD ${TABLAS_BD}"

# Filas de facturas (sin PDF) frente a las de la BD. Solo AVISO y no fallo: el
# buzón puede meter una factura entre los dos SELECT, y eso no estropea la copia.
FACT_DUMP=$(gzip -dc "${DUMP}.parcial" | grep -c '^INSERT INTO `facturas`' || true)
FACT_BD=$(docker exec "$MYSQL_C" sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot -N -e \
  "SELECT COUNT(*) FROM \`$MYSQL_DATABASE\`.facturas" 2>/dev/null' || echo 0)
[ "$FACT_DUMP" -eq "$FACT_BD" ] \
  || log "AVISO: el dump tiene ${FACT_DUMP} facturas y la BD ${FACT_BD}" >&2

mv "${DUMP}.parcial" "$DUMP"
log "BD OK: ${DUMP} ($(du -h "$DUMP" | cut -f1), ${TABLAS_DUMP} tablas, ${FACT_DUMP} facturas sin PDF)"

find "${BACKUP_DIR}/db" -name "${STACK_NAME}_*.sql.gz" -mtime +"${RETENCION_DIAS}" -delete
find "${BACKUP_DIR}/db" -name "*.parcial" -mmin +120 -delete

# Lectura para el backend, que los sirve en /admin (docs/BACKUPS.md §9): la
# carpeta está montada en el contenedor, pero el backend corre como `appuser`
# y los dumps son de root con 600. Se le da lectura SOLO a su grupo, con el
# gid que tiene de verdad dentro del contenedor (no se adivina). Sin backend
# en marcha no pasa nada: se arregla en la pasada siguiente.
GID_APP=$(docker exec "$BACKEND_C" id -g 2>/dev/null || true)
if [ -n "$GID_APP" ]; then
  chgrp "$GID_APP" "${BACKUP_DIR}/db" "${BACKUP_DIR}/db/${STACK_NAME}_"*.sql.gz
  chmod 750 "${BACKUP_DIR}/db"
  chmod 640 "${BACKUP_DIR}/db/${STACK_NAME}_"*.sql.gz
else
  log "AVISO: ${BACKEND_C} no responde; los dumps no se podrán descargar desde /admin hasta la próxima pasada" >&2
fi

# ── 1b. PDF de las facturas, uno por fichero ───────────────────────────────
# Una factura no se edita nunca (si está mal se borra y se sube otra, con id
# nueva): basta sacar cada PDF una vez. El fichero local hace de «ya está» y
# se sube con --ignore-existing, como las fotos. Con LENGTH(contenido) > 0: tras
# restaurar un dump las filas llegan sin PDF, y esas ya están en el remoto.
# Se lee en HEX y se decodifica aquí (xxd): el cliente mysql no saca binario
# limpio. Se comprueba contra `tamano` y la cabecera %PDF- antes de darlo por bueno.
FACT_DIR="${BACKUP_DIR}/facturas"
mkdir -p "$FACT_DIR"
mysql_bd() { # consulta sobre la BD de la app, sin cabeceras, separada por tabuladores
  docker exec "$MYSQL_C" sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot -N -B "$MYSQL_DATABASE" -e "$1"' sh "$1"
}
FACT_IDS=""
if [ -n "$(mysql_bd "SHOW TABLES LIKE 'facturas'")" ]; then
  FACT_IDS=$(mysql_bd "SELECT id FROM facturas WHERE LENGTH(contenido) > 0 ORDER BY id")
fi
FACT_NUEVAS=0
for id in $FACT_IDS; do
  case "$id" in *[!0-9]*|'') fallo "id de factura raro: ${id}" ;; esac
  PDF="${FACT_DIR}/factura_${id}.pdf"
  [ -s "$PDF" ] && continue
  TAM=$(mysql_bd "SELECT tamano FROM facturas WHERE id = ${id}")
  mysql_bd "SELECT HEX(contenido) FROM facturas WHERE id = ${id}" | xxd -r -p > "${PDF}.parcial"
  [ "$(stat -c %s "${PDF}.parcial")" = "$TAM" ] \
    || fallo "el PDF de la factura ${id} no cuadra con su tamaño (${TAM} bytes)"
  [ "$(head -c 5 "${PDF}.parcial")" = "%PDF-" ] \
    || fallo "lo sacado de la factura ${id} no es un PDF"
  mv "${PDF}.parcial" "$PDF"
  FACT_NUEVAS=$((FACT_NUEVAS + 1))
done
log "PDF de facturas: ${FACT_NUEVAS} nuevos ($(find "$FACT_DIR" -name 'factura_*.pdf' | wc -l) en ${FACT_DIR})"

# ── 2. Copia fuera del servidor ────────────────────────────────────────────
if [ -z "$DESTINO_REMOTO" ]; then
  log "AVISO: sin DESTINO_REMOTO. La BD solo está en este disco y las fotos en NINGÚN sitio." >&2
  aviso fail
  exit 2
fi

[ -r "$RCLONE_CONF" ] || fallo "no encuentro la configuración de rclone (${RCLONE_CONF})"
command -v rclone >/dev/null || fallo "rclone no está instalado"

# Las fotos se leen del volumen en el host, no con docker cp: así solo se
# mandan las nuevas. La ruta se saca del contenedor, no se adivina el nombre
# del volumen (depende de COMPOSE_PROJECT_NAME).
UPLOADS=$(docker inspect -f   '{{range .Mounts}}{{if eq .Destination "/app/uploads"}}{{.Source}}{{end}}{{end}}' "$BACKEND_C")
[ -n "$UPLOADS" ] && [ -d "$UPLOADS" ] || fallo "no encuentro el volumen de fotos de ${BACKEND_C}"

# --ignore-existing: lo que ya está no se vuelve a mirar ni se pisa (todo lo
# que se sube es inmutable: dumps con fecha y fotos con nombre único). Las
# estadísticas salen una vez, al final, a nivel NOTICE para que lleguen al log.
# rclone reescribe RCLONE_CONF al renovar el token de Google: tiene que poder
# escribirlo (root, 600).
subir() {
  rclone --config "$RCLONE_CONF" copy "$1" "$2"     --ignore-existing --retries 3 --low-level-retries 10 --timeout 5m     --stats 1h --stats-one-line --stats-log-level NOTICE
}

subir "${BACKUP_DIR}/db/" "${DESTINO_REMOTO}/db/"
# Que el dump de hoy esté de verdad y con su tamaño: rclone da el tamaño ya
# descifrado, así que se compara con el local tal cual.
TAM_LOCAL=$(stat -c %s "$DUMP")
TAM_REMOTO=$(rclone --config "$RCLONE_CONF" lsf --format s --files-only   "${DESTINO_REMOTO}/db/$(basename "$DUMP")")
[ "$TAM_REMOTO" = "$TAM_LOCAL" ]   || fallo "el dump de hoy no está en el remoto o no cuadra (${TAM_REMOTO:-nada} frente a ${TAM_LOCAL} bytes)"
log "BD subida a ${DESTINO_REMOTO}/db/"

subir "${FACT_DIR}/" "${DESTINO_REMOTO}/facturas/"
# Son pocos: se comprueba que en el remoto están por lo menos todos los locales
# (puede haber más: los de facturas borradas se quedan, a propósito).
N_LOCAL=$(find "$FACT_DIR" -name 'factura_*.pdf' | wc -l)
N_REMOTO=$(rclone --config "$RCLONE_CONF" lsf --files-only "${DESTINO_REMOTO}/facturas/" | grep -c '^factura_[0-9]*\.pdf$' || true)
[ "$N_REMOTO" -ge "$N_LOCAL" ] \
  || fallo "en el remoto hay ${N_REMOTO} PDF de facturas y en local ${N_LOCAL}"
log "PDF de facturas subidos a ${DESTINO_REMOTO}/facturas/ (${N_REMOTO} en el remoto)"

subir "${UPLOADS}/" "${DESTINO_REMOTO}/uploads/"
log "fotos subidas a ${DESTINO_REMOTO}/uploads/ ($(du -sh "$UPLOADS" | cut -f1) en origen)"

aviso
log "=== backup OK ==="
