/**
 * services/textoCvPdf.worker.js
 * Lee el texto de un PDF de un CV en un hilo aparte (docs/MAPA_CODIGO.md §2.16).
 * Los CV llegan de cualquiera que escriba a rrhh@: un PDF hostil podría
 * bloquear el hilo principal (pdf.js en Node corre en él y un setTimeout no
 * salta con el hilo ocupado). Aquí, textoCv.service lo mata al vencer el plazo
 * o si pasa del tope de memoria, y la API sigue respondiendo.
 */

'use strict';

const { parentPort, workerData } = require('worker_threads');
const { textoDePdf } = require('./lectorFacturas.service');

textoDePdf(Buffer.from(workerData.buffer), { paginas: workerData.paginas, timeoutMs: workerData.timeoutMs })
  .then((texto) => parentPort.postMessage(texto || ''))
  .catch(() => parentPort.postMessage(''));
