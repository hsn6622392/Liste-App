'use strict';
const DB_NAME = 'film-wishlist-local';
const STORE = 'films';
const LIST_STORE = 'lists';
const DB_VERSION = 2;
let db;
let films = [];
let lists = [];
let activeListId = null;
let view = 'films';
let editingListId = null;
let draftListFilmIds = new Set();
let editingFilmListIds = new Set();
let savingList = false;
let actorNames = [];
let importMode = 'replace';
let activeFilmId = null;
let filmDialogMode = null;
let savingFilm = false;
let sortDescending = false;
let refreshingData = false;
let refreshLabelTimer;
const sortCollator = new Intl.Collator('de');
const selectedGenres = new Set();
const $ = id => document.getElementById(id);

function openDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE)) database.createObjectStore(STORE, { keyPath: 'id' });
      if (!database.objectStoreNames.contains(LIST_STORE)) database.createObjectStore(LIST_STORE, { keyPath: 'id' });
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => { database.close(); if (db === database) db = null; };
      resolve(database);
    };
    request.onblocked = () => {
      $('startupError').textContent = 'Bitte schließe andere geöffnete Fenster der Filmliste, damit die lokale Datenbank aktualisiert werden kann.';
      $('startupError').classList.remove('hidden');
    };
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
function getLists() {
  return new Promise((resolve, reject) => {
    const request = db.transaction(LIST_STORE, 'readonly').objectStore(LIST_STORE).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error || new Error('Datenbankfehler.'));
    transaction.onabort = () => reject(transaction.error || new Error('Datenbanktransaktion abgebrochen.'));
  });
}
// Movie metadata and list memberships are written in one atomic transaction.
function saveFilm(film, membership = null) {
  const transaction = db.transaction(membership ? [STORE, LIST_STORE] : STORE, 'readwrite');
  const done = transactionDone(transaction);
  transaction.objectStore(STORE).put(film);
  if (membership) {
    const listStore = transaction.objectStore(LIST_STORE);
    const request = listStore.getAll();
    request.onsuccess = () => {
      for (const list of request.result) {
        if (!membership.known.has(list.id)) continue;
        const ids = new Set(list.filmIds || []);
        const has = ids.has(film.id);
        const wanted = membership.selected.has(list.id);
        if (has === wanted) continue;
        wanted ? ids.add(film.id) : ids.delete(film.id);
        listStore.put({ ...list, filmIds: [...ids] });
      }
    };
  }
  return done;
}
function deleteFilm(id) {
  const transaction = db.transaction([STORE, LIST_STORE], 'readwrite');
  const done = transactionDone(transaction);
  transaction.objectStore(STORE).delete(id);
  const listStore = transaction.objectStore(LIST_STORE);
  const request = listStore.getAll();
  request.onsuccess = () => request.result.forEach(list => {
    const oldIds = list.filmIds || [];
    if (oldIds.includes(id)) listStore.put({ ...list, filmIds: oldIds.filter(filmId => filmId !== id) });
  });
  return done;
}
function putList(list) {
  const transaction = db.transaction(LIST_STORE, 'readwrite');
  const done = transactionDone(transaction);
  transaction.objectStore(LIST_STORE).put(list);
  return done;
}
function deleteList(id) {
  const transaction = db.transaction(LIST_STORE, 'readwrite');
  const done = transactionDone(transaction);
  transaction.objectStore(LIST_STORE).delete(id);
  return done;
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
function filmActors(film) { return normalizeActors(film?.actors); }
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
// Only sort the current results. The database and each film's original genre list stay untouched.
function sortResults(results, field, descending) {
  const direction = descending ? -1 : 1;
  const titleOf = film => String(film.title || '');
  const yearOf = film => Number.isInteger(film.year) ? film.year : null;
  const genreOf = film => (Array.isArray(film.genres) ? film.genres : [])
    .filter(value => typeof value === 'string' && value.trim())
    .map(value => value.trim()).sort(sortCollator.compare)[0] || null;
  const entries = results.map(film => ({
    film, title: titleOf(film), year: yearOf(film), genre: field === 'genre' ? genreOf(film) : null
  }));
  function compareMissingLast(a, b, compare, order = 1) {
    if (a === null) return b === null ? 0 : 1;
    if (b === null) return -1;
    return order * compare(a, b);
  }
  entries.sort((a, b) => {
    let primary;
    if (field === 'title') primary = direction * sortCollator.compare(a.title, b.title);
    else if (field === 'genre') primary = compareMissingLast(a.genre, b.genre, sortCollator.compare, direction);
    else primary = compareMissingLast(a.year, b.year, (x, y) => x - y, direction);
    // When the primary values tie, keep secondary ordering stable: title A–Z, then year.
    return primary || sortCollator.compare(a.title, b.title)
      || compareMissingLast(a.year, b.year, (x, y) => x - y)
      || sortCollator.compare(String(a.film.id), String(b.film.id));
  });
  return entries.map(entry => entry.film);
}
function updateSortControls() {
  $('sortArrow').textContent = sortDescending ? '↓' : '↑';
  $('sortDirectionLabel').textContent = sortDescending ? 'Absteigend' : 'Aufsteigend';
  $('sortDirection').setAttribute('aria-pressed', String(sortDescending));
  $('sortDirection').setAttribute('aria-label', sortDescending
    ? 'Sortierrichtung: absteigend. Aufsteigend sortieren'
    : 'Sortierrichtung: aufsteigend. Absteigend sortieren');
  $('sortGenreHint').classList.toggle('hidden', $('sortField').value !== 'genre');
}
// Only the search index is normalized. Display, sort and export keep the original title.
const titleIndex = new WeakMap();
function searchWords(value, expandUmlauts = false) {
  let s = String(value ?? '').normalize('NFC').toLocaleLowerCase('de');
  if (expandUmlauts) s = s.replace(/ä/g,'ae').replace(/ö/g,'oe').replace(/ü/g,'ue');
  return s.normalize('NFKD').replace(/\p{M}/gu,'').replace(/ß/g,'ss')
    .replace(/ı/g,'i').replace(/[’‘'ʼ`´]/gu,'')
    .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
}
function titleQuery(input) {
  const words = searchWords(input);
  if (!words) return null;
  const terms = words.split(' ');
  return { joined: terms.join(''), terms };
}
function matchesTitle(film, query, includeYear = false) {
  if (!query) return true;
  let index = titleIndex.get(film);
  if (!index || index.title !== film.title) {
    const plain = searchWords(film.title);
    const expanded = searchWords(film.title, true);
    const forms = [...new Set([plain, expanded])].map(words =>
      ({ words, joined: words.replace(/ /g, '') }));
    index = { title: film.title, forms };
    titleIndex.set(film, index);
  }
  const year = includeYear && film.year != null ? String(film.year) : '';
  if (index.forms.some(form => form.joined.includes(query.joined))) return true;
  return query.terms.every(term =>
    (year && year.includes(term)) || index.forms.some(form =>
      term.length < 3 ? form.words.startsWith(term) || form.words.includes(' ' + term)
                      : form.joined.includes(term)));
}

function selectedFilms() {
  const query = titleQuery($('search').value);
  const location = $('locationFilter').value;
  const actor = normalizedActorName($('actorFilter').value);
  const exactActor = actorNames.some(name => normalizedActorName(name) === actor);
  const from = $('yearFrom').value === '' ? null : Number($('yearFrom').value);
  const to = $('yearTo').value === '' ? null : Number($('yearTo').value);
  const watched = $('watchedFilter').value;
  const remember = $('rememberFilter').value;
  const favorite = $('favoriteFilter').value;

  const mode = $('genreMode').value;
  const activeList = lists.find(list => list.id === activeListId);
  const listFilmIds = activeList ? new Set(activeList.filmIds) : null;
  const results = films.filter(film => {
    if (listFilmIds && !listFilmIds.has(film.id)) return false;
    if (!matchesTitle(film, query)) return false;
    if (actor && !filmActors(film).some(name => exactActor ? normalizedActorName(name) === actor : normalizedActorName(name).includes(actor))) return false;
    if (location && !(film.locations || []).includes(location)) return false;
    if (from !== null && (film.year == null || film.year < from)) return false;
    if (to !== null && (film.year == null || film.year > to)) return false;
    if (watched === 'yes' && !film.watched) return false;
    if (watched === 'no' && film.watched) return false;
    if (remember === 'yes' && !film.remember) return false;
    if (remember === 'no' && film.remember) return false;
    if (favorite === 'yes' && !film.favorite) return false;
    if (favorite === 'no' && film.favorite) return false;
    if (selectedGenres.size) {
      const genres = film.genres || [];
      const matches = [...selectedGenres].filter(genre => genres.includes(genre)).length;
      if (mode === 'and' ? matches !== selectedGenres.size : matches === 0) return false;
    }
    return true;
  });
  return sortResults(results, $('sortField').value || 'year', sortDescending);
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
const coverSources = new WeakMap();
function loadThumbnail(image) {
  const src = coverSources.get(image);
  if (!src || !image.isConnected) return;
  coverSources.delete(image);
  const fallback = image.previousElementSibling;
  image.onload = () => { fallback.hidden = true; };
  image.onerror = () => { image.remove(); fallback.hidden = false; };
  image.src = src;
}
const coverObserver = typeof IntersectionObserver === 'undefined' ? null :
  new IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) {
      coverObserver.unobserve(entry.target);
      loadThumbnail(entry.target);
    }
  }, {rootMargin:'600px 0px'});
function validCoverUrl(film) {
  if (typeof film?.coverData === 'string' && /^data:image\/(?:webp;base64,UklGR|jpeg;base64,\/9j\/)[A-Za-z0-9+/=]+$/.test(film.coverData)) return film.coverData;
  const url = typeof film?.coverUrl === 'string' ? film.coverUrl.trim() : '';
  return /^https:\/\//i.test(url) ? url : '';
}
function updateCounters() {
  if ($('markedDialog').open) drawMarked();
  $('totalCount').textContent = films.length.toLocaleString('de');
  $('unwatchedCount').textContent = films.filter(film => !film.watched).length.toLocaleString('de');
  $('rememberCount').textContent = films.filter(film => film.remember).length.toLocaleString('de');
  $('favoriteCount').textContent = films.filter(film => film.favorite).length.toLocaleString('de');
}
function cardFlags(film) {
  return `${film.remember ? '<span class="flag" aria-label="Watchlist" title="Watchlist">★</span>' : ''}${film.watched ? '<span class="flag" aria-label="Angeschaut" title="Angeschaut">✓</span>' : ''}${film.favorite ? '<span class="flag favorite-flag" aria-label="Lieblingsfilm" title="Lieblingsfilm">♥</span>' : ''}`;
}
function cardLabel(film) {
  return `${film.title}, ${film.year ?? 'Jahr unbekannt'}${film.remember ? ', Watchlist' : ''}${film.watched ? ', angeschaut' : ''}${film.favorite ? ', Lieblingsfilm' : ''} ansehen`;
}
function clearObservedCovers(grid) {
  if (coverObserver) grid.querySelectorAll('.film-cover').forEach(image => coverObserver.unobserve(image));
}
function drawCards(grid, results) {
  clearObservedCovers(grid);
  const sources = [];
  grid.innerHTML = results.map(film => {
    const coverUrl = validCoverUrl(film);
    if (coverUrl) sources.push(coverUrl);
    const cast = filmActors(film);
    return `
    <button type="button" class="film-card" data-id="${escapeHTML(film.id)}" aria-label="${escapeHTML(cardLabel(film))}">
      <span class="film-thumb" aria-hidden="true">
        <svg class="film-thumb-fallback" viewBox="0 0 24 24" focusable="false"><path d="M4 8h16a2 2 0 0 1 2 2v9H2v-9a2 2 0 0 1 2-2Z"/><path d="m4 8 3-5 4 5 3-5 4 5 3-5"/><path d="M2 13h20"/></svg>
        ${coverUrl ? `<img class="film-cover" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : ''}
      </span>
      <span class="film-info"><span class="film-title">${escapeHTML(film.title)}</span><span class="film-meta">${film.year ? `${film.year} · ` : ''}${escapeHTML((film.genres || []).slice(0, 3).join(' · ') || 'Genre offen')}</span>${cast.length ? `<span class="film-cast">${escapeHTML(cast.slice(0, 3).join(' · '))}${cast.length > 3 ? ' · +' + (cast.length - 3) : ''}</span>` : ''}</span>
      <span class="card-flags">${cardFlags(film)}</span>
    </button>`;
  }).join('');
  grid.querySelectorAll('.film-cover').forEach((image, index) => {
    coverSources.set(image, sources[index]);
    if (coverObserver) coverObserver.observe(image);
    else loadThumbnail(image);
  });
  grid.querySelectorAll('[data-id]').forEach(card => card.addEventListener('click', () => openDetails(card.dataset.id)));
}

let markedField = 'remember';
function drawMarked() {
  const grid = $('markedGrid');
  const top = grid.scrollTop;
  const previous = document.activeElement;
  const items = sortResults(films.filter(film => film[markedField]), $('sortField').value || 'year', sortDescending);
  $('markedTitle').textContent = markedField === 'remember' ? 'Watchlist' : 'Lieblingsfilme';
  $('markedCount').textContent = '(' + items.length.toLocaleString('de') + ')';
  $('markedEmpty').hidden = items.length > 0;
  $('markedEmpty').textContent = markedField === 'remember'
    ? 'Deine Watchlist ist leer. Tippe in den Filmdetails auf „Watchlist“, um einen Film hinzuzufügen.'
    : 'Noch keine Lieblingsfilme. Tippe in den Filmdetails auf „Lieblingsfilm“, um einen Film hinzuzufügen.';
  const selected = grid.contains(previous) ? previous.dataset.id : null;
  drawCards(grid, items);
  if (selected) (grid.querySelector('[data-id="' + CSS.escape(selected) + '"]') || $('markedClose')).focus({preventScroll:true});
  grid.scrollTop = top;
}
for (const field of ['remember','favorite']) {
  $(field + 'Open').addEventListener('click', () => {
    markedField = field;
    $('markedDialog').showModal();
    drawMarked();
    $('markedGrid').scrollTop = 0;
  });
}
$('markedClose').addEventListener('click', () => $('markedDialog').close());
$('markedDialog').addEventListener('close', () => {
  if ($('markedDialog').open) return;
  clearObservedCovers($('markedGrid'));
  $('markedGrid').replaceChildren();
});

function render() {
  renderListOverview();
  renderActiveList();
  fillSelect('locationFilter', allLocations(), 'Alle Orte');
  renderGenreChips();
  updateActorSuggestions();
  updateSortControls();
  updateCounters();
  const results = selectedFilms();
  $('resultCount').textContent = `${results.length.toLocaleString('de')} Treffer`;
  drawCards($('filmGrid'), results);
  $('emptyState').innerHTML = activeListId && !lists.find(list => list.id === activeListId)?.filmIds.length
    ? 'Diese Liste ist noch leer.<br><span>Über „Bearbeiten“ kannst du Filme hinzufügen.</span>'
    : 'Keine Filme gefunden.<br><span>Ändere deine Suche oder Filter.</span>';
  $('emptyState').classList.toggle('hidden', (!activeListId && films.length === 0) || results.length !== 0);
  $('welcomeState').classList.toggle('hidden', films.length !== 0 || !!activeListId);
  $('filmGrid').classList.toggle('hidden', films.length === 0);

}
function openFilmDialog() {
  const dialog = $('filmDialog');
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}
function resetPoster(){
 const dialog=$('filmDialog')
 dialog.classList.remove('coverBackdrop')
 dialog.style.removeProperty('--poster')
}
function showDetailCover(film) {
  resetPoster()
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
    if(filmDialogMode==='view'&&activeFilmId===film.id){
      const dialog=$('filmDialog')
      dialog.style.setProperty('--poster','url('+JSON.stringify(image.src)+')')
      dialog.classList.add('coverBackdrop')
    }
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
const statusFields = [
  ['watched', 'detailWatched', '✓'],
  ['remember', 'detailRemember', '★'],
  ['favorite', 'detailFavorite', '♥']
];
function showStatuses(film) {
  for (const [field, id, symbol] of statusFields) {
    const value = !!film[field];
    const label = $(id);
    label.textContent = value ? symbol + ' Ja' : 'Nein';
    label.classList.toggle('is-yes', value);
    label.parentElement.setAttribute('aria-pressed', String(value));
  }
}

let pendingMarks = 0;
async function toggleMark(field) {
  if (filmDialogMode !== 'view' || !$('filmDialog').open) return;
  const id = activeFilmId;
  pendingMarks++;
  $('detailEditBtn').disabled = true;
  try {
    // IndexedDB serializes the read and write, including rapid consecutive taps.
    const tx = db.transaction(STORE, 'readwrite');
    const done = transactionDone(tx);
    const table = tx.objectStore(STORE);
    const read = table.get(id);
    read.onsuccess = () => {
      const current = read.result;
      if (!current) { tx.abort(); return; }
      current[field] = !current[field];
      table.put(current);
    };
    await done;
    const film = films.find(item => item.id === id);
    if (!film) return;
    for (const [key] of statusFields) film[key] = !!read.result[key];
    if (activeFilmId === id && filmDialogMode === 'view') showStatuses(film);
    updateCounters();
    const card = $('filmGrid').querySelector('[data-id="' + CSS.escape(id) + '"]');
    const matches = statusFields.every(([key]) => {
      const filter = $(key + 'Filter').value;
      return filter === 'all' || (filter === 'yes') === film[key];
    });
    if (card && matches) {
      card.querySelector('.card-flags').innerHTML = cardFlags(film);
      card.setAttribute('aria-label', cardLabel(film));
    } else if (!!card !== matches) {
      render();
    }
  } catch (error) {
    console.error(error);
    alert('Die Markierung konnte nicht gespeichert werden. Bitte versuche es erneut.');
  } finally {
    pendingMarks--;
    $('detailEditBtn').disabled = pendingMarks > 0;
  }
}
for (const [field, id] of statusFields) {
  $(id).parentElement.addEventListener('click', () => toggleMark(field));
}
function setStreamingLinks(film) {
  // Remove collection labels only from the search, never from the saved title.
  const title = String(film.title || '').trim();
  const query = title.replace(/(?:\s+-\s+(?:Englisch|Türkisch|Japanisch|CD\s*\d+)|\s+\((?:alte Synchro|Farbfassung)\))$/i, '').trim() || title;
  const ids = [...new Set([film.imdbId, film.genreSourceId, film.actorSourceId]
    .filter(id => typeof id === 'string' && /^tt\d{7,10}$/.test(id)))];
  const wse = new URL('https://www.werstreamt.es/filme-serien/');
  wse.searchParams.set('q', ids.length === 1 ? ids[0] : query);
  const jw = new URL('https://www.justwatch.com/de/Suche');
  jw.searchParams.set('q', query);
  $('streamWse').href = wse.href;
  $('streamJw').href = jw.href;
}

function minutesOf(film) {
  const raw = film?.runtimeMinutes;
  return Number.isInteger(Number(raw)) && Number(raw)>0 ? Number(raw) : null;
}
function runtimeText(film) {
  const m=minutesOf(film);
  if (!m) return 'Keine Angabe';
  const rest=m%60;
  return m<60 ? m+' Min.' : Math.floor(m/60)+' Std.'+(rest?' '+rest+' Min.':'');
}
function openDetails(id) {
  const film = films.find(item => item.id === id);
  if (!film) return;
  activeFilmId = film.id;
  filmDialogMode = 'view';
  clearCoverEdit();
  $('dialogTitle').textContent = 'Filmdetails';
  $('filmForm').classList.add('hidden');
  $('filmDetails').classList.remove('hidden');
  $('detailTitle').textContent = film.title;
  $('detailYear').textContent = film.year ?? 'Jahr unbekannt';
  $('detailGenres').textContent = (film.genres || []).join(' · ') || 'Nicht zugeordnet';
  $('detailRuntime').textContent = runtimeText(film);
  $('detailLocations').textContent = (film.locations || []).join(', ') || 'Keine Angabe';
  const cast = filmActors(film);
  $('detailCastHeading').textContent = film.actorRole === 'Mitwirkende' ? 'Mitwirkende' : (cast.length > 3 ? 'Besetzung' : 'Hauptbesetzung');
  $('detailActors').innerHTML = cast.length ? cast.map(name => `<button type="button" class="actor-chip" data-actor="${escapeHTML(name)}" aria-label="Filme mit ${escapeHTML(name)} anzeigen">${escapeHTML(name)}</button>`).join('') : film.actorStatus === 'nicht_anwendbar' ? '<span class="muted">Keine Schauspielerbesetzung ausgewiesen</span>' : '<span class="muted">Keine Hauptbesetzung hinterlegt</span>';
  $('detailActors').querySelectorAll('[data-actor]').forEach(button => button.addEventListener('click', () => {
    resetFilters();
    $('actorFilter').value = button.dataset.actor;
    $('filmDialog').close();
    if ($('markedDialog').open) $('markedDialog').close();
    render();
    window.scrollTo({top:0,behavior:'smooth'});
  }));
  showStatuses(film);
  const plot = typeof film.plot === 'string' ? film.plot.trim() : '';
  setStreamingLinks(film);
  $('detailPlot').textContent = plot;
  $('detailPlotSection').hidden = !plot;
  const credit = $('plotCredit');
  const source = film.plotSourceUrl || '';
  const omdb = /^https:\/\/www\.omdb\.org\/de\/de\/movie\/[0-9]+\/history$/.test(source);
  const tmdb = /^https:\/\/www\.themoviedb\.org\/movie\/[0-9]+\?language=de-DE$/.test(source);
  credit.hidden = !(omdb || tmdb);
  credit.removeAttribute('href');
  credit.textContent = omdb ? 'omdb' : tmdb ? 'TMDB' : '';
  if (!credit.hidden) {
    credit.href = source;
    credit.setAttribute('aria-label', omdb ? 'Versionsverlauf bei omdb öffnen' : 'Film bei TMDB öffnen');
  }
  const memberships = sortedLists().filter(list => list.filmIds.includes(film.id));
  $('detailLists').innerHTML = memberships.length
    ? memberships.map(list => '<span class="membership-chip">' + escapeHTML(list.name) + '</span>').join('')
    : '<span class="muted">In keiner eigenen Liste</span>';
  $('detailNotes').textContent = film.notes || 'Keine Notizen';
  $('detailNotes').classList.toggle('muted', !film.notes);
  $('detailGenreStatus').textContent = film.genreMatch ? `Genre-Abgleich: ${film.genreMatch}` : '';
  $('detailGenreStatus').classList.toggle('hidden', !film.genreMatch);
  showDetailCover(film);
  openFilmDialog();
}
let coverEdit = null;
function clearCoverEdit() {
  coverEdit = null;
  $('coverFile').value = '';
  $('coverSample').removeAttribute('src');
  $('saveFilmBtn').disabled = savingFilm;
}
function renderCoverEdit() {
  const {src, change} = coverEdit;
  const image = $('coverSample');
  image.hidden = !src;
  if (src) image.src = src;
  else image.removeAttribute('src');
  $('pickCover').textContent = src ? 'Cover ersetzen' : 'Cover auswählen';
  $('removeCover').hidden = !src;
  $('undoCover').hidden = !change;
  $('coverHint').textContent = change
    ? (src ? 'Wird beim Speichern lokal abgelegt.' : 'Wird beim Speichern entfernt.')
    : (src ? '' : 'Bild aus Fotos oder Dateien auswählen.');
}
function beginCoverEdit(film) {
  clearCoverEdit();
  const src = validCoverUrl(film);
  coverEdit = { original: src, src, busy:false, change:null };
  renderCoverEdit();
}
$('pickCover').onclick = () => $('coverFile').click();
$('removeCover').onclick = () => {
  if (!coverEdit || savingFilm || coverEdit.busy) return;
  coverEdit.src = '';
  coverEdit.change = coverEdit.original ? customCover('') : null;
  renderCoverEdit();
};
$('undoCover').onclick = () => {
  if (!coverEdit || savingFilm || coverEdit.busy) return;
  coverEdit.src = coverEdit.original;
  coverEdit.change = null;
  renderCoverEdit();
};
function customCover(data) {
  return {coverData:data,coverUrl:'',coverSourceUrl:'',coverManual:true};
}
async function resizeCover(file) {
  const image = new Image();
  const url = URL.createObjectURL(file);
  try {
    image.src = url;
    await image.decode();
    const scale = Math.min(1,360/image.naturalWidth,540/image.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1,Math.round(image.naturalWidth*scale));
    canvas.height = Math.max(1,Math.round(image.naturalHeight*scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#10151f';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    let data = canvas.toDataURL('image/webp',0.82);
    if (!data.startsWith('data:image/webp;')) data = canvas.toDataURL('image/jpeg',0.84);
    if (!validCoverUrl({coverData:data})) throw Error('Bildformat');
    return data;
  } finally { URL.revokeObjectURL(url); }
}
function coverBusy(busy) {
  for (const id of ['pickCover','removeCover','undoCover','saveFilmBtn']) $(id).disabled = busy || savingFilm;
}
$('coverFile').onchange = async event => {
  const file = event.target.files[0], edit = coverEdit;
  event.target.value = '';
  if (!file || !edit || edit.busy || savingFilm) return;
  edit.busy = true;
  coverBusy(true);
  $('coverHint').textContent = 'Bild wird verkleinert …';
  try {
    const data = await resizeCover(file);
    if (edit !== coverEdit) return;
    edit.src = data;
    edit.change = customCover(data);
    renderCoverEdit();
  } catch {
    if (edit === coverEdit) $('coverHint').textContent = 'Bild nicht lesbar. Bitte ein anderes Foto, JPEG oder PNG auswählen.';
  } finally {
    edit.busy = false;
    if (edit === coverEdit) coverBusy(false);
  }
};
function openEditor(id = null) {
  const film = id ? films.find(item => item.id === id) : null;
  if (id && !film) return;
  activeFilmId = film?.id || null;
  resetPoster();filmDialogMode = 'edit';
  beginCoverEdit(film);
  coverBusy(false);
  $('filmDetails').classList.add('hidden');
  $('filmForm').classList.remove('hidden');
  $('filmSaveError').classList.add('hidden');
  $('filmId').value = film?.id || '';
  $('dialogTitle').textContent = film ? 'Film bearbeiten' : 'Film hinzufügen';
  $('editTitle').value = film?.title || '';
  $('editYear').value = film?.year ?? '';
  $('editRuntime').value = minutesOf(film) ?? '';
  $('editLocations').value = (film?.locations || []).join(', ');
  $('editGenres').value = (film?.genres || []).join(', ');
  $('editActors').value = filmActors(film).join('\n');
  $('genreStatus').textContent = film?.genreMatch ? `Genre-Abgleich: ${film.genreMatch}` : '';
  $('genreStatus').classList.toggle('hidden', !film?.genreMatch);
  $('editWatched').checked = !!film?.watched;
  $('editRemember').checked = !!film?.remember;
  $('editFavorite').checked = !!film?.favorite;
  renderFilmListChoices(film?.id || null);
  $('editPlot').value = typeof film?.plot === 'string' ? film.plot : '';
  $('editNotes').value = film?.notes || '';
  $('deleteBtn').classList.toggle('hidden', !film);
  openFilmDialog();
}
$('detailEditBtn').addEventListener('click', () => { if (activeFilmId) openEditor(activeFilmId); });
$('filmForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (filmDialogMode !== 'edit' || savingFilm || coverEdit?.busy) return;
  const title = $('editTitle').value.trim();
  if (!title) { $('editTitle').focus(); return; }
  const actors = normalizeActors($('editActors').value.split(/[,;\r\n]+/));
  savingFilm = true;
  coverBusy(true);
  $('deleteBtn').disabled = true;
  $('cancelBtn').disabled = true;
  $('closeDialog').disabled = true;
  $('filmSaveError').classList.add('hidden');
  const id = $('filmId').value || `custom-${crypto.randomUUID()}`;
  const previous = films.find(film => film.id === id) || {};
  const genres = unique($('editGenres').value.split(',').map(value => value.trim()).filter(Boolean));
  const plot = $('editPlot').value.trim();
  const oldPlot = typeof previous.plot === 'string' ? previous.plot.replace(/\r\n?/g, '\n').trim() : '';
  const genresChanged = JSON.stringify(genres) !== JSON.stringify(unique(previous.genres || []));
  const film = {
    ...previous,
    ...coverEdit?.change,
    ...(Number($('editRuntime').value)!==Number(minutesOf(previous)) ? {runtimeMinutes:Number($('editRuntime').value)||null,runtimeManual:true} : {}),
    ...(plot !== oldPlot ? { plot, plotManual: true, plotSource: 'Manuell gepflegt', plotSourceUrl: '' } : {}),
    id,
    title,
    year: $('editYear').value === '' ? null : Number($('editYear').value),
    locations: unique($('editLocations').value.split(',').map(value => value.trim()).filter(Boolean)),
    genres,
    actors,
    ...(JSON.stringify(actors) !== JSON.stringify(filmActors(previous)) ? { actorSource: 'Manuell gepflegt', actorSourceId: null, actorSourceUrl: null, actorStatus: actors.length >= 3 ? 'vollständig' : actors.length ? 'teilweise' : 'nicht hinterlegt' } : {}),
    genreMatch: genresChanged && genres.length ? 'Manuell gepflegt' : (previous.genreMatch || ''),
    watched: $('editWatched').checked,
    // Keep the existing remember field for backward-compatible Watchlist data.
    remember: $('editRemember').checked,
    favorite: $('editFavorite').checked,
    notes: $('editNotes').value.trim()
  };
  try {
    const selected = new Set(Array.from($('editFilmLists').querySelectorAll('input[data-membership]:checked'), input => input.dataset.membership));
    await saveFilm(film, { known: editingFilmListIds, selected });
    await refresh();
    openDetails(id);
  } catch (error) {
    $('filmSaveError').textContent = 'Speichern fehlgeschlagen. Bitte versuche es erneut.';
    $('filmSaveError').classList.remove('hidden');
    console.error(error);
  } finally {
    savingFilm = false;
    coverBusy(false);
    ['saveFilmBtn','deleteBtn','cancelBtn','closeDialog'].forEach(id => { $(id).disabled = false; });
  }
});
$('deleteBtn').addEventListener('click', async () => {
  if (filmDialogMode !== 'edit' || savingFilm || coverEdit?.busy) return;
  const id = $('filmId').value;
  if (id && confirm('Diesen Film wirklich löschen?')) {
    try {
      await deleteFilm(id);
      $('filmDialog').close();
      await refresh();
    } catch (error) {
      console.error(error);
      $('filmSaveError').textContent = 'Löschen fehlgeschlagen. Bitte versuche es erneut.';
      $('filmSaveError').classList.remove('hidden');
    }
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
  resetPoster();filmDialogMode = null;
  clearCoverEdit();
  $('detailCover').querySelector('img')?.remove();
});
$('addBtn').addEventListener('click', () => openEditor());
$('importStartBtn').addEventListener('click', () => $('importFile').click());
['search', 'yearFrom', 'yearTo', 'genreMode', 'locationFilter', 'watchedFilter', 'rememberFilter', 'favoriteFilter'].forEach(id => {
  $(id).addEventListener(id === 'search' ? 'input' : 'change', render);
});
function resetFilters() {
  $('search').value = ''; $('yearFrom').value = ''; $('yearTo').value = '';
  $('genreMode').value = 'or'; $('locationFilter').value = '';
  $('watchedFilter').value = 'all'; $('rememberFilter').value = 'all'; $('favoriteFilter').value = 'all';
  $('actorFilter').value = '';
  selectedGenres.clear();
}
$('resetFilters').addEventListener('click', () => { resetFilters(); render(); });
$('sortField').addEventListener('change', render);
$('sortDirection').addEventListener('click', () => {
  sortDescending = !sortDescending;
  render();
});
$('actorFilter').addEventListener('input', render);
$('clearActor').addEventListener('click', () => { $('actorFilter').value = ''; render(); });
/* Eigene Listen */
function sortedLists() {
  return [...lists].sort((a, b) => sortCollator.compare(a.name, b.name) || sortCollator.compare(a.id, b.id));
}
function listNameKey(name) {
  return name.trim().replace(/\s+/g, ' ').toLocaleLowerCase('de');
}
function normalizeImportedLists(value) {
  if (value === undefined) return []; // Backups before v12 did not contain lists.
  if (!Array.isArray(value)) throw new Error('Das Listenformat in der Datei ist ungültig.');
  const seen = new Set();
  return value.map(item => {
    if (!item || typeof item.id !== 'string' || !item.id.trim() || typeof item.name !== 'string'
      || !item.name.trim() || item.name.trim().length > 100 || !Array.isArray(item.filmIds)
      || item.filmIds.some(id => typeof id !== 'string' || !id.trim()) || seen.has(item.id)) {
      throw new Error('Eine eigene Liste in der Datei ist ungültig. Es wurden keine Daten geändert.');
    }
    seen.add(item.id);
    return { id: item.id, name: item.name.trim(), filmIds: [...new Set(item.filmIds)] };
  });
}
function prepareImportedLists(imported, existing, availableFilmIds) {
  const existingIds = new Set(existing.map(list => list.id));
  const names = new Set(existing.map(list => listNameKey(list.name)));
  const result = [];
  for (const list of imported) {
    // When updating, the locally edited list wins over a possibly older copy in a backup.
    if (existingIds.has(list.id)) continue;
    let name = list.name;
    let n = 2;
    while (names.has(listNameKey(name))) {
      const suffix = ' (' + n++ + ')';
      name = list.name.slice(0, 100 - suffix.length) + suffix;
    }
    existingIds.add(list.id);
    names.add(listNameKey(name));
    result.push({ ...list, name, filmIds: list.filmIds.filter(id => availableFilmIds.has(id)) });
  }
  return result;
}
function showView(next) {
  view = next === 'lists' ? 'lists' : 'films';
  $('filmsView').classList.toggle('hidden', view !== 'films');
  $('listsView').classList.toggle('hidden', view !== 'lists');
  $('addBtn').classList.toggle('hidden', view !== 'films');
  $('homeNav').classList.toggle('nav-active', view === 'films');
  $('listsNav').classList.toggle('nav-active', view === 'lists');
  $('homeNav').setAttribute('aria-current', view === 'films' ? 'page' : 'false');
  $('listsNav').setAttribute('aria-current', view === 'lists' ? 'page' : 'false');
}
function renderListOverview() {
  const available = new Set(films.map(film => film.id));
  const ordered = sortedLists();
  $('listCount').textContent = ordered.length.toLocaleString('de') + (ordered.length === 1 ? ' Liste' : ' Listen');
  $('listsEmpty').classList.toggle('hidden', ordered.length !== 0);
  $('listOverview').innerHTML = ordered.map(list => {
    const count = list.filmIds.filter(id => available.has(id)).length;
    return `<article class="list-row">
      <button type="button" class="list-open" data-open-list="${escapeHTML(list.id)}">
        <span class="list-row-icon" aria-hidden="true">☷</span>
        <span class="list-row-info"><strong>${escapeHTML(list.name)}</strong><small>${count.toLocaleString('de')} ${count === 1 ? 'Film' : 'Filme'}</small></span>
        <span class="list-chevron" aria-hidden="true">›</span>
      </button>
      <button type="button" class="list-row-edit ghost" data-edit-list="${escapeHTML(list.id)}" aria-label="Liste ${escapeHTML(list.name)} bearbeiten">Bearbeiten</button>
    </article>`;
  }).join('');
  $('listOverview').querySelectorAll('[data-open-list]').forEach(button => button.addEventListener('click', () => showList(button.dataset.openList)));
  $('listOverview').querySelectorAll('[data-edit-list]').forEach(button => button.addEventListener('click', () => openListEditor(button.dataset.editList)));
}
function renderActiveList() {
  const active = lists.find(list => list.id === activeListId);
  $('activeListBanner').classList.toggle('hidden', !active);
  $('activeListName').textContent = active?.name || '';
}
function showList(id) {
  if (!lists.some(list => list.id === id)) return;
  activeListId = id;
  resetFilters();
  showView('films');
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
function renderFilmListChoices(filmId) {
  const ordered = sortedLists();
  editingFilmListIds = new Set(ordered.map(list => list.id));
  $('editFilmLists').innerHTML = ordered.length
    ? ordered.map(list => {
      const checked = filmId ? list.filmIds.includes(filmId) : list.id === activeListId;
      return `<label class="film-list-choice"><input type="checkbox" data-membership="${escapeHTML(list.id)}"${checked ? ' checked' : ''}><span>${escapeHTML(list.name)}</span></label>`;
    }).join('')
    : '<p class="muted">Erstelle zuerst eine eigene Liste unter „Listen“.</p>';
}
function setListEditorBusy(busy) {
  savingList = busy;
  ['saveListBtn','deleteListBtn','cancelListBtn','closeListDialog','listName','listFilmSearch'].forEach(id => { $(id).disabled = busy; });
  $('listDialog').classList.toggle('is-saving', busy);
}
function listEditorError(message) {
  $('listSaveError').textContent = message;
  $('listSaveError').classList.toggle('hidden', !message);
}
function openListEditor(id = null) {
  if (!db || savingList) return;
  const list = id ? lists.find(item => item.id === id) : null;
  if (id && !list) return;
  editingListId = list?.id || null;
  draftListFilmIds = new Set(list?.filmIds || []);
  $('listDialogTitle').textContent = list ? 'Liste bearbeiten' : 'Liste erstellen';
  $('listName').value = list?.name || '';
  $('listFilmSearch').value = '';
  $('deleteListBtn').classList.toggle('hidden', !list);
  listEditorError('');
  renderListDraft();
  if (!$('listDialog').open) $('listDialog').showModal();
  $('listDialog').scrollTop = 0;
  if (!list) $('listName').focus();
}
function renderListDraft() {
  const selected = films.filter(film => draftListFilmIds.has(film.id));
  $('listDraftCount').textContent = selected.length.toLocaleString('de') + (selected.length === 1 ? ' Film' : ' Filme');
  $('listSelectedFilms').innerHTML = selected.length
    ? selected.map(film => `<div class="list-editor-film"><div class="list-editor-film-info"><strong>${escapeHTML(film.title)}</strong><small>${escapeHTML(film.year ?? 'Jahr unbekannt')}</small></div><button type="button" class="list-film-remove" data-remove-film="${escapeHTML(film.id)}" aria-label="${escapeHTML(film.title)} aus Liste entfernen">×</button></div>`).join('')
    : '<p class="muted list-editor-empty">Noch keine Filme. Suche unten nach Titeln.</p>';
  $('listSelectedFilms').querySelectorAll('[data-remove-film]').forEach(button => button.addEventListener('click', () => {
    if (savingList) return;
    draftListFilmIds.delete(button.dataset.removeFilm);
    renderListDraft();
  }));
  renderListSearch();
}
function renderListSearch() {
  const query = titleQuery($('listFilmSearch').value);
  if (!query) {
    $('listFilmResults').innerHTML = '';
    $('listSearchHint').textContent = 'Filmtitel oder Erscheinungsjahr eingeben.';
    return;
  }
  const matches = films.filter(film => !draftListFilmIds.has(film.id) && matchesTitle(film, query, true));
  $('listFilmResults').innerHTML = matches.slice(0, 40).map(film => `<div class="list-editor-film"><div class="list-editor-film-info"><strong>${escapeHTML(film.title)}</strong><small>${escapeHTML(film.year ?? 'Jahr unbekannt')}</small></div><button type="button" class="list-film-add" data-add-film="${escapeHTML(film.id)}" aria-label="${escapeHTML(film.title)} zur Liste hinzufügen">＋</button></div>`).join('');
  $('listSearchHint').textContent = matches.length > 40
    ? `40 von ${matches.length.toLocaleString('de')} Treffern. Suche genauer, um weitere Filme zu finden.`
    : matches.length ? `${matches.length.toLocaleString('de')} Treffer` : 'Keine weiteren passenden Filme.';
  $('listFilmResults').querySelectorAll('[data-add-film]').forEach(button => button.addEventListener('click', () => {
    if (savingList || !films.some(film => film.id === button.dataset.addFilm)) return;
    draftListFilmIds.add(button.dataset.addFilm);
    renderListDraft();
  }));
}
async function submitList(event) {
  event.preventDefault();
  if (savingList) return;
  const name = $('listName').value.trim();
  if (!name || name.length > 100) {
    listEditorError('Bitte gib einen Listennamen mit maximal 100 Zeichen ein.');
    $('listName').focus();
    return;
  }
  if (lists.some(list => list.id !== editingListId && listNameKey(list.name) === listNameKey(name))) {
    listEditorError('Eine Liste mit diesem Namen existiert bereits.');
    $('listName').focus();
    return;
  }
  const id = editingListId || 'list-' + crypto.randomUUID();
  const validIds = new Set(films.map(film => film.id));
  const list = { id, name, filmIds: [...draftListFilmIds].filter(filmId => validIds.has(filmId)) };
  setListEditorBusy(true);
  listEditorError('');
  try {
    await putList(list);
    await refresh();
    $('listDialog').close();
  } catch (error) {
    console.error(error);
    listEditorError('Die Liste konnte nicht gespeichert werden. Bitte versuche es erneut.');
  } finally { setListEditorBusy(false); }
}
async function removeEditingList() {
  const id = editingListId;
  if (!id || savingList) return;
  if (!confirm('Diese Liste wirklich löschen? Die enthaltenen Filme bleiben in deiner Filmdatenbank erhalten.')) return;
  setListEditorBusy(true);
  listEditorError('');
  try {
    await deleteList(id);
    if (activeListId === id) { activeListId = null; showView('lists'); }
    await refresh();
    $('listDialog').close();
  } catch (error) {
    console.error(error);
    listEditorError('Die Liste konnte nicht gelöscht werden. Bitte versuche es erneut.');
  } finally { setListEditorBusy(false); }
}
$('listsNav').addEventListener('click', () => {
  showView('lists');
  renderListOverview();
  window.scrollTo({ top: 0, behavior: 'smooth' });
});
$('clearActiveListBtn').addEventListener('click', () => { activeListId = null; render(); });
$('editActiveListBtn').addEventListener('click', () => { if (activeListId) openListEditor(activeListId); });
$('createListBtn').addEventListener('click', () => openListEditor());
$('createFirstListBtn').addEventListener('click', () => openListEditor());
$('listForm').addEventListener('submit', submitList);
$('listFilmSearch').addEventListener('input', renderListSearch);
$('listName').addEventListener('input', () => listEditorError(''));
$('deleteListBtn').addEventListener('click', removeEditingList);
['closeListDialog','cancelListBtn'].forEach(id => $(id).addEventListener('click', () => { if (!savingList) $('listDialog').close(); }));
$('listDialog').addEventListener('cancel', event => { if (savingList) event.preventDefault(); });
$('listDialog').addEventListener('close', () => { editingListId = null; draftListFilmIds = new Set(); });

function download(filename, data, mime) {
  const url = URL.createObjectURL(new Blob([data], { type: mime }));
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = filename;
  document.body.appendChild(anchor); anchor.click(); anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function exportData() {
  const backup = { version: 3, exportedAt: new Date().toISOString(), films: films.map(film => ({ ...film, favorite: !!film.favorite })), lists: lists.map(list => ({ ...list, filmIds: [...list.filmIds] })) };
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
    const imported = Array.isArray(data) ? data : data?.films;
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
      favorite: !!film.favorite,
      notes: String(film.notes || '')
    })).filter(film => film.title);
    const importedLists = normalizeImportedLists(Array.isArray(data) ? undefined : data.lists);
    const [existing, existingLists] = await Promise.all([getAll(), getLists()]);
    const existingById = new Map(existing.map(film => [film.id, film]));
    if (importMode === 'merge') {
      if (!confirm(`${normalized.length.toLocaleString('de')} Filme abgleichen und aktualisieren? Deine Markierungen „Angeschaut“, „Watchlist“ und „Lieblingsfilm“, Notizen, eigene Handlungen, eigene Listen sowie bisherige zusätzliche Filme bleiben erhalten.`)) return;
    } else {
      if (!confirm(`${normalized.length.toLocaleString('de')} Filme importieren? Die bisherigen Filme und eigenen Listen auf diesem iPhone werden ersetzt. Die Datei enthält ${importedLists.length.toLocaleString('de')} eigene Listen. Exportiere vorher ein Backup, wenn du den bisherigen Bestand behalten möchtest.`)) return;
    }
    const availableFilmIds = new Set(normalized.map(film => film.id));
    if (importMode === 'merge') existing.forEach(film => availableFilmIds.add(film.id));
    const listPlan = prepareImportedLists(importedLists, importMode === 'merge' ? existingLists : [], availableFilmIds);
    const transaction = db.transaction([STORE, LIST_STORE], 'readwrite');
    const done = transactionDone(transaction);
    const objectStore = transaction.objectStore(STORE);
    const listStore = transaction.objectStore(LIST_STORE);
    if (importMode === 'replace') { objectStore.clear(); listStore.clear(); }
    listPlan.forEach(list => listStore.put(list));
    let added = 0, updated = 0;
    normalized.forEach(film => {
      const previous = existingById.get(film.id);
      if (importMode === 'merge' && previous) {
        objectStore.put({
          ...previous,
          ...film,
          ...(previous.actorSource === 'Manuell gepflegt' || !Array.isArray(film.actors) || (!film.actors.length && filmActors(previous).length) ? { actors: filmActors(previous), actorSource: previous.actorSource, actorSourceId: previous.actorSourceId, actorSourceUrl: previous.actorSourceUrl, actorRole: previous.actorRole, actorStatus: previous.actorStatus } : {}),
          ...(previous.runtimeManual ? {runtimeMinutes:previous.runtimeMinutes,runtimeManual:true} : {}),
          ...(previous.plotManual ? { plot: previous.plot, plotManual: true, plotSource: previous.plotSource, plotSourceUrl: previous.plotSourceUrl } : {}),
          ...(previous.coverManual ? customCover(previous.coverData || '') : {}),
          watched: !!previous.watched,
          remember: !!previous.remember,
          favorite: !!previous.favorite,
          notes: previous.notes || film.notes || ''
        });
        updated++;
      } else {
        objectStore.put(film);
        added++;
      }
    });
    await done;
    $('backupDialog').close(); await refresh();
    alert(importMode === 'merge'
      ? `Aktualisierung abgeschlossen: ${added} neu hinzugefügt, ${updated} aktualisiert. Deine persönlichen Markierungen, eigenen Listen und bisherigen zusätzlichen Filme blieben erhalten.`
      : `${normalized.length.toLocaleString('de')} Filme und ${listPlan.length.toLocaleString('de')} eigene Listen wurden importiert.`);
  } catch (error) {
    alert(`Import fehlgeschlagen: ${error.message}`);
  } finally { event.target.value = ''; importMode = 'replace'; }
});
$('aboutNav').addEventListener('click', () => $('infoDialog').showModal());
$('closeInfo').addEventListener('click', () => $('infoDialog').close());
$('homeNav').addEventListener('click', () => {
  if (activeListId) activeListId = null;
  showView('films');
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
});
$('closeWelcomeDialog').addEventListener('click', () => $('welcomeDialog').close());
async function refresh() {
  const [storedFilms, storedLists] = await Promise.all([getAll(), getLists()]);
  films = sortResults(storedFilms, 'year', false);
  lists = storedLists;
  if (activeListId && !lists.some(list => list.id === activeListId)) activeListId = null;
  refreshActorNames();
  render();
}
async function reloadLocalData() {
  if (refreshingData) return;
  refreshingData = true;
  clearTimeout(refreshLabelTimer);
  const button = $('refreshNav');
  button.disabled = true;
  button.classList.add('is-refreshing');
  $('refreshLabel').textContent = 'Lade …';
  $('refreshStatus').textContent = 'Lokale Filmliste wird neu geladen.';
  try {
    if (!db) db = await openDB();
    await refresh();
    $('startupError').classList.add('hidden');
    $('refreshLabel').textContent = 'Aktualisiert';
    $('refreshStatus').textContent = 'Filmliste aktualisiert. Deine Markierungen und Filter bleiben erhalten.';
  } catch (error) {
    console.error(error);
    $('refreshLabel').textContent = 'Fehler';
    $('refreshStatus').textContent = 'Aktualisieren fehlgeschlagen.';
    alert('Die Filmliste konnte nicht neu geladen werden. Bitte versuche es erneut.');
  } finally {
    button.disabled = false;
    button.classList.remove('is-refreshing');
    refreshingData = false;
    refreshLabelTimer = setTimeout(() => { $('refreshLabel').textContent = 'Aktualisieren'; }, 2200);
  }
}
$('refreshNav').addEventListener('click', reloadLocalData);
(async () => {
  try {
    db = await openDB();
    await refresh();
    $('startupError').classList.add('hidden');
    if ('serviceWorker' in navigator) await navigator.serviceWorker.register('./sw.js').catch(() => {});
  } catch (error) {
    console.error(error);
    $('startupError').classList.remove('hidden');
  }
})();
