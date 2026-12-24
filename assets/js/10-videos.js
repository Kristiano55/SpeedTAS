    /* ============ VIDEOS TAB (public YouTube RSS feed — no key involved) ============
       A YouTube Data API key would have to ship inside this file's source to
       work for site visitors, and anyone can open dev tools or view-source on
       a published page and lift it straight out — so instead of asking for one,
       this reads the channel's public RSS feed (no credentials at all) through
       the free rss2json proxy, which turns the XML into plain JSON a browser
       can fetch directly. Nothing secret ever touches this file.
       The RSS feed only exposes the ~15 most recent uploads, so older ones come
       from data/videos.json (saved by the data Action), which is also the
       fallback when both live sources are down. */
    const YT_CHANNEL_ID = 'UCSLm9iD-GUV_HhMEc1ee3tA';
    const YT_RSS_URL = 'https://www.youtube.com/feeds/videos.xml?channel_id=' + YT_CHANNEL_ID;
    const YT_RSS2JSON_URL = 'https://api.rss2json.com/v1/api.json?rss_url=' + encodeURIComponent(YT_RSS_URL);
    const YT_CACHE_KEY = 'speedtas_v1_youtube_cache';
    const YT_CACHE_TTL_MS = 30 * 60 * 1000; // 30 min — avoids re-fetching on every tab visit

    function getCachedVideos() {
      try {
        const raw = localStorage.getItem(YT_CACHE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed.fetchedAt || (Date.now() - parsed.fetchedAt) > YT_CACHE_TTL_MS) return null;
        return parsed.videos;
      } catch (e) {return null;}
    }
    function setCachedVideos(videos) {
      try {localStorage.setItem(YT_CACHE_KEY, JSON.stringify({fetchedAt: Date.now(), videos}));} catch (e) { }
    }

    /* Every upload the data Action has saved (data/videos.json, same site, so it works when the live
       feeds are down). It also goes further back than the ~15 videos the live feeds return. */
    async function savedChannelVideos() {
      const saved = await repoVideos();
      return Object.entries((saved && saved.videos) || {}).map(([id, v]) => ({
        id, title: v.title || 'Untitled', thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, publishedAt: v.published || ''
      }));
    }
    /* Live list first (newest uploads), then the saved older ones it doesn't include, newest first. */
    async function fetchChannelVideos() {
      const [live, saved] = await Promise.all([
        fetchLiveChannelVideos().catch(err => {console.warn('Live video feed unavailable, using the saved list:', err); return null;}),
        savedChannelVideos().catch(() => [])
      ]);
      if (!live && !saved.length) throw new Error('Could not read the channel feed.');
      const seen = new Set((live || []).map(v => v.id));
      const merged = [...(live || []), ...saved.filter(v => !seen.has(v.id))];
      const time = v => {const t = Date.parse(v.publishedAt); return isNaN(t) ? 0 : t;};
      return merged.sort((a, b) => time(b) - time(a));
    }
    async function fetchLiveChannelVideos() {
      if (SPEEDTAS_API_URL) {
        try {
          const proxyUrl = SPEEDTAS_API_URL.replace(/\/+$/, '') + '/videos?channelId=' + encodeURIComponent(YT_CHANNEL_ID);
          const res = await fetch(proxyUrl);
          const data = await res.json();
          if (res.ok && Array.isArray(data.videos)) return data.videos;
          console.warn('Worker video proxy returned an error, falling back to the RSS feed:', data.error);
        } catch (err) {
          console.warn('Worker video proxy unreachable, falling back to the RSS feed:', err);
        }
      }
      const res = await fetch(YT_RSS2JSON_URL);
      const data = await res.json();
      if (data.status !== 'ok' || !Array.isArray(data.items)) {
        throw new Error(data.message || 'Could not read the channel feed.');
      }
      return data.items.map(item => {
        const idMatch = /video:([\w-]{6,})/.exec(item.guid || '') || /[?&]v=([\w-]{6,})/.exec(item.link || '');
        const id = idMatch ? idMatch[1] : '';
        return {
          id,
          title: item.title || 'Untitled',
          thumbnail: item.thumbnail || (id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : ''),
          publishedAt: item.pubDate,
        };
      }).filter(v => v.id);
    }


    let videosCache = null;

    function renderVideos() {
      main.innerHTML = `
    <header class="page-head"><div class="kicker">Race results on video</div><h1>Video <em>archive</em></h1><p>The latest SpeedTAS uploads from <a href="https://www.youtube.com/@Kristiano55-tas" target="_blank" rel="noopener">Kristiano's YouTube channel ↗</a>. Pick one to play it here.</p></header>
    <div class="toolbar"><button type="button" class="btn" id="ytRefreshBtn">Refresh videos</button></div>
    <div id="videosContent"></div>
  `;

      document.getElementById('ytRefreshBtn').addEventListener('click', () => {
        videosCache = null;
        try {localStorage.removeItem(YT_CACHE_KEY);} catch (e) { }
        renderVideos();
      });

      const contentEl = document.getElementById('videosContent');
      if (videosCache) {renderVideoGrid(videosCache); return;}
      const cached = getCachedVideos();
      if (cached) {videosCache = cached; renderVideoGrid(cached); return;}

      contentEl.innerHTML = `<div class="loader"><div class="spinner"></div> Loading videos…</div>`;
      const live = renderTicket();
      fetchChannelVideos().then(videos => {
        videosCache = videos;
        setCachedVideos(videos);
        if (live()) renderVideoGrid(videos);
      }).catch(err => {
        if (!live() || !document.getElementById('videosContent')) return;
        contentEl.innerHTML = `
      <div class="empty-state">
        <b>Couldn't load the video feed</b>${escapeHtml(err.message)}<br><br>
        <button class="btn" id="ytRetryBtn" type="button">Try again</button>
      </div>`;
        const retryBtn = document.getElementById('ytRetryBtn');
        if (retryBtn) retryBtn.addEventListener('click', () => {videosCache = null; renderVideos();});
      });
    }

    /* The channel also has uploads that aren't SpeedTAS: only titles that say SpeedTAS are shown. Checked here, so it
       also covers the live feed and a list the visitor's browser saved earlier. */
    const isSpeedtasVideo = v => /speed\s*tas/i.test(v.title || '');
    function renderVideoGrid(allVideos) {
      const videos = allVideos.filter(isSpeedtasVideo);
      const contentEl = document.getElementById('videosContent');
      if (!contentEl) return;
      if (!videos.length) {
        contentEl.innerHTML = `<div class="empty-state"><b>No videos yet</b>No SpeedTAS videos have been uploaded so far.</div>`;
        return;
      }
      contentEl.innerHTML = `<div class="video-grid" id="videoGrid">${videos.map(videoCardHTML).join('')}</div>`;
      document.querySelectorAll('.video-card').forEach(card => {
        /* A collapsed card is one big play button; an expanded one only closes from its Close button. */
        card.addEventListener('click', e => {
          if (!card.classList.contains('expanded')) toggleVideoCard(card);
          else if (e.target.closest('[data-video-close]')) {toggleVideoCard(card); card.focus();}
        });
        card.addEventListener('keydown', e => {
          if ((e.key === 'Enter' || e.key === ' ') && e.target === card && !card.classList.contains('expanded')) {e.preventDefault(); toggleVideoCard(card);}
        });
      });
    }

    function videoCardCollapsedInner(v) {
      const date = v.publishedAt ? new Date(v.publishedAt) : null;
      const dateText = date && !isNaN(date) ? date.toLocaleDateString('en-GB', {day: 'numeric', month: 'short', year: 'numeric'}) : '';
      return `
    <div class="video-thumb-wrap">
      <img src="${escapeHtml(v.thumbnail)}" alt="" loading="lazy">
      <div class="video-play" aria-hidden="true"><svg viewBox="0 0 12 12" fill="currentColor"><path d="M2 1l9 5-9 5z"/></svg></div>
    </div>
    <div class="video-card-title">${escapeHtml(v.title)}${dateText ? `<span class="video-card-date">${dateText}</span>` : ''}</div>
  `;
    }
    function videoCardHTML(v) {
      return `<div class="video-card" role="button" tabindex="0" data-video-id="${escapeHtml(v.id)}">${videoCardCollapsedInner(v)}</div>`;
    }

    function toggleVideoCard(card) {
      const grid = document.getElementById('videoGrid');
      const wasExpanded = card.classList.contains('expanded');
      grid.querySelectorAll('.video-card.expanded').forEach(c => {if (c !== card) collapseCard(c);});
      if (wasExpanded) collapseCard(card); else expandCard(card);
    }

    function expandCard(card) {
      const videoId = card.dataset.videoId;
      const v = (videosCache || []).find(x => x.id === videoId);
      const title = v ? v.title : '';
      card.classList.add('expanded');
      card.removeAttribute('role');
      card.innerHTML = `
    <div class="video-expanded-head">
      <b>${escapeHtml(title)}</b>
      <button type="button" class="btn" data-video-close>Close</button>
    </div>
    <div class="video-frame">
      <iframe
        src="https://www.youtube.com/embed/${encodeURIComponent(videoId)}?autoplay=1"
        title="${escapeHtml(title)}"
        referrerpolicy="strict-origin-when-cross-origin"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
        allowfullscreen
      ></iframe>
    </div>
    <a href="https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}" target="_blank" rel="noopener" class="video-watch-link">Watch on YouTube ↗</a>
  `;
      card.scrollIntoView({block: 'nearest', behavior: 'smooth'});
    }

    function collapseCard(card) {
      const videoId = card.dataset.videoId;
      const v = (videosCache || []).find(x => x.id === videoId);
      card.classList.remove('expanded');
      card.setAttribute('role', 'button');
      if (v) card.innerHTML = videoCardCollapsedInner(v);
    }

    /* ============ INFO PAGES: HOW TO JOIN, RULES ============
       Static pages from Kristiano's own text (Discord post, rules notes). Both games share them; the view's
       game goes first. Times are 18:00 UK time (same clock as Lisbon, so the Lisbon helpers apply). */
    const DISCORD_URL = 'https://discord.gg/CCPP9FRHdx';
    const TAS_EXCHANGE_URL = 'https://tmtas.exchange/';
    const DATA_SHEET_URL = 'https://docs.google.com/spreadsheets/d/1g7M1IWvDlqmUkUWB6oSX-HKf7tCpAmaQK_nvNGBEppw/edit?usp=sharing';
    const extLink = (href, text) => `<a href="${href}" target="_blank" rel="noopener">${text}<span class="sr-only"> (opens in a new tab)</span></a>`;
    /* This week's Saturday (6) or Sunday (0) at the edition hour, as a real moment: only used to show the visitor's own clock. */
    function editionMomentOn(dow) {
      const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit'}).formatToParts(new Date()).map(x => [x.type, x.value]));
      const d = new Date(Date.UTC(+p.year, +p.month - 1, +p.day));
      d.setUTCDate(d.getUTCDate() + (dow - d.getUTCDay() + 7) % 7);
      return lisbonMoment(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), EDITION_HOUR_LISBON);
    }
    /* Both games' weekly slot, the current view's game first. */
    function editionSlots() {
      const slots = [{game: 'TMNF', day: 'Saturday', dow: 6}, {game: 'TM2020', day: 'Sunday', dow: 0}];
      if (GAME === 'tm20') slots.reverse();
      return slots.map(s => ({...s, local: yourTime(editionMomentOn(s.dow)).replace(/^ · /, '')}));
    }
    function slotListHTML() {
      return `<ul class="info-slots">${editionSlots().map(s => `<li><span class="info-slot-game">${s.game}</span><span><b>Every ${s.day}, 6:00 PM UK time</b>${s.local ? `<span class="info-slot-local">${escapeHtml(s.local)}</span>` : ''}</span></li>`).join('')}</ul>`;
    }
    function renderJoin() {
      const gameName = GAME === 'tm20' ? 'TM2020' : 'TMNF';
      main.innerHTML = `
    <header class="page-head">
      <div class="kicker">${gameName} · New players</div>
      <h1>How to <em>join</em></h1>
      <p>A new map every week and exactly one hour to TAS it. Here's how to take part.</p>
    </header>
    <div class="info-grid">
      <section class="panel info-wide" aria-labelledby="joinSteps">
        <h2 class="section-title" id="joinSteps">Each week</h2>
        <ol class="info-steps">
          <li><b>Get the map</b><span>Every Saturday (TMNF) and Sunday (TM2020) at 6:00 PM UK time, the link to the map is posted in the ${extLink(DISCORD_URL, 'SpeedTAS Discord')}.</span></li>
          <li><b>TAS it in one hour</b><span>You have exactly 1 hour to TAS the map.</span></li>
          <li><b>Submit your replay</b><span>Upload your run as a replay file to the edition's event on ${extLink(TAS_EXCHANGE_URL, 'TAS Exchange')} before the deadline.</span></li>
          <li><b>Watch the results</b><span>Results are streamed live in the SpeedTAS Discord shortly after the submission deadline closes.</span></li>
        </ol>
      </section>
      <section class="panel" aria-labelledby="joinWhen">
        <h2 class="section-title" id="joinWhen">When</h2>
        ${slotListHTML()}
      </section>
      <section class="panel" aria-labelledby="joinNeed">
        <h2 class="section-title" id="joinNeed">What you need</h2>
        <ul class="info-list">
          <li>A ${extLink(TAS_EXCHANGE_URL, 'TAS Exchange')} account, to submit your replay.</li>
          <li>The TAS tool for the game you enter (TMNF or TM2020).</li>
          <li>The ${extLink(DISCORD_URL, 'SpeedTAS Discord')}, where the map is posted and the results are streamed.</li>
        </ul>
      </section>
      <section class="panel info-wide" aria-labelledby="joinBoard">
        <h2 class="section-title" id="joinBoard">Leaderboard</h2>
        <p class="info-text">Current rankings, stats and the season so far are on this site. Every result is also in the data spreadsheet.</p>
        <div class="form-row">
          <a class="btn" href="#/" data-game="tmnf">TMNF standings</a>
          <a class="btn" href="#/tm20" data-game="tm20">TM2020 standings</a>
          <a class="btn" href="#/rules">Rules and points</a>
          <a class="btn" href="${DATA_SHEET_URL}" target="_blank" rel="noopener">Data spreadsheet<span class="sr-only"> (opens in a new tab)</span></a>
          <a class="btn" href="${DISCORD_URL}" target="_blank" rel="noopener">Join the Discord<span class="sr-only"> (opens in a new tab)</span></a>
        </div>
      </section>
    </div>`;
    }
    function renderRules() {
      const gameName = GAME === 'tm20' ? 'TM2020' : 'TMNF';
      const places = Object.keys(TM20_POINTS).map(Number).sort((a, b) => a - b);
      const pts = (table, p) => table[p] ? table[p] : '<span class="info-none" aria-label="No points">–</span>';
      main.innerHTML = `
    <header class="page-head">
      <div class="kicker">${gameName} · Format</div>
      <h1>The <em>rules</em></h1>
      <p>How an edition works, how points are scored and how ties are split.</p>
    </header>
    <div class="info-grid">
      <section class="panel" aria-labelledby="rulesFormat">
        <h2 class="section-title" id="rulesFormat">Format</h2>
        <ul class="info-list">
          <li>One map per edition and <b>1 hour</b> to TAS it. Fastest time wins.</li>
          <li>Submit your run by uploading the replay to the edition's event on ${extLink(TAS_EXCHANGE_URL, 'TAS Exchange')}.</li>
          <li>TMNF and TM2020 have separate results and separate points.</li>
        </ul>
        ${slotListHTML()}
      </section>
      <section class="panel" aria-labelledby="rulesTas">
        <h2 class="section-title" id="rulesTas">What's allowed</h2>
        <ul class="info-list">
          <li>Any TAS tool is allowed.</li>
          <li><b>Not allowed:</b> noseboost and simbugs.</li>
        </ul>
      </section>
      <section class="panel" aria-labelledby="rulesLate">
        <h2 class="section-title" id="rulesLate">Submitting on time</h2>
        <ul class="info-list">
          <li>After the hour there are <b>3 minutes of tolerance</b> to get your replay in.</li>
          <li>Once the deadline on the TAS Exchange event closes, nobody can submit.</li>
        </ul>
      </section>
      <section class="panel flush" aria-labelledby="rulesPoints">
        <h2 class="section-title info-pad" id="rulesPoints">Points</h2>
        <div class="table-wrap"><table class="info-points">
          <caption class="sr-only">Points per finishing place</caption>
          <thead><tr><th scope="col">Place</th><th scope="col" class="r">TMNF</th><th scope="col" class="r">TM2020</th></tr></thead>
          <tbody>${places.map(p => `<tr><th scope="row">P${p}</th><td class="numc r">${pts(TMNF_POINTS, p)}</td><td class="numc r">${pts(TM20_POINTS, p)}</td></tr>`).join('')}</tbody>
        </table></div>
        <p class="table-foot info-pad">Places below these score no points.</p>
      </section>
      <section class="panel" aria-labelledby="rulesSeasons">
        <h2 class="section-title" id="rulesSeasons">Seasons</h2>
        <ul class="info-list">
          <li><b>Season 1 and 2:</b> every result counts.</li>
          <li><b>Season 3 onward:</b> 12 editions, and each player's <b>best 9 results</b> count (3 are dropped).</li>
          <li>A champion is shown as decided once nobody can catch them, even counting the best 9.</li>
        </ul>
      </section>
      <section class="panel" aria-labelledby="rulesTies">
        <h2 class="section-title" id="rulesTies">Ties</h2>
        <ul class="info-list">
          <li><b>In an edition:</b> equal times are decided on the precise time, checked in game or with TAS Exchange's precise time checker.</li>
          <li><b>In the season:</b> equal points are split by most wins, then most 2nd places, then 3rds, and so on, over the results that count.</li>
        </ul>
      </section>
      <section class="panel info-wide" aria-labelledby="rulesNames">
        <h2 class="section-title" id="rulesNames">Event names</h2>
        <p class="info-text">For hosts: the site picks up an edition from its TAS Exchange event, so the title has to look like <code>SpeedTAS S3 #4</code> or <code>SpeedTAS Season 3 #4</code> (TMNF) and <code>SpeedTAS TM20 #4</code> (TM2020).</p>
      </section>
    </div>
    <div class="form-row info-foot"><a class="btn" href="#/join">How to join</a>${extLink(DISCORD_URL, 'Questions? Ask in the Discord').replace('<a ', '<a class="btn" ')}</div>`;
    }
