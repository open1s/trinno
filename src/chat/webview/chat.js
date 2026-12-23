// Trinno Chat WebView Script

(function () {
  'use strict';

  const messagesContainer = document.getElementById('messages');
  const inputEl = document.getElementById('input');
  const sendBtn = document.getElementById('btn-send');
  const attachBtn = document.getElementById('btn-attach');
  const attachMenu = document.getElementById('attach-menu');
  const attachmentsContainer = document.getElementById('attachments');
  const agentBtn = document.getElementById('btn-agent');
  const agentMenu = document.getElementById('agent-menu');
  const agentLabel = document.getElementById('agent-label');
  const modelBtn = document.getElementById('btn-model');
  const modelMenu = document.getElementById('model-menu');
  const modelLabel = document.getElementById('model-label');
  const settingsBtn = document.getElementById('btn-settings');
  const statusSessionEl = document.getElementById('status-session');
  const statusMessagesEl = document.getElementById('status-messages');
  const statusMcpEl = document.getElementById('status-mcp');
  const toolsStatusBarEl = document.getElementById('tools-status-bar');
  const todoPinnedEl = document.getElementById('todo-pinned');
  const subagentsPinnedEl = document.getElementById('subagents-pinned');
  const statusSandboxEl = document.getElementById('status-sandbox');
  let lspStatus = null;

  // Turn navigation: the rail element in #app, the turns it lists in document
  // order, its ticks flattened in the same order, the tick that is currently
  // lit, the one frame of work queued by a scroll, and the flyout that is reused.
  const turnNavEl = document.getElementById('turn-nav');
  let turnAnchors = [];
  let turnDots = [];
  let turnNavActive = -1;
  let turnNavFrame = null;
  let turnNavTrackEl = null;
  let turnPopEl = null;
  let turnPopListEl = null;
  let turnPopRows = [];
  let turnPopTimer = null;
  // The pending settle of a wheel scroll inside the list, which snaps it to rows.
  let turnListSnapTimer = null;
  // Where the pointer sits on the rail — the flyout centres on that height — and
  // the one frame of repositioning queued by a move.
  let turnPopAnchorY = null;
  let turnPopFrame = null;

  // Initialize Mermaid
  if (typeof mermaid !== 'undefined') {
    try { mermaid.initialize({ startOnLoad: false, theme: 'default', securityLevel: 'loose' }); } catch {}
  } else if (typeof __esbuild_esm_mermaid_nm !== 'undefined' && __esbuild_esm_mermaid_nm.mermaid) {
    window.mermaid = __esbuild_esm_mermaid_nm.mermaid;
    try { mermaid.initialize({ startOnLoad: false, theme: 'default', securityLevel: 'loose' }); } catch {}
  }

  // Custom marked renderer for mermaid/SVG blocks (one-time setup)
  if (typeof marked !== 'undefined') {
    marked.use({
      renderer: {
        code({ text, lang }) {
          if (lang === 'mermaid') {
            const id = 'mermaid-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
            return '<div class="mermaid-container" data-mermaid-id="' + id + '">' +
              '<pre class="mermaid-source" style="display:none">' + escapeHtml(text) + '</pre>' +
              '<div id="' + id + '" class="mermaid-target"></div></div>\n';
          }
          if (lang === 'svg') {
            return '<div class="svg-preview">' + text.trim() + '</div>\n';
          }
          return false;
        }
      }
    });
  }

  let currentMessageEl = null;
  let currentContentEl = null;
  let currentReasoningContentEl = null;
  let currentToolsEl = null;
  let currentToolsLogEl = null;
  let isGenerating = false;
  let thinkingIntervalId = null;
  const thinkingWords = [
    'thinking', 'pondering', 'computing', 'processing', 'ruminating',
    'synthesizing', 'analyzing', 'reasoning', 'deliberating', 'contemplating',
    'cogitating', 'musing', 'reflecting', 'meditating', 'wondering',
    'brainstorming', 'connecting', 'weaving', 'exploring', 'searching',
  ];
  let hasReceivedToken = false;
  let pendingRetry = null;
  let lastUserMessageText = '';
  let personaName = 'Research Assistant';
  let currentSessionId = '';
  let currentSessionTitle = '';
  let sessions = [];
  let isCompacted = false;
  let sandboxEnabled = false;
  let sessionMenuVisible = false;
  let attachMenuVisible = false;
  let agentMenuVisible = false;
  let modelMenuVisible = false;
  let attachments = [];
  // Pasted images ride alongside text attachments: { name, dataUrl }.
  // Budgets mirror src/bos/chat_image.ts — the worker re-validates everything.
  let images = [];
  const MAX_IMAGES_PER_MESSAGE = 4;
  const MAX_IMAGE_DATA_URL_CHARS = 1500000;
  const MAX_IMAGE_DIMENSION = 1280;
  let agents = [{ name: 'ARTEMIS', description: 'Research + coding expert with hypothesis-driven workflow (TDD x Autoresearch)' }, { name: 'Research Assistant', description: 'TRIZ research expert' }];
  let models = [];
  let mcpServers = [];
  let mcpDropdownVisible = false;
  let mcpDropdownEl = null;
  let selectedAgent = 'ARTEMIS';
  let selectedModel = 'Auto';
  let tokenUsage = { input: 0, output: 0, total: 0 };
  let todoData = [];
  let subagentData = [];
  let subagentOutputs = {};
  let messageQueue = [];
  let queuePanelEl = null;
  const vscode = acquireVsCodeApi();

  let slashCommands = [
    { name: 'init', description: 'Initialize a Trinno workspace (creates 8 phase folders + READMEs + AGENTS.md)' },
    { name: 'session', description: 'Manage sessions: list, select, delete, rename' },
    { name: 'new', description: 'Create a new chat session' },
    { name: 'compact', description: 'Compact current session: summarize old messages, reduce context' },
    { name: 'contradiction', description: 'Analyze technical contradictions using TRIZ matrix' },
    { name: 'search', description: 'Search patents, papers, and technical solutions' },
    { name: 's-curve', description: 'Technology maturity S-curve analysis with TRL' },
    { name: 'ideality', description: 'Evaluate system ideality (benefits/costs/harms)' },
    { name: 'principles', description: 'List or search the 40 TRIZ inventive principles' },
    { name: 'su-field', description: 'Substance-Field model analysis' },
    { name: 'ariz', description: 'Run the ARIZ-85C inventive problem-solving algorithm' },
    { name: 'patent', description: 'Incrementally write a patent document (LLM appends section by section)' },
    { name: 'download', description: 'Download a paper PDF by DOI / arXiv ID / PMID / URL' },
    { name: 'get', description: 'Search OpenAlex and auto-download the top match (or top 3 with "all")' },
    { name: 'papers', description: 'List downloaded papers in the output directory' },
    { name: 'help', description: 'Show all available commands' },
    { name: 'ping', description: 'Probe LLM model token limits (context window, max output, working limit)' },
    { name: 'goal', description: 'Set, view, edit, pause, resume, annotate, log, or clear a persistent research goal' },
    { name: 'undo', description: 'Undo the last AI prompt — jj abandon the change created before that prompt' },
    { name: 'auto', description: 'Start/continue an AutoResearch iteration loop: propose → act → evaluate → ratchet' },
    { name: 'recover', description: 'Recover from token limit: trim stale messages and large tool results. Use /recover keep <N>' },
  ];
  let pendingApproval = null;

  function clearPendingApproval() {
    if (pendingApproval) {
      const el = document.getElementById(`approval-${pendingApproval.id}`);
      if (el) el.remove();
      pendingApproval = null;
    }
  }
  let completionVisible = false;
  let completionIndex = 0;
  let filteredCommands = [];

  let fileCompletionVisible = false;
  let fileCompletionIndex = 0;
  let fileCompletionItems = [];
  let workspaceFiles = [];
  let workspaceRootCached = '';
  let fileListLoaded = false;
  let fileListLoading = false;
  let fileCompletionQuery = '';
  let fileCompletionStart = 0;

  let reasoningRafId = null;
  let textRafId = null;

  const messageState = {
    content: '',
    reasoning: '',
    reasoningVisible: false,
    // Thinking and writing blocks in the order the model produced them:
    // [{ kind: 'reasoning' | 'text', text, el }]. A switch of kind opens a new
    // block so the two never collapse into one lump at the top of the message.
    segments: [],
    segmentKind: null,
    dirtyTextSeg: null,
    // The tool section the last card went into. Cleared whenever a new block
    // opens, so a later card starts a fresh section below it.
    toolsSectionEl: null,
    tools: [],
    toolLog: [],
  };

  function trinnoLog(level, msg) {
    try {
      vscode.postMessage({ type: 'trinno-log', level: level === 'warn' || level === 'error' ? level : 'debug', payload: msg });
    } catch { /* best effort */ }
  }

  try {
    trinnoLog('warn', { event: 'WEBVIEW_BOOT', probe: 'v5-approval-fix', ts: Date.now() });
  } catch { }

  init();

  function updateStatusBar() {
    if (statusSessionEl) {
      statusSessionEl.textContent = currentSessionTitle || 'No session';
    }
    if (statusMessagesEl) {
      if (tokenUsage.total > 0) {
        statusMessagesEl.textContent = `${tokenUsage.total.toLocaleString()} tokens (${tokenUsage.input.toLocaleString()} in / ${tokenUsage.output.toLocaleString()} out)`;
      } else {
        statusMessagesEl.textContent = '0 tokens';
      }
    }
  }

  function updateSandboxStatus() {
    if (!statusSandboxEl) return;
    if (sandboxEnabled) {
      statusSandboxEl.innerHTML = '<span class="sandbox-badge">Sandbox</span>';
    } else {
      statusSandboxEl.innerHTML = '';
    }
  }

  function updateMcpStatus() {
    if (!statusMcpEl) return;

    const connected = mcpServers.filter(s => s.connected);
    const failed = mcpServers.filter(s => !s.connected);
    const hasMcp = mcpServers.length > 0;
    const hasLsp = lspStatus && lspStatus.status !== 'disconnected';

    const parts = [];
    if (hasMcp) {
      let label = `&#9654; MCP (${connected.length}/${mcpServers.length})`;
      if (failed.length > 0) {
        label += ` <span style="color:#e74c3c">&#9679;</span>`;
      }
      parts.push(`<span class="mcp-label" data-type="mcp">${label}</span>`);
    }
    if (hasLsp) {
      const dotClass = lspStatus.status === 'connected' ? 'connected' : 'starting';
      const tracked = lspStatus.trackedFile ? ` ${lspStatus.trackedFile.split('/').pop()}` : '';
      const lspCount = lspStatus.status !== 'disconnected' ? 1 : 0;
      parts.push(`<span class="mcp-label" data-type="lsp">&#9654; LSP (${lspCount})${tracked} <span class="mcp-dropdown-item-dot ${dotClass}"></span></span>`);
    }

    statusMcpEl.innerHTML = parts.join('');
    statusMcpEl.style.display = 'flex';
    statusMcpEl.style.gap = '12px';

    if (parts.length === 0) {
      if (mcpDropdownEl) mcpDropdownEl.classList.remove('visible');
      return;
    }

    statusMcpEl.onclick = (e) => {
      e.stopPropagation();
      const label = e.target.closest('.mcp-label');
      const type = label ? label.getAttribute('data-type') : 'mcp';
      if (type === 'lsp') {
        renderLspDropdown();
      } else {
        mcpDropdownVisible = !mcpDropdownVisible;
        if (mcpDropdownVisible) {
          renderMcpDropdown();
          mcpDropdownEl.classList.add('visible');
        } else {
          mcpDropdownEl.classList.remove('visible');
        }
      }
    };

    if (mcpDropdownVisible) {
      renderMcpDropdown();
    }
  }

function renderTodoBadges() {
}

  function updateTodoList(todos) {
    if (!todoPinnedEl) return;
    if (!todos || todos.length === 0) {
      todoPinnedEl.style.display = 'none';
      return;
    }
    todoPinnedEl.style.display = '';

    const done = todos.filter(t => t.status === 'completed').length;
    const running = todos.filter(t => t.status === 'in_progress').length;
    const total = todos.length;
    const collapsedDefault = running === 0;

    let html = '<div class="todo-summary" onclick="this.parentElement.querySelector(\'.todo-list\').classList.toggle(\'collapsed\')">';
    html += '<span class="todo-count">';
    if (running > 0) html += '<span class="sa-spinner"></span> ';
    html += '<span class="todo-count-label">TODO</span>';
    html += `<span class="sa-count ${running > 0 ? 'sa-count-done' : ''}">${done}/${total}</span>`;
    if (running > 0) html += `<span class="todo-running-count">${running} running</span>`;
    html += '</span>';
    html += `<span class="todo-toggle">\u25BC</span></div>`;
    html += `<div class="todo-list ${collapsedDefault ? 'collapsed' : ''}">`;
    for (const t of todos) {
      const icon = t.status === 'completed' ? '✓' : t.status === 'in_progress' ? '◷' : t.status === 'cancelled' ? '−' : '○';
      const pri = t.priority || '';
      html += `<div class="todo-item ${t.status} ${pri}"><span class="todo-icon ${t.status}">${icon}</span><span class="todo-text">${escapeHtml(t.content)}</span></div>`;
    }
    html += '</div>';

    todoPinnedEl.innerHTML = html;
  }

  function renderTodoDropdown(todos) {
    if (!mcpDropdownEl) return;
    const items = todos.map(t => {
      const icon = t.status === 'completed' ? '✅' : t.status === 'in_progress' ? '🔄' : t.status === 'cancelled' ? '❌' : '⬜';
      return `<div class="mcp-dropdown-item">
        <span>${icon}</span>
        <span class="mcp-dropdown-item-name" style="margin-left:6px">${t.content}</span>
        <span style="opacity:0.6;font-size:11px">${t.status}</span>
      </div>`;
    }).join('');
    mcpDropdownEl.innerHTML = `
      <div class="mcp-dropdown-header">TODO</div>
      <div class="mcp-dropdown-list">${items || '<div class="mcp-dropdown-empty">No tasks</div>'}</div>`;
    mcpDropdownEl.classList.add('visible');
    setTimeout(() => {
      const hide = () => {
        mcpDropdownEl.classList.remove('visible');
        document.removeEventListener('click', hide);
      };
      document.addEventListener('click', hide);
    }, 0);
  }

  let subagentTimer = null;

  function startSubagentTimer() {
    if (subagentTimer) return;
    subagentTimer = setInterval(() => {
      if (!subagentData.some(s => s.status === 'running')) {
        clearInterval(subagentTimer);
        subagentTimer = null;
        return;
      }
      // Update elapsed times in-place
      const now = Date.now();
      subagentData.forEach(s => {
        if (s.status === 'running' && s.startedAt) {
          s.elapsedMs = now - s.startedAt;
        }
      });
      renderSubagentList(subagentData);
    }, 1000);
  }

  function renderSubagentList(subagents) {
    if (!subagentsPinnedEl) return;
    if (!subagents || subagents.length === 0) {
      subagentsPinnedEl.style.display = 'none';
      if (subagentTimer) { clearInterval(subagentTimer); subagentTimer = null; }
      return;
    }
    subagentsPinnedEl.style.display = '';

    const running = subagents.filter(s => s.status === 'running').length;
    const completed = subagents.filter(s => s.status === 'completed').length;
    const total = subagents.length;
    const allDone = running === 0;

    let html = '<div class="sa-header">';
    html += '<span class="sa-header-left">';
    if (running > 0) html += '<span class="sa-spinner"></span> ';
    html += `<span class="sa-title">AGENT</span>`;
    html += `<span class="sa-count ${allDone ? 'sa-count-done' : ''}">${completed}/${total}</span>`;
    html += '</span>';
    html += `<span class="sa-toggle" id="sa-toggle-btn">\u25BC</span>`;
    html += '</div>';
    html += '<div class="sa-body" id="sa-body">';
    for (const s of subagents) {
      const expanded = subagentOutputs[s.jobId] && subagentOutputs[s.jobId].expanded;
      const elapsed = formatElapsed(s.elapsedMs || 0);
      const statusClass = 'sa-badge-' + s.status;
      const badgeText = s.status === 'completed' ? 'Done' : s.status === 'running' ? 'Running' : s.status === 'failed' ? 'Failed' : 'Cancelled';
      const goalShort = s.goal.length > 80 ? escapeHtml(s.goal.slice(0, 80)) + '…' : escapeHtml(s.goal);
      html += `<div class="sa-agent ${expanded ? 'sa-agent-expanded' : ''}" data-jobid="${escapeHtml(s.jobId)}">
        <div class="sa-agent-header">
          <span class="sa-agent-meta">
            <span class="sa-agent-name">${escapeHtml(s.name)}</span>
            <span class="sa-agent-goal">${goalShort}</span>
          </span>
          <span class="sa-agent-right">
            <span class="sa-badge ${statusClass}">${badgeText}</span>
            <span class="sa-elapsed">${elapsed}</span>
            <span class="sa-arrow">${expanded ? '\u25BC' : '\u25B6'}</span>
          </span>
        </div>
        <div class="sa-detail" style="max-height:${expanded ? '600px' : '0'}; overflow:hidden; transition:max-height 0.25s ease">
          <div class="sa-detail-inner">
            ${s.error ? `<div class="sa-detail-row sa-detail-error"><span class="sa-detail-label">Error:</span><span class="sa-detail-val">${escapeHtml(s.error)}</span></div>` : ''}
            <div class="sa-output">${escapeHtml(s.output || '')}</div>
          </div>
        </div>
      </div>`;
    }
    html += '</div>';

    subagentsPinnedEl.innerHTML = html;

    // Header click toggles collapse all
    const header = subagentsPinnedEl.querySelector('.sa-header');
    if (header) {
      header.addEventListener('click', function(e) {
        if (e.target.closest('.sa-agent-header')) return;
        const body = document.getElementById('sa-body');
        const btn = document.getElementById('sa-toggle-btn');
        if (!body || !btn) return;
        const collapsed = body.classList.toggle('sa-body-collapsed');
        btn.textContent = collapsed ? '\u25B2' : '\u25BC';
      });
    }

    // Per-agent expand/collapse
    subagentsPinnedEl.querySelectorAll('.sa-agent-header').forEach(el => {
      el.addEventListener('click', function() {
        const agent = this.closest('.sa-agent');
        if (!agent) return;
        const jobId = agent.dataset.jobid;
        const detail = agent.querySelector('.sa-detail');
        const arrow = agent.querySelector('.sa-arrow');
        if (!detail || !arrow) return;
        const expanded = agent.classList.toggle('sa-agent-expanded');
        detail.style.maxHeight = expanded ? '600px' : '0';
        arrow.textContent = expanded ? '\u25BC' : '\u25B6';
        if (jobId) {
          if (!subagentOutputs[jobId]) subagentOutputs[jobId] = {};
          subagentOutputs[jobId].expanded = expanded;
        }
        // Auto-scroll when expanding running agent
        if (expanded && jobId) {
          const output = agent.querySelector('.sa-output');
          if (output) setTimeout(() => { output.scrollTop = output.scrollHeight; }, 280);
        }
      });
    });

    // Start timer if running subagents exist
    if (running > 0) startSubagentTimer();
  }

  function formatElapsed(ms) {
    if (ms < 1000) return '0s';
    const sec = Math.floor(ms / 1000);
    if (sec < 60) return sec + 's';
    const min = Math.floor(sec / 60);
    const s = sec % 60;
    if (min < 60) return min + 'm ' + s + 's';
    const hr = Math.floor(min / 60);
    const m = min % 60;
    return hr + 'h ' + m + 'm';
  }

  function updateLspStatus(msg) {
    lspStatus = msg;
    updateMcpStatus();
  }

  function renderMcpDropdown() {
    if (!mcpDropdownEl) return;
    if (mcpServers.length === 0) {
      mcpDropdownEl.innerHTML = `
        <div class="mcp-dropdown-header">MCP Servers</div>
        <div class="mcp-dropdown-empty">No MCP servers configured</div>`;
      return;
    }
    const items = mcpServers.map(s => `
      <div class="mcp-dropdown-item">
        <span class="mcp-dropdown-item-dot ${s.connected ? 'connected' : 'disconnected'}"></span>
        <span class="mcp-dropdown-item-name">${s.name}</span>
        <span style="opacity:0.6;font-size:11px">${s.connected ? 'connected' : 'disconnected'}</span>
      </div>`).join('');
    mcpDropdownEl.innerHTML = `
      <div class="mcp-dropdown-header">MCP Servers</div>
      <div class="mcp-dropdown-list">${items}</div>`;
  }

  function renderLspDropdown() {
    if (!mcpDropdownEl || !lspStatus) return;
    const status = lspStatus.status || 'disconnected';
    const dotClass = status === 'connected' ? 'connected' : (status === 'starting' ? 'starting' : 'disconnected');
    const name = lspStatus.name || 'tinymist';
    const tracked = lspStatus.trackedFile || '';
    const rows = [
      `<div class="mcp-dropdown-item">
        <span class="mcp-dropdown-item-dot ${dotClass}"></span>
        <span class="mcp-dropdown-item-name">${name}</span>
        <span style="opacity:0.6;font-size:11px">${status}</span>
      </div>`];
    if (tracked) {
      rows.push(`<div class="mcp-dropdown-item">
        <span class="mcp-dropdown-item-name">File</span>
        <span style="opacity:0.6;font-size:11px">${tracked}</span>
      </div>`);
    }
    mcpDropdownEl.innerHTML = `
      <div class="mcp-dropdown-header">LSP Server</div>
      <div class="mcp-dropdown-list">${rows.join('')}</div>`;
    mcpDropdownEl.classList.add('visible');
    setTimeout(() => {
      const hide = () => {
        mcpDropdownEl.classList.remove('visible');
        document.removeEventListener('click', hide);
      };
      document.addEventListener('click', hide);
    }, 0);
  }

  function hideMcpDropdown() {
    mcpDropdownVisible = false;
    if (mcpDropdownEl) mcpDropdownEl.classList.remove('visible');
  }

  function init() {
    mcpDropdownEl = document.createElement('div');
    mcpDropdownEl.className = 'mcp-dropdown';
    document.body.appendChild(mcpDropdownEl);

    // Exactly ONE click handler: the button is state-dependent (send ➤ vs stop
    // ■) and is reassigned via .onclick below. A permanent addEventListener here
    // would fire alongside it, so clicking ■ sent the draft text *and* cancelled
    // the request the click had just started.
    sendBtn.onclick = sendMessage;
    inputEl.addEventListener('keydown', handleInputKeydown);
    inputEl.addEventListener('input', handleInput);
    attachBtn.addEventListener('click', toggleAttachMenu);
    agentBtn.addEventListener('click', toggleAgentMenu);
    modelBtn.addEventListener('click', toggleModelMenu);
    settingsBtn.addEventListener('click', () => vscode.postMessage({ type: 'openSettings' }));
    attachmentsContainer.addEventListener('click', (e) => {
      const removeBtn = e.target.closest('.chip-remove');
      if (removeBtn) {
        const index = parseInt(removeBtn.dataset.index, 10);
        if (!isNaN(index)) {
          if (removeBtn.dataset.kind === 'image') removeImage(index);
          else removeAttachment(index);
        }
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && isGenerating) {
        cancelGeneration();
      }
      if (e.key === 'Escape') {
        if (attachMenuVisible) hideAttachMenu();
        if (agentMenuVisible) hideAgentMenu();
        if (modelMenuVisible) hideModelMenu();
        hideMcpDropdown();
      }
    });

    document.addEventListener('click', (e) => {
      if (completionVisible && !e.target.closest('.completion-popup')) {
        hideCompletion();
      }
      if (fileCompletionVisible && !e.target.closest('.file-completion-popup')) {
        hideFileCompletion();
      }
      if (sessionMenuVisible && !e.target.closest('.session-menu')) {
        hideSessionMenu();
      }
      if (attachMenuVisible && !e.target.closest('.attach-menu') && !e.target.closest('#btn-attach')) {
        hideAttachMenu();
      }
      if (agentMenuVisible && !e.target.closest('#agent-menu') && !e.target.closest('#btn-agent')) {
        hideAgentMenu();
      }
      if (modelMenuVisible && !e.target.closest('#model-menu') && !e.target.closest('#btn-model')) {
        hideModelMenu();
      }
      if (mcpDropdownVisible && !e.target.closest('.mcp-dropdown') && !e.target.closest('#status-mcp')) {
        hideMcpDropdown();
      }
    });

    attachMenu.querySelectorAll('.attach-menu-item').forEach((item) => {
      item.addEventListener('click', () => {
        const action = item.dataset.action;
        hideAttachMenu();
        if (action === 'selection') {
          vscode.postMessage({ type: 'sendSelection' });
        } else if (action === 'file') {
          vscode.postMessage({ type: 'sendFile' });
        } else if (action === 'choose') {
          vscode.postMessage({ type: 'chooseFile' });
        }
      });
    });

    document.addEventListener('keydown', (e) => {
      if (!sessionMenuVisible) return;
      const overlay = document.querySelector('.session-overlay');
      if (!overlay) return;

      if (e.ctrlKey && e.key === 'z') {
        e.preventDefault();
        let active = overlay.querySelector('.session-row.active');
        if (!active) {
          active = overlay.querySelector('.session-row');
        }
        if (active) {
          vscode.postMessage({ type: 'deleteSession', sessionId: active.dataset.id });
          renderSessionMenu();
        }
      }
    });

    window.addEventListener('message', handleExtensionMessage);
    autoResize();

    // The panel resolves the view and may post welcome / agents / models before
    // this script has a listener registered (or while the view is still hidden);
    // VS Code drops those messages. Announce readiness so the panel re-sends.
    vscode.postMessage({ type: 'webview-ready' });

    messagesContainer.addEventListener('mouseup', handleCopyOnSelect);
    messagesContainer.addEventListener('click', handleReasoningToggle);
    // The lit dot follows the reader, so it is recomputed as the list scrolls
    // and whenever the panel changes height.
    messagesContainer.addEventListener('scroll', scheduleTurnNavUpdate, { passive: true });
    // A shorter panel moves the foot of the transcript, and the open flyout is
    // clamped to that: it moves with the panel, not with the pointer.
    window.addEventListener('resize', () => {
      scheduleTurnNavUpdate();
      if (turnPopEl && turnPopEl.classList.contains('visible')) positionTurnPop();
    });
  }

  function handleReasoningToggle(e) {
    const header = e.target.closest('.reasoning-header');
    if (!header) return;
    const section = header.closest('.reasoning-section');
    const content = section?.querySelector('.reasoning-content');
    const hint = header.querySelector('.reasoning-hint');
    if (!content) return;
    content.classList.toggle('collapsed');
    if (hint) {
      hint.textContent = content.classList.contains('collapsed') ? '[click to expand]' : '[click to collapse]';
    }
  }

  function handleCopyOnSelect(e) {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return;

    const selectedText = selection.toString().trim();
    if (!selectedText) return;

    navigator.clipboard.writeText(selectedText).catch(() => {});
    showCopyTooltip(e.clientX, e.clientY);
  }

  function showCopyTooltip(x, y) {
    const existing = document.querySelector('.copy-tooltip');
    if (existing) existing.remove();

    const tip = document.createElement('div');
    tip.className = 'copy-tooltip';
    tip.textContent = 'Copied to clipboard';
    tip.style.left = (x+60) + 'px';
    tip.style.top = (y - 100) + 'px';
    document.body.appendChild(tip);

    requestAnimationFrame(() => tip.classList.add('visible'));
    setTimeout(() => {
      tip.classList.remove('visible');
      setTimeout(() => tip.remove(), 200);
    }, 1200);
  }

  function handleInputKeydown(e) {
    if (fileCompletionVisible) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        fileCompletionIndex = Math.min(fileCompletionIndex + 1, fileCompletionItems.length - 1);
        renderFileCompletion();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        fileCompletionIndex = Math.max(fileCompletionIndex - 1, 0);
        renderFileCompletion();
        return;
      }
      if (e.key === 'Tab' || e.key === 'Enter') {
        e.preventDefault();
        selectFileCompletion(fileCompletionIndex);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        hideFileCompletion();
        return;
      }
    }

    if (completionVisible) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        completionIndex = Math.min(completionIndex + 1, filteredCommands.length - 1);
        renderCompletion();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        completionIndex = Math.max(completionIndex - 1, 0);
        renderCompletion();
        return;
      }
      if (e.key === 'Tab' || e.key === 'Enter') {
        if (completionVisible) {
          e.preventDefault();
          selectCompletion(completionIndex);
          return;
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        hideCompletion();
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !completionVisible && !fileCompletionVisible) {
      e.preventDefault();
      sendMessage();
    }
  }

  function handleInput() {
    autoResize();
    const val = inputEl.value;
    const cursorPos = inputEl.selectionStart;
    const textBeforeCursor = val.slice(0, cursorPos);

    const slashMatch = textBeforeCursor.match(/\/(\w*)$/);
    if (slashMatch) {
      hideFileCompletion();
      const prefix = slashMatch[1].toLowerCase();
      filteredCommands = slashCommands.filter(c => c.name.toLowerCase().includes(prefix));
      if (filteredCommands.length > 0) {
        completionIndex = 0;
        showCompletion();
      } else {
        hideCompletion();
      }
      return;
    }

    const atMatch = textBeforeCursor.match(/(^|[\s\u4e00-\u9fa5])@([^\s@]*)$/);
    if (atMatch) {
      hideCompletion();
      const query = atMatch[2] || '';
      fileCompletionStart = atMatch.index + atMatch[1].length;
      fileCompletionQuery = query;
      ensureFileListLoaded();
      const items = filterWorkspaceFiles(query);
      fileCompletionItems = items;
      if (items.length > 0) {
        fileCompletionIndex = 0;
        showFileCompletion();
      } else if (!fileListLoading) {
        hideFileCompletion();
      }
      return;
    }

    hideCompletion();
    hideFileCompletion();
  }

  function ensureFileListLoaded() {
    if (fileListLoaded || fileListLoading) return;
    fileListLoading = true;
    vscode.postMessage({ type: 'request-file-list' });
  }

  function triggerFileCompletionFromInput() {
    const cursorPos = inputEl.selectionStart;
    const val = inputEl.value;
    const textBeforeCursor = val.slice(0, cursorPos);
    const atMatch = textBeforeCursor.match(/(^|[\s\u4e00-\u9fa5])@([^\s@]*)$/);
    if (!atMatch) return;
    const query = atMatch[2] || '';
    fileCompletionStart = atMatch.index + atMatch[1].length;
    fileCompletionQuery = query;
    const items = filterWorkspaceFiles(query);
    fileCompletionItems = items;
    if (items.length > 0) {
      fileCompletionIndex = 0;
      showFileCompletion();
    } else {
      hideFileCompletion();
    }
  }

  function fuzzyMatch(text, query) {
    let qi = 0;
    for (let ti = 0; ti < text.length && qi < query.length; ti++) {
      if (text[ti] === query[qi]) qi++;
    }
    return qi === query.length;
  }

  function filterWorkspaceFiles(query) {
    const q = query.toLowerCase();
    if (!q) return workspaceFiles.slice(0, 30);
    return workspaceFiles
      .filter(f => fuzzyMatch(f.path.toLowerCase(), q) || fuzzyMatch(f.name.toLowerCase(), q))
      .slice(0, 30);
  }

  function showCompletion() {
    let popup = document.querySelector('.completion-popup');
    if (!popup) {
      popup = document.createElement('div');
      popup.className = 'completion-popup';
      inputEl.parentElement.style.position = 'relative';
      inputEl.parentElement.appendChild(popup);
    }
    completionVisible = true;
    renderCompletion();
  }

  function hideCompletion() {
    completionVisible = false;
    const popup = document.querySelector('.completion-popup');
    if (popup) popup.remove();
  }

  function showFileCompletion() {
    let popup = document.querySelector('.file-completion-popup');
    if (!popup) {
      popup = document.createElement('div');
      popup.className = 'file-completion-popup completion-popup';
      inputEl.parentElement.style.position = 'relative';
      inputEl.parentElement.appendChild(popup);
    }
    fileCompletionVisible = true;
    renderFileCompletion();
  }

  function hideFileCompletion() {
    fileCompletionVisible = false;
    const popup = document.querySelector('.file-completion-popup');
    if (popup) popup.remove();
  }

  function renderFileCompletion() {
    const popup = document.querySelector('.file-completion-popup');
    if (!popup) return;
    if (fileCompletionItems.length === 0) {
      popup.innerHTML = `<div class="completion-empty">${fileListLoading ? '加载文件列表…' : '无匹配文件'}</div>`;
      return;
    }
    popup.innerHTML = fileCompletionItems.map((f, i) => {
      const active = i === fileCompletionIndex ? ' active' : '';
      const icon = f.isDir ? '📁' : '📄';
      const display = f.isDir ? f.path : f.path;
      return `<div class="completion-item${active}" data-index="${i}">
        <span class="completion-icon">${icon}</span>
        <span class="completion-name">${escapeHtml(display)}</span>
      </div>`;
    }).join('');
    popup.querySelectorAll('.completion-item').forEach((item) => {
      item.addEventListener('click', () => {
        selectFileCompletion(parseInt(item.dataset.index, 10));
      });
    });
    const activeEl = popup.querySelector('.completion-item.active');
    if (activeEl) activeEl.scrollIntoView({ block: 'nearest' });
  }

  function selectFileCompletion(index) {
    const f = fileCompletionItems[index];
    if (!f) return;
    const val = inputEl.value;
    const cursorPos = inputEl.selectionStart;
    const textAfterCursor = val.slice(cursorPos);
    const before = val.slice(0, fileCompletionStart);
    const inserted = '@' + f.path;
    inputEl.value = before + inserted + textAfterCursor;
    const newCursor = before.length + inserted.length;
    inputEl.selectionStart = inputEl.selectionEnd = newCursor;
    inputEl.focus();
    hideFileCompletion();
    autoResize();
  }

  function toggleAttachMenu() {
    if (attachMenuVisible) {
      hideAttachMenu();
    } else {
      attachMenuVisible = true;
      attachMenu.style.display = 'block';
    }
  }

  function hideAttachMenu() {
    attachMenuVisible = false;
    attachMenu.style.display = 'none';
  }

  function toggleAgentMenu() {
    if (agentMenuVisible) {
      hideAgentMenu();
    } else {
      hideAttachMenu();
      hideModelMenu();
      hideMcpDropdown();
      agentMenuVisible = true;
      renderAgentMenu();
      agentMenu.style.display = 'block';
    }
  }

  function hideAgentMenu() {
    agentMenuVisible = false;
    agentMenu.style.display = 'none';
  }

  function toggleModelMenu() {
    if (modelMenuVisible) {
      hideModelMenu();
    } else {
      hideAttachMenu();
      hideAgentMenu();
      hideMcpDropdown();
      modelMenuVisible = true;
      renderModelMenu();
      modelMenu.style.display = 'block';
    }
  }

  function hideModelMenu() {
    modelMenuVisible = false;
    modelMenu.style.display = 'none';
  }

  function renderAgentMenu() {
    agentMenu.innerHTML = agents.map((a, i) => {
      const active = a.name === selectedAgent ? ' active' : '';
      return `<div class="dropdown-item${active}" data-agent="${escapeHtml(a.name)}">
        <span class="dropdown-item-label">${escapeHtml(a.name)}</span>
        <span class="dropdown-item-hint">${escapeHtml(a.description || '')}</span>
      </div>`;
    }).join('');
    agentMenu.querySelectorAll('.dropdown-item').forEach((item) => {
      item.addEventListener('click', () => {
        selectedAgent = item.dataset.agent;
        agentLabel.textContent = selectedAgent === 'Common Agent' ? 'Common' : selectedAgent === 'Research Assistant' ? 'Research' : selectedAgent;
        hideAgentMenu();
        vscode.postMessage({ type: 'setAgent', agent: selectedAgent });
      });
    });
  }

  function renderModelMenu() {
    const items = [{ name: 'Auto', description: 'Use default' }, ...models];
    modelMenu.innerHTML = items.map((m) => {
      const active = m.name === selectedModel ? ' active' : '';
      return `<div class="dropdown-item${active}" data-model="${escapeHtml(m.name)}">
        <span class="dropdown-item-label">${escapeHtml(m.name)}</span>
        ${m.description ? `<span class="dropdown-item-hint">${escapeHtml(m.description)}</span>` : ''}
      </div>`;
    }).join('');
    modelMenu.querySelectorAll('.dropdown-item').forEach((item) => {
      item.addEventListener('click', () => {
        selectedModel = item.dataset.model;
        modelLabel.textContent = selectedModel;
        hideModelMenu();
        vscode.postMessage({ type: 'setModel', model: selectedModel });
      });
    });
  }

  function addAttachment(attachment) {
    attachments.push(attachment);
    renderAttachments();
  }

  function removeAttachment(index) {
    attachments.splice(index, 1);
    renderAttachments();
  }

  function renderAttachments() {
    attachmentsContainer.innerHTML = '';
    for (let i = 0; i < attachments.length; i++) {
      const att = attachments[i];
      const chip = document.createElement('div');
      chip.className = 'attachment-chip';
      const shortPath = att.filePath.split('/').pop() || att.filePath;
      const label = att.lineRange ? `${shortPath}:${att.lineRange}` : shortPath;
      
      const modeIcon = att.mode === 'reference' ? '📎 ' : '';
      
      chip.innerHTML = `
        <span class="chip-icon">${att.language.slice(0, 2).toUpperCase()}</span>
        <span class="chip-label" title="${escapeHtml(att.filePath)}">${modeIcon}${escapeHtml(label)}</span>
        <button class="chip-remove" data-index="${i}">&times;</button>
      `;
      attachmentsContainer.appendChild(chip);
    }
    for (let i = 0; i < images.length; i++) {
      const im = images[i];
      const imgChip = document.createElement('div');
      imgChip.className = 'attachment-chip image-chip';
      const shortName = im.name.length > 18 ? im.name.slice(0, 15) + '…' : im.name;
      imgChip.innerHTML =
        '<img alt="' + escapeHtml(im.name) + '" src="' + im.dataUrl + '">' +
        '<span class="chip-label" title="' + escapeHtml(im.name) + '">' + escapeHtml(shortName) + '</span>' +
        '<button class="chip-remove" data-kind="image" data-index="' + i + '">&times;</button>';
      attachmentsContainer.appendChild(imgChip);
    }
  }

  function removeImage(index) {
    images.splice(index, 1);
    renderAttachments();
  }

  /**
   * Clipboard files become data URLs. Anything over the inline budget is
   * re-encoded on a canvas (max MAX_IMAGE_DIMENSION per side) so a 5 MB
   * screenshot still fits the payload the worker will accept.
   */
  function normalizePastedImage(file) {
    return new Promise((resolve) => {
      if (!file || !file.type || file.type.indexOf('image/') !== 0) return resolve(null);
      const reader = new FileReader();
      reader.onerror = () => resolve(null);
      reader.onload = () => {
        const original = String(reader.result || '');
        const finish = (dataUrl) => {
          resolve(dataUrl && dataUrl.length <= MAX_IMAGE_DATA_URL_CHARS
            ? { name: file.name || 'pasted-image', dataUrl }
            : null);
        };
        if (original.length <= MAX_IMAGE_DATA_URL_CHARS) {
          // Small enough to ship untouched — keep the original bytes.
          finish(original);
          return;
        }
        const img = new Image();
        img.onerror = () => finish(original);
        img.onload = () => {
          try {
            const scale = Math.min(1, MAX_IMAGE_DIMENSION / Math.max(img.naturalWidth, img.naturalHeight));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
            canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
            const ctx = canvas.getContext('2d');
            // JPEG has no alpha — fill first or transparent pixels go black.
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            const png = canvas.toDataURL('image/png');
            finish(png.length <= MAX_IMAGE_DATA_URL_CHARS ? png : canvas.toDataURL('image/jpeg', 0.85));
          } catch {
            finish(original);
          }
        };
        img.src = original;
      };
      reader.readAsDataURL(file);
    });
  }

  /** Add image files from a clipboard DataTransfer. Returns how many stuck. */
  async function addPastedImages(items) {
    const files = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || item.kind !== 'file') continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
    let added = 0;
    for (const file of files) {
      if (images.length >= MAX_IMAGES_PER_MESSAGE) break;
      const img = await normalizePastedImage(file);
      if (!img) continue;
      images.push(img);
      added++;
    }
    renderAttachments();
    return added;
  }

  function showAttachmentNotice(text) {
    const el = document.createElement('div');
    el.className = 'attachment-notice';
    el.textContent = text;
    attachmentsContainer.appendChild(el);
    setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 4000);
  }

  // Paste an image (screenshot, copied figure) straight into the message.
  // Text pastes are left alone — the default insert-into-input still runs.
  document.addEventListener('paste', async (e) => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items || !items.length) return;
    let hasImage = false;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item && item.kind === 'file' && item.type && item.type.indexOf('image/') === 0) {
        hasImage = true;
        break;
      }
    }
    if (!hasImage) return;
    e.preventDefault();
    const added = await addPastedImages(items);
    if (added === 0) {
      showAttachmentNotice(images.length >= MAX_IMAGES_PER_MESSAGE
        ? 'Attachment limit is ' + MAX_IMAGES_PER_MESSAGE + ' images per message.'
        : 'That image could not be attached.');
    }
  });

  function getAttachmentText() {
    if (attachments.length === 0) return '';
    return attachments.map(att => {
      const header = `📎 ${att.filePath}${att.lineRange ? `:${att.lineRange}` : ''} (${att.language})`;
      if (att.mode === 'reference') {
        const hint = `Use \`read_file("${att.filePath}"${att.startLine ? `, startLine=${att.startLine}` : ''}${att.endLine ? `, endLine=${att.endLine}` : ''})\` for full content.`;
        return `${header}\n\`\`\`${att.language}\n${att.content}\n\`\`\`\n${hint}`;
      } else {
        return `${header}\n\`\`\`${att.language}\n${att.content}\n\`\`\``;
      }
    }).join('\n\n');
  }

  function clearAttachments() {
    attachments = [];
    renderAttachments();
  }

  function toggleSessionMenu() {
    if (sessionMenuVisible) {
      hideSessionMenu();
    } else {
      showSessionMenu();
    }
  }

  function showSessionMenu() {
    let overlay = document.querySelector('.session-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.className = 'session-overlay';
      document.getElementById('app').appendChild(overlay);

      // Use event delegation on overlay for all interactive elements
      overlay.addEventListener('click', (e) => {
        // Close on backdrop click
        if (e.target === overlay) {
          hideSessionMenu();
          return;
        }

        // Session row delete button click
        const deleteBtn = e.target.closest('.session-row-delete');
        if (deleteBtn) {
          e.stopPropagation();
          e.preventDefault();
          const sessionId = deleteBtn.dataset.deleteId;
          vscode.postMessage({ type: 'deleteSession', sessionId });
          hideSessionMenu();
          return;
        }

        // Session row click
        const row = e.target.closest('.session-row');
        if (row) {
          showSwitchingIndicator();
          vscode.postMessage({ type: 'switchSession', sessionId: row.dataset.id });
          hideSessionMenu();
          return;
        }

        // Footer shortcuts click
        const footerSpan = e.target.closest('.session-modal-footer span');
        if (footerSpan) {
          const text = footerSpan.textContent || '';
          if (text.includes('new')) {
            vscode.postMessage({ type: 'newSession' });
            hideSessionMenu();
          } else if (text.includes('delete')) {
            let active = overlay.querySelector('.session-row.active');
            if (!active) {
              active = overlay.querySelector('.session-row');
            }
            if (active) {
              vscode.postMessage({ type: 'deleteSession', sessionId: active.dataset.id });
              renderSessionMenu();
            }
          } else if (text.includes('rename')) {
            let active = overlay.querySelector('.session-row.active');
            if (!active) {
              active = overlay.querySelector('.session-row');
            }
            if (active) {
              const session = sessions.find(s => s.id === active.dataset.id);
              if (session) {
                showPrompt('Rename session:', session.title, (newTitle) => {
                  if (newTitle && newTitle.trim()) {
                    vscode.postMessage({ type: 'renameSession', sessionId: session.id, title: newTitle.trim() });
                  }
                });
              }
            }
          } else if (text.includes('clear sel')) {
            const active = overlay.querySelector('.session-row.active');
            if (active) {
              active.classList.remove('active');
            }
          } else if (text.includes('clear all')) {
            showConfirm('Delete ALL sessions? This cannot be undone.', () => {
              for (const s of sessions) {
                vscode.postMessage({ type: 'deleteSession', sessionId: s.id });
              }
              hideSessionMenu();
            });
          }
          return;
        }
      });

      overlay.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          hideSessionMenu();
          return;
        }

        if (e.ctrlKey && e.key === 'd') {
          e.preventDefault();
          const active = overlay.querySelector('.session-row.active');
          if (active) {
            vscode.postMessage({ type: 'deleteSession', sessionId: active.dataset.id });
            hideSessionMenu();
          }
        }

        if (e.ctrlKey && e.key === 'n') {
          e.preventDefault();
          vscode.postMessage({ type: 'newSession' });
          hideSessionMenu();
        }

        if (e.ctrlKey && e.key === 'z') {
          e.preventDefault();
          let active = overlay.querySelector('.session-row.active');
          if (!active) {
            active = overlay.querySelector('.session-row');
          }
          if (active) {
            vscode.postMessage({ type: 'deleteSession', sessionId: active.dataset.id });
            renderSessionMenu();
          }
        }

        if (e.ctrlKey && e.key === 'r') {
          e.preventDefault();
          let active = overlay.querySelector('.session-row.active');
          if (!active) {
            active = overlay.querySelector('.session-row');
          }
          if (active) {
            const session = sessions.find(s => s.id === active.dataset.id);
            if (session) {
              showPrompt('Rename session:', session.title, (newTitle) => {
                if (newTitle && newTitle.trim()) {
                  vscode.postMessage({ type: 'renameSession', sessionId: session.id, title: newTitle.trim() });
                }
              });
            }
          }
        }

        if (e.ctrlKey && e.shiftKey && e.key === 'C') {
          e.preventDefault();
          const active = overlay.querySelector('.session-row.active');
          if (active) {
            active.classList.remove('active');
          }
        }

        if (e.ctrlKey && e.shiftKey && e.key === 'D') {
          e.preventDefault();
          showConfirm('Delete ALL sessions? This cannot be undone.', () => {
            for (const s of sessions) {
              vscode.postMessage({ type: 'deleteSession', sessionId: s.id });
            }
            hideSessionMenu();
          });
        }

        // Arrow key navigation
        const rows = Array.from(overlay.querySelectorAll('.session-row'));
        let currentActive = overlay.querySelector('.session-row.active');
        if (!currentActive && rows.length > 0) {
          currentActive = rows[0];
          currentActive.classList.add('active');
        }
        const currentIndex = rows.indexOf(currentActive);

        if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (currentIndex < rows.length - 1) {
            currentActive?.classList.remove('active');
            rows[currentIndex + 1].classList.add('active');
            rows[currentIndex + 1].scrollIntoView({ block: 'nearest' });
          }
        }

        if (e.key === 'ArrowUp') {
          e.preventDefault();
          if (currentIndex > 0) {
            currentActive?.classList.remove('active');
            rows[currentIndex - 1].classList.add('active');
            rows[currentIndex - 1].scrollIntoView({ block: 'nearest' });
          }
        }

        if (e.key === 'Enter') {
          e.preventDefault();
          const active = overlay.querySelector('.session-row.active');
          if (active) {
            showSwitchingIndicator();
            vscode.postMessage({ type: 'switchSession', sessionId: active.dataset.id });
            hideSessionMenu();
          }
        }
      });
    }
    sessionMenuVisible = true;
    renderSessionMenu();
    const searchInput = overlay.querySelector('.session-search-input');
    if (searchInput) searchInput.focus();
  }

  function hideSessionMenu() {
    sessionMenuVisible = false;
    const overlay = document.querySelector('.session-overlay');
    if (overlay) overlay.remove();
  }

  function showSwitchingIndicator() {
    let indicator = document.querySelector('.switching-indicator');
    if (!indicator) {
      indicator = document.createElement('div');
      indicator.className = 'switching-indicator';
      indicator.innerHTML = '<div class="switching-spinner"></div><span>Switching session...</span>';
      messagesContainer.appendChild(indicator);
    }
    indicator.style.display = 'flex';
  }

  function hideSwitchingIndicator() {
    const indicator = document.querySelector('.switching-indicator');
    if (indicator) {
      indicator.style.display = 'none';
    }
  }

  function showConfirm(message, onConfirm) {
    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay';
    overlay.innerHTML = `
      <div class="confirm-dialog">
        <div class="confirm-message">${escapeHtml(message)}</div>
        <div class="confirm-buttons">
          <button class="confirm-cancel">Cancel</button>
          <button class="confirm-ok">OK</button>
        </div>
      </div>
    `;
    document.getElementById('app').appendChild(overlay);

    overlay.querySelector('.confirm-cancel').addEventListener('click', () => {
      overlay.remove();
    });
    overlay.querySelector('.confirm-ok').addEventListener('click', () => {
      overlay.remove();
      onConfirm();
    });
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) {
        overlay.remove();
      }
    });
  }

  function showPrompt(message, defaultValue, onSubmit) {
    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay';
    overlay.innerHTML = `
      <div class="confirm-dialog prompt-dialog">
        <div class="confirm-message">${escapeHtml(message)}</div>
        <input type="text" class="prompt-input" value="${escapeHtml(defaultValue)}" />
        <div class="confirm-buttons">
          <button class="confirm-cancel">Cancel</button>
          <button class="confirm-ok">OK</button>
        </div>
      </div>
    `;
    document.getElementById('app').appendChild(overlay);

    const input = overlay.querySelector('.prompt-input');
    input.focus();
    input.select();

    overlay.querySelector('.confirm-cancel').addEventListener('click', () => {
      overlay.remove();
    });
    overlay.querySelector('.confirm-ok').addEventListener('click', () => {
      const value = input.value;
      overlay.remove();
      onSubmit(value);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const value = input.value;
        overlay.remove();
        onSubmit(value);
      }
    });
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) {
        overlay.remove();
      }
    });
  }

  function renderSessionMenu() {
    const overlay = document.querySelector('.session-overlay');
    if (!overlay) return;

    overlay.innerHTML = `
      <div class="session-modal">
        <div class="session-modal-header">
          <span class="session-modal-title">Sessions</span>
          <span class="session-modal-hint">esc</span>
        </div>
        <div class="session-search">
          <input type="text" class="session-search-input" placeholder="Search" />
        </div>
        <div class="session-list"></div>
        <div class="session-modal-footer">
          <span><strong>new</strong> <kbd>ctrl+n</kbd></span>
          <span><strong>delete</strong> <kbd>ctrl+z</kbd></span>
          <span><strong>rename</strong> <kbd>ctrl+r</kbd></span>
          <span><strong>clear sel</strong> <kbd>ctrl+shift+c</kbd></span>
          <span><strong>clear all</strong> <kbd>ctrl+shift+d</kbd></span>
        </div>
      </div>
    `;

    const listEl = overlay.querySelector('.session-list');
    const searchInput = overlay.querySelector('.session-search-input');
    const sorted = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);

    const groups = groupSessionsByDate(sorted);

    function renderList(filter = '') {
      const lowerFilter = filter.toLowerCase();
      let html = '';

      for (const [dateLabel, items] of Object.entries(groups)) {
        const filtered = filter
          ? items.filter(s => s.title.toLowerCase().includes(lowerFilter))
          : items;
        if (filtered.length === 0) continue;

        html += `<div class="session-group-label">${dateLabel}</div>`;
        for (const s of filtered) {
          const isActive = s.id === currentSessionId;
          const time = new Date(s.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          html += `<div class="session-row${isActive ? ' active' : ''}" data-id="${s.id}" tabindex="0">
            <span class="session-row-dot${isActive ? ' active-dot' : ''}"></span>
            <span class="session-row-title">${escapeHtml(s.title)}</span>
            <span class="session-row-time">${time}</span>
            <button class="session-row-delete" title="Delete session" data-delete-id="${s.id}">&times;</button>
          </div>`;
        }
      }

      if (!html) {
        html = '<div class="session-empty">No sessions found</div>';
      }

      listEl.innerHTML = html;
    }

    renderList();

    searchInput.addEventListener('input', () => {
      renderList(searchInput.value);
    });

    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        hideSessionMenu();
      }
    });
  }

  function groupSessionsByDate(sorted) {
    const groups = {};
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const yesterday = today - 86400000;
    const thisWeek = today - 7 * 86400000;

    for (const s of sorted) {
      const t = s.updatedAt;
      let label;
      if (t >= today) {
        label = 'Today';
      } else if (t >= yesterday) {
        label = 'Yesterday';
      } else if (t >= thisWeek) {
        label = 'This Week';
      } else {
        const d = new Date(t);
        const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        label = `${days[d.getDay()]} ${months[d.getMonth()]} ${d.getDate()} ${d.getFullYear()}`;
      }

      if (!groups[label]) groups[label] = [];
      groups[label].push(s);
    }

    return groups;
  }

  function renderCompletion() {
    const popup = document.querySelector('.completion-popup');
    if (!popup) return;

    popup.innerHTML = filteredCommands.map((cmd, i) => {
      const active = i === completionIndex ? ' active' : '';
      return `<div class="completion-item${active}" data-index="${i}">
        <span class="completion-name">/${cmd.name}</span>
        <span class="completion-desc">${cmd.description}</span>
      </div>`;
    }).join('');

    popup.querySelectorAll('.completion-item').forEach((item) => {
      item.addEventListener('click', () => {
        selectCompletion(parseInt(item.dataset.index, 10));
      });
    });

    const activeEl = popup.querySelector('.completion-item.active');
    if (activeEl) activeEl.scrollIntoView({ block: 'nearest' });
  }

  function selectCompletion(index) {
    const cmd = filteredCommands[index];
    if (!cmd) return;

    const val = inputEl.value;
    const cursorPos = inputEl.selectionStart;
    const textBeforeCursor = val.slice(0, cursorPos);
    const textAfterCursor = val.slice(cursorPos);

    const slashMatch = textBeforeCursor.match(/(\/)\w*$/);
    if (slashMatch) {
      const startPos = textBeforeCursor.lastIndexOf(slashMatch[0]);
      inputEl.value = val.slice(0, startPos) + '/' + cmd.name + ' ' + textAfterCursor;
      inputEl.selectionStart = inputEl.selectionEnd = startPos + 1 + cmd.name.length + 1;
      inputEl.focus();
    }

    hideCompletion();
    autoResize();
  }

  function autoResize() {
    inputEl.style.height = 'auto';
    inputEl.style.height = Math.min(inputEl.scrollHeight, 120) + 'px';
  }

  function sendMessage() {
    if (autoRetryTimer) {
      clearInterval(autoRetryTimer);
      autoRetryTimer = null;
    }
    isRetrying = false;
    const errorBanners = messagesContainer.querySelectorAll('.error-banner');
    errorBanners.forEach(b => b.remove());
    hideCompletion();
    const text = inputEl.value.trim();
    const attText = getAttachmentText();
    let fullText = attText ? (text ? attText + '\n\n' + text : attText) : text;
    // An image-only paste still has to be a valid turn; the worker needs text.
    if (!fullText && images.length) fullText = '[pasted image — no accompanying text]';
    if (!fullText) return;
    // Detach now: queued or sent, the chips stop belonging to the input.
    const sentImages = images.slice();
    images = [];
    vscode.postMessage({ type: 'trace', message: '[webview] user pressed enter', textLength: fullText.length, imageCount: sentImages.length, text: fullText.slice(0, 200) });

    // If already generating, queue the message instead of blocking
    if (isGenerating) {
      if (messageQueue.length >= 20) {
        // Nothing was sent — give the user their images back.
        images = sentImages;
        renderAttachments();
        const wrapper = inputEl.closest('.input-wrapper') || inputEl;
        wrapper.classList.add('queue-full-shake');
        setTimeout(() => wrapper.classList.remove('queue-full-shake'), 600);
        return;
      }
      vscode.postMessage({ type: 'userMessage', text: fullText, images: sentImages });
      lastUserMessageText = fullText;
      inputEl.value = '';
      clearAttachments();
      autoResize();
      return;
    }

    sendBtn.disabled = false;
    sendBtn.textContent = '■';
    sendBtn.classList.add('stop-btn');
    sendBtn.onclick = cancelGeneration;
    lastUserMessageText = fullText;
    inputEl.value = '';
    clearAttachments();
    autoResize();
    vscode.postMessage({ type: 'userMessage', text: fullText, images: sentImages });
  }

  function ensureQueuePanel() {
    if (queuePanelEl) return queuePanelEl;
    queuePanelEl = document.createElement('div');
    queuePanelEl.className = 'queue-panel';
    queuePanelEl.style.display = 'none';
    const inputArea = document.querySelector('.input-area');
    if (inputArea) {
      inputArea.parentElement.insertBefore(queuePanelEl, inputArea);
    }
    return queuePanelEl;
  }

  function renderQueuePanel() {
    const panel = ensureQueuePanel();
    if (messageQueue.length === 0) {
      panel.style.display = 'none';
      panel.innerHTML = '';
      return;
    }

    panel.style.display = 'block';
    const inFlightItem = messageQueue.find(q => q.status === 'in-flight');
    const pendingItems = messageQueue.filter(q => q.status === 'queued');
    const rateLimitedItem = messageQueue.find(q => q.status === 'rate-limited');

    let html = '';
    
    // Show in-flight or rate-limited
    if (inFlightItem || rateLimitedItem) {
      const activeItem = inFlightItem || rateLimitedItem;
      const preview = truncateText(activeItem.text, 60);
      html += `<div class="queue-item queue-item-active" data-queue-id="${activeItem.queueId}">
        <span class="queue-item-spinner"></span>
        <span class="queue-item-text">${escapeHtml(preview)}</span>
        <button class="queue-item-stop" title="Stop">✕</button>
      </div>`;
    }

    // Show pending items
    if (pendingItems.length > 0) {
      html += `<div class="queue-pending-header">${pendingItems.length} queued message${pendingItems.length > 1 ? 's' : ''}</div>`;
      for (const item of pendingItems) {
        const preview = truncateText(item.text, 60);
        html += `<div class="queue-item queue-item-pending" data-queue-id="${item.queueId}">
          <span class="queue-item-dot"></span>
          <span class="queue-item-text">${escapeHtml(preview)}</span>
          <button class="queue-item-force" title="Force execute (halt current)">▶</button>
          <button class="queue-item-remove" title="Remove from queue">✕</button>
        </div>`;
      }
    }

    panel.innerHTML = html;

    // Attach click handlers via delegation on the panel
    panel.querySelectorAll('.queue-item-remove').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const queueId = btn.closest('[data-queue-id]')?.dataset?.queueId;
        if (queueId) vscode.postMessage({ type: 'queue-remove', queueId });
      };
    });
    panel.querySelectorAll('.queue-item-stop').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const queueId = btn.closest('[data-queue-id]')?.dataset?.queueId;
        if (queueId) vscode.postMessage({ type: 'queue-remove', queueId });
      };
    });
    panel.querySelectorAll('.queue-item-force').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const queueId = btn.closest('[data-queue-id]')?.dataset?.queueId;
        if (queueId) vscode.postMessage({ type: 'queue-force-execute', queueId });
      };
    });
  }

  function truncateText(text, maxLen) {
    if (text.length <= maxLen) return text;
    return text.substring(0, maxLen) + '…';
  }

  function handleQueueState(msg) {
    messageQueue = msg.queue || [];
    renderQueuePanel();
    if (isGenerating && messageQueue.length > 0) {
      sendBtn.disabled = false;
      sendBtn.textContent = '➤';
      sendBtn.classList.remove('stop-btn');
      sendBtn.onclick = sendMessage;
    } else if (messageQueue.length === 0 && !isGenerating) {
      sendBtn.disabled = false;
      sendBtn.textContent = '➤';
      sendBtn.classList.remove('stop-btn');
      sendBtn.onclick = sendMessage;
    }
  }

  function handleQueueAdd(msg) {
    messageQueue.push(msg.message);
    renderQueuePanel();
    if (isGenerating) {
      sendBtn.disabled = false;
      sendBtn.textContent = '➤';
      sendBtn.classList.remove('stop-btn');
      sendBtn.onclick = sendMessage;
    }
  }

  function handleQueueRemove(queueId) {
    // Optimistic: remove locally immediately
    messageQueue = messageQueue.filter(q => q.queueId !== queueId);
    renderQueuePanel();
    if (messageQueue.length === 0 && !isGenerating) {
      sendBtn.disabled = false;
      sendBtn.textContent = '➤';
      sendBtn.classList.remove('stop-btn');
      sendBtn.onclick = sendMessage;
    }
  }

  function handleQueueStatusChange(msg) {
    const item = messageQueue.find(q => q.queueId === msg.queueId);
    if (item) {
      item.status = msg.status;
      if (msg.error) item.error = msg.error;
      // Clean up completed/error items from queue after a brief moment for UI
      if (msg.status === 'completed' || msg.status === 'error') {
        setTimeout(() => {
          messageQueue = messageQueue.filter(q => q.queueId !== msg.queueId);
          renderQueuePanel();
          // Reset send button when queue is empty and not generating
          if (messageQueue.length === 0 && !isGenerating) {
            sendBtn.disabled = false;
            sendBtn.textContent = '➤';
            sendBtn.classList.remove('stop-btn');
            sendBtn.onclick = sendMessage;
          }
        }, 500);
      }
    }
    renderQueuePanel();
  }

  function cancelGeneration() {
    if (autoRetryTimer) {
      clearInterval(autoRetryTimer);
      autoRetryTimer = null;
    }
    isRetrying = false;
    clearPendingApproval();
    vscode.postMessage({ type: 'cancel' });
    finalizeMessage();
  }

  function cancelRunningTool(toolName, toolId) {
    trinnoLog('debug', { event: 'cancel-click', toolName, toolId });
    vscode.postMessage({ type: 'cancelTool', toolName, toolId });
    // Optimistically mark the tool as cancelled in the UI. When a toolId
    // (call_id) is present, match by id ONLY — name-matching could cancel
    // a sibling background job that is still legitimately running.
    const match = (t) => t.status === 'running' && (toolId ? t.id === toolId : t.name === toolName);
    for (const t of messageState.tools) {
      if (match(t)) {
        t.status = 'cancelled';
        t.result = `Cancelled by user (${toolName})`;
      }
    }
    for (const t of messageState.toolLog) {
      if (match(t)) {
        t.status = 'cancelled';
        t.result = `Cancelled by user (${toolName})`;
      }
    }
    renderToolBadges();
  }
  window.cancelRunningTool = cancelRunningTool;

  function handleBgStart(msg) {
    trinnoLog('debug', { event: 'bg-start', toolName: msg.toolName, callId: msg.callId, pid: msg.pid });
    const setBg = (t) => {
      if (t.status === 'running' && (msg.callId ? t.id === msg.callId : t.name === msg.toolName)) {
        t.isBackground = true;
        if (msg.pid) t.pid = msg.pid;
      }
    };
    messageState.tools.forEach(setBg);
    messageState.toolLog.forEach(setBg);
    renderToolBadges();
  }

  function handleBgExit(msg) {
    trinnoLog('debug', { event: 'bg-exit', pid: msg.pid, exitCode: msg.exitCode, signal: msg.signal });
    const pid = msg.pid;
    const exitCode = msg.exitCode;
    const signal = msg.signal;
    const exited = exitCode !== null ? `exit ${exitCode}` : `signal ${signal}`;
    const markDone = (t) => {
      if (t.status === 'running' && (t.pid === pid || (t.result && t.result.includes(`"pid":${pid}`)))) {
        t.status = 'done';
        t.result = `PID ${pid} — ${exited}`;
      }
    };
    messageState.tools.forEach(markDone);
    messageState.toolLog.forEach(markDone);
    renderToolBadges();
  }

  function handleExtensionMessage(event) {
    const msg = event.data;

    switch (msg.type) {
      case 'welcome':
        personaName = msg.personaName || 'Research Assistant';
        const titleEl = document.querySelector('.chat-title');
        if (titleEl) titleEl.textContent = personaName;
        if (msg.slashCommands) {
          slashCommands = msg.slashCommands;
        }
        if (msg.sessionId) {
          currentSessionId = msg.sessionId;
          currentSessionTitle = msg.sessionTitle || 'New Chat';
        }
        if (msg.sessions) {
          sessions = msg.sessions;
        }
        if (msg.isCompacted !== undefined) {
          isCompacted = msg.isCompacted;
        }
        if (msg.sandboxEnabled !== undefined) {
          sandboxEnabled = msg.sandboxEnabled;
          updateSandboxStatus();
        }
        if (msg.tokenUsage) {
          tokenUsage = msg.tokenUsage;
        }
        if (msg.model) {
          selectedModel = msg.model;
          modelLabel.textContent = selectedModel;
          renderModelMenu();
        }
        updateStatusBar();
        showWelcome(msg.context);
        break;

      case 'streaming-start':
        startAssistantMessage(msg.messageId);
        break;

      case 'token':
        appendToken(msg);
        break;

      case 'done':
        finalizeMessage();
        break;

      case 'error':
        showError(msg.messageId, msg.error);
        hideSwitchingIndicator();
        break;

      case 'message-remove': {
        // The panel dropped a stopped turn that produced nothing at all;
        // remove its empty bubble and reset the streaming state with it.
        const removedEl = msg.messageId ? document.getElementById(msg.messageId) : null;
        if (removedEl) removedEl.remove();
        if (currentMessageEl && currentMessageEl.id === msg.messageId) {
          currentMessageEl = null;
          currentContentEl = null;
          currentReasoningContentEl = null;
          currentToolsEl = null;
        }
        stopThinking();
        if (autoRetryTimer) {
          clearInterval(autoRetryTimer);
          autoRetryTimer = null;
        }
        isGenerating = false;
        if (messageQueue.length === 0) {
          sendBtn.disabled = false;
          sendBtn.textContent = '➤';
          sendBtn.classList.remove('stop-btn');
          sendBtn.onclick = sendMessage;
        }
        messageState.content = '';
        messageState.reasoning = '';
        messageState.segments = [];
        messageState.segmentKind = null;
        messageState.dirtyTextSeg = null;
        messageState.toolsSectionEl = null;
        break;
      }

      case 'user-message':
        appendUserMessage(msg.message);
        break;

      case 'history-message':
        appendHistoryMessage(msg.message);
        break;

      case 'clearHistory':
        messagesContainer.innerHTML = '';
        // The rail's dots point into the list that just went away.
        clearTurns();
        // Drop the streaming target together with the DOM it pointed at: a token
        // still in flight must not keep painting into a detached node.
        currentMessageEl = null;
        currentContentEl = null;
        currentReasoningContentEl = null;
        currentToolsEl = null;
        if (textRafId !== null) {
          cancelAnimationFrame(textRafId);
          textRafId = null;
        }
        messageState.content = '';
        messageState.reasoning = '';
        messageState.segments = [];
        messageState.segmentKind = null;
        messageState.dirtyTextSeg = null;
        messageState.toolsSectionEl = null;
        messageState.tools = [];
        messageState.toolLog = [];
        scrollToBottom();
        break;

      case 'context-update':
        updateWelcomeContext(msg.context);
        break;

      case 'showSessionDialog':
        showSessionMenu();
        break;

      case 'goal-block':
        renderGoalBlock(msg.goal);
        break;

      case 'session-updated':
        currentSessionId = msg.sessionId;
        currentSessionTitle = msg.sessionTitle;
        if (msg.sessions) {
          sessions = msg.sessions;
        }
        if (msg.isCompacted !== undefined) {
          isCompacted = msg.isCompacted;
        }
        updateStatusBar();
        hideSwitchingIndicator();
        break;

      case 'session-list-updated':
        if (msg.sessions) {
          sessions = msg.sessions;
        }
        updateStatusBar();
        break;

      case 'session-title-updated':
        if (msg.sessionId === currentSessionId && msg.title) {
          currentSessionTitle = msg.title;
        }
        break;

      case 'token-usage':
        tokenUsage = msg.usage || tokenUsage;
        updateStatusBar();
        break;

      case 'insert-to-input':
        if (msg.attachment) {
          addAttachment(msg.attachment);
        }
        inputEl.focus();
        autoResize();
        break;

      case 'agents-loaded':
        agents = msg.agents || agents;
        agentLabel.textContent = selectedAgent === 'Common Agent' ? 'Common' : selectedAgent === 'Research Assistant' ? 'Research' : selectedAgent;
        renderAgentMenu();
        break;

      case 'models-loaded':
        models = msg.models || [];
        modelLabel.textContent = selectedModel;
        renderModelMenu();
        break;

      case 'mcp-status':
        mcpServers = msg.servers || [];
        updateMcpStatus();
        break;

      case 'lsp-status':
        updateLspStatus(msg);
        break;

      case 'auto-context':
        renderAutoContextTip(msg);
        break;

      case 'todo-update':
        todoData = msg.todos || [];
        updateTodoList(todoData);
        renderTodoBadges();
        break;

      case 'subagent-status':
        subagentData = msg.subagents || [];
        // Preserve startedAt for elapsed timer
        subagentData.forEach(s => {
          const prev = subagentOutputs[s.jobId];
          if (prev && prev.startedAt) s.startedAt = prev.startedAt;
          else if (s.status === 'running') {
            if (!subagentOutputs[s.jobId]) subagentOutputs[s.jobId] = {};
            subagentOutputs[s.jobId].startedAt = Date.now() - s.elapsedMs;
            s.startedAt = subagentOutputs[s.jobId].startedAt;
          }
        });
        renderSubagentList(subagentData);
        break;

      case 'goal-progress':
        if (goalBlockEl) {
          goalBlockEl.dataset.completed = String(msg.completed ?? '');
          goalBlockEl.dataset.total = String(msg.total ?? '');
          refreshGoalBlockFromDatasets();
        }
        break;

      case 'tool-approval-needed':
        showToolApproval(msg.id, msg.toolName, msg.args, msg.metadata, msg.bashIntent);
        break;

      case 'write-topic-prompt':
        showWriteTopicPrompt(msg.docType, msg.originalText);
        break;

      case 'file-list':
        fileListLoading = false;
        fileListLoaded = true;
        workspaceRootCached = msg.workspaceRoot || '';
        workspaceFiles = (msg.files || []).map(f => ({
          path: f.path,
          name: f.path.split('/').pop().replace(/\/$/, ''),
          isDir: !!f.isDir,
        }));
        if (fileCompletionVisible) {
          fileCompletionItems = filterWorkspaceFiles(fileCompletionQuery);
          fileCompletionIndex = Math.min(fileCompletionIndex, Math.max(0, fileCompletionItems.length - 1));
          renderFileCompletion();
        } else {
          // Retrigger @ completion if input still has active @ context
          triggerFileCompletionFromInput();
        }
        break;

      case 'rate-limited':
        showRateLimited(msg.messageId, msg.retryAfter, msg.userText);
        break;

      case 'rate-limited-tick':
        updateRateLimitedTick(msg.messageId, msg.remaining);
        break;

      case 'paper-progress':
        showPaperProgress(msg.source, msg.status, msg.text);
        break;

      case 'queue-state':
        handleQueueState(msg);
        break;

      case 'queue-add':
        handleQueueAdd(msg);
        break;

      case 'queue-remove':
        handleQueueRemove(msg.queueId);
        break;

      case 'queue-status-change':
        handleQueueStatusChange(msg);
        break;

      case 'bg-start':
        handleBgStart(msg);
        break;

      case 'bg-exit':
        handleBgExit(msg);
        break;
    }
  }

  /**
   * Tip for the block the worker prepended to this turn's message.
   *
   * One collapsed line, attached to the assistant message as it starts; opening
   * it lists the sections and shows the exact text the model received, so the
   * user never has to take the injection on trust. `/context` prints the same
   * block as text later in the session.
   */
  function renderAutoContextTip(msg) {
    const sections = Array.isArray(msg.sections) ? msg.sections.filter(s => !!s) : [];
    if (sections.length === 0) return;

    // One tip per turn: the worker announces the block once, but a repeated
    // announcement for the same message must not stack another card.
    if (msg.messageId) {
      const already = Array.from(messagesContainer.querySelectorAll('.auto-context-tip'))
        .some(el => el.dataset.turn === msg.messageId);
      if (already) return;
    }

    const tip = document.createElement('details');
    tip.className = 'auto-context-tip';
    if (msg.messageId) tip.dataset.turn = msg.messageId;
    tip.title = 'Added to your message automatically this turn. Open to see the exact block, or run /context later.';

    const summary = document.createElement('summary');
    summary.className = 'ac-tip-summary';
    const count = sections.length;
    const chars = typeof msg.chars === 'number' ? msg.chars : 0;
    summary.innerHTML = `
      <span class="ac-tip-icon">\u273B</span>
      <span class="ac-tip-label">Context injected</span>
      <span class="ac-tip-meta">${count} section${count === 1 ? '' : 's'} \u00b7 ${chars.toLocaleString()} chars</span>
      <span class="ac-tip-toggle">show</span>`;
    tip.appendChild(summary);

    const body = document.createElement('div');
    body.className = 'ac-tip-body';

    const chips = document.createElement('div');
    chips.className = 'ac-tip-chips';
    chips.innerHTML = sections.map(s => `<span class="ac-chip">${escapeHtml(s)}</span>`).join('');
    body.appendChild(chips);

    const hint = document.createElement('div');
    hint.className = 'ac-tip-hint';
    hint.textContent = 'Machine-generated, rebuilt every turn. Run /context to print the last block.';
    body.appendChild(hint);

    if (msg.text) {
      const pre = document.createElement('pre');
      pre.className = 'ac-tip-text';
      pre.textContent = msg.text;
      body.appendChild(pre);
    }

    tip.appendChild(body);
    tip.addEventListener('toggle', () => {
      const toggle = tip.querySelector('.ac-tip-toggle');
      if (toggle) toggle.textContent = tip.open ? 'hide' : 'show';
      if (tip.open) scrollToBottom();
    });

    // streaming-start has already created the assistant bubble, so the tip sits
    // above it. Otherwise (e.g. a slash turn) fall back to the message list.
    if (currentMessageEl && currentMessageEl.parentNode === messagesContainer) {
      currentMessageEl.insertBefore(tip, currentMessageEl.firstChild);
    } else {
      messagesContainer.appendChild(tip);
    }
    scrollToBottom();
  }

  function showPaperProgress(source, status, text) {
    let progressEl = document.getElementById('paper-progress');
    if (!progressEl) {
      progressEl = document.createElement('div');
      progressEl.id = 'paper-progress';
      progressEl.className = 'paper-progress-container';
      const spinner = document.createElement('span');
      spinner.className = 'paper-progress-spinner';
      progressEl.appendChild(spinner);
      const label = document.createElement('span');
      label.className = 'paper-progress-label';
      progressEl.appendChild(label);
      messagesContainer.appendChild(progressEl);
    }
    const label = progressEl.querySelector('.paper-progress-label');
    if (label) label.textContent = text;
    if (status === 'success' || status === 'fail') {
      setTimeout(() => { if (progressEl.parentNode) progressEl.remove(); }, 3000);
    }
    scrollToBottom();
  }

  function showWelcome(context) {
    if (messagesContainer.children.length === 0) {
      const welcome = document.createElement('div');
      welcome.className = 'welcome-message';
      welcome.id = 'welcome-msg';
      if (context && context.notebookName) {
        welcome.innerHTML = `I see you have <strong>${escapeHtml(context.notebookName)}</strong> open
          with ${context.cellCount} cell${context.cellCount !== 1 ? 's' : ''}.
          ${context.cursorCell !== null ? `Cursor at cell ${context.cursorCell}.` : ''}
          <br><br>Ask me anything about your notebook, or let me search for prior art and analyze your research.`;
      } else {
        welcome.innerHTML = `Turn concepts into inventions with AI-assisted research. Perfect for researchers, engineers, inventors, and R&D teams.`;
      }
      messagesContainer.appendChild(welcome);
    }
  }

  function updateWelcomeContext(context) {
    const welcome = document.getElementById('welcome-msg');
    if (welcome && context) {
      if (context.notebookName) {
        welcome.innerHTML = `I see you have <strong>${escapeHtml(context.notebookName)}</strong> open
          with ${context.cellCount} cell${context.cellCount !== 1 ? 's' : ''}.
          ${context.cursorCell !== null ? `Cursor at cell ${context.cursorCell}.` : ''}
          <br><br>Ask me anything about your notebook, or let me search for prior art.`;
      }
    }
  }

  /* ---- Turn navigation ---------------------------------------------------- */
  // One tick per turn down the left gutter of the transcript, the way VS Code's
  // own chat navigates its requests: the rail holds still while the conversation
  // scrolls under it, the tick of the turn in view is the lit one, and hovering
  // the rail opens a flyout listing every turn — a list that scrolls and a click
  // on any row brings that turn back. The rail lives in #app, not in #messages.

  const TURN_LABEL_CHARS = 70;
  const TURN_ROW_CHARS = 160;
  const TURN_POP_WIDTH = 280;
  /** How tall the list may grow before it scrolls, whatever room it sits in. */
  const TURN_POP_LIST_MAX = 320;
  /** The space between two rows, as the list's own `gap` sets it. */
  const TURN_ROW_GAP = 2;

  /** Any message as one line, for labels and the flyout. */
  function flattenTurnText(value, max) {
    const flat = String(value || '')
      .replace(/```[\s\S]*?```/g, ' code ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return flat.length > max ? flat.slice(0, max - 1).trimEnd() + '…' : flat;
  }

  /** A short name for the turn, used where the whole request will not fit. */
  function turnLabel(message, index) {
    return flattenTurnText(message && message.content, TURN_LABEL_CHARS) || 'Turn ' + (index + 1);
  }

  /** Remember where a turn starts, so the rail can bring it back into view. */
  function registerTurn(el, message) {
    const index = turnAnchors.length;
    el.dataset.turn = String(index);
    turnAnchors.push({
      el,
      label: turnLabel(message, index),
      row: flattenTurnText(message && message.content, TURN_ROW_CHARS) || 'Turn ' + (index + 1),
    });
    renderTurnNav();
    scheduleTurnNavUpdate();
  }

  function clearTurns() {
    turnAnchors = [];
    turnDots = [];
    turnNavActive = -1;
    turnPopRows = [];
    hideTurnPop();
    renderTurnNav();
  }

  /** The rail keeps its ticks in a track, so a long conversation can scroll. */
  function turnNavTrack() {
    if (!turnNavEl) return null;
    if (turnNavTrackEl) return turnNavTrackEl;
    turnNavEl.textContent = '';
    const track = document.createElement('div');
    track.className = 'turn-nav-track';
    turnNavEl.appendChild(track);
    turnNavTrackEl = track;
    return track;
  }

  /** One tick per turn: the rail is a timeline of the requests. */
  function drawTurnDot(node, index) {
    const turn = turnAnchors[index];
    const total = turnAnchors.length;
    node.textContent = '';
    node.dataset.turn = String(index);
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = 'turn-dot';
    dot.setAttribute('aria-label', `Turn ${index + 1} of ${total}: ${turn.label}`);
    // No `title` here: the browser's own tooltip lands on top of the flyout the
    // tick has just opened, a second grey card over the rows. The name of the
    // turn is already the row the flyout shows.
    dot.addEventListener('click', () => jumpToTurn(turn.el));
    // The list belongs to the tick, not to the rail around it: the gutter is
    // blank between ticks, and a pointer crossing that space asks for nothing.
    node.addEventListener('mouseenter', (event) => showTurnPop(event));
    node.addEventListener('mousemove', followPointerOnRail);
    node.addEventListener('mouseleave', scheduleHideTurnPop);
    node.appendChild(dot);
  }

  /** One entry per turn, so a scroll position names a whole turn. */
  function collectTurnDots() {
    turnDots = [];
    const track = turnNavTrackEl;
    if (!track) return;
    for (let t = 0; t < turnAnchors.length; t++) {
      const node = track.children[t];
      if (!node) continue;
      turnDots.push({ node, dot: node.children[0] || null, el: turnAnchors[t].el });
    }
  }

  function renderTurnNav() {
    if (!turnNavEl) return;
    const count = turnAnchors.length;
    // One turn is not a destination: the rail would only say "you are here".
    if (count < 2) {
      hideTurnPop();
      turnNavEl.textContent = '';
      turnNavTrackEl = null;
      turnNavEl.style.display = 'none';
      messagesContainer.classList.remove('with-turn-nav');
      turnDots = [];
      turnNavActive = -1;
      return;
    }
    turnNavEl.style.display = 'flex';
    messagesContainer.classList.add('with-turn-nav');
    const track = turnNavTrack();
    if (!track) return;
    track.textContent = '';
    for (let i = 0; i < count; i++) {
      const node = document.createElement('div');
      node.className = 'turn-node';
      drawTurnDot(node, i);
      track.appendChild(node);
    }
    collectTurnDots();
    turnNavEl.classList.toggle('crowded', count > 16);
    turnNavEl.classList.toggle('dense', count > 48);
    // An open flyout lists the turns as the rail now has them, and keeps to the
    // room it has: a turn that just arrived makes the card taller, so where the
    // last one ended no longer says where the transcript ends.
    if (turnPopEl && turnPopEl.classList.contains('visible')) {
      renderTurnPop();
      positionTurnPop();
    }
    layoutTurnNav();
    updateTurnNavActive(true);
  }

  /** Keep the rail inside the transcript box rather than over the composer. */
  function layoutTurnNav() {
    if (!turnNavEl || turnNavEl.style.display === 'none') return;
    const app = document.getElementById('app');
    if (!app) return;
    const list = messagesContainer.getBoundingClientRect();
    const box = app.getBoundingClientRect();
    turnNavEl.style.top = Math.max(0, list.top - box.top + 6) + 'px';
    turnNavEl.style.bottom = Math.max(0, box.bottom - list.bottom + 6) + 'px';
  }

  /** The turn at the top of the viewport is the one the reader is reading. */
  function entryIndexInView() {
    if (turnDots.length === 0) return -1;
    const list = messagesContainer.getBoundingClientRect();
    const probe = list.top + 8;
    let index = 0;
    for (let i = 0; i < turnDots.length; i++) {
      const el = turnDots[i].el;
      if (!el || typeof el.getBoundingClientRect !== 'function') continue;
      if (el.getBoundingClientRect().top <= probe) index = i;
      else break;
    }
    // At the bottom the tail of the last answer is what is on screen, though its
    // first block is far above: that still belongs to the last entry.
    const atBottom = messagesContainer.scrollTop + messagesContainer.clientHeight
      >= messagesContainer.scrollHeight - 4;
    return atBottom ? turnDots.length - 1 : index;
  }

  function clearActiveTurnDot() {
    const previous = turnDots[turnNavActive];
    if (previous) {
      if (previous.dot) previous.dot.classList.remove('active');
      if (previous.node) previous.node.classList.remove('active');
    }
    turnNavActive = -1;
  }

  function updateTurnNavActive(force) {
    if (!turnNavEl || turnDots.length === 0) return;
    const index = entryIndexInView();
    if (index === turnNavActive && !force) return;
    clearActiveTurnDot();
    const next = turnDots[index];
    if (next) {
      if (next.dot) next.dot.classList.add('active');
      if (next.node) next.node.classList.add('active');
    }
    turnNavActive = index;
    revealActiveTurn();
    // An open flyout lights the same turn the rail does.
    if (turnPopEl && turnPopEl.classList.contains('visible')) {
      markActiveTurnRow();
      revealActiveTurnRow();
    }
  }

  /** Keep the lit dot inside a rail that had to start scrolling. */
  function revealActiveTurn() {
    if (!turnNavEl) return;
    const entry = turnDots[turnNavActive];
    if (!entry || !entry.node) return;
    if (!(turnNavEl.scrollHeight > turnNavEl.clientHeight)) return;
    const rail = turnNavEl.getBoundingClientRect();
    const node = entry.node.getBoundingClientRect();
    const slack = 6;
    if (node.top < rail.top + slack) turnNavEl.scrollTop -= (rail.top + slack) - node.top;
    else if (node.bottom > rail.bottom - slack) turnNavEl.scrollTop += node.bottom - (rail.bottom - slack);
  }

  /** Coalesce scroll bursts into one frame of layout + highlight work. */
  function scheduleTurnNavUpdate() {
    if (turnNavFrame !== null) return;
    turnNavFrame = requestAnimationFrame(() => {
      turnNavFrame = null;
      layoutTurnNav();
      updateTurnNavActive();
    });
  }

  /** Bring a turn's question back into view, the way the rail lights it. */
  function jumpToTurn(el, picked) {
    if (!el || typeof el.scrollIntoView !== 'function') return;
    // A picked turn settles the choice: the flyout closes even though the row
    // the reader clicked still holds the focus that would otherwise keep it up.
    hideTurnPop(picked === true);
    el.scrollIntoView({ block: 'start', behavior: 'smooth' });
    scheduleTurnNavUpdate();
  }

  /**
   * The flyout: every turn as one row of its request, the way VS Code's chat
   * lists its requests beside the overview rail. The list scrolls, the row of
   * the turn in view is the lit one, and a click on any row takes the reader
   * there. One flyout is created on the first hover and reused, so a rail with
   * a hundred turns never carries a hundred hidden cards.
   */
  function ensureTurnPop() {
    if (turnPopEl) return turnPopEl;
    const app = document.getElementById('app');
    if (!app) return null;
    const pop = document.createElement('div');
    pop.className = 'turn-nav-pop';
    // The flyout is a destination of its own, so it stays open under the pointer.
    pop.addEventListener('mouseenter', cancelHideTurnPop);
    pop.addEventListener('mouseleave', scheduleHideTurnPop);
    turnPopListEl = document.createElement('div');
    turnPopListEl.className = 'turn-nav-pop-list';
    pop.appendChild(turnPopListEl);
    // A wheel or a drag stops the list wherever the reader let go, which is often
    // halfway through a row: the row at the edge then reads as cut text. Once the
    // scroll settles, the list takes the nearest row boundary.
    turnPopListEl.addEventListener('scroll', scheduleTurnListSnap);
    app.appendChild(pop);
    turnPopEl = pop;
    return pop;
  }

  /** The rows read as the requests themselves, so a turn is what you pick. */
  function renderTurnPop() {
    const pop = ensureTurnPop();
    if (!pop || !turnPopListEl) return null;
    turnPopListEl.textContent = '';
    turnPopRows = [];
    const total = turnAnchors.length;
    for (let i = 0; i < total; i++) {
      const turn = turnAnchors[i];
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'turn-nav-pop-row';
      row.dataset.turn = String(i);
      row.textContent = turn.row;
      // The row reads its own request, so no `title`: the native tooltip would
      // paint a second card over the list the reader is scanning.
      row.setAttribute('aria-label', `Go to turn ${i + 1} of ${total}: ${turn.label}`);
      row.addEventListener('click', () => jumpToTurn(turn.el, true));
      turnPopListEl.appendChild(row);
      turnPopRows.push(row);
    }
    markActiveTurnRow();
    return pop;
  }

  /** The row of the turn in view is the one the reader is on. */
  function markActiveTurnRow() {
    for (let i = 0; i < turnPopRows.length; i++) {
      const row = turnPopRows[i];
      const on = i === turnNavActive;
      row.classList.toggle('active', on);
      if (on) row.setAttribute('aria-current', 'true');
      else if (typeof row.removeAttribute === 'function') row.removeAttribute('aria-current');
    }
  }

  function showTurnPop(event) {
    const pop = ensureTurnPop();
    if (!pop) return;
    // A pointer opened it, so its height is the centre. Opened from the keyboard
    // there is no pointer: the lit tick names the height instead.
    turnPopAnchorY = event && typeof event.clientY === 'number' ? event.clientY : null;
    cancelHideTurnPop();
    renderTurnPop();
    pop.classList.add('visible');
    positionTurnPop();
    revealActiveTurnRow();
  }

  /** The middle of the lit tick, for a flyout opened without a pointer. */
  function activeTickCenterY() {
    const entry = turnDots[turnNavActive];
    const node = entry && entry.node;
    if (!node || typeof node.getBoundingClientRect !== 'function') return null;
    const box = node.getBoundingClientRect();
    return box.top + box.height / 2;
  }

  /**
   * How far one row stands above the next, its gap included. Sizing and
   * scrolling the list in whole rows is what keeps the text readable: a card that
   * ends mid-row slices the line of the request the reader was about to read.
   */
  function turnRowPitch() {
    const first = turnPopRows[0];
    if (!first) return 0;
    const rect = (el) => (typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null);
    const box = rect(first);
    const height = box ? box.height : first.offsetHeight || 0;
    const second = turnPopRows[1];
    if (second) {
      const next = rect(second);
      if (box && next) {
        const step = next.top - box.top;
        if (step > 0) return step;
      }
    }
    return height > 0 ? height + TURN_ROW_GAP : 0;
  }

  /** The tallest list of whole rows that fits in `room` pixels. */
  function fitTurnList(room) {
    const cap = Math.max(0, room);
    const pitch = turnRowPitch();
    if (pitch <= 0) return cap;
    const rows = Math.floor((cap + TURN_ROW_GAP) / pitch);
    return rows > 0 ? rows * pitch - TURN_ROW_GAP : cap;
  }

  /**
   * Beside the rail and centred on the height the pointer is at, kept inside the
   * panel so a narrow sidebar still shows it. The list opens level with the tick
   * under the cursor rather than at the top of the rail, which on a long
   * conversation would put it far from where the reader is pointing.
   */
  function positionTurnPop() {
    const app = document.getElementById('app');
    if (!turnPopEl || !turnNavEl || !app) return;
    const box = app.getBoundingClientRect();
    const rail = turnNavEl.getBoundingClientRect();
    const transcript = messagesContainer.getBoundingClientRect();
    const width = turnPopEl.offsetWidth || TURN_POP_WIDTH;
    const boxWidth = box.width || TURN_POP_WIDTH;
    const left = Math.max(0, Math.min(rail.right - box.left + 2, boxWidth - width - 4));
    const anchor = turnPopAnchorY === null || turnPopAnchorY === undefined
      ? activeTickCenterY()
      : turnPopAnchorY;
    // Measure the list as it will be drawn — capped, so a long conversation is a
    // card that scrolls instead of a curtain over the whole transcript.
    turnPopEl.style.maxHeight = '';
    if (turnPopListEl) turnPopListEl.style.maxHeight = fitTurnList(TURN_POP_LIST_MAX) + 'px';
    const height = turnPopEl.offsetHeight || 0;
    // The flyout belongs to the transcript: it follows the pointer down the rail
    // but stops at the box the messages live in, so a pointer near the foot of
    // the rail never pulls rows down over the composer below it.
    const floor = Math.max(0, transcript.top - box.top);
    const ceiling = Math.max(floor, transcript.bottom - box.top - height);
    const top = anchor === null
      ? Math.max(floor, Math.min(rail.top - box.top, ceiling))
      : Math.max(floor, Math.min(anchor - box.top - height / 2, ceiling));
    // The flyout never reaches past the transcript: a short sidebar scrolls its rows.
    const room = Math.max(0, transcript.bottom - box.top - top - 4);
    turnPopEl.style.left = left + 'px';
    turnPopEl.style.top = top + 'px';
    turnPopEl.style.maxHeight = room + 'px';
    if (turnPopListEl) {
      turnPopListEl.style.maxHeight = fitTurnList(Math.min(TURN_POP_LIST_MAX, room - 10)) + 'px';
    }
  }

  /** The flyout follows the pointer down the rail, centre to centre. */
  function followPointerOnRail(event) {
    if (!event || typeof event.clientY !== 'number') return;
    turnPopAnchorY = event.clientY;
    if (!turnPopEl || !turnPopEl.classList.contains('visible')) return;
    if (turnPopFrame !== null) return;
    turnPopFrame = requestAnimationFrame(() => {
      turnPopFrame = null;
      if (!turnPopEl || !turnPopEl.classList.contains('visible')) return;
      positionTurnPop();
      revealActiveTurnRow();
    });
  }

  /**
   * The nearest row boundary, once a scroll has settled. Chained scroll events
   * keep pushing the snap back, so a wheel gesture lands whole at its end.
   */
  function scheduleTurnListSnap() {
    if (turnListSnapTimer !== null) clearTimeout(turnListSnapTimer);
    turnListSnapTimer = setTimeout(() => {
      turnListSnapTimer = null;
      const list = turnPopListEl;
      const pitch = turnRowPitch();
      if (!list || pitch <= 0) return;
      if (!(list.scrollHeight > list.clientHeight)) return;
      const furthest = Math.max(0, list.scrollHeight - list.clientHeight);
      const snapped = Math.min(Math.round(list.scrollTop / pitch) * pitch, furthest);
      if (snapped !== list.scrollTop) list.scrollTop = snapped;
    }, 90);
  }

  /**
   * Keep the lit row inside a flyout that had to start scrolling. The scroll stops
   * on a row boundary, so the first and last row of the card are whole: a list
   * that stops between two rows shows the top one cut through its text.
   */
  function revealActiveTurnRow() {
    const list = turnPopListEl;
    if (!list || !turnPopRows[turnNavActive]) return;
    if (!(list.scrollHeight > list.clientHeight)) return;
    const pitch = turnRowPitch();
    if (pitch <= 0) return;
    const start = turnNavActive * pitch;
    const end = start + pitch;
    let top = Math.floor(list.scrollTop / pitch) * pitch;
    if (start < top) top = start;
    else if (end > top + list.clientHeight) top = end - list.clientHeight;
    const furthest = Math.max(0, list.scrollHeight - list.clientHeight);
    const snapped = Math.min(Math.max(0, Math.floor(top / pitch) * pitch), furthest);
    if (snapped !== list.scrollTop) list.scrollTop = snapped;
  }

  function cancelHideTurnPop() {
    if (turnPopTimer !== null) {
      clearTimeout(turnPopTimer);
      turnPopTimer = null;
    }
  }

  /** A short grace period, so the pointer can travel from the rail onto the list. */
  function scheduleHideTurnPop() {
    cancelHideTurnPop();
    turnPopTimer = setTimeout(() => {
      turnPopTimer = null;
      hideTurnPop();
    }, 160);
  }

  function hideTurnPop(force) {
    cancelHideTurnPop();
    if (!turnPopEl) return;
    // A row the reader merely tabbed into is a destination too: keep it on
    // screen. A row they picked is a decision, so that one closes the flyout.
    const focus = document.activeElement;
    if (!force && focus && typeof turnPopEl.contains === 'function' && turnPopEl.contains(focus)) return;
    turnPopAnchorY = null;
    turnPopEl.classList.remove('visible');
  }

  // The pointer opens the list from a tick (see drawTurnDot), because the rail
  // itself is a tall gutter of empty space and opening the list from it dropped
  // a card under a pointer that had not asked for one. The keyboard still uses
  // the rail end to end: tabbing into a tick is what opens the list for a
  // reader who is not pointing.
  if (turnNavEl) {
    turnNavEl.addEventListener('focusin', showTurnPop);
    turnNavEl.addEventListener('focusout', scheduleHideTurnPop);
    turnNavEl.addEventListener('keydown', (event) => {
      if (event && event.key === 'Escape') hideTurnPop();
    });
  }

  function appendUserMessage(message) {
    clearWelcome();
    const el = document.createElement('div');
    el.className = 'message user';
    el.innerHTML = `<div class="message-content">${formatContent(message.content)}</div>`;
    messagesContainer.appendChild(el);
    registerTurn(el, message);
    scrollToBottom();
  }

  /**
   * Blocks a stored message renders from, in production order. Messages written
   * before segments existed only carry the two flat strings, so they fall back to
   * thinking-then-content exactly as they were recorded.
   */
  function messageSegments(message) {
    if (Array.isArray(message.segments) && message.segments.length > 0) {
      return message.segments;
    }
    const segments = [];
    if (message.reasoning) segments.push({ kind: 'reasoning', text: message.reasoning });
    if (message.content) segments.push({ kind: 'text', text: message.content });
    return segments;
  }

  function renderSegment(seg) {
    if (seg.kind === 'reasoning') {
      return `<div class="reasoning-section"><div class="reasoning-header"> Thinking <span class="reasoning-hint">[click to collapse]</span></div><div class="reasoning-content collapsed">${escapeHtml(seg.text)}</div></div>`;
    }
    return `<div class="message-content">${formatContent(seg.text)}</div>`;
  }

  /**
   * Stored blocks with their tool cards in place: a marker takes its call out of
   * the message's list, so the card renders between the blocks written either
   * side of it. Calls without a marker — sessions recorded before markers
   * existed — keep the old layout, one log after every block.
   */
  function renderHistoryBlocks(message) {
    const calls = Array.isArray(message.toolCalls) ? message.toolCalls.slice() : [];
    const take = (seg) => {
      const idx = calls.findIndex(c =>
        seg.toolId ? c.id === seg.toolId : c.name === seg.text
      );
      return idx < 0 ? null : calls.splice(idx, 1)[0];
    };
    const segments = messageSegments(message);
    const blocks = [];
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (seg.kind !== 'tool') {
        blocks.push(renderSegment(seg));
        continue;
      }
      const group = [];
      while (i < segments.length && segments[i].kind === 'tool') {
        const call = take(segments[i]);
        if (call) group.push(call);
        i++;
      }
      i--;
      if (group.length > 0) blocks.push(renderToolLog(group));
    }
    if (calls.length > 0) blocks.push(renderToolLog(calls));
    return blocks.join('');
  }

  function appendHistoryMessage(message) {
    clearWelcome();
    const el = document.createElement('div');
    el.className = `message ${message.role}`;

    if (message.role === 'user') {
      el.innerHTML = `<div class="message-content">${formatContent(message.content)}</div>`;
    } else {
      el.innerHTML = renderHistoryBlocks(message);
    }
    messagesContainer.appendChild(el);
    // Only a request opens a turn: the answer below it is part of the same one.
    if (message.role === 'user') registerTurn(el, message);

    // Render mermaid diagrams in history messages
    renderMermaidDiagrams(el).catch(() => {});
  }

  let goalBlockEl = null;
  let lastGoalData = null;

  function renderGoalBlock(goal) {
    if (!goal || !goal.text) {
      if (goalBlockEl) { goalBlockEl.remove(); goalBlockEl = null; }
      lastGoalData = null;
      return;
    }
    lastGoalData = goal;
    const statusLabel = goal.status === 'active' ? 'Pursuing'
      : goal.status === 'paused' ? 'Paused'
      : goal.status === 'complete' ? 'Complete'
      : goal.status === 'blocked' ? 'Blocked'
      : goal.status === 'budget_limited' ? 'Stalled'
      : goal.status || 'Unknown';
    const statusClass = goal.status === 'active' ? 'goal-active'
      : goal.status === 'complete' ? 'goal-complete'
      : goal.status === 'blocked' ? 'goal-blocked'
      : goal.status === 'paused' ? 'goal-paused'
      : goal.status === 'budget_limited' ? 'goal-stalled'
      : 'goal-inactive';

    // Update existing element or create new one
    if (!goalBlockEl) {
      goalBlockEl = document.createElement('div');
      goalBlockEl.className = 'message assistant';
      goalBlockEl.dataset.goalId = 'goal-block';
      messagesContainer.appendChild(goalBlockEl);
    }

    // Sync datasets from goal-progress messages
    if (goal.progress) {
      goalBlockEl.dataset.completed = String(goal.progress.completed ?? '');
      goalBlockEl.dataset.total = String(goal.progress.total ?? '');
    }

    refreshGoalBlockInner(statusLabel, statusClass, goal);
    scrollToBottom();
  }

  function refreshGoalBlockFromDatasets() {
    if (!goalBlockEl || !lastGoalData) return;
    const goal = lastGoalData;
    const statusLabel = goal.status === 'active' ? 'Pursuing'
      : goal.status === 'paused' ? 'Paused'
      : goal.status === 'complete' ? 'Complete'
      : goal.status === 'blocked' ? 'Blocked'
      : goal.status === 'budget_limited' ? 'Stalled'
      : goal.status || 'Unknown';
    const statusClass = goal.status === 'active' ? 'goal-active'
      : goal.status === 'complete' ? 'goal-complete'
      : goal.status === 'blocked' ? 'goal-blocked'
      : goal.status === 'paused' ? 'goal-paused'
      : goal.status === 'budget_limited' ? 'goal-stalled'
      : 'goal-inactive';
    refreshGoalBlockInner(statusLabel, statusClass, goal);
  }

  function refreshGoalBlockInner(statusLabel, statusClass, goal) {
    const completed = goalBlockEl?.dataset?.completed;
    const total = goalBlockEl?.dataset?.total;
    const progressStr = (completed !== undefined && total !== undefined && total !== '')
      ? ` · ${completed}/${total} sub-tasks` : '';
    const noteHtml = goal.note ? `<div class="mcp-dropdown-item"><span>Note: ${escapeHtml(goal.note)}</span></div>` : '';
    const progressHtml = (goal.progress || (completed !== undefined && total !== undefined && total !== ''))
      ? `<div class="mcp-dropdown-item"><span>Sub-tasks: ${completed ?? (goal.progress?.completed ?? 0)}/${total ?? (goal.progress?.total ?? 0)}</span></div>`
      : '';
    goalBlockEl.innerHTML = `<div class="tool-section">
      <div class="tool-summary">
        <span class="tool-count goal-block-label">
          <span class="goal-badge ${statusClass}">${statusLabel}</span>
          ${escapeHtml(goal.text.length > 80 ? goal.text.slice(0, 80) + '…' : goal.text)}${progressStr}
        </span>
        <span class="tool-toggle">▼</span>
      </div>
      <div class="tool-list collapsed">
        <div class="mcp-dropdown-item">
          <span>Objective: ${escapeHtml(goal.text)}</span>
        </div>
        <div class="mcp-dropdown-item">
          <span>Status: ${statusLabel}</span>
        </div>
        ${progressHtml}
        ${noteHtml}
      </div>
    </div>`;
  }

  function renderToolLog(tools) {
    if (!tools || tools.length === 0) return '';
    const doneCount = tools.filter(t => t.status === 'done' || t.status === 'result' || t.status === 'cancelled').length;
    const runningCount = tools.filter(t => t.status === 'running' || t.status === 'called' || t.status === 'waiting').length;
    const errorCount = tools.filter(t => t.status === 'error').length;
    const totalCount = tools.length;

    let html = `<div class="tool-section">`;
    html += `<div class="tool-summary" onclick="this.parentElement.querySelector('.tool-list').classList.toggle('collapsed')">`;
    html += `<span class="tool-count">`;
    if (runningCount > 0) html += `<span class="sa-spinner"></span> `;
    html += `<span class="tool-count-label">TOOL</span>`;
    html += `<span class="sa-count">${doneCount}/${totalCount}</span>`;
    if (runningCount > 0) html += ` <span class="tool-running-badge">${runningCount} running</span>`;
    if (errorCount > 0) html += ` <span class="tool-error-badge">${errorCount} failed</span>`;
    html += `</span>`;
    html += `<span class="tool-toggle">\u25BC</span></div>`;
    html += `<div class="tool-list collapsed">`;
    for (const t of tools) {
      html += renderToolItem(t);
    }
    html += `</div></div>`;
    return html;
  }

  /**
   * The block a streamed token belongs to. Consecutive tokens of one kind extend
   * the open block; a switch between thinking and writing starts a new block at
   * the end of the message, so the transcript reads in production order.
   */
  function streamBlock(kind) {
    const last = messageState.segments[messageState.segments.length - 1];
    if (messageState.segmentKind === kind && last && last.kind === kind) {
      return last;
    }
    // Close out the block being left: a queued frame belongs to it, not to the
    // block about to open.
    flushDirtyText();
    const el = kind === 'reasoning' ? createReasoningBlock() : createTextBlock();
    if (currentMessageEl) currentMessageEl.appendChild(el);
    const seg = { kind, text: '', el };
    messageState.segments.push(seg);
    messageState.segmentKind = kind;
    // The card section left above belongs before this block: a card arriving now
    // starts a new section at the end.
    messageState.toolsSectionEl = null;
    if (kind === 'reasoning') {
      currentReasoningContentEl = el.querySelector('.reasoning-content');
      messageState.reasoningVisible = true;
    } else {
      currentContentEl = el;
    }
    return seg;
  }

  /** One thinking block with its own collapse toggle. */
  function createReasoningBlock() {
    const section = document.createElement('div');
    section.className = 'reasoning-section';
    section.innerHTML = `
        <div class="reasoning-header">
          Thinking <span class="reasoning-hint">[click to collapse]</span>
        </div>
        <div class="reasoning-content"></div>
    `;
    return section;
  }

  function createTextBlock() {
    const el = document.createElement('div');
    el.className = 'message-content';
    return el;
  }

  /** Paint the text block that received tokens since the last frame. */
  function flushDirtyText() {
    if (textRafId !== null) {
      cancelAnimationFrame(textRafId);
      textRafId = null;
    }
    const seg = messageState.dirtyTextSeg;
    messageState.dirtyTextSeg = null;
    if (!seg || !seg.el) return;
    seg.el.innerHTML = formatContent(seg.text);
    renderMermaidDiagrams(seg.el).catch(() => {});
    scrollToBottom();
  }

  /**
   * Mark a tool call's position in the turn. The marker closes the block being
   * written, so the card sits between what came before the call and what the
   * model writes after it. A call announced twice (name, then args) marks once.
   */
  function recordToolMarker(toolId, name) {
    const last = messageState.segments[messageState.segments.length - 1];
    if (last && last.kind === 'tool' && (toolId ? last.toolId === toolId : last.text === name)) {
      return;
    }
    flushDirtyText();
    messageState.segments.push({ kind: 'tool', text: name, toolId: toolId || undefined, el: null });
    messageState.segmentKind = 'tool';
    messageState.toolsSectionEl = null;
  }

  /** Last rendered writing block of a message element, if it has one. */
  function lastTextBlockEl(msgEl) {
    if (!msgEl) return null;
    const blocks = msgEl.querySelectorAll('.message-content');
    return blocks.length ? blocks[blocks.length - 1] : null;
  }

  function startAssistantMessage(messageId) {
    if (autoRetryTimer) {
      clearInterval(autoRetryTimer);
      autoRetryTimer = null;
    }
    clearWelcome();
    trinnoLog('debug', { event: 'startAssistantMessage', messageId, prevIsGenerating: isGenerating, hasMsgEl: !!currentMessageEl });
    isGenerating = true;
    // Don't change button if there are queued messages
    if (messageQueue.length === 0) {
      sendBtn.disabled = false;
      sendBtn.textContent = '■';
      sendBtn.classList.add('stop-btn');
      sendBtn.onclick = cancelGeneration;
    }

    messageState.content = '';
    messageState.reasoning = '';
    messageState.reasoningVisible = false;
    messageState.segments = [];
    messageState.segmentKind = null;
    messageState.dirtyTextSeg = null;
    messageState.toolsSectionEl = null;
    currentContentEl = null;
    currentReasoningContentEl = null;

    currentMessageEl = document.createElement('div');
    currentMessageEl.id = messageId;
    currentMessageEl.className = 'message assistant';
    messagesContainer.appendChild(currentMessageEl);

    const waitingIndicator = document.createElement('div');
    waitingIndicator.className = 'waiting-indicator';
    waitingIndicator.innerHTML = '<span class="waiting-word">thinking</span><span class="waiting-dots"></span>';
    currentMessageEl.appendChild(waitingIndicator);
    hasReceivedToken = false;
    let wordIdx = Math.floor(Math.random() * thinkingWords.length);
    const wordEl = waitingIndicator.querySelector('.waiting-word');
    if (thinkingIntervalId) clearInterval(thinkingIntervalId);
    thinkingIntervalId = setInterval(() => {
      wordIdx = (wordIdx + 1 + Math.floor(Math.random() * 3)) % thinkingWords.length;
      if (wordEl) wordEl.textContent = thinkingWords[wordIdx];
    }, 280);
  }

  function appendToken(msg) {
    if (!currentMessageEl) {
      trinnoLog('debug', { event: 'appendToken.DROP', reason: 'no-msg-el', tokenType: msg.tokenType });
      return;
    }

    const tokenType = msg.tokenType;
    const text = msg.text || '';
    const msgArgs = msg.args;
    const msgToolId = msg.toolId;
    let hasVisibleContent = false;

    switch (tokenType) {
      case 'ReasoningContent': {
        const seg = streamBlock('reasoning');
        seg.text += text;
        messageState.reasoning += text;
        if (seg.el) {
          const contentEl = seg.el.querySelector('.reasoning-content');
          if (contentEl) contentEl.textContent = seg.text;
        }
        hasVisibleContent = messageState.reasoning.length > 0;
        break;
      }

      case 'Text': {
        const seg = streamBlock('text');
        seg.text += text;
        messageState.content += text;
        messageState.dirtyTextSeg = seg;
        if (textRafId === null) {
          textRafId = requestAnimationFrame(() => {
            textRafId = null;
            flushDirtyText();
          });
        }
        hasVisibleContent = messageState.content.length > 0;
        break;
      }

      case 'ToolCall':
        const toolName = text.trim();
        if (!toolName) break;

        // The card the call raises belongs at this point of the turn, not above
        // text the model already wrote, and not below what it writes next.
        recordToolMarker(msgToolId, toolName);

        let existingTool = msgToolId
          ? messageState.tools.find(t => t.id === msgToolId)
          : messageState.tools.find(t => t.name === toolName && (t.status === 'running' || t.status === 'waiting'));

        if (existingTool) {
          if (msgArgs !== undefined) existingTool.args = msgArgs;
          if (msgToolId && !existingTool.id) existingTool.id = msgToolId;
          const logEntry = messageState.toolLog.find(l =>
            l.name === toolName && l.status === 'running' && !l.id
          );
          if (logEntry && msgArgs !== undefined && logEntry.args === undefined) {
            logEntry.args = msgArgs;
          }
          renderToolBadges();
          break;
        }

        const isBackgroundTool = toolName === 'bash';
        const newTool = { name: toolName, status: 'running', result: '', background: isBackgroundTool };
        if (msgArgs !== undefined) newTool.args = msgArgs;
        if (msgToolId) newTool.id = msgToolId;
        messageState.tools.push(newTool);
        messageState.toolLog.push({ name: toolName, status: 'running', args: msgArgs, background: isBackgroundTool });
        trinnoLog('debug', { event: 'ToolCall', name: toolName, id: msgToolId, supportsBg: isBackgroundTool });
        renderToolBadges();
        hasVisibleContent = true;
        break;

      case 'ToolResult':
        let lastRunning = msgToolId
          ? [...messageState.tools].reverse().find(t => (t.status === 'running' || t.status === 'waiting') && t.id === msgToolId)
          : [...messageState.tools].reverse().find(t => t.status === 'running');
        if (lastRunning) {
          const isDenied = text && (text.includes('PERMISSION_DENIED') || text.includes('denied by user') || text.includes('User denied'));
          const isBackground = text && text.includes('"background":true');
          const keepBg = lastRunning.isBackground === true;
          lastRunning.status = isDenied ? 'error' : ((isBackground || keepBg) ? 'running' : 'done');
          lastRunning.result = text || '';
          lastRunning.isBackground = !!(isBackground || keepBg);
          if (msgToolId && !lastRunning.id) lastRunning.id = msgToolId;
          trinnoLog('warn', { event: 'ToolResult', name: lastRunning.name, id: lastRunning.id, isBackground, keepBg, isDenied, newStatus: lastRunning.status, textSnippet: (text || '').slice(0, 300) });
        }
        // If an approval card is still open for a tool that just resolved
        // (e.g. approval timed out worker-side), remove the stale card.
        const isTimeout = text && text.includes('approval timed out');
        if (msgToolId && (isTimeout || (text && text.includes('PERMISSION_DENIED')))) {
          const staleCard = document.getElementById(`approval-${msgToolId}`);
          if (staleCard) staleCard.remove();
          if (pendingApproval?.id === msgToolId) pendingApproval = null;
        }
        let lastLog = msgToolId
          ? [...messageState.toolLog].reverse().find(t => (t.status === 'running' || t.status === 'waiting') && t.id === msgToolId)
          : [...messageState.toolLog].reverse().find(t => t.status === 'running');
        if (lastLog) {
          const isDenied2 = text && (text.includes('PERMISSION_DENIED') || text.includes('denied by user') || text.includes('User denied'));
          const isBackground2 = text && text.includes('"background":true');
          const keepBg2 = lastLog.isBackground === true;
          lastLog.status = isDenied2 ? 'error' : ((isBackground2 || keepBg2) ? 'running' : 'done');
          lastLog.result = text || '';
          lastLog.isBackground = !!(isBackground2 || keepBg2);
          if (msgToolId && !lastLog.id) lastLog.id = msgToolId;
        }
        renderToolBadges();
        hasVisibleContent = true;
        break;
    }

    const waitingIndicator = currentMessageEl?.querySelector('.waiting-indicator');
    if (waitingIndicator && hasVisibleContent) {
      if (thinkingIntervalId) {
        clearInterval(thinkingIntervalId);
        thinkingIntervalId = null;
      }
      waitingIndicator.remove();
    }

    scrollToBottom();
  }

  function renderToolBadges() {
    renderToolsStatusBar();
  }

  function renderToolsStatusBar() {
    if (!toolsStatusBarEl) return;
    if (messageState.tools.length > 10) messageState.tools.splice(0, messageState.tools.length - 10);
    const tools = messageState.tools;
    if (!tools || tools.length === 0) {
      toolsStatusBarEl.style.display = 'none';
      toolsStatusBarEl.innerHTML = '';
      return;
    }
    toolsStatusBarEl.innerHTML = renderToolLog(tools);
    toolsStatusBarEl.style.display = '';
  }

  function shortenToolLabel(label, maxLen) {
    if (typeof label !== 'string') return '';
    const flat = label.replace(/\s+/g, ' ').trim();
    if (flat.length <= maxLen) return flat;
    if (maxLen <= 1) return flat.slice(0, maxLen);
    const head = Math.ceil((maxLen - 1) / 2);
    const tail = Math.floor((maxLen - 1) / 2);
    return flat.slice(0, head) + '…' + flat.slice(flat.length - tail);
  }

  function formatToolCommand(toolName, args) {
    let parsed = args;
    if (typeof parsed === 'string') {
      try { parsed = JSON.parse(parsed); } catch { parsed = null; }
    }

    const argValue = (key) => {
      if (!parsed || typeof parsed !== 'object') return undefined;
      const v = parsed[key];
      if (v === null || v === undefined) return undefined;
      if (typeof v === 'string') return v;
      if (typeof v === 'number' || typeof v === 'boolean') return String(v);
      return undefined;
    };

    if (toolName === 'bash') {
      const cmd = argValue('command') ?? argValue('cmd');
      if (cmd) return `${shortenToolLabel(cmd, 80)}`;
      const backup = window.__lastApprovalArgs;
      if (backup) {
        const bkpCmd = (typeof backup === 'object' && backup !== null) ? (backup.command || backup.cmd) : undefined;
        if (bkpCmd) return `${shortenToolLabel(bkpCmd, 80)}`;
      }
    }
    const singlePathArgs = ['filePath', 'filepath', 'path', 'file', 'target', 'target_file'];
    for (const k of singlePathArgs) {
      const v = argValue(k);
      if (v) return `${toolName} ${shortenToolLabel(v, 80)}`;
    }
    if (toolName === 'grep_search') {
      const p = argValue('pattern'), q = argValue('query'), d = argValue('dir') ?? argValue('dirPath');
      if (p || q) return `${toolName} ${shortenToolLabel(p ?? q, 60)} ${d ? `in ${shortenToolLabel(d, 30)}` : ''}`.trim();
    }
    if (toolName === 'glob_files') {
      const p = argValue('pattern');
      if (p) return `${toolName} ${shortenToolLabel(p, 60)}`;
    }
    if (toolName === 'ast_grep' || toolName === 'ast_edit') {
      const p = argValue('pattern');
      if (p) return `${toolName} ${shortenToolLabel(p, 60)}`;
    }
    if (toolName === 'apply_patch') {
      const p = argValue('patch') ?? argValue('diff') ?? argValue('content');
      if (p) return `${toolName} ${shortenToolLabel(String(p).split('\n')[0], 80)}`;
    }
    if (toolName === 'websearch' || toolName === 'web_search') {
      const q = argValue('query');
      if (q) return `${toolName} ${shortenToolLabel(q, 60)}`;
    }
    if (toolName === 'todowrite') {
      return `${toolName}`;
    }

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const parts = [];
      for (const [k, v] of Object.entries(parsed)) {
        if (k.startsWith('_')) continue;
        if (v === null || v === undefined) continue;
        if (typeof v === 'object') continue;
        parts.push(`${k}=${typeof v === 'string' ? shortenToolLabel(v, 40) : JSON.stringify(v)}`);
      }
      if (parts.length > 0) return `${toolName} ${parts.join(' ')}`;
    }

    return toolName;
  }

  function renderToolItem(tool) {
    const status = tool.status === 'result' ? 'done' : tool.status === 'called' ? 'running' : tool.status;
    const cls = status === 'done' ? 'done' : status === 'error' ? 'error' : status === 'waiting' ? 'waiting' : status === 'cancelled' ? 'cancelled' : 'running';
    const command = formatToolCommand(tool.name, tool.args);
    const result = tool.result || '';
    const resultHtml = result
      ? `<pre class="tool-item-output">${escapeHtml(result)}</pre>`
      : (cls === 'running' ? `<pre class="tool-item-output tool-item-output-pending">running\u2026</pre>` : '');

    let statusHtml;
    if (status === 'done') statusHtml = '<span class="tool-item-status done">\u2713</span>';
    else if (status === 'error') statusHtml = '<span class="tool-item-status error">\u2717</span>';
    else if (status === 'waiting') statusHtml = '<span class="tool-item-status waiting">\u23F8</span>';
    else if (status === 'cancelled') statusHtml = '<span class="tool-item-status cancelled">\u2715</span>';
    else statusHtml = '<span class="tool-item-spinner"></span>';

    const cancelBtn = (cls === 'running')
      ? `<button class="tool-item-cancel-btn" title="Cancel ${escapeHtml(tool.name)}" onclick="event.stopPropagation(); cancelRunningTool('${escapeHtml(tool.name)}', '${escapeHtml(tool.id || '')}')">\u2715</button>`
      : '';

    return `<div class="tool-item ${cls}">
      <div class="tool-item-header" onclick="this.parentElement.querySelector('.tool-item-body').classList.toggle('collapsed')">
        <span class="tool-item-prompt">$</span>
        <span class="tool-item-cmd">${escapeHtml(command)}</span>
        ${statusHtml}
        ${cancelBtn}
      </div>
      <div class="tool-item-body collapsed">${resultHtml}</div>
    </div>`;
  }

  function formatToolCall(toolName, args) {
    return formatToolCommand(toolName, args);
  }

  function showWriteTopicPrompt(docType, originalText) {
    const existing = document.getElementById('write-topic-prompt');
    if (existing) existing.remove();

    const promptEl = document.createElement('div');
    promptEl.id = 'write-topic-prompt';
    promptEl.className = 'write-topic-prompt';
    const labelText = docType === 'patent' ? '撰写专利' : '撰写论文';
    const placeholder = docType === 'patent' ? '例如：一种基于梯度孔隙结构的气体扩散层' : '例如：区块链可扩展性 — 一层与二层方案的对比分析';
    promptEl.innerHTML = `
      <div class="write-topic-content">
        <div class="write-topic-header">
          <span class="write-topic-icon">📝</span>
          <div class="write-topic-title">${labelText}需要标题</div>
        </div>
        <div class="write-topic-hint">你说的是 "${escapeHtml(originalText)}"，缺少标题。请输入 ${docType === 'patent' ? '专利' : '论文'} 标题，确认后将进入增量写作流程（最多 20 轮自动撰写）。</div>
        <div class="write-topic-form">
          <input type="text" class="write-topic-input" placeholder="${placeholder}" autofocus />
          <button class="write-topic-confirm">开始撰写</button>
          <button class="write-topic-cancel">取消</button>
        </div>
      </div>
    `;

    let target = currentContentEl;
    if (!target) {
      const lastMsg = currentMessageEl || messagesContainer.querySelector('.message:last-child');
      target = lastTextBlockEl(lastMsg) || lastMsg;
    }
    if (target) {
      target.appendChild(promptEl);
    } else {
      messagesContainer.appendChild(promptEl);
    }
    scrollToBottom();

    const input = promptEl.querySelector('.write-topic-input');
    const confirmBtn = promptEl.querySelector('.write-topic-confirm');
    const cancelBtn = promptEl.querySelector('.write-topic-cancel');

    const submit = () => {
      const topic = (input.value || '').trim();
      if (!topic) {
        input.focus();
        input.classList.add('write-topic-input-error');
        return;
      }
      promptEl.remove();
      vscode.postMessage({ type: 'write-topic-confirm', docType, topic, originalText });
    };
    const cancel = () => {
      promptEl.remove();
      vscode.postMessage({ type: 'write-topic-cancel', originalText });
    };

    confirmBtn.addEventListener('click', submit);
    cancelBtn.addEventListener('click', cancel);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        cancel();
      }
    });
    setTimeout(() => input.focus(), 50);
  }

  function showToolApproval(id, toolName, args, metadata, bashIntent) {
    // Idempotent: never render two cards for the same approval id.
    if (id && document.getElementById(`approval-${id}`)) {
      trinnoLog('debug', { event: 'showToolApproval.DUPLICATE_SKIPPED', id, toolName });
      return;
    }
    pendingApproval = { id, toolName, args };

    if (!currentMessageEl) {
      trinnoLog('debug', { event: 'showToolApproval.DROP', reason: 'no-currentMessageEl', id, toolName, isGenerating });
      startAssistantMessage(id || 'approval-' + id);
      trinnoLog('debug', { event: 'showToolApproval.RECOVERED', id, toolName, created: !!currentMessageEl });
    }

    if (!currentMessageEl) return;

    // A card belongs where the turn reached it: reuse the section opened since
    // the last block, else start a new one below the blocks already rendered.
    let toolsSection = messageState.toolsSectionEl;
    if (!toolsSection || !currentMessageEl.contains(toolsSection)) {
      toolsSection = document.createElement('div');
      toolsSection.className = 'tool-section';
      currentMessageEl.appendChild(toolsSection);
      messageState.toolsSectionEl = toolsSection;
    }

    window.__lastApprovalArgs = args;
    let existingTool = id ? messageState.tools.find(t => t.id === id) : null;
    if (!existingTool) {
      existingTool = messageState.tools.find(t => t.name === toolName && t.status === 'waiting');
    }
    if (!existingTool) {
      const newTool = { name: toolName, status: 'waiting', result: '', args };
      if (id) newTool.id = id;
      messageState.tools.push(newTool);
    } else {
      existingTool.status = 'waiting';
      if (args !== undefined) existingTool.args = args;
      if (id && !existingTool.id) existingTool.id = id;
    }
    renderToolBadges();

    const isDangerous = metadata?.dangerous || bashIntent?.risk === 'high';
    const approvalEl = document.createElement('div');
    approvalEl.className = 'tool-approval-prompt' + (isDangerous ? ' dangerous' : '');
    approvalEl.id = `approval-${id}`;

    const parsedArgs = typeof args === 'string' ? tryParseArgs(args) : args;
    let argsHtml = '';
    if (parsedArgs && typeof parsedArgs === 'object') {
      const entries = Object.entries(parsedArgs);
      if (entries.length > 0) {
        const parts = [];
        for (const [k, v] of entries) {
          const val = typeof v === 'string' ? v : JSON.stringify(v, null, 2);
          const truncated = val.length > 10 ? val.substring(0, 10) + '…' : val;
          parts.push(`<div class="tool-approval-arg"><strong>${escapeHtml(k)}:</strong> <span>${escapeHtml(truncated)}</span></div>`);
        }
        argsHtml = `<div class="tool-approval-args">${parts.join('')}</div>`;
      }
    }

    const icon = isDangerous ? '⚠️' : '⚠';
    const categoryLabel = metadata?.category ? `<span class="tool-approval-category">${escapeHtml(metadata.category)}</span>` : '';
    const description = metadata?.description ? `<div class="tool-approval-description">${escapeHtml(metadata.description)}</div>` : '';

    let intentHtml = '';
    if (bashIntent) {
      const riskClass = bashIntent.risk === 'high' ? 'risk-high' : bashIntent.risk === 'medium' ? 'risk-medium' : 'risk-low';
      intentHtml = `
        <div class="tool-approval-intent ${riskClass}">
          <div class="tool-approval-intent-action">Will <strong>${escapeHtml(bashIntent.action)}</strong></div>
          <div class="tool-approval-intent-target">${escapeHtml(bashIntent.target)}</div>
        </div>
      `;
    }

    const toolCallFormatted = formatToolCall(toolName, parsedArgs);

    approvalEl.innerHTML = `
      <div class="tool-approval-content">
        <div class="tool-approval-header">
          <span class="tool-approval-icon">${icon}</span>
          <div class="tool-approval-title">
            <strong>${escapeHtml(toolName)}</strong> ${categoryLabel}
          </div>
        </div>
        <div class="tool-approval-call">
          <code>${escapeHtml(toolCallFormatted)}</code>
        </div>
        ${description}
        ${intentHtml}
        ${argsHtml}
        <div class="tool-approval-buttons">
          <label class="tool-approval-remember"><input type="checkbox" id="remember-${id}"> 记住此工具</label>
          <div>
            <button class="tool-approval-btn allow" onclick="window.__approveTool('${id}')">Allow</button>
            <button class="tool-approval-btn deny" onclick="window.__denyTool('${id}')">Deny</button>
          </div>
        </div>
      </div>
    `;

    toolsSection.appendChild(approvalEl);
    trinnoLog('debug', { event: 'showToolApproval.RENDERED', id, toolName, hasMsgEl: !!currentMessageEl, msgInDom: currentMessageEl ? messagesContainer.contains(currentMessageEl) : false, contentElDisplay: currentContentEl ? currentContentEl.style.display : 'n/a', collapsible: messagesContainer.contains(toolsSection) });
    scrollToBottom();
  }

  window.__approveTool = function(id) {
    const remember = document.getElementById(`remember-${id}`)?.checked === true;
    vscode.postMessage({ type: 'tool-approval', id, approved: true, remember });
    const el = document.getElementById(`approval-${id}`);
    if (el) el.remove();
    const approvalArgs = pendingApproval?.args;
    pendingApproval = null;
    const tool = messageState.tools.find(t => t.id === id) || messageState.tools.find(t => t.status === 'waiting');
    if (tool) {
      tool.status = 'running';
      if (!tool.args && approvalArgs) tool.args = approvalArgs;
    }
    renderToolBadges();
  };

window.__denyTool = function(id) {
    vscode.postMessage({ type: 'tool-approval', id, approved: false });
    const el = document.getElementById(`approval-${id}`);
    if (el) el.remove();
    pendingApproval = null;
    const tool = messageState.tools.find(t => t.id === id) || messageState.tools.find(t => t.status === 'waiting');
    if (tool) {
      tool.status = 'error';
      tool.result = 'Denied by user';
    }
    renderToolBadges();
  }

  function showRateLimited(messageId, retryAfter, userText) {
    const msgEl = document.getElementById(messageId);
    if (!msgEl) {
      trinnoLog('debug', { event: 'showRateLimited.NO_MSG_EL', messageId });
      return;
    }

    const contentEl = lastTextBlockEl(msgEl);
    if (!contentEl) {
      trinnoLog('debug', { event: 'showRateLimited.NO_CONTENT_EL', messageId });
      return;
    }
    trinnoLog('debug', { event: 'showRateLimited', messageId, retryAfter, hasUserText: !!userText, isGenerating, hasMsgEl: !!currentMessageEl, hasContentEl: !!currentContentEl });

    contentEl.innerHTML = '';
    const wrapper = document.createElement('div');
    wrapper.className = 'rate-limited-box';
    wrapper.id = `rate-limited-${messageId}`;
    wrapper.innerHTML = `
      <div class="rate-limited-icon">⏳</div>
      <div class="rate-limited-text">
        <div class="rate-limited-title">${userText ? escapeHtml(userText) : 'Rate Limited'}</div>
        <div class="rate-limited-countdown">Retrying in <span id="rate-countdown-${messageId}">${retryAfter}</span>s…</div>
      </div>`;
    const btnGroup = document.createElement('div');
    btnGroup.className = 'rate-limited-btn-group';
    const stopBtn = document.createElement('button');
    stopBtn.className = 'rate-limited-stop-btn';
    stopBtn.textContent = 'STOP';
    stopBtn.addEventListener('click', () => {
      wrapper.style.display = 'none';
      vscode.postMessage({ type: 'rate-limited-stop', messageId });
    });
    btnGroup.appendChild(stopBtn);
    const retryBtn = document.createElement('button');
    retryBtn.className = 'rate-limited-retry-btn';
    retryBtn.textContent = 'Retry Now';
    retryBtn.addEventListener('click', () => {
      wrapper.style.display = 'none';
      trinnoLog('debug', { event: 'rateLimited.retryNow', messageId, isGenerating, hasMsgEl: !!currentMessageEl, hasContentEl: !!currentContentEl });
      vscode.postMessage({ type: 'rate-limited-retry', messageId });
    });
    btnGroup.appendChild(retryBtn);
    wrapper.appendChild(btnGroup);
    contentEl.appendChild(wrapper);
    scrollToBottom();
  }

  function updateRateLimitedTick(messageId, remaining) {
    const countdownEl = document.getElementById(`rate-countdown-${messageId}`);
    if (!countdownEl) return;

    if (remaining <= 1) {
      const box = document.getElementById(`rate-limited-${messageId}`);
      if (box) box.style.display = 'none';
    } else {
      countdownEl.textContent = remaining;
    }
  }

  function addInsertButtons() {
    if (!currentMessageEl) return;
    const textBlocks = currentMessageEl.querySelectorAll('.message-content');
    let codeBlocks = [];
    textBlocks.forEach((el) => {
      codeBlocks = codeBlocks.concat(Array.from(el.querySelectorAll('pre')));
    });
    codeBlocks.forEach((block) => {
      if (block.querySelector('.insert-btn')) return;
      const code = block.textContent || '';
      if (code.includes('#') || code.includes('=') || code.includes('let ') || code.includes('import')) {
        const btn = document.createElement('button');
        btn.className = 'insert-btn';
        btn.textContent = 'Insert as cell';
        btn.onclick = () => {
          vscode.postMessage({
            type: 'insertCell',
            cellType: 'markdown',
            content: code,
          });
        };
        block.appendChild(document.createElement('br'));
        block.appendChild(btn);
      }
    });
  }

  function finalizeMessage() {
    isGenerating = false;
    // Only reset button if no queued messages
    if (messageQueue.length === 0) {
      sendBtn.disabled = false;
      sendBtn.textContent = '➤';
      sendBtn.classList.remove('stop-btn');
      sendBtn.onclick = sendMessage;
    }

    if (thinkingIntervalId) {
      clearInterval(thinkingIntervalId);
      thinkingIntervalId = null;
    }

    for (const tool of messageState.tools) {
      trinnoLog('debug', { event: 'finalize', name: tool.name, id: tool.id, statusBefore: tool.status, isBackground: tool.isBackground });
      if (tool.status === 'running' && !tool.isBackground) {
        tool.status = 'done';
        if (!tool.result) tool.result = 'Completed';
      }
    }
    for (const tool of messageState.toolLog) {
      if (tool.status === 'running' && !tool.isBackground) {
        tool.status = 'done';
        if (!tool.result) tool.result = 'Completed';
      }
    }
    renderToolBadges();

    addInsertButtons();

    // Flush any pending text rAF so the latest buffered tokens are rendered
    flushDirtyText();

    // Render mermaid diagrams in the completed message
    if (currentMessageEl) {
      renderMermaidDiagrams(currentMessageEl).catch(() => {});
    }

    messageState.content = '';
    messageState.reasoning = '';
    messageState.segments = [];
    messageState.segmentKind = null;
    messageState.dirtyTextSeg = null;
    messageState.toolsSectionEl = null;
    currentMessageEl = null;
    currentContentEl = null;
    currentReasoningContentEl = null;
    currentToolsEl = null;
  }

  let autoRetryTimer = null;
  let isRetrying = false;

  function isNonRetryableError(text) {
    if (!text) return true;
    const trimmed = String(text).trim();
    if (!trimmed) return true;
    const t = trimmed.toLowerCase();
    if (t.includes('not support such call')) return true;
    if (t.includes('please follow openai tool')) return true;
    if (t.includes('tool_call_format') || t.includes('toolcall format')) return true;
    if (t.includes('schema') && t.includes('invalid')) return true;
    if (t.includes('function name') && t.includes('not')) return true;
    if (t.includes('unknown tool')) return true;
    if (t.includes('tool_use_failed') || t.includes('tool use failed')) return true;
    if (t.includes('malformed tool')) return true;
    if (t.includes('error parsing tool')) return true;
    if (t.includes('unexpected end of json') || t.includes('unexpected token')) return true;
    if (t.includes('connectionclosed') && t.includes('downstream')) return true;
    if (t.includes('prematurely before response body')) return true;
    if (t.includes('hook abort') || t.includes('hook aborted')) return true;
    if (t.includes('before_tool_call aborted') || t.includes('before tool call aborted')) return true;
    if (t.includes('permission denied') && !t.includes('rate')) return true;
    if (t === 'undefined' || t === 'null' || t === 'error' || t === '[object object]') return true;
    if (t.includes('context_length_exceeded')) return true;
    if (t.includes('maximum context length')) return true;
    if (t.includes('invalid api key')) return true;
    if (t.includes('incorrect api key')) return true;
    if (t.includes('authentication')) return true;
    if (t.includes('model_not_found')) return true;
    if (t.includes('model does not exist')) return true;
    if (t.includes('stream ended') || t.includes('stream closed') || t.includes('stream cut')) return true;
    if (t.includes('sse') && t.includes('closed')) return true;
    if (t.includes('aborted') && !t.includes('rate')) return true;
    return false;
  }

  function stopThinking() {
    if (thinkingIntervalId) {
      clearInterval(thinkingIntervalId);
      thinkingIntervalId = null;
    }
    const wi = currentMessageEl?.querySelector('.waiting-indicator');
    if (wi) wi.remove();
  }

  function showError(messageId, errorText) {
    stopThinking();
    if (autoRetryTimer) {
      clearInterval(autoRetryTimer);
      autoRetryTimer = null;
    }

    if (isNonRetryableError(errorText)) {
      finalizeMessage();
      appendErrorBanner(messageId, errorText);
      return;
    }

    for (const tool of messageState.tools) {
      if (tool.status === 'running' && !tool.isBackground) {
        tool.status = 'error';
        tool.result = errorText || 'Stream interrupted';
      }
    }
    for (const tool of messageState.toolLog) {
      if (tool.status === 'running' && !tool.isBackground) {
        tool.status = 'error';
        tool.result = errorText || 'Stream interrupted';
      }
    }
    renderToolBadges();

    if (errorText && (errorText.includes('Hook abort') || errorText.includes('PERMISSION_DENIED') || errorText.includes('blocked by permission policy'))) {
      sendBtn.disabled = false;
      sendBtn.textContent = '➤';
      sendBtn.classList.remove('stop-btn');
      if (currentContentEl) {
        const errorEl = document.createElement('div');
        errorEl.className = 'error-inline';
        errorEl.textContent = errorText;
        currentContentEl.appendChild(errorEl);
      } else {
        const errorBanner = document.createElement('div');
        errorBanner.className = 'error-banner';
        errorBanner.innerHTML = `<span>${errorText}</span>`;
        messagesContainer.appendChild(errorBanner);
      }
      return;
    }

    const retryBtn = document.createElement('button');
    retryBtn.className = 'retry-btn-inline';
    retryBtn.id = `retry-btn-${messageId}`;
    retryBtn.textContent = 'Retry';
    retryBtn.onclick = () => {
      const errorBanners = messagesContainer.querySelectorAll('.error-banner');
      errorBanners.forEach(b => b.remove());
      retryBtn.remove();
      if (lastUserMessageText) {
        vscode.postMessage({ type: 'userMessage', text: lastUserMessageText });
      }
    };

    if (currentContentEl) {
      currentContentEl.appendChild(retryBtn);
    } else {
      const msgEl = document.getElementById(messageId);
      if (msgEl) {
        const contentDiv = lastTextBlockEl(msgEl) || msgEl;
        contentDiv.appendChild(retryBtn);
      }
    }

    sendBtn.disabled = false;
    sendBtn.textContent = '➤';
    sendBtn.classList.remove('stop-btn');
    sendBtn.onclick = sendMessage;
  }

  function appendErrorBanner(messageId, errorText) {
    const msgEl = document.getElementById(messageId);
    if (!msgEl) return;
    const capMsg = document.createElement('div');
    capMsg.className = 'error-banner';
    capMsg.innerHTML = `<span>${escapeHtml(errorText)}</span>`;
    const contentDiv = lastTextBlockEl(msgEl) || msgEl;
    contentDiv.appendChild(capMsg);
  }

  function clearWelcome() {
    const w = document.getElementById('welcome-msg');
    if (w) w.remove();
  }

  function scrollToBottom() {
    messagesContainer.scrollTop = messagesContainer.scrollHeight;
  }

  function tryParseArgs(s) {
    try { return JSON.parse(s); } catch { return {}; }
  }

  function escapeHtml(str) {
    if (!str) return '';
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

function formatContent(text) {
    if (!text) return '';

    // Extract skill tags before markdown parsing
    let skillContent = '';
    let userTask = '';
    text = text.replace(/<trinno_skill>\n?([\s\S]*?)\n?<\/trinno_skill>\n?/g, (_, content) => {
      skillContent = content.trim();
      return '';
    });

    text = text.replace(/---\n?\*\*Current task:\*\*\s*(.+)$/m, (_, task) => {
      userTask = task.trim();
      return '';
    });

    // Parse markdown to HTML using marked (mermaid/SVG handled by custom renderer)
    let html = '';
    if (typeof marked !== 'undefined') {
      marked.setOptions({
        breaks: true,
        gfm: true,
      });
      html = marked.parse(text);
    } else {
      // Fallback: escape and do basic replacements
      html = escapeHtml(text);
    }

    // Sanitize HTML: remove script tags and event handlers
    html = html.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '');
    html = html.replace(/\s+on\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*)/gi, '');

    // Add skill badge if present
    if (skillContent) {
      html = `<div class="skill-badge">Skill Applied</div>` + html;
    }

    // Add task footer if present
    if (userTask) {
      html += `<div class="task-footer"><strong>Task:</strong> ${escapeHtml(userTask)}</div>`;
    }

    return html;
  }

  async function renderMermaidDiagrams(container) {
    if (typeof mermaid === 'undefined') return;
    
    const mermaidContainers = container.querySelectorAll('.mermaid-container');
    for (const mc of mermaidContainers) {
      const sourceEl = mc.querySelector('.mermaid-source');
      const diagramEl = mc.querySelector('.mermaid-target');
      
      if (sourceEl && diagramEl && !diagramEl.getAttribute('data-rendered')) {
        const code = sourceEl.textContent;
        try {
          const { svg } = await mermaid.render('mermaid-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8), code);
          // mermaid may return an error SVG instead of throwing
          if (/error-icon|error-text|class="error[^"]*"|Syntax error|parse error/i.test(svg)) {
            throw new Error();
          }
          diagramEl.innerHTML = svg;
          diagramEl.setAttribute('data-rendered', 'true');
          sourceEl.style.display = 'none';
        } catch {
          diagramEl.innerHTML = `<pre class="mermaid-source" style="white-space:pre-wrap">${escapeHtml(code)}</pre>`;
          diagramEl.setAttribute('data-rendered', 'error');
          sourceEl.remove();
        }
      }
    }
  }
})();
