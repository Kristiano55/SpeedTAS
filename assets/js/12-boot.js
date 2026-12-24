    /* ============ GLOBAL SEARCH ============ */
    const searchInput = document.getElementById('globalSearch');
    const searchResults = document.getElementById('searchResults');
    searchInput.addEventListener('input', () => {
      const q = searchInput.value.trim().toLowerCase();
      if (!q || !RAW) {searchResults.style.display = 'none'; return;}

      // Archived seasons may not have finished their background preload yet - search
      // covers whatever is loaded and quietly widens once the rest arrives. Newest season first.
      const sources = GAME === 'tm20' ? [[curKey(), RAW]] : [[CURRENT_TMNF_SEASON, RAW], ['s2', SEASON_2], ['s1', SEASON_1]].filter(([, d]) => d);
      const keySets = sources.map(([key, d]) => [key, new Set(d.players.map(playerKey))]);
      const nameByKey = {};
      sources.forEach(([, d]) => d.players.forEach(n => {if (!(playerKey(n) in nameByKey)) nameByKey[playerKey(n)] = n;}));

      const playerMatches = [...new Set(keySets.flatMap(([, set]) => [...set]))]
        .map(k => nameByKey[k])
        .filter(n => n.toLowerCase().includes(q))
        .slice(0, 6);

      const editionMatches = sources.flatMap(([key, d]) => d.editions.filter(e => String(e.edition).toLowerCase().includes(q)).map(e => ({edition: e.edition, season: key}))).slice(0, 4);

      const items = [
        ...playerMatches.map(n => {
          const key = playerKey(n), inSeasons = keySets.filter(([, set]) => set.has(key)).map(([k]) => k);
          const season = inSeasons.length > 1 ? 'all' : (inSeasons[0] || curKey());
          return {label: `Player · ${n}`, href: `${GAME === 'tm20' ? '#/tm20' : '#'}/player/${season}/${encodeURIComponent(n)}`};
        }),
        ...editionMatches.map(e => ({label: `Edition ${e.edition} (${GAME === 'tm20' ? 'TM20' : SEASON_INFO[e.season].short})`, href: `${GAME === 'tm20' ? '#/tm20' : '#'}/edition/${e.season}/${encodeURIComponent(e.edition)}`}))
      ];
      if (!items.length) { // say so, instead of the list just not appearing
        searchResults.innerHTML = `<p class="search-empty" role="status">No player or edition matches “${escapeHtml(searchInput.value.trim())}”</p>`;
        searchResults.style.display = 'block';
        return;
      }
      // Real links: keyboard reachable (Tab / Enter), open with the normal hash navigation
      searchResults.innerHTML = items.map(it => `<a href="${it.href}">${escapeHtml(it.label)}</a>`).join('');
      searchResults.style.display = 'block';
      searchResults.querySelectorAll('a').forEach(a => {
        a.addEventListener('click', () => {searchResults.style.display = 'none'; searchInput.value = '';});
      });
    });
    searchInput.addEventListener('keydown', e => {
      if (e.key === 'Escape') {searchResults.style.display = 'none';}
      else if (e.key === 'ArrowDown') {const first = searchResults.querySelector('a'); if (first && searchResults.style.display !== 'none') {e.preventDefault(); first.focus();}}
    });
    searchResults.addEventListener('keydown', e => {
      const links = [...searchResults.querySelectorAll('a')], i = links.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' && i < links.length - 1) {e.preventDefault(); links[i + 1].focus();}
      else if (e.key === 'ArrowUp') {e.preventDefault(); (i > 0 ? links[i - 1] : searchInput).focus();}
      else if (e.key === 'Escape') {searchResults.style.display = 'none'; searchInput.focus();}
    });
    document.addEventListener('click', e => {
      if (!e.target.closest('.search-wrap')) searchResults.style.display = 'none';
    });

    /* "/" jumps to search from anywhere outside a text field */
    document.addEventListener('keydown', e => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) return;
      e.preventDefault(); searchInput.focus();
    });

    /* ============ REFRESH ============ */
    document.getElementById('refreshBtn').addEventListener('click', init);

    /* ============ DATA SOURCE STATUS BANNER ============ */
    let dataSourceStatus = 'live'; // 'live' | 'fallback' | 'manual'

    /* Shown when the current season couldn't be loaded, when data was loaded by hand, or when Season 2 comes from the
       copy built into the site (SEASON_2.savedCopy). The manual import is an organiser tool, tucked in a disclosure. */
    function renderStatusBanner() {
      const existing = document.getElementById('statusBanner');
      if (existing) existing.remove();
      const savedS2 = !!(SEASON_2 && SEASON_2.savedCopy);
      if (dataSourceStatus === 'live' && !savedS2) return;

      const banner = document.createElement('div');
      banner.id = 'statusBanner';
      banner.setAttribute('role', 'status');
      const cur = SEASON_INFO[CURRENT_TMNF_SEASON].label;
      const parts = [];
      if (dataSourceStatus === 'fallback') parts.push(`Couldn't load the ${cur} results right now, so ${cur} shows no editions for the moment.`);
      if (dataSourceStatus === 'manual') parts.push('Showing manually loaded data.');
      if (savedS2) parts.push(`${SEASON_INFO.s2.label} is a saved copy built into the site (the final standings, all ${SEASON_2.editions.length} editions), because the live data couldn't be loaded.`);
      banner.innerHTML = `
    <span>${escapeHtml(parts.join(' '))}</span>
    <button class="btn" id="bannerRetry" type="button">Retry live</button>
    <span class="spacer"></span>
    <details class="org-tools"><summary class="btn">Organiser tools</summary><div class="org-menu">
      <button class="btn" id="bannerManual" type="button">Load newer data</button>
      <a class="btn" href="https://docs.google.com/spreadsheets/d/${SEASON_3_SHEET_ID}/gviz/tq?tqx=out:html&sheet=${encodeURIComponent(SHEET_NAME)}" target="_blank" rel="noopener">Check raw sheet ↗</a>
    </div></details>
  `;
      main.parentNode.insertBefore(banner, main);
      document.getElementById('bannerRetry').addEventListener('click', init);
      document.getElementById('bannerManual').addEventListener('click', () => renderManualPanel());
    }

    function renderManualPanel() {
      main.innerHTML = `
    <div class="panel form-panel">
      <h2 class="section-title">Load data manually</h2>
      <p>Select everything in the "Editions" tab and copy it (Ctrl/Cmd+C), then paste it below. Or download the tab as .csv and upload it.</p>
      <textarea id="manualPaste" class="field mono" aria-label="Sheet data" placeholder="Paste sheet data here" style="width:100%;min-height:120px;font-size:12px;margin-bottom:12px"></textarea>
      <div class="form-row">
        <button class="btn primary" id="usePasteBtn" type="button">Use pasted data</button>
        <label class="btn">
          Upload CSV file
          <input type="file" id="csvUpload" accept=".csv,.tsv,text/csv,text/tab-separated-values" class="sr-only">
        </label>
        <button class="btn" id="cancelManual" type="button">Cancel</button>
      </div>
      <div class="form-error" id="manualError" role="alert"></div>
    </div>
  `;
      document.getElementById('cancelManual').addEventListener('click', () => {if (RAW) {render(); renderStatusBanner();} else init();});
      document.getElementById('usePasteBtn').addEventListener('click', () => {
        const text = document.getElementById('manualPaste').value;
        const errEl = document.getElementById('manualError');
        try {
          if (!text.trim()) throw new Error('Paste some data first.');
          setTmnfData(withBestOf(parseDelimitedText(text), CURRENT_TMNF_SEASON));
          dataSourceStatus = 'manual';
          render(); renderStatusBanner();
        } catch (e) {errEl.textContent = e.message;}
      });
      document.getElementById('csvUpload').addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          try {
            setTmnfData(withBestOf(parseDelimitedText(reader.result), CURRENT_TMNF_SEASON));
            dataSourceStatus = 'manual';
            render(); renderStatusBanner();
          } catch (err2) {document.getElementById('manualError').textContent = err2.message;}
        };
        reader.onerror = () => {document.getElementById('manualError').textContent = 'Could not read file.';};
        reader.readAsText(file);
      });
    }

    /* ============ INIT ============ */
    let INIT_RUN = 0;
    async function init() {
      const run = ++INIT_RUN;
      newRender(); // whatever was still loading doesn't draw any more
      loadShareIndex(); // share links for "Copy link" and the Discord post; no wait, the #/ address is the fallback
      loadAvatarOverridesCache();
      prefillAvatarsFromStore();
      if (GAME === 'tm20') {RAW = DATA.tmnf; GAME = 'tmnf';} // RAW goes with GAME; the TMNF data below replaces it
      DATA.tm20 = null; // TM2020 reloads on demand
      resetSourceCaches(); // events, times, maps, videos and inputs are fetched again too
      if (SEASON_2 && SEASON_2.savedCopy) {SEASON_2 = null; season2Promise = null; HOME_ARCHIVE = null;} // try live Season 2 again
      HOME_ARCHIVE_FAILED = false;
      main.innerHTML = loaderHTML('Loading SpeedTAS data...');
      const existingBanner = document.getElementById('statusBanner');
      if (existingBanner) existingBanner.remove();
      try {
        loadSeason2().catch(() => {}); loadSeason1().catch(() => {}); // start right away: the off-season home page shows Season 2 (and Season 1 first-timers); both are needed later anyway
        const data = withBestOf(await loadData(), CURRENT_TMNF_SEASON);
        if (run !== INIT_RUN) return; // Refresh was pressed again: the newer load draws the page
        setTmnfData(data);
        dataSourceStatus = 'live';
        render();
        // Progressive enhancement, not blocking: avatarHTML() already has a
        // colored-initials fallback, so there's no reason the leaderboard
        // sits on a loading spinner for the whole (deliberately sequential,
        // see fetchAvatarsInBatches) avatar fetch. Re-render whatever route
        // is current once real avatars are in.
        loadDiscordProfiles().then(swapInAvatars);
        // Also warm the Season 1 cache in the background so it's likely
        // ready by the time someone uses global search or visits a
        // Season-1-aware page - loadSeason1() already caches its own result,
        // so this costs nothing extra later.
        loadSeason1().catch(err => console.warn('Background Season 1 preload failed (will retry when a page needs it):', err));
        loadSeason2().catch(err => console.warn('Background Season 2 preload failed (will retry when a page needs it):', err));
      } catch (err) {
        if (run !== INIT_RUN) return;
        console.error(`${SEASON_INFO[CURRENT_TMNF_SEASON].label} results unavailable:`, err);
        try {
          // The built-in snapshot is Season 2 data, so it is never shown as the current season: show an empty season instead.
          setTmnfData(withBestOf({editions: [], players: []}, CURRENT_TMNF_SEASON));
          dataSourceStatus = 'fallback';
          loadSeason1().catch(() => {}); loadSeason2().catch(() => {});
          render();
          renderStatusBanner();
          loadDiscordProfiles().then(swapInAvatars); // pictures don't depend on the sheet being live
        } catch (err2) {
          console.error(err2);
          renderManualPanel();
        }
      }
    }
    /* Tab title follows the page heading ("Sneak · SpeedTAS Stats"), so tabs, history and bookmarks are told apart. */
    function syncTitle() {
      const h = main.querySelector('h1');
      let text = h ? h.textContent.replace(/\s+/g, ' ').trim() : '';
      if (GAME === 'tm20' && !/TM2020/i.test(text)) text = text ? `${text} · TM2020` : 'TM2020';
      const title = text ? `${text} · SpeedTAS Stats` : 'SpeedTAS Stats';
      if (document.title !== title) document.title = title;
    }
    /* After a page change, focus moves to the new page's heading (screen readers announce it, Tab starts there).
       Pages without an h1 (empty or error states) focus the main area instead. */
    function focusNewHeading() {
      if (!FOCUS_HEADING) return;
      const h = main.querySelector('h1');
      if (!h && main.querySelector('.loader')) return; // still loading: wait for the real page
      FOCUS_HEADING = false;
      if (main.contains(document.activeElement) && document.activeElement !== main) return; // the page already moved focus
      const target = h || main;
      target.setAttribute('tabindex', '-1');
      target.focus({preventScroll: true});
    }
    /* One pass per frame however many nodes a render adds. */
    let domPass = 0;
    new MutationObserver(() => {
      if (domPass) return;
      domPass = requestAnimationFrame(() => {domPass = 0; prefixLinks(main); syncTitle(); focusNewHeading();});
    }).observe(main, {childList: true, subtree: true});
    /* "Skip to content" link: moves focus to the page without changing the address (the address is the route). */
    document.getElementById('skipLink').addEventListener('click', e => {
      e.preventDefault();
      const target = main.querySelector('h1') || main;
      target.setAttribute('tabindex', '-1');
      target.focus();
    });
    init();

