// Ciel digest layer on top of the standard session export viewer.
// Inert unless the embedded payload carries a digest report; the Go digest
// concatenates this file after sidebar.js and template.js in the {{JS}} slot.
(function () {
  'use strict';

  const source = document.getElementById('session-data');
  if (!source) return;
  let data;
  try {
    const binary = atob(source.textContent);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    data = JSON.parse(new TextDecoder('utf-8').decode(bytes));
  } catch {
    return;
  }
  const digest = data.digest;
  if (!digest) return;

  const activity = digest.activity || [];
  const tools = digest.tools || {};
  const usage = digest.usage || {};
  const cost = (usage.cost || {}).total || 0;

  document.title = 'Ciel · Digest da sessão';
  document.documentElement.lang = 'pt-BR';
  document.body.classList.add('digest');

  const style = document.createElement('style');
  style.id = 'digest-style';
  style.textContent = `
    #digest-panel { --rule: color-mix(in srgb, var(--dim) 30%, transparent); margin: 18px 0; border-block: 1px solid var(--rule); padding: 14px 0; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
    #digest-panel .digest-heading { display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px 16px; justify-content: space-between; color: var(--muted); }
    #digest-panel h2 { color: var(--text); font-size: 16px; margin: 0; }
    #digest-panel h2 span { color: var(--accent); }
    #digest-panel .digest-stats { display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px 16px; justify-content: space-between; margin: 14px 0; color: var(--muted); }
    #digest-panel .digest-stats b { display: block; font-size: 18px; line-height: 26px; color: var(--text); }
    #digest-panel details { margin-top: 12px; }
    #digest-panel summary { cursor: pointer; color: var(--accent); font-weight: bold; }
    #digest-panel table { width: 100%; border-collapse: collapse; margin-top: 6px; }
    #digest-panel td, #digest-panel th { padding: 4px 0; text-align: right; border-bottom: 1px solid var(--rule); }
    #digest-panel td:first-child, #digest-panel th:first-child { text-align: left; }
    #digest-panel th { color: var(--muted); }
    #digest-panel .digest-jump { margin: 6px 8px 0 0; }
    #digest-panel .digest-note { color: var(--muted); font-size: 11px; margin-top: 6px; }
    #digest-panel .digest-filters { display: flex; align-items: center; gap: 8px; margin-top: 14px; }
    #digest-panel .digest-turn-status { color: var(--muted); font-size: 11px; margin-left: auto; }
    #digest-panel .digest-turn-list { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }
    .digest-warning { color: var(--warning); }
    .digest-turn { display: flex; gap: 10px; text-align: left; width: 100%; background: none; border: 1px solid var(--rule, color-mix(in srgb, var(--dim) 30%, transparent)); border-left-width: 2px; border-radius: 4px; padding: 8px 10px; color: var(--muted); font: inherit; cursor: pointer; }
    .digest-turn:hover { border-color: var(--accent); color: var(--text); }
    .digest-turn.failed { border-left-color: var(--error); }
    .digest-turn.alert { border-left-color: var(--warning); }
    .digest-turn-number { color: var(--accent); font-weight: bold; }
    .digest-turn-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .digest-turn-outcome.ok { color: var(--success); }
    .digest-turn-outcome.warn { color: var(--warning); }
    .digest-turn-prompt { color: var(--text); overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; white-space: pre-wrap; }
    .digest-turn-counts { font-size: 11px; }
    .digest-meta { display: flex; flex-wrap: wrap; gap: 4px 12px; color: var(--accent); font-size: 11px; padding: 4px 0; border-bottom: 1px solid color-mix(in srgb, var(--dim) 30%, transparent); margin-bottom: 6px; }
    .digest-meta div { flex-basis: 100%; }
  `;
  document.head.appendChild(style);

  const escapeHtml = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  const turnNumber = (index) => String(index + 1).padStart(2, '0');
  const seconds = (ms) => ms > 0 ? `${(ms / 1000).toFixed(2).replace('.', ',')} s` : '—';
  function timing(turn) {
    const measured = turn.timeline?.filter(step => step.modelMs > 0).length;
    return `Total: ${seconds(turn.elapsedMs)} · Modelo: ${seconds(turn.modelMs)} · Média: ${seconds(turn.modelMs / measured)}`;
  }

  function save(name, mime, text) {
    const url = URL.createObjectURL(new Blob([text], { type: mime }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function jump(entryId) {
    if (!entryId) return;
    const el = document.getElementById('entry-' + entryId);
    if (el) {
      el.scrollIntoView({ block: 'center' });
      el.classList.add('highlight');
      setTimeout(() => el.classList.remove('highlight'), 2000);
      return;
    }
    // The entry is on another branch: reopen through the deep link the standard script understands.
    const params = new URLSearchParams(location.search);
    if (data.leafId) params.set('leafId', data.leafId);
    params.set('targetId', entryId);
    location.search = params.toString();
  }

  // Turn badges over the conversation. navigateTo() replaces #messages children,
  // so a childList observer on the container reapplies them after each render.
  function decorate() {
    for (const [index, turn] of activity.entries()) {
      if (!turn.entryId) continue;
      const el = document.getElementById('entry-' + turn.entryId);
      if (!el || el.querySelector(':scope > .digest-meta')) continue;
      const meta = document.createElement('div');
      meta.className = 'digest-meta';
      let html = `<span>Turno ${turnNumber(index)}</span><span>${escapeHtml(turn.outcome || 'Sem resposta final')}</span>` +
        `<span>Chamadas ao modelo: ${turn.steps}</span><span>Usos de ferramentas: ${turn.calls}</span><span>${timing(turn)}</span>`;
      if (turn.failures) html += `<span class="digest-warning">Falhas: ${turn.failures}</span>`;
      for (const signal of turn.signals || []) html += `<div>◆ Guardian · ${escapeHtml(signal)}</div>`;
      meta.innerHTML = html;
      el.prepend(meta);
      el.classList.toggle('digest-failed', !!turn.failures);
      el.classList.toggle('digest-alert', !!(turn.signals && turn.signals.length));
    }
  }

  const messages = document.getElementById('messages');
  if (messages) {
    new MutationObserver(decorate).observe(messages, { childList: true });
    decorate();
  }

  const flagged = activity
    .map((turn, index) => ({ turn, index }))
    .filter(({ turn }) => (turn.signals || []).length);
  const guardian = flagged.length ? `
    <details class="digest-guardian">
      <summary class="digest-warning">Guardian · Sinais para revisão: ${digest.signals}</summary>
      <div class="digest-note">3 ou mais falhas seguidas da mesma ferramenta ou chamadas consecutivas com os mesmos argumentos.</div>
      ${flagged.map(({ turn, index }) => `<button type="button" class="header-toggle-btn digest-jump" data-entry-id="${escapeHtml(turn.entryId || '')}">#${turnNumber(index)} · Sinais: ${turn.signals.length} ↗</button>`).join('')}
    </details>` : '';

  const names = Object.keys(tools).sort();
  const toolsSection = names.length ? `
    <details>
      <summary>Ferramentas (${names.length})</summary>
      <table><tr><th>Nome</th><th>Usos</th><th>Falhas</th></tr>${names.map((name) => `<tr><td>${escapeHtml(name === 'other' ? 'Outras' : name)}</td><td>${tools[name].calls}</td><td>${tools[name].failures}</td></tr>`).join('')}</table>
    </details>` : '';

  const decisions = Object.entries(digest.decisions || {});
  const decisionsSection = decisions.length ? `
    <details>
      <summary>Decisões</summary>
      ${decisions.map(([state, count]) => `<div>${escapeHtml(state)} · ${count}</div>`).join('')}
    </details>` : '';

  const rows = activity.map((turn, index) => {
    const classes = ['digest-turn-row'];
    const timeline = turn.timeline || [];
    const advised = timeline.filter(step => step.advised).length;
    if (turn.failures) classes.push('failed');
    if ((turn.signals || []).length || advised) classes.push('alert');
    const signals = (turn.signals || []).length ? ' · <span class="digest-warning">◆ Guardian</span>' : '';
    const failures = turn.failures ? ` · <span class="digest-warning">Falhas: ${turn.failures}</span>` : '';
    return `<div class="${classes.join(' ')}"><button type="button" class="digest-turn ${classes.slice(1).join(' ')}" data-entry-id="${escapeHtml(turn.entryId || '')}">
      <span class="digest-turn-number">${turnNumber(index)}</span>
      <span class="digest-turn-body">
        <span class="digest-turn-outcome ${turn.outcome === 'Concluído' ? 'ok' : 'warn'}">${escapeHtml(turn.outcome || 'Sem resposta final')}</span>
        <span class="digest-turn-prompt">${escapeHtml((turn.prompt || '').slice(0, 240))}</span>
        <span class="digest-turn-counts">Chamadas: ${turn.steps} · Ferramentas: ${turn.calls}${failures}${signals}${advised ? ` · Orientações: ${advised}` : ''}</span>
        <span class="digest-turn-counts">${timing(turn)}</span>
      </span>
    </button>${timeline.length ? `<details>
      <summary>Tempo e ferramentas por chamada</summary>
      <table><tr><th>Chamada</th><th>Modelo</th><th>Diretas</th><th>Aninhadas</th></tr>
      ${timeline.map((step, i) => `<tr><td>${turnNumber(i)}${step.advised ? ' · Guardian' : ''}</td><td>${seconds(step.modelMs)}</td><td>${step.direct}</td><td>${step.nested}</td></tr>`).join('')}
      </table><div class="digest-note">Guardian indica orientação após a chamada. — indica tempo indisponível.</div>
    </details>` : ''}</div>`;
  }).join('');

  const panel = document.createElement('section');
  panel.id = 'digest-panel';
  panel.innerHTML = `
    <div class="digest-heading">
      <h2><span>Ciel</span> / Digest da sessão</h2>
      <small>${digest.partial ? 'Sessão parcial · ' : ''}Sessão ${escapeHtml(digest.session)} · ramo ${escapeHtml(String(data.leafId || '').slice(0, 16))}</small>
      <span>
        <button type="button" class="header-toggle-btn" data-download="markdown" title="Baixar o diálogo filtrado em Markdown">↓ Markdown</button>
        <button type="button" class="header-toggle-btn" data-download="json" title="Baixar o relatório em JSON">↓ JSON</button>
      </span>
    </div>
    <div class="digest-stats">
      <div><b>${digest.requests}</b>Pedidos</div>
      <div><b>${digest.steps}</b>Chamadas ao modelo</div>
      <div><b>${digest.calls}</b>Usos de ferramentas</div>
      <div><b>${digest.failures}</b>Falhas de ferramentas</div>
      <div><b>${digest.compactions}</b>Compactações</div>
      <div><b>${digest.signals}</b>Sinais retrospectivos</div>
      <div><b>${activity.reduce((sum, turn) => sum + (turn.timeline || []).filter(step => step.advised).length, 0)}</b>Orientações do Guardian</div>
    </div>
    <div class="header-info">
      <div class="info-item"><span class="info-label">Tokens</span><span class="info-value">${usage.input || 0} de entrada · ${usage.output || 0} de saída</span></div>
      <div class="info-item"><span class="info-label">Cache</span><span class="info-value">${usage.cacheRead || 0} de leitura · ${usage.cacheWrite || 0} de escrita</span></div>
      <div class="info-item"><span class="info-label">Execução</span><span class="info-value">${Math.round(digest.modelMs || 0)} ms de modelo · Erros: ${digest.errors} · Novas tentativas: ${digest.retries}</span></div>
      <div class="info-item"><span class="info-label">Custo</span><span class="info-value">US$ ${cost.toFixed(4)}</span></div>
    </div>
    ${guardian}
    ${toolsSection}
    ${decisionsSection}
    <details open>
      <summary>Turnos (${activity.length})</summary>
      <div class="digest-filters">
        <button type="button" class="filter-btn active" data-filter="" aria-pressed="true">Todos</button>
        <button type="button" class="filter-btn" data-filter="failed" aria-pressed="false">Falhas</button>
        <button type="button" class="filter-btn" data-filter="alert" aria-pressed="false">Guardian</button>
        <span class="digest-turn-status"></span>
      </div>
      <div class="digest-turn-list">${rows}</div>
    </details>
  `;

  function applyFilter(filter) {
    let visible = 0;
    for (const row of panel.querySelectorAll('.digest-turn-row')) {
      const show = !filter || row.classList.contains(filter);
      row.hidden = !show;
      if (show) visible++;
    }
    panel.querySelector('.digest-turn-status').textContent = `${visible} de ${activity.length} turnos`;
  }

  panel.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button || !panel.contains(button)) return;
    const kind = button.dataset.download;
    if (kind) {
      const files = data.downloads || {};
      save(
        `digest-${digest.session || 'sessao'}.${kind === 'markdown' ? 'md' : 'json'}`,
        kind === 'markdown' ? 'text/markdown;charset=utf-8' : 'application/json',
        files[kind] || '',
      );
      return;
    }
    if (button.dataset.filter !== undefined) {
      for (const item of panel.querySelectorAll('.digest-filters .filter-btn')) {
        const active = item === button;
        item.classList.toggle('active', active);
        item.setAttribute('aria-pressed', String(active));
      }
      applyFilter(button.dataset.filter);
      return;
    }
    if (button.dataset.entryId !== undefined) jump(button.dataset.entryId);
  });

  const header = document.getElementById('header-container');
  if (header) header.after(panel);
  else document.getElementById('content')?.prepend(panel);
  applyFilter('');
})();
