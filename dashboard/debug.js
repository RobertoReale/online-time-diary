// Debug page (PLAN.md task M1.4, spec milestone M1): the raw list of the stored sessions,
// newest first. It reads the database directly (extension pages share its origin) and
// asks the service worker to write the current activity ("Salva ora") through runtime
// messaging; nothing leaves the browser.

import { db } from '../background/db.js';

const tbody = document.getElementById('sessions');
const status = document.getElementById('status');
const saveButton = document.getElementById('save-now');
const refreshButton = document.getElementById('refresh');

const pad = (n) => String(n).padStart(2, '0');

/** Local date and 24-hour time, e.g. "2026-11-29 21:05:03"; empty for a missing value. */
function formatTime(ms) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** "45 s", "12 min 05 s", "1 h 02 min 05 s". */
function formatDuration(totalSec) {
  if (!Number.isFinite(totalSec)) return '';
  const sec = Math.max(0, Math.round(totalSec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h} h ${pad(m)} min ${pad(s)} s`;
  if (m > 0) return `${m} min ${pad(s)} s`;
  return `${s} s`;
}

function cell(text, className) {
  const td = document.createElement('td');
  td.textContent = text ?? '';
  if (className) td.className = className;
  return td;
}

function sessionRow(session) {
  const tr = document.createElement('tr');
  tr.dataset.id = session.id;
  tr.append(
    cell(formatTime(session.start), 'time'),
    cell(formatTime(session.end), 'time'),
    cell(formatDuration(session.durationSec), 'number'),
    cell(session.device),
    cell(session.source),
    cell(session.domain),
    cell(session.title),
    cell(session.mode),
  );
  return tr;
}

/** Re-reads every session and redraws the table, newest first. Resolves to their number. */
async function render() {
  const sessions = await db.sessions.orderBy('start').reverse().toArray();
  if (sessions.length === 0) {
    const tr = document.createElement('tr');
    const td = cell('Nessuna sessione salvata.');
    td.colSpan = 8;
    tr.append(td);
    tbody.replaceChildren(tr);
  } else {
    tbody.replaceChildren(...sessions.map(sessionRow));
  }
  return sessions.length;
}

function sessionCount(n) {
  return n === 1 ? '1 sessione' : `${n} sessioni`;
}

async function refresh() {
  try {
    const count = await render();
    status.textContent = `${sessionCount(count)} · aggiornato alle ${formatTime(Date.now()).slice(11)}`;
  } catch (error) {
    status.textContent = `Impossibile leggere il database: ${error?.message ?? error}`;
  }
}

async function saveNow() {
  saveButton.disabled = true;
  try {
    const answer = await chrome.runtime.sendMessage({ type: 'debug-flush' });
    if (!answer?.ok) throw new Error(answer?.error ?? 'nessuna risposta dal service worker');
    const count = await render();
    let written = `${answer.written} sessioni scritte`;
    if (answer.written === 0) written = 'nessuna attività in corso da salvare';
    if (answer.written === 1) written = '1 sessione scritta';
    status.textContent = `Salvato alle ${formatTime(Date.now()).slice(11)}: ${written} · ${sessionCount(count)} in elenco`;
  } catch (error) {
    status.textContent = `Salvataggio non riuscito: ${error?.message ?? error}`;
  } finally {
    saveButton.disabled = false;
  }
}

saveButton.addEventListener('click', saveNow);
refreshButton.addEventListener('click', refresh);
refresh();
