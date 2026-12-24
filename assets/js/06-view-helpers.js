    /* ============ SHARED VIEW HELPERS ============ */
    const enc = encodeURIComponent;
    const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
    /* Line icons for honors (lucide trophy and medal), drawn in the honor colour */
    const HONOR_SVG = {
      champion: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/></svg>',
      runner: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.21 15 2.66 7.14a2 2 0 0 1 .13-2.2L4.4 2.8A2 2 0 0 1 6 2h12a2 2 0 0 1 1.6.8l1.6 2.14a2 2 0 0 1 .14 2.2L16.79 15"/><path d="M11 12 5.12 2.2"/><path d="m13 12 5.88-9.8"/><path d="M8 7h8"/><circle cx="12" cy="17" r="5"/></svg>'
    };
    function seasonSeg(active, attr, options) {
      return `<div class="seg" data-tmnf-only role="group" aria-label="Season">${options.map(([key, label]) => `<button type="button" class="filter-btn ${active === key ? 'active' : ''}" data-${attr}="${key}" aria-pressed="${active === key}">${escapeHtml(label)}</button>`).join('')}</div>`;
    }
    function seasonError(err) {
      main.innerHTML = `<div class="empty-state"><b>That season is unavailable right now</b>${escapeHtml(err && err.message ? err.message : String(err))}</div>`;
    }
    /* One placement as a small square: podium colours for 1-3, brighter when it scored points. */
    /* Dropped results (best-of seasons) are struck through, with "dropped" spelled out for screen readers. */
    function formChip(place, title, href, dropped = false) {
      const cls = (place <= 3 ? 'p' + place : (pointsFor(place) > 0 ? 'pts' : '')) + (dropped ? ' dropped' : '');
      const attrs = `class="fc ${cls}" title="${escapeHtml(title)}"`, text = place + (dropped ? '<span class="sr-only"> (dropped)</span>' : '');
      return href ? `<a ${attrs} href="${href}">${text}</a>` : `<span ${attrs}>${text}</span>`;
    }
    /* Classic 2-1-3 podium. Players on the same place share its step; a place left empty by a tie says so. entries = [[name, place], ...]; linkPrefix is the profile route prefix. */
    function podiumHTML(entries, linkPrefix = '#/player/') {
      return `<ol class="podium">${[1, 2, 3].map(place => {
        const on = entries.filter(([, p]) => p === place), shared = on.length > 1, size = shared ? 44 : place === 1 ? 72 : 54;
        const tieAbove = [1, 2].find(p => p < place && p + entries.filter(([, x]) => x === p).length > place);
        const who = on.length
          ? on.map(([name]) => `<a class="pod-who" href="${linkPrefix}${enc(name)}">${avatarHTML(name, size)}<span class="pod-name">${escapeHtml(name)}</span><span class="pod-pts">+${pointsFor(place)} pts</span></a>`).join('')
          : `<div class="pod-who"><span class="pod-name">${tieAbove ? `Tie for P${tieAbove}` : 'No result'}</span></div>`;
        return `<li class="pod p${place}${on.length ? '' : ' empty'}${shared ? ' shared' : ''}"><span class="sr-only">Place ${place}${shared ? ', shared' : ''}:</span>${who}<div class="pod-block" aria-hidden="true">${place}</div></li>`;
      }).join('')}</ol>`;
    }

    /* ============ POP-UPS ============
       Every pop-up is a native <dialog> opened with showModal(): focus moves into it, the page behind is inert so Tab
       stays inside, Esc or a click on the backdrop closes it, and focus goes back to whatever opened it.
       panelHTML should fill the dialog (the dialog itself is transparent). Returns the dialog element. */
    function openModal(label, panelHTML, extraClass = '') {
      closeModal();
      const opener = document.activeElement;
      const d = document.createElement('dialog');
      d.className = 'modal' + (extraClass ? ' ' + extraClass : '');
      d.setAttribute('aria-label', label);
      d.innerHTML = panelHTML;
      d.addEventListener('click', e => {if (e.target === d) d.close();}); // the backdrop
      d.addEventListener('keydown', e => { // Tab wraps around inside the dialog instead of leaving for the browser bar
        if (e.key !== 'Tab') return;
        const items = [...d.querySelectorAll('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter(el => !el.disabled && el.getClientRects().length);
        if (!items.length) return;
        const first = items[0], last = items[items.length - 1];
        if (e.shiftKey && (document.activeElement === first || !d.contains(document.activeElement))) {e.preventDefault(); last.focus();}
        else if (!e.shiftKey && document.activeElement === last) {e.preventDefault(); first.focus();}
      });
      d.addEventListener('close', () => {
        d.remove();
        if (opener && opener !== document.body && opener.isConnected && typeof opener.focus === 'function') opener.focus();
      });
      document.body.appendChild(d);
      d.showModal();
      return d;
    }
    function closeModal() {document.querySelectorAll('dialog.modal').forEach(d => d.open ? d.close() : d.remove());}

    /* ============ AVATAR MODAL (upload OR paste an image URL) ============
       Discord has no public, no-login API to fetch a user's avatar from just
       their numeric ID — that needs a bot token, which we won't hardcode into
       a shareable static file. The practical equivalent: in Discord, right-click
       a person's avatar → "Copy Avatar Link" → paste it here. */
    function closeAvatarModal() {closeModal();}
    function openAvatarModal(name) {
      const proxyUrl = getAvatarProxyUrl();
      const safeName = escapeHtml(name);
      openModal(`Change photo for ${name}`, `
    <div class="avatar-modal">
      <div class="avatar-modal-head">
        <b>Change photo · ${safeName}</b>
        <button type="button" class="link-btn" id="avatarModalClose">Close</button>
      </div>
      <button type="button" class="btn" id="avatarModalUploadBtn">Upload from device</button>
      <label for="avatarUrlInput">Or paste an image URL</label>
      <div class="form-row"><input type="text" class="field" id="avatarUrlInput" placeholder="https://cdn.discordapp.com/avatars/..."><button type="button" class="btn" id="avatarUrlBtn">Use</button></div>
      <label for="avatarIdInput">Or enter a Discord ID (automatic lookup)</label>
      <div class="form-row"><input type="text" class="field" id="avatarIdInput" inputmode="numeric" placeholder="123456789012345678"><button type="button" class="btn" id="avatarIdBtn">Fetch</button></div>
      <button type="button" class="link-btn" id="avatarProxySettingsBtn" style="margin-top:10px">${proxyUrl ? 'Change lookup server' : 'Set up automatic lookup (one-time, free)'}</button>
      <div class="form-error" id="avatarModalError" role="status"></div>
      <div class="hint">
        <b>Share a server or DM with them?</b> In Discord, right-click their profile picture, choose "Copy Avatar Link" and paste it above.<br>
        <b>Only have their Discord ID?</b> Use <a href="https://www.vibebot.gg/tools/avatar-downloader" target="_blank" rel="noopener">VibeBot's Avatar Downloader ↗</a>, or set up automatic lookup.
      </div>
    </div>
  `, 'modal-narrow');

      document.getElementById('avatarModalClose').addEventListener('click', closeAvatarModal);
      document.getElementById('avatarModalUploadBtn').addEventListener('click', () => {closeAvatarModal(); promptAvatarUpload(name);});

      document.getElementById('avatarProxySettingsBtn').addEventListener('click', () => {
        const current = getAvatarProxyUrl() || '';
        const next = window.prompt(
          "Paste your Cloudflare Worker URL (see discord-avatar-worker.js for setup steps):",
          current
        );
        if (next !== null && next.trim()) {
          saveAvatarProxyUrl(next.trim().replace(/\/+$/, ''));
          openAvatarModal(name); // reopen to refresh the button label and re-bind handlers
        }
      });

      async function tryFetchById() {
        const errEl = document.getElementById('avatarModalError');
        const proxy = getAvatarProxyUrl();
        const id = document.getElementById('avatarIdInput').value.trim();
        if (!proxy) {errEl.textContent = 'Set up automatic lookup first (link above). It takes about 5 minutes, one time only.'; return;}
        if (!/^\d{15,25}$/.test(id)) {errEl.textContent = "That doesn't look like a valid Discord ID (should be a 15–25 digit number)."; return;}
        errEl.textContent = 'Looking up…';
        try {
          const res = await fetch(proxy + '/avatar?id=' + encodeURIComponent(id));
          const data = await res.json();
          if (!res.ok || data.error) {errEl.textContent = data.error || 'Lookup failed.'; return;}
          if (saveAvatarOverride(name, data.avatarUrl)) {closeAvatarModal(); render();}
        } catch (e) {
          errEl.textContent = "Couldn't reach your lookup server. Double-check its URL in the settings link above.";
        }
      }
      document.getElementById('avatarIdBtn').addEventListener('click', tryFetchById);
      document.getElementById('avatarIdInput').addEventListener('keydown', (e) => {if (e.key === 'Enter') tryFetchById();});

      function tryUseUrl() {
        const errEl = document.getElementById('avatarModalError');
        const url = document.getElementById('avatarUrlInput').value.trim();
        if (!url) {errEl.textContent = 'Paste a URL first.'; return;}
        if (!/^https?:\/\//i.test(url)) {errEl.textContent = 'That doesn\'t look like a valid URL (should start with http:// or https://).'; return;}
        errEl.textContent = 'Checking image…';
        const testImg = new Image();
        testImg.onload = () => {if (saveAvatarOverride(name, url)) {closeAvatarModal(); render();} };
        testImg.onerror = () => {errEl.textContent = "Couldn't load an image from that URL. Double-check it's a direct image link.";};
        testImg.src = url;
      }
      document.getElementById('avatarUrlBtn').addEventListener('click', tryUseUrl);
      document.getElementById('avatarUrlInput').addEventListener('keydown', (e) => {if (e.key === 'Enter') tryUseUrl();});
      document.getElementById('avatarUrlInput').focus();
    }

    /* Delegated so it works for dynamically-rendered avatars anywhere on the page,
       and stops the click from also triggering a wrapping link (e.g. a player card). */
    document.addEventListener('click', (e) => {
      const editBtn = e.target.closest('.avatar-edit-btn');
      if (editBtn) {e.preventDefault(); e.stopPropagation(); openAvatarModal(decodeURIComponent(editBtn.dataset.player)); return;}
      const removeBtn = e.target.closest('.avatar-remove-btn');
      if (removeBtn) {e.preventDefault(); e.stopPropagation(); removeAvatarClicked(decodeURIComponent(removeBtn.dataset.player)); return;}
    });

    /* ============ COLOR HELPERS ============ */
    const PALETTE = ['#e9fb59', '#59d6fb', '#fb59c9', '#59fba0', '#fba059', '#a059fb', '#fb5959', '#59fbf0'];
    function colorForName(name) {
      let hash = 0;
      for (let i = 0; i < name.length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash);
      return PALETTE[Math.abs(hash) % PALETTE.length];
    }
    function initials(name) {
      return name.split(/\s+/).map(s => s[0]).join('').slice(0, 2).toUpperCase();
    }
    function avatarHTML(name, size) {
      const s = size || 32;
      const [photo, alt] = avatarSources(name);
      if (photo) {
        return `<img src="${escapeHtml(photo)}"${alt ? ` data-alt="${escapeHtml(alt)}"` : ''} alt="" loading="lazy" data-onerror="avatar" data-player="${encodeURIComponent(name)}" style="width:${s}px;height:${s}px;border-radius:50%;object-fit:cover;flex-shrink:0;background:${colorForName(name)};display:inline-block;vertical-align:middle;">`;
      }
      const c = colorForName(name);
      return `<div class="avatar" style="background:${c};${size ? `width:${size}px;height:${size}px;font-size:${size * 0.35}px;` : ''}" data-name="${escapeHtml(name)}" aria-hidden="true">${escapeHtml(initials(name))}</div>`;
    }
    /* Pictures arrive after the page is drawn. Swap them into the initials placeholders in place, instead of
       redrawing the page, which used to reset whatever season or filter the visitor had just picked. */
    function swapInAvatars() {
      document.querySelectorAll('.avatar[data-name]').forEach(div => {
        const name = div.getAttribute('data-name');
        if (!getAvatarOverride(name)) return;
        const size = parseInt(div.style.width, 10) || undefined;
        const tmp = document.createElement('div');
        tmp.innerHTML = avatarHTML(name, size);
        if (tmp.firstElementChild) div.replaceWith(tmp.firstElementChild);
      });
    }
    /* A picture that doesn't load tries its fallback (data-alt: Discord for the site's own copy, or the other way
       round), then becomes the same coloured-initials avatar avatarHTML() would have used anyway. */
    function handleAvatarError(img, encodedName) {
      if (img.dataset.alt) {img.src = img.dataset.alt; img.removeAttribute('data-alt'); return;}
      const name = decodeURIComponent(encodedName);
      queueAvatarRefresh(discordIdFor(name));
      const s = img.clientWidth || img.offsetWidth || 32;
      const div = document.createElement('div');
      div.className = 'avatar';
      div.setAttribute('aria-hidden', 'true');
      div.style.cssText = `background:${colorForName(name)};width:${s}px;height:${s}px;font-size:${Math.round(s * 0.35)}px;`;
      div.textContent = initials(name);
      img.replaceWith(div);
    }
    /* A picture that fails to load: data-onerror says what happens (no inline onerror="", which the Content-Security-Policy
       in _headers blocks). remove = drop the picture, parent = drop its link too, fallback = put data-fallback in its
       place, avatar = the player's initials. Error events don't bubble, so this listens in the capture phase. */
    document.addEventListener('error', (e) => {
      const img = e.target;
      if (!(img instanceof HTMLImageElement) || !img.dataset.onerror) return;
      const how = img.dataset.onerror;
      if (how === 'remove') img.remove();
      else if (how === 'parent') {if (img.parentNode) img.parentNode.remove();}
      else if (how === 'fallback') {if (img.dataset.alt) {img.src = img.dataset.alt; img.removeAttribute('data-alt');} else img.outerHTML = img.dataset.fallback;}
      else if (how === 'avatar') handleAvatarError(img, img.dataset.player);
    }, true);
    /* Same as avatarHTML but wraps it with a small always-visible edit button
       that opens the file picker — this is the "easy to change" entry point. */
    function avatarEditableHTML(name, size, btnSize) {
      const bs = btnSize || Math.max(16, Math.round((size || 32) * 0.34));
      return `<div class="avatar-wrap" style="width:${size || 32}px;height:${size || 32}px;">
    ${avatarHTML(name, size)}
    <button type="button" class="avatar-edit-btn" data-player="${encodeURIComponent(name)}" title="Change photo for ${escapeHtml(name)}" aria-label="Change photo for ${escapeHtml(name)}" style="width:${bs}px;height:${bs}px;font-size:${Math.round(bs * 0.55)}px;">📷</button>
  </div>`;
    }
    function medalFor(rank) {
      if (rank >= 1 && rank <= 3) return `<span class="medal m${rank}" role="img" aria-label="${['Gold', 'Silver', 'Bronze'][rank - 1]}"></span>`;
      return '';
    }
    function moveIcon(m) {
      if (m > 0) return `<span class="move-up">▲ ${m}</span>`;
      if (m < 0) return `<span class="move-down">▼ ${Math.abs(m)}</span>`;
      return `<span class="move-same">–</span>`;
    }

