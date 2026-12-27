'use strict';
const DB_NAME = 'film-wishlist-local';
const STORE = 'films';
const DB_VERSION = 1;
let db;
let films = [];
let actorNames = [];
let importMode = 'replace';
let activeFilmId = null;
let filmDialogMode = null;
let savingFilm = false;
const selectedGenres = new Set();
const $ = id => document.getElementById(id);

function openDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE)) database.createObjectStore(STORE, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function store(mode = 'readonly') { return db.transaction(STORE, mode).objectStore(STORE); }
function getAll() {
  return new Promise((resolve, reject) => {
    const request = store().getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function saveFilm(film) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE, 'readwrite');
    transaction.objectStore(STORE).put(film);
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error('Datenbanktransaktion abgebrochen.'));
  });
}
function deleteFilm(id) {
  return new Promise((resolve, reject) => {
    const request = store('readwrite').delete(id);
    request.onsuccess = resolve;
    request.onerror = () => reject(request.error);
  });
}
const unique = values => [...new Set(values)].sort((a, b) => a.localeCompare(b, 'de'));
function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}
function normalizedActorName(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('de').replace(/ß/g, 'ss').replace(/\s+/g,' ').trim();
}
function normalizeActors(values) {
  if (!Array.isArray(values)) return [];
  const seen = new Set();
  return values.filter(value => typeof value === 'string').map(value => value.trim()).filter(value => {
    const key = normalizedActorName(value);
    if (!key || seen.has(key)) return false;
    seen.add(key); return true;
  });
}
function filmActors(film) { return normalizeActors(film?.actors).slice(0, 3); }
function refreshActorNames() {
  const names = new Map();
  films.forEach(film => filmActors(film).forEach(name => { const key = normalizedActorName(name); if (!names.has(key)) names.set(key, name); }));
  actorNames = [...names.values()].sort((a,b) => a.localeCompare(b,'de'));
}
function updateActorSuggestions() {
  const query = normalizedActorName($('actorFilter').value);
  const matching = query ? actorNames.filter(name => normalizedActorName(name).includes(query)).slice(0, 25) : [];
  $('actorSuggestions').innerHTML = matching.map(name => `<option value="${escapeHTML(name)}"></option>`).join('');
  $('clearActor').classList.toggle('hidden', !$('actorFilter').value);
}
function allGenres() { return unique(films.flatMap(film => Array.isArray(film.genres) ? film.genres : [])); }
function allLocations() { return unique(films.flatMap(film => Array.isArray(film.locations) ? film.locations : [])); }
function fillSelect(id, values, placeholder) {
  const element = $(id);
  const previous = element.value;
  element.innerHTML = `<option value="">${escapeHTML(placeholder)}</option>` + values.map(value => `<option value="${escapeHTML(value)}">${escapeHTML(value)}</option>`).join('');
  if (values.includes(previous)) element.value = previous;
}
function selectedFilms() {
  const query = $('search').value.trim().toLocaleLowerCase('de');
  const location = $('locationFilter').value;
  const actor = normalizedActorName($('actorFilter').value);
  const exactActor = actorNames.some(name => normalizedActorName(name) === actor);
  const from = $('yearFrom').value === '' ? null : Number($('yearFrom').value);
  const to = $('yearTo').value === '' ? null : Number($('yearTo').value);
  const watched = $('watchedFilter').value;
  const remember = $('rememberFilter').value;
  const mode = $('genreMode').value;
  return films.filter(film => {
    if (query && !String(film.title || '').toLocaleLowerCase('de').includes(query)) return false;
    if (actor && !filmActors(film).some(name => exactActor ? normalizedActorName(name) === actor : normalizedActorName(name).includes(actor))) return false;
    if (location && !(film.locations || []).includes(location)) return false;
    if (from !== null && (film.year == null || film.year < from)) return false;
    if (to !== null && (film.year == null || film.year > to)) return false;
    if (watched === 'yes' && !film.watched) return false;
    if (watched === 'no' && film.watched) return false;
    if (remember === 'yes' && !film.remember) return false;
    if (remember === 'no' && film.remember) return false;
    if (selectedGenres.size) {
      const genres = film.genres || [];
      const matches = [...selectedGenres].filter(genre => genres.includes(genre)).length;
      if (mode === 'and' ? matches !== selectedGenres.size : matches === 0) return false;
    }
    return true;
  });
}
function renderGenreChips() {
  const genres = allGenres();
  const container = $('genreChips');
  if (!genres.length) {
    container.innerHTML = '<span class="muted">Noch keine Genres zugeordnet. Sie erscheinen hier nach dem Genre-Import oder können einzeln ergänzt werden.</span>';
    return;
  }
  container.innerHTML = genres.map(genre => `<button type="button" class="chip ${selectedGenres.has(genre) ? 'selected' : ''}" data-genre="${escapeHTML(genre)}" aria-pressed="${selectedGenres.has(genre)}">${escapeHTML(genre)}</button>`).join('');
  container.querySelectorAll('[data-genre]').forEach(button => button.addEventListener('click', () => {
    const genre = button.dataset.genre;
    selectedGenres.has(genre) ? selectedGenres.delete(genre) : selectedGenres.add(genre);
    render();
  }));
}
function validCoverUrl(film) {
  const url = typeof film?.coverUrl === 'string' ? film.coverUrl.trim() : '';
  return /^https:\/\//i.test(url) ? url : '';
}
function render() {
  fillSelect('locationFilter', allLocations(), 'Alle Orte');
  renderGenreChips();
  updateActorSuggestions();
  $('totalCount').textContent = films.length.toLocaleString('de');
  $('unwatchedCount').textContent = films.filter(film => !film.watched).length.toLocaleString('de');
  $('rememberCount').textContent = films.filter(film => film.remember).length.toLocaleString('de');
  const results = selectedFilms();
  $('resultCount').textContent = `${results.length.toLocaleString('de')} Treffer`;
  $('filmGrid').innerHTML = results.map(film => {
    const coverUrl = validCoverUrl(film);
    const cast = filmActors(film);
    return `
    <button type="button" class="film-card" data-id="${escapeHTML(film.id)}" aria-label="${escapeHTML(film.title)}, ${escapeHTML(film.year ?? 'Jahr unbekannt')} ansehen">
      <span class="film-thumb" aria-hidden="true">
        <svg class="film-thumb-fallback" viewBox="0 0 24 24" focusable="false"><path d="M4 8h16a2 2 0 0 1 2 2v9H2v-9a2 2 0 0 1 2-2Z"/><path d="m4 8 3-5 4 5 3-5 4 5 3-5"/><path d="M2 13h20"/></svg>
        ${coverUrl ? `<img class="film-cover" src="${escapeHTML(coverUrl)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : ''}
      </span>
      <span class="film-info"><span class="film-title">${escapeHTML(film.title)}</span><span class="film-meta">${film.year ? `${film.year} · ` : ''}${escapeHTML((film.genres || []).slice(0, 3).join(' · ') || 'Genre offen')}</span>${cast.length ? `<span class="film-cast">${escapeHTML(cast.join(' · '))}</span>` : ''}</span>
      <span class="card-flags">${film.remember ? '<span class="flag" aria-label="Merken">★</span>' : ''}${film.watched ? '<span class="flag" aria-label="Angeschaut">✓</span>' : ''}</span>
    </button>`;
  }).join('');
  $('filmGrid').querySelectorAll('.film-cover').forEach(image => {
    const fallback = image.previousElementSibling;
    const loaded = () => { fallback.hidden = true; };
    const failed = () => { image.remove(); fallback.hidden = false; };
    image.addEventListener('load', loaded, { once: true });
    image.addEventListener('error', failed, { once: true });
    if (image.complete) image.naturalWidth > 0 ? loaded() : failed();
  });
  $('emptyState').classList.toggle('hidden', films.length === 0 || results.length !== 0);
  $('welcomeState').classList.toggle('hidden', films.length !== 0);
  $('filmGrid').classList.toggle('hidden', films.length === 0);
  $('filmGrid').querySelectorAll('[data-id]').forEach(card => card.addEventListener('click', () => openDetails(card.dataset.id)));
}
function openFilmDialog() {
  const dialog = $('filmDialog');
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}
function showDetailCover(film) {
  const cover = $('detailCover');
  cover.querySelector('img')?.remove();
  const hero = $('detailHero');
  const fallback = $('detailCoverFallback');
  const message = $('detailCoverMessage');
  fallback.hidden = false;
  const url = validCoverUrl(film);
  cover.dataset.state = url ? 'loading' : 'empty';
  hero.classList.toggle('no-cover', !url);
  message.textContent = url ? 'Cover wird geladen …' : 'Kein Cover verfügbar';
  if (!url) return;
  const image = document.createElement('img');
  image.className = 'detail-image';
  image.alt = `Filmcover: ${film.title}`;
  image.decoding = 'async';
  image.referrerPolicy = 'no-referrer';
  image.addEventListener('load', () => {
    if (image.parentNode !== cover) return;
    cover.dataset.state = 'ready';
    fallback.hidden = true;
  }, { once: true });
  image.addEventListener('error', () => {
    if (image.parentNode !== cover) return;
    image.remove();
    cover.dataset.state = 'empty';
    hero.classList.add('no-cover');
    message.textContent = 'Cover nicht verfügbar';
    fallback.hidden = false;
  }, { once: true });
  cover.appendChild(image);
  image.src = url;
}
function setDetailStatus(id, value, symbol) {
  const element = $(id);
  element.textContent = value ? `${symbol} Ja` : 'Nein';
  element.classList.toggle('is-yes', !!value);
}
function openDetails(id) {
  const film = films.find(item => item.id === id);
  if (!film) return;
  activeFilmId = film.id;
  filmDialogMode = 'view';
  $('dialogTitle').textContent = 'Filmdetails';
  $('filmForm').classList.add('hidden');
  $('filmDetails').classList.remove('hidden');
  $('detailTitle').textContent = film.title;
  $('detailYear').textContent = film.year ?? 'Jahr unbekannt';
  $('detailGenres').textContent = (film.genres || []).join(' · ') || 'Nicht zugeordnet';
  $('detailLocations').textContent = (film.locations || []).join(', ') || 'Keine Angabe';
  const cast = filmActors(film);
  $('detailCastHeading').textContent = film.actorRole === 'Mitwirkende' ? 'Mitwirkende' : 'Hauptbesetzung';
  $('detailActors').innerHTML = cast.length ? cast.map(name => `<button type="button" class="actor-chip" data-actor="${escapeHTML(name)}" aria-label="Filme mit ${escapeHTML(name)} anzeigen">${escapeHTML(name)}</button>`).join('') : film.actorStatus === 'nicht_anwendbar' ? '<span class="muted">Keine Schauspielerbesetzung ausgewiesen</span>' : '<span class="muted">Keine Hauptbesetzung hinterlegt</span>';
  $('detailActors').querySelectorAll('[data-actor]').forEach(button => button.addEventListener('click', () => {
    resetFilters();
    $('actorFilter').value = button.dataset.actor;
    $('filmDialog').close();
    render();
    window.scrollTo({top:0,behavior:'smooth'});
  }));
  setDetailStatus('detailWatched', film.watched, '✓');
  setDetailStatus('detailRemember', film.remember, '★');
  $('detailNotes').textContent = film.notes || 'Keine Notizen';
  $('detailNotes').classList.toggle('muted', !film.notes);
  $('detailGenreStatus').textContent = film.genreMatch ? `Genre-Abgleich: ${film.genreMatch}` : '';
  $('detailGenreStatus').classList.toggle('hidden', !film.genreMatch);
  showDetailCover(film);
  openFilmDialog();
}
function openEditor(id = null) {
  const film = id ? films.find(item => item.id === id) : null;
  if (id && !film) return;
  activeFilmId = film?.id || null;
  filmDialogMode = 'edit';
  $('filmDetails').classList.add('hidden');
  $('filmForm').classList.remove('hidden');
  $('filmSaveError').classList.add('hidden');
  $('filmId').value = film?.id || '';
  $('dialogTitle').textContent = film ? 'Film bearbeiten' : 'Film hinzufügen';
  $('editTitle').value = film?.title || '';
  $('editYear').value = film?.year ?? '';
  $('editLocations').value = (film?.locations || []).join(', ');
  $('editGenres').value = (film?.genres || []).join(', ');
  $('editActors').value = filmActors(film).join(', ');
  $('genreStatus').textContent = film?.genreMatch ? `Genre-Abgleich: ${film.genreMatch}` : '';
  $('genreStatus').classList.toggle('hidden', !film?.genreMatch);
  $('editWatched').checked = !!film?.watched;
  $('editRemember').checked = !!film?.remember;
  $('editNotes').value = film?.notes || '';
  $('deleteBtn').classList.toggle('hidden', !film);
  openFilmDialog();
}
$('detailEditBtn').addEventListener('click', () => { if (activeFilmId) openEditor(activeFilmId); });
$('filmForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (filmDialogMode !== 'edit' || savingFilm) return;
  const title = $('editTitle').value.trim();
  if (!title) { $('editTitle').focus(); return; }
  const actors = normalizeActors($('editActors').value.split(','));
  if (actors.length > 3) {
    $('filmSaveError').textContent = 'Bitte höchstens drei Schauspieler eingeben.';
    $('filmSaveError').classList.remove('hidden');
    $('editActors').focus(); return;
  }
  savingFilm = true;
  $('saveFilmBtn').disabled = true;
  $('deleteBtn').disabled = true;
  $('cancelBtn').disabled = true;
  $('closeDialog').disabled = true;
  $('filmSaveError').classList.add('hidden');
  const id = $('filmId').value || `custom-${crypto.randomUUID()}`;
  const previous = films.find(film => film.id === id) || {};
  const genres = unique($('editGenres').value.split(',').map(value => value.trim()).filter(Boolean));
  const genresChanged = JSON.stringify(genres) !== JSON.stringify(unique(previous.genres || []));
  const film = {
    ...previous,
    id,
    title,
    year: $('editYear').value === '' ? null : Number($('editYear').value),
    locations: unique($('editLocations').value.split(',').map(value => value.trim()).filter(Boolean)),
    genres,
    actors,
    ...(JSON.stringify(actors) !== JSON.stringify(filmActors(previous)) ? { actorSource: 'Manuell gepflegt', actorSourceId: null, actorSourceUrl: null, actorStatus: actors.length === 3 ? 'vollständig' : actors.length ? 'teilweise' : 'nicht hinterlegt' } : {}),
    genreMatch: genresChanged && genres.length ? 'Manuell gepflegt' : (previous.genreMatch || ''),
    watched: $('editWatched').checked,
    remember: $('editRemember').checked,
    notes: $('editNotes').value.trim()
  };
  try {
    await saveFilm(film);
    await refresh();
    openDetails(id);
  } catch (error) {
    $('filmSaveError').textContent = 'Speichern fehlgeschlagen. Bitte versuche es erneut.';
    $('filmSaveError').classList.remove('hidden');
    console.error(error);
  } finally {
    savingFilm = false;
    ['saveFilmBtn','deleteBtn','cancelBtn','closeDialog'].forEach(id => { $(id).disabled = false; });
  }
});
$('deleteBtn').addEventListener('click', async () => {
  if (filmDialogMode !== 'edit' || savingFilm) return;
  const id = $('filmId').value;
  if (id && confirm('Diesen Film wirklich löschen?')) {
    await deleteFilm(id);
    $('filmDialog').close();
    await refresh();
  }
});
$('closeDialog').addEventListener('click', () => { if (!savingFilm) $('filmDialog').close(); });
$('cancelBtn').addEventListener('click', () => {
  if (savingFilm) return;
  if (activeFilmId) openDetails(activeFilmId);
  else $('filmDialog').close();
});
$('filmDialog').addEventListener('cancel', event => { if (savingFilm) event.preventDefault(); });
$('filmDialog').addEventListener('close', () => {
  activeFilmId = null;
  filmDialogMode = null;
  $('detailCover').querySelector('img')?.remove();
});
$('addBtn').addEventListener('click', () => openEditor());
$('importStartBtn').addEventListener('click', () => $('importFile').click());
['search', 'yearFrom', 'yearTo', 'genreMode', 'locationFilter', 'watchedFilter', 'rememberFilter'].forEach(id => {
  $(id).addEventListener(id === 'search' ? 'input' : 'change', render);
});
function resetFilters() {
  $('search').value = ''; $('yearFrom').value = ''; $('yearTo').value = '';
  $('genreMode').value = 'or'; $('locationFilter').value = '';
  $('watchedFilter').value = 'all'; $('rememberFilter').value = 'all';
  $('actorFilter').value = '';
  selectedGenres.clear();
}
$('resetFilters').addEventListener('click', () => { resetFilters(); render(); });
$('actorFilter').addEventListener('input', render);
$('clearActor').addEventListener('click', () => { $('actorFilter').value = ''; render(); });
function download(filename, data, mime) {
  const url = URL.createObjectURL(new Blob([data], { type: mime }));
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = filename;
  document.body.appendChild(anchor); anchor.click(); anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function exportData() {
  const backup = { version: 2, exportedAt: new Date().toISOString(), films };
  download(`film-wunschliste-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(backup, null, 2), 'application/json');
}
$('backupNav').addEventListener('click', () => $('backupDialog').showModal());
$('exportBtn').addEventListener('click', exportData);
$('importBtn').addEventListener('click', () => { importMode = 'replace'; $('importFile').click(); });
$('updateBtn').addEventListener('click', () => { importMode = 'merge'; $('importFile').click(); });
$('closeBackup').addEventListener('click', () => $('backupDialog').close());
$('importFile').addEventListener('change', async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const imported = Array.isArray(data) ? data : data.films;
    if (!Array.isArray(imported)) throw new Error('Die Datei enthält keine Filmliste.');
    const normalized = imported.map((film, index) => ({
      ...film,
      id: String(film.id || `import-${index + 1}`),
      title: String(film.title || '').trim(),
      year: Number.isInteger(film.year) ? film.year : null,
      genres: unique(Array.isArray(film.genres) ? film.genres.filter(Boolean).map(String) : []),
      ...(Array.isArray(film.actors) ? { actors: filmActors(film) } : {}),
      locations: unique(Array.isArray(film.locations) ? film.locations.filter(Boolean).map(String) : []),
      watched: !!film.watched,
      remember: !!film.remember,
      notes: String(film.notes || '')
    })).filter(film => film.title);
    const existing = await getAll();
    const existingById = new Map(existing.map(film => [film.id, film]));
    if (importMode === 'merge') {
      if (!confirm(`${normalized.length.toLocaleString('de')} Filme abgleichen und aktualisieren? Deine Markierungen „Angeschaut“ und „Merken“, Notizen sowie bisherige zusätzliche Filme bleiben erhalten.`)) return;
    } else {
      if (!confirm(`${normalized.length.toLocaleString('de')} Filme importieren? Die bisherige Liste auf diesem iPhone wird ersetzt. Exportiere vorher ein Backup, wenn du es behalten möchtest.`)) return;
    }
    const transaction = db.transaction(STORE, 'readwrite');
    const objectStore = transaction.objectStore(STORE);
    if (importMode === 'replace') objectStore.clear();
    let added = 0, updated = 0;
    normalized.forEach(film => {
      const previous = existingById.get(film.id);
      if (importMode === 'merge' && previous) {
        objectStore.put({
          ...previous,
          ...film,
          ...(previous.actorSource === 'Manuell gepflegt' || !Array.isArray(film.actors) || (!film.actors.length && filmActors(previous).length) ? { actors: filmActors(previous), actorSource: previous.actorSource, actorSourceId: previous.actorSourceId, actorSourceUrl: previous.actorSourceUrl, actorRole: previous.actorRole, actorStatus: previous.actorStatus } : {}),
          watched: !!previous.watched,
          remember: !!previous.remember,
          notes: previous.notes || film.notes || ''
        });
        updated++;
      } else {
        objectStore.put(film);
        added++;
      }
    });
    await new Promise((resolve, reject) => { transaction.oncomplete = resolve; transaction.onerror = () => reject(transaction.error); transaction.onabort = () => reject(transaction.error); });
    $('backupDialog').close(); await refresh();
    alert(importMode === 'merge'
      ? `Aktualisierung abgeschlossen: ${added} neu hinzugefügt, ${updated} aktualisiert. Deine persönlichen Markierungen und bisherigen zusätzlichen Filme blieben erhalten.`
      : `${normalized.length.toLocaleString('de')} Filme wurden importiert.`);
  } catch (error) {
    alert(`Import fehlgeschlagen: ${error.message}`);
  } finally { event.target.value = ''; importMode = 'replace'; }
});
$('aboutNav').addEventListener('click', () => $('infoDialog').showModal());
$('closeInfo').addEventListener('click', () => $('infoDialog').close());
$('homeNav').addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
$('closeWelcomeDialog').addEventListener('click', () => $('welcomeDialog').close());
async function refresh() {
  films = await getAll();
  refreshActorNames();
  films.sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999) || a.title.localeCompare(b.title, 'de'));
  render();
}
(async () => {
  try {
    db = await openDB();
    await refresh();
    if ('serviceWorker' in navigator) await navigator.serviceWorker.register('./sw.js').catch(() => {});
  } catch (error) {
    console.error(error);
    $('startupError').classList.remove('hidden');
  }
})();
