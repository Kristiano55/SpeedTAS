    /* ============ ROUTER ============ */
    function currentRoute() {
      const hash = location.hash.replace(/^#/, '').split('?')[0] || '/'; // "#/?utm=x" is the home page
      const parts = hash.split('/').filter(Boolean).map(part => {
        try { return decodeURIComponent(part); } catch (e) { return part; }
      });
      ROUTE_GAME = 'tmnf';
      if (parts[0] === 'tm20') {ROUTE_GAME = 'tm20'; parts.shift();}
      return parts;
    }
    window.addEventListener('hashchange', () => {FOCUS_HEADING = true; render();}); // render() is defined below
    /* A page change starts at the top (hash links to non-anchors otherwise keep the old scroll position) */
    window.addEventListener('hashchange', () => window.scrollTo(0, 0));

    /* ============ PAGE RENDER ============ */
    /* Phone menu: opens search + every page; closes on navigation, Escape or a tap outside. */
    const menuBtn = document.getElementById('menuBtn');
    function setMenu(open) {
      document.body.classList.toggle('menu-open', open);
      menuBtn.setAttribute('aria-expanded', String(open));
      menuBtn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    }
    menuBtn.addEventListener('click', () => setMenu(!document.body.classList.contains('menu-open')));
    document.querySelectorAll('#nav a, #gameSwitch a').forEach(a => a.addEventListener('click', () => setMenu(false)));
    document.addEventListener('keydown', e => {if (e.key === 'Escape' && document.body.classList.contains('menu-open')) {setMenu(false); menuBtn.focus();}});
    document.addEventListener('click', e => {if (document.body.classList.contains('menu-open') && !e.target.closest('.site-header')) setMenu(false);});
    function render() {
      setMenu(false);
      renderRoute();
      document.querySelectorAll('#nav a, .site-footer a[data-route]').forEach(a => {
        if (a.classList.contains('active')) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
      });
    }
    /* Every page render gets a number. Async work (season loads, times, maps) checks it is still the newest render
       before writing into main, so a slow load never paints an old page under a new address. */
    function renderRoute() {
      const live = newRender();
      document.querySelectorAll('nav a').forEach(a => a.classList.remove('active'));
      const activate = r => document.querySelectorAll(`#nav a[data-route="${r}"], .site-footer a[data-route="${r}"]`).forEach(a => a.classList.add('active'));
      setSeasonTheme(null);
      const route = currentRoute();
      /* Before the first load is done (init draws the page then) a click only changes where the visitor ends up. How to
         join and Rules need no results. */
      const infoPage = route[0] === 'join' || route[0] === 'rules';
      if (!tmnfData() && !(infoPage && ROUTE_GAME === 'tmnf')) {
        applyTheme(ROUTE_GAME);
        activate('/' + (route[0] || ''));
        main.innerHTML = loaderHTML('Loading SpeedTAS data...');
        return;
      }
      if (ROUTE_GAME === 'tm20' && !DATA.tm20) {
        applyTheme('tm20');
        main.innerHTML = `<div class="loader"><div class="spinner"></div> Loading TM2020 data...</div>`;
        loadTM20().then(() => {if (live()) render();}).catch(err => {
          if (!live()) return;
          main.innerHTML = `<div class="empty-state"><b>TM2020 data unavailable</b>${escapeHtml(err.message)}<br><br><button class="btn" id="tm20Retry" type="button">Try again</button></div>`;
          document.getElementById('tm20Retry').addEventListener('click', () => render());
        });
        return;
      }
      setGame(ROUTE_GAME);
      /* How to join and Rules don't need results, so they work before TM2020's first edition too. */
      if (infoPage) {
        activate('/' + route[0]);
        if (route[0] === 'join') renderJoin(); else renderRules();
        return;
      }
      if (GAME === 'tm20') {
        if (route[0] === 'videos') {location.hash = '#/tm20'; return;}
        if (!RAW.editions.length) {
          activate('/' + (route[0] || ''));
          main.innerHTML = `<div class="empty-state"><b>No TM2020 results yet</b>The first edition will appear here as soon as results are added to the TM2020 sheet.</div>`;
          return;
        }
      }
      /* "s1", "both" and the like: a season in the address. TM2020 only has its own season (see seasonArg). */
      const seasonLike = k => isSeasonKey(k) || k === 'all' || k === 'both';
      if (route.length === 0) {
        activate('/');
        renderHome();
      } else if (route[0] === 'standings') {
        activate('/');
        renderHome(seasonArg(route[1]) === viewKey() ? undefined : seasonArg(route[1]));
      } else if (route[0] === 'players') {
        activate('/players');
        renderPlayers(seasonArg(route[1], ['both']));
      } else if (route[0] === 'player' && route[1]) {
        activate('/players');
        if (seasonLike(route[1]) && route[2]) renderPlayerProfileEnhanced(route[2], seasonArg(route[1], ['all']));
        else renderPlayerProfileEnhanced(route[1]);
      } else if (route[0] === 'history') {
        activate('/history');
        renderHistory(seasonArg(route[1]));
      } else if (route[0] === 'maps') {
        activate('/maps');
        renderMaps(seasonArg(route[1]));
      } else if (route[0] === 'records') {
        activate('/records');
        renderRecords(seasonArg(route[1], ['both']));
      } else if (route[0] === 'rivalries') {
        activate('/rivalries');
        renderRivalries(seasonArg(route[1], ['both']));
      } else if (route[0] === 'edition' && route[1]) {
        activate('/history');
        if (seasonLike(route[1]) && route[2]) renderEditionDetail(route[2], seasonArg(route[1]));
        else renderEditionDetail(route[1]);
      } else if (route[0] === 'versus') {
        activate('/versus');
        if (seasonLike(route[1])) renderVersus(route[2], route[3], seasonArg(route[1], ['both'])); // #/versus/s2 or #/versus/s2/A/B
        else renderVersus(route[1], route[2]);
      } else if (route[0] === 'videos') {
        activate('/videos');
        renderVideos();
      } else {
        renderNotFound();
      }
    }
    function renderNotFound() {
      main.innerHTML = `<header class="page-head"><div class="kicker">Error 404</div><h1>Page <em>not found</em></h1>
        <p>There is no page at this address. The link may be mistyped, or the page has moved.</p></header>
        <div class="form-row"><a class="btn primary" href="#/">Standings</a><a class="btn" href="#/players">Players</a><a class="btn" href="#/history">History</a></div>`;
    }
