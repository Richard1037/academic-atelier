(() => {
  let STATE = null;
  let activeSubject = localStorage.getItem("fc26_subject") || "am";
  let activeTab = "home";
  let homeSelectedDate = null;
  const selectedDates = { am: null, la: null };
  let scheduleFilter = "all";
  let slideFilter = "all";
  let allSolOpen = false;
  let notesSubject = activeSubject;
  let wordpulseLoaded = false;
  let IS_STATIC = false;
  let pracIdFilter = null;
  let sessionState = null;
  let isRestoringNav = false;
  const NOTES_CACHE = {};
  const STATIC_LS_KEY = "aa_static_progress_v1";

  if ("scrollRestoration" in history) {
    history.scrollRestoration = "manual";
  }

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function showToast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("show"), 2200);
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function renderMd(md) {
    if (!md) return "";
    const tokens = [];
    const protect = (m) => {
      const idx = tokens.length;
      tokens.push(m);
      return `@@MATH_${idx}@@`;
    };

    let text = String(md).replace(/\r\n/g, "\n");
    text = text.replace(/\$\$[\s\S]*?\$\$/g, protect);
    text = text.replace(/\$[^$\n]+?\$/g, protect);

    const lines = text.split("\n");
    const out = [];
    let inUl = false;
    let inOl = false;
    let inTable = false;
    let tableRows = [];

    const closeLists = () => {
      if (inUl) { out.push("</ul>"); inUl = false; }
      if (inOl) { out.push("</ol>"); inOl = false; }
    };
    const inlineFmt = (s) => {
      let r = escapeHtml(s);
      r = r.replace(/`([^`]+)`/g, "<code>$1</code>");
      r = r.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
      r = r.replace(/\*([^*]+)\*/g, "<em>$1</em>");
      r = r.replace(/&lt;br&gt;/g, "<br>");
      return r;
    };
    const flushTable = () => {
      if (!inTable) return;
      inTable = false;
      if (tableRows.length >= 2) {
        const header = tableRows[0];
        const body = tableRows.slice(2);
        let html = "<table><thead><tr>" + header.map(c => `<th>${inlineFmt(c)}</th>`).join("") + "</tr></thead><tbody>";
        body.forEach(r => {
          html += "<tr>" + r.map(c => `<td>${inlineFmt(c)}</td>`).join("") + "</tr>";
        });
        html += "</tbody></table>";
        out.push(html);
      }
      tableRows = [];
    };

    for (const raw of lines) {
      const line = raw.trimEnd();
      if (/^\|.*\|$/.test(line.trim())) {
        closeLists();
        inTable = true;
        tableRows.push(line.trim().slice(1, -1).split("|").map(s => s.trim()));
        continue;
      } else {
        flushTable();
      }

      if (!line.trim()) { closeLists(); continue; }
      if (/^---+$/.test(line.trim())) { closeLists(); out.push("<hr>"); continue; }
      const hm = line.match(/^(#{1,4})\s+(.+)$/);
      if (hm) {
        closeLists();
        const lvl = Math.min(4, hm[1].length + 1);
        out.push(`<h${lvl}>${inlineFmt(hm[2])}</h${lvl}>`);
        continue;
      }
      if (line.trim().startsWith("> ")) {
        closeLists();
        out.push(`<blockquote>${inlineFmt(line.trim().slice(2))}</blockquote>`);
        continue;
      }
      const ulm = line.match(/^\s*[-*]\s+(.+)$/);
      if (ulm) {
        if (inOl) { out.push("</ol>"); inOl = false; }
        if (!inUl) { out.push("<ul>"); inUl = true; }
        out.push(`<li>${inlineFmt(ulm[1])}</li>`);
        continue;
      }
      const olm = line.match(/^\s*\d+\.\s+(.+)$/);
      if (olm) {
        if (inUl) { out.push("</ul>"); inUl = false; }
        if (!inOl) { out.push("<ol>"); inOl = true; }
        out.push(`<li>${inlineFmt(olm[1])}</li>`);
        continue;
      }
      closeLists();
      out.push(`<p>${inlineFmt(line)}</p>`);
    }
    closeLists();
    flushTable();

    return out.join("\n").replace(/@@MATH_(\d+)@@/g, (_, i) => tokens[Number(i)]);
  }

  function typesetMath(el) {
    if (!el || typeof window.renderMathInElement !== "function") return;
    try {
      window.renderMathInElement(el, {
        delimiters: [
          { left: "$$", right: "$$", display: true },
          { left: "$", right: "$", display: false },
        ],
        throwOnError: false,
      });
    } catch (e) {
      console.warn("KaTeX error:", e);
    }
  }

  async function apiGet(url) {
    const res = await fetch(url, { cache: "no-store" });
    return res.json();
  }

  async function apiPost(url, data) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    return res.json();
  }

  function curSubj() {
    return STATE.subjects[activeSubject] || STATE.subjects.am;
  }

  function applyStaticProgressOverlay() {
    try {
      const raw = localStorage.getItem(STATIC_LS_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      ["am", "la"].forEach(sid => {
        const S = STATE.subjects[sid];
        const sp = saved[sid];
        if (!S || !sp) return;
        for (const k of ["schedule_checks", "problem_status", "problem_notes", "module_mastery"]) {
          if (sp[k] && typeof sp[k] === "object") {
            S.progress[k] = { ...(S.progress[k] || {}), ...sp[k] };
          }
        }
        if (Array.isArray(sp.mock_scores)) {
          S.progress.mock_scores = sp.mock_scores;
        }
        if (sp.schedule_checks) {
          S.schedule.forEach(d => {
            if (d.date in sp.schedule_checks) d.checked = sp.schedule_checks[d.date];
          });
        }
      });
    } catch (e) {
      console.warn("Static progress merge error:", e);
    }
  }

  async function saveProgress(subjId, patch, toastMsg) {
    if (IS_STATIC) {
      const S = STATE.subjects[subjId];
      for (const k of ["schedule_checks", "problem_status", "problem_notes", "module_mastery"]) {
        if (patch[k] && typeof patch[k] === "object") {
          S.progress[k] = { ...(S.progress[k] || {}), ...patch[k] };
        }
      }
      if (Array.isArray(patch.mock_scores)) {
        S.progress.mock_scores = patch.mock_scores;
      }
      if (patch.schedule_checks) {
        S.schedule.forEach(d => {
          if (d.date in patch.schedule_checks) d.checked = patch.schedule_checks[d.date];
        });
      }
      try {
        const allSaved = JSON.parse(localStorage.getItem(STATIC_LS_KEY) || "{}");
        allSaved[subjId] = S.progress;
        localStorage.setItem(STATIC_LS_KEY, JSON.stringify(allSaved));
      } catch (e) {
        console.warn("Static save error:", e);
      }
      if (toastMsg) showToast(`${toastMsg} (local)`);
      return;
    }

    const res = await apiPost("/api/progress", { subject: subjId, ...patch });
    if (res.ok) {
      const S = STATE.subjects[subjId];
      S.progress = res.progress;
      if (patch.schedule_checks) {
        S.schedule.forEach(d => {
          if (d.date in patch.schedule_checks) d.checked = patch.schedule_checks[d.date];
        });
      }
      if (toastMsg) showToast(toastMsg);
    }
  }

  const COURSE_REPO_BLOB = "https://github.com/Richard1037/Course-Resources/blob/main";
  const COURSE_REPO_DIR = { am: "advanced-mathematics", la: "linear-algebra" };

  function buildCoursePdfUrl(subjId, relpath) {
    const dir = COURSE_REPO_DIR[subjId] || "linear-algebra";
    const encoded = String(relpath).split("/").map(encodeURIComponent).join("/");
    return `${COURSE_REPO_BLOB}/${dir}/${encoded}`;
  }

  window.openSlidePreview = (subjId, relpath) => {
    if (IS_STATIC) {
      window.open(buildCoursePdfUrl(subjId, relpath), "_blank", "noopener,noreferrer");
      return;
    }
    window.open(`/files/${subjId}/${encodeURI(relpath)}`, "_blank");
  };

  window.openSlideNative = async (subjId, relpath) => {
    if (IS_STATIC) {
      window.open(buildCoursePdfUrl(subjId, relpath), "_blank", "noopener,noreferrer");
      return;
    }
    const res = await apiPost("/api/open-file", { subject: subjId, relpath });
    if (res.ok) showToast("已调用系统默认软件打开");
    else showToast("打开失败：" + (res.error || "未知错误"));
  };

  function secVal(pair) {
    return pair[0] * 100 + pair[1];
  }

  function matchSlidesForDay(subjId, day) {
    const S = STATE.subjects[subjId];
    if (!S || !day) return [];
    if (subjId === "la") {
      const map = new Map(S.slides.map(s => [s.lecture, s]));
      return (day.lectures || []).map(n => map.get(n)).filter(Boolean);
    }
    const matched = [];
    const seen = new Set();
    const refs = day.refs || [];
    refs.forEach(r => {
      if (r === "fallfinal25") {
        (S.past_exams || []).forEach(p => {
          if (!seen.has(p.relpath)) {
            seen.add(p.relpath);
            matched.push({ label: "往年卷", name: p.name, relpath: p.relpath });
          }
        });
        return;
      }
      const m = r.match(/^(\d+)\.(\d+)-(\d+)\.(\d+)$/);
      if (!m) return;
      const rA = Number(m[1]) * 100 + Number(m[2]);
      const rB = Number(m[3]) * 100 + Number(m[4]);
      S.slides.forEach(s => {
        const sA = secVal(s.sec_start);
        const sB = secVal(s.sec_end);
        if (Math.max(rA, sA) <= Math.min(rB, sB) && !seen.has(s.relpath)) {
          seen.add(s.relpath);
          matched.push(s);
        }
      });
    });
    return matched;
  }

  async function getSubjectNotes(subjId) {
    if (NOTES_CACHE[subjId]) return NOTES_CACHE[subjId];
    const data = IS_STATIC
      ? await apiGet(`./data/notes_${subjId}.json`)
      : await apiGet(`/api/notes?subject=${subjId}`);
    NOTES_CACHE[subjId] = data.content || "";
    return NOTES_CACHE[subjId];
  }

  function extractDayProblemIds(subjId, day) {
    const S = STATE?.subjects?.[subjId];
    if (!S || !day?.task) return [];
    const validIds = new Set((S.problems || []).map(p => p.id));
    const found = [];
    const rangeRe = /T(\d+)\s*[–\-~]\s*T?(\d+)/gi;
    let m;
    while ((m = rangeRe.exec(day.task)) !== null) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      if (a <= b && b - a <= 30) {
        for (let i = a; i <= b; i++) {
          const id = `T${i}`;
          if (validIds.has(id) && !found.includes(id)) found.push(id);
        }
      }
    }
    if (found.length === 0) {
      const singleRe = /\bT(\d+)\b/g;
      while ((m = singleRe.exec(day.task)) !== null) {
        const id = `T${m[1]}`;
        if (validIds.has(id) && !found.includes(id)) found.push(id);
      }
    }
    return found;
  }

  function extractDayModules(subjId, day) {
    const task = day?.task || "";
    const mods = new Set();
    let m;
    const modRangeRe = /\bM(\d+)\s*[–\-~]\s*M?(\d+)\b/gi;
    while ((m = modRangeRe.exec(task)) !== null) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      if (a <= b && b <= 6) {
        for (let i = a; i <= b; i++) mods.add(`M${i}`);
      }
    }
    const modSingleRe = /\bM(\d+)\b/g;
    while ((m = modSingleRe.exec(task)) !== null) {
      if (Number(m[1]) <= 6) mods.add(`M${m[1]}`);
    }
    if (subjId === "la" && mods.size === 0) {
      const lecRe = /L(\d+)/g;
      while ((m = lecRe.exec(task)) !== null) {
        const n = Number(m[1]);
        if (n <= 12) mods.add("M1");
        else if (n <= 15) mods.add("M2");
        else if (n <= 19) mods.add("M3");
        else if (n <= 23) mods.add("M4");
        else mods.add("M5");
      }
    }
    if (subjId === "am" && mods.size === 0) {
      const secRe = /\b([1-6])\.(\d+)\b/g;
      while ((m = secRe.exec(task)) !== null) {
        const ch = Number(m[1]);
        const sc = Number(m[2]);
        if (ch === 1 || (ch === 2 && sc <= 6)) mods.add("M1");
        else if ((ch === 2 && sc >= 7) || (ch === 3 && sc <= 4)) mods.add("M2");
        else if (ch === 3 && sc === 5) mods.add("M3");
        else if (ch === 4) mods.add("M4");
        else if (ch === 5) mods.add("M5");
        else if (ch === 6) mods.add("M6");
      }
    }
    const wantChecklist = /防丢分|保温|模拟卷|期末考试|notes_core\.md/i.test(task) || mods.size === 0;
    return { modules: Array.from(mods).sort(), wantChecklist };
  }

  function sliceNotesByModules(md, modules, wantChecklist) {
    if (!md) return { title: "Core Knowledge Summary", markdown: "_暂无提纲内容_" };
    const lines = String(md).replace(/\r\n/g, "\n").split("\n");
    const sections = [];
    let current = null;
    for (const line of lines) {
      if (/^##\s+/.test(line)) {
        if (current) sections.push(current);
        current = { heading: line.replace(/^##\s+/, "").trim(), body: [line] };
      } else if (current) {
        current.body.push(line);
      }
    }
    if (current) sections.push(current);

    const picked = [];
    const matchedNames = [];
    sections.forEach(sec => {
      const modHit = modules.some(mId => new RegExp(`\\b${mId}\\b`).test(sec.heading));
      const isChecklist = /防丢分|附录/.test(sec.heading);
      if (modHit || (wantChecklist && isChecklist)) {
        picked.push(sec.body.join("\n"));
        matchedNames.push(sec.heading.replace(/（.*?）/g, "").trim());
      }
    });

    if (picked.length === 0) {
      return {
        title: "Core Knowledge Summary",
        markdown: sections.slice(0, 2).map(s => s.body.join("\n")).join("\n\n---\n\n"),
      };
    }
    return {
      title: matchedNames.join(" · "),
      markdown: picked.join("\n\n---\n\n"),
    };
  }

  function renderProblemCards(container, S, list, solOpenFlag, onMutate) {
    const pStatus = S.progress.problem_status || {};
    const pNotes = S.progress.problem_notes || {};
    container.innerHTML = list.length ? list.map(p => {
      const st = pStatus[p.id] || "todo";
      const note = pNotes[p.id] || "";
      return `
        <article class="prob-card" data-id="${p.id}">
          <div class="prob-head">
            <div class="prob-title-wrap">
              <span class="prob-id">${p.id}</span>
              <span class="badge muted">${p.module}</span>
              <span class="prob-title">${escapeHtml(p.title)}</span>
            </div>
            <div class="status-group">
              ${[
                ["todo", "未做"],
                ["mastered", "✓ 已掌握"],
                ["review", "↻ 待二刷"],
                ["wrong", "✕ 错题"],
              ].map(([k, lbl]) => `<button class="st-btn ${st === k ? "active" : ""}" data-id="${p.id}" data-st="${k}">${lbl}</button>`).join("")}
            </div>
          </div>
          <div class="prob-statement math-content">${renderMd(p.statement)}</div>
          <div class="prob-footer">
            <button class="btn btn-ghost btn-sm btn-sol-toggle" data-id="${p.id}">${solOpenFlag ? "隐藏解析" : "查看解析"}</button>
            <input type="text" class="prob-note-input" data-id="${p.id}" value="${escapeHtml(note)}" placeholder="记录你的卡点 / 错因（失焦自动保存）…" />
          </div>
          <div class="prob-solution math-content ${solOpenFlag ? "open" : ""}" id="sol-${p.id}">
            ${renderMd(p.solution)}
          </div>
        </article>
      `;
    }).join("") : `<div style="color:var(--text-muted);padding:16px 0">没有符合当前筛选条件的题目。</div>`;

    typesetMath(container);

    container.querySelectorAll(".st-btn").forEach(btn => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.id;
        const st = btn.dataset.st;
        await saveProgress(S.id, { problem_status: { [id]: st } }, `${S.short_name} ${id} 已标记`);
        if (onMutate) onMutate();
      });
    });

    container.querySelectorAll(".btn-sol-toggle").forEach(btn => {
      btn.addEventListener("click", () => {
        const box = container.querySelector(`#sol-${btn.dataset.id}`);
        if (!box) return;
        const open = box.classList.toggle("open");
        btn.textContent = open ? "隐藏解析" : "查看解析";
      });
    });

    container.querySelectorAll(".prob-note-input").forEach(inp => {
      inp.addEventListener("change", async () => {
        await saveProgress(S.id, { problem_notes: { [inp.dataset.id]: inp.value.trim() } }, `${inp.dataset.id} 笔记已保存`);
        if (onMutate) onMutate();
      });
    });
  }

  function buildHashFromState(snap) {
    const tab = snap?.tab || "home";
    if (tab === "home") return "#/home";
    if (tab === "english") return "#/english";
    if (tab === "politics") return "#/politics";
    if (tab === "session") {
      const subj = snap.sessionState?.subjId || snap.subject || "am";
      const dateSlug = String(snap.sessionState?.date || "").replace("/", "-");
      return dateSlug ? `#/${subj}/session/${dateSlug}` : `#/${subj}/overview`;
    }
    return `#/${snap.subject || "am"}/${tab}`;
  }

  function parseHashRoute(hash) {
    const raw = String(hash || "").replace(/^#\/?/, "").trim();
    if (!raw) return { aaNav: true, tab: "home", scrollY: 0 };
    const parts = raw.split("/").filter(Boolean);
    if (parts[0] === "home") return { aaNav: true, tab: "home", scrollY: 0 };
    if (parts[0] === "english") return { aaNav: true, tab: "english", scrollY: 0 };
    if (parts[0] === "politics") return { aaNav: true, tab: "politics", scrollY: 0 };
    const subj = parts[0];
    if (subj === "am" || subj === "la") {
      if (parts[1] === "session" && parts[2]) {
        const dateKey = parts[2].replace("-", "/");
        const sched = STATE?.subjects?.[subj]?.schedule || [];
        const day = sched.find(d => d.date === dateKey) || sched[0];
        if (day) {
          return {
            aaNav: true,
            tab: "session",
            subject: subj,
            selectedDates: { ...selectedDates, [subj]: day.date },
            sessionState: { subjId: subj, date: day.date, notesCollapsed: false, solOpen: false },
            scrollY: 0,
          };
        }
      }
      if (["overview", "daily", "practice", "analytics"].includes(parts[1])) {
        return { aaNav: true, tab: parts[1], subject: subj, scrollY: 0 };
      }
      return { aaNav: true, tab: "overview", subject: subj, scrollY: 0 };
    }
    return { aaNav: true, tab: "home", scrollY: 0 };
  }

  function captureNavSnapshot(scrollOverride) {
    return {
      aaNav: true,
      tab: activeTab,
      subject: activeSubject,
      homeSelectedDate,
      selectedDates: { ...selectedDates },
      scheduleFilter,
      slideFilter,
      pracModFilter: $("#pracModFilter")?.value || "all",
      pracStatusFilter: $("#pracStatusFilter")?.value || "all",
      pracIdFilter: pracIdFilter ? { ...pracIdFilter, ids: [...pracIdFilter.ids] } : null,
      sessionState: sessionState ? { ...sessionState } : null,
      scrollY: scrollOverride !== undefined ? scrollOverride : (window.scrollY || 0),
    };
  }

  function replaceCurrentHistoryState(scrollOverride) {
    if (!STATE || isRestoringNav) return;
    const snap = captureNavSnapshot(scrollOverride);
    const hash = buildHashFromState(snap);
    try {
      history.replaceState(snap, "", hash);
    } catch {}
  }

  function pushCurrentHistoryState(scrollOverride = 0) {
    if (!STATE || isRestoringNav) return;
    const snap = captureNavSnapshot(scrollOverride);
    const hash = buildHashFromState(snap);
    try {
      if (window.location.hash === hash) {
        history.replaceState(snap, "", hash);
      } else {
        history.pushState(snap, "", hash);
      }
    } catch {}
  }

  async function restoreNavSnapshot(snap) {
    isRestoringNav = true;
    try {
      activeSubject = snap.subject || activeSubject;
      localStorage.setItem("fc26_subject", activeSubject);
      homeSelectedDate = snap.homeSelectedDate ?? homeSelectedDate;
      if (snap.selectedDates) {
        selectedDates.am = snap.selectedDates.am;
        selectedDates.la = snap.selectedDates.la;
      }
      scheduleFilter = snap.scheduleFilter || "all";
      slideFilter = snap.slideFilter || "all";
      pracIdFilter = snap.pracIdFilter ? { ...snap.pracIdFilter, ids: [...snap.pracIdFilter.ids] } : null;
      sessionState = snap.sessionState ? { ...snap.sessionState } : null;

      $$("#scheduleFilters .chip").forEach(ch => ch.classList.toggle("active", ch.dataset.filter === scheduleFilter));
      renderPracticeModuleOptions();
      if ($("#pracModFilter")) {
        const modVal = snap.pracModFilter || "all";
        $("#pracModFilter").value = Array.from($("#pracModFilter").options).some(o => o.value === modVal) ? modVal : "all";
      }
      if ($("#pracStatusFilter")) {
        $("#pracStatusFilter").value = snap.pracStatusFilter || "all";
      }

      switchTab(snap.tab || "home", { recordHistory: false });
      renderAll();
      if (snap.tab === "session" && sessionState) {
        await renderStudySession();
      }
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          window.scrollTo(0, snap.scrollY || 0);
        });
      });
    } finally {
      isRestoringNav = false;
    }
  }

  window.openStudySession = async (subjId, dateKey) => {
    replaceCurrentHistoryState();
    activeSubject = subjId;
    localStorage.setItem("fc26_subject", subjId);
    selectedDates[subjId] = dateKey;
    sessionState = { subjId, date: dateKey, notesCollapsed: false, solOpen: false };
    switchTab("session", { recordHistory: false });
    renderAll();
    await renderStudySession();
    window.scrollTo(0, 0);
    pushCurrentHistoryState(0);
  };

  window.toggleSessionCheck = async (subjId, dateKey, nextVal) => {
    await saveProgress(subjId, { schedule_checks: { [dateKey]: nextVal } }, `${enName(subjId)} ${dateKey} ${nextVal ? "checked" : "unchecked"}`);
    renderAll();
    await renderStudySession();
  };

  async function renderStudySession() {
    if (!sessionState || !STATE) return;
    const { subjId, date } = sessionState;
    const S = STATE.subjects[subjId];
    const day = S.schedule.find(d => d.date === date) || S.schedule[0];
    if (!day) return;

    const meta = SUBJ_EN[subjId];
    const matchedSlides = matchSlidesForDay(subjId, day);
    const slideBtns = matchedSlides.map(s =>
      `<button type="button" class="btn btn-ghost btn-xs" onclick="openSlidePreview('${subjId}', '${s.relpath}')">📄 ${escapeHtml(s.label)}</button>`
    ).join("");

    const hdr = $("#sessionHeader");
    hdr.innerHTML = `
      <div class="session-bar">
        <div class="session-bar-left">
          <span class="badge p${day.phase}">PHASE 0${day.phase}</span>
          <strong>${meta.name} · ${day.date} (${day.weekday})</strong>
          <span style="font-size:12.5px;color:var(--text-muted)">${escapeHtml(day.budget)}</span>
        </div>
        <button type="button" class="btn ${day.checked ? "btn-ok" : "btn-primary"} btn-sm" onclick="toggleSessionCheck('${subjId}', '${day.date}', ${!day.checked})">
          ${day.checked ? "✓ Completed (Undo)" : "Mark Session Complete"}
        </button>
      </div>
      <div class="session-task-box math-content">${renderMd(day.task)}</div>
      <div class="session-slides">${slideBtns || `<span style="font-size:12px;color:var(--text-muted)">Materials: ${escapeHtml(day.materials)}</span>`}</div>
    `;
    typesetMath(hdr);

    const { modules, wantChecklist } = extractDayModules(subjId, day);
    const notesEl = $("#sessionNotesBody");
    notesEl.classList.toggle("collapsed", Boolean(sessionState.notesCollapsed));
    if ($("#btnToggleSessionNotes")) {
      $("#btnToggleSessionNotes").textContent = sessionState.notesCollapsed ? "Expand Summary" : "Collapse Summary";
    }
    notesEl.innerHTML = "Loading…";
    const fullMd = await getSubjectNotes(subjId);
    const sliced = sliceNotesByModules(fullMd, modules, wantChecklist);
    $("#sessionNotesTitle").textContent = `Core Knowledge · ${sliced.title}`;
    $("#sessionNotesSub").textContent = modules.length
      ? `Auto-matched from notes_core.md (${modules.join(", ")})`
      : "Exam checklist & key reminders from notes_core.md";
    notesEl.innerHTML = renderMd(sliced.markdown);
    typesetMath(notesEl);

    const pIds = extractDayProblemIds(subjId, day);
    const pStatus = S.progress.problem_status || {};
    const probContainer = $("#sessionProblemsList");
    const toggleAllBtn = $("#btnSessionToggleAllSol");

    if (pIds.length > 0) {
      const list = S.problems.filter(p => pIds.includes(p.id));
      $("#sessionProbTitle").textContent = `Assigned Practice (${pIds[0]}${pIds.length > 1 ? `–${pIds[pIds.length - 1]}` : ""})`;
      $("#sessionProbSub").textContent = `${list.length} problems scheduled for ${day.date} · Mark mastery & notes directly`;
      if (toggleAllBtn) toggleAllBtn.style.display = "";
      renderProblemCards(probContainer, S, list, sessionState.solOpen, () => {
        renderKPIs();
        renderHome();
        renderAnalytics();
        renderStudySession();
      });
    } else if (/错题/.test(day.task)) {
      const weaks = S.problems.filter(p => ["wrong", "review"].includes(pStatus[p.id]));
      $("#sessionProbTitle").textContent = `Error & Review Queue (${weaks.length})`;
      $("#sessionProbSub").textContent = "All problems marked as Error Log or Review";
      if (toggleAllBtn) toggleAllBtn.style.display = weaks.length ? "" : "none";
      if (weaks.length) {
        renderProblemCards(probContainer, S, weaks, sessionState.solOpen, () => {
          renderKPIs();
          renderHome();
          renderAnalytics();
          renderStudySession();
        });
      } else {
        probContainer.innerHTML = `
          <div class="session-empty-cta">
            <span>No problems currently marked as Error or Review — great job!</span>
            <button type="button" class="btn btn-ghost btn-sm" onclick="enterSubject('${subjId}', 'practice')">Browse All Problems →</button>
          </div>
        `;
      }
    } else {
      $("#sessionProbTitle").textContent = "Practice Workbench";
      $("#sessionProbSub").textContent = "No fixed diagnostic problem range assigned for this session";
      if (toggleAllBtn) toggleAllBtn.style.display = "none";
      probContainer.innerHTML = `
        <div class="session-empty-cta">
          <span>Self-study / mock prep session — review the knowledge summary above or open the full bank if needed.</span>
          <button type="button" class="btn btn-ghost btn-sm" onclick="enterSubject('${subjId}', 'practice')">Open Full Problem Bank →</button>
        </div>
      `;
    }
  }

  const SUBJ_EN = {
    am: { name: "Calculus I", short: "Calculus I", formula: "∫ f(x) dx" },
    la: { name: "Linear Algebra I", short: "Linear Algebra I", formula: "Av = λv" },
    english: { name: "Academic English", short: "English II", formula: "WordPulse" },
    politics: { name: "Politics", short: "Politics", formula: "Outline" },
  };
  const enName = (k) => SUBJ_EN[k]?.name || k;

  /* ========== Countdown & Exam Strip ========== */
  function renderCountdown() {
    if (!STATE) return;
    const now = Date.now();
    let targetExam = null;
    if (activeTab === "home") {
      targetExam = STATE.exams.find(e => new Date(e.date.replace(" ", "T") + ":00+08:00").getTime() > now) || STATE.exams[0];
    } else if (activeTab === "english") {
      targetExam = STATE.exams.find(e => e.subject === "english");
    } else if (activeTab === "politics") {
      targetExam = STATE.exams.find(e => e.subject === "politics");
    } else {
      targetExam = curSubj().exam;
    }
    if (!targetExam) return;

    const label = enName(targetExam.subject || activeSubject);
    const target = new Date(targetExam.date.replace(" ", "T") + ":00+08:00").getTime();
    const diff = target - now;
    if (diff <= 0) {
      $("#countdownText").textContent = `${label} · IN PROGRESS`;
      return;
    }
    const days = Math.floor(diff / 86400000);
    const hrs = Math.floor((diff % 86400000) / 3600000);
    const pad = (n) => String(n).padStart(2, "0");
    $("#countdownText").textContent = `NEXT EXAM · ${label} · ${days}D ${pad(hrs)}H`;
  }

  function renderGlobalExamStrip() {
    if (!STATE) return;
    const now = Date.now();
    const el = $("#globalExamStrip");
    if (!el) return;

    let highlightKey = activeSubject;
    if (activeTab === "english") highlightKey = "english";
    else if (activeTab === "politics") highlightKey = "politics";

    el.innerHTML = STATE.exams.map(ex => {
      const t = new Date(ex.date.replace(" ", "T") + ":00+08:00").getTime();
      const d = Math.ceil((t - now) / 86400000);
      const badge = d > 0 ? `${d}d left` : (d === 0 ? "Today" : "Done");
      const isPrimary = ex.subject === highlightKey;
      const title = enName(ex.subject);
      const shortDate = ex.date.replace(/^\d{4}-/, "").replace("-", "/");
      return `
        <div class="exam-chip ${isPrimary ? "primary" : ""}" data-exam-subj="${ex.subject}" title="Switch to ${escapeHtml(title)}">
          <div class="exam-top">
            <span class="ename">${escapeHtml(title)}</span>
            <span class="edays">${badge}</span>
          </div>
          <div class="exam-bottom">
            ${isPrimary ? `<span class="active-pill">ACTIVE</span>` : `<span></span>`}
            <span class="emeta">${shortDate} · ${ex.room}</span>
          </div>
        </div>
      `;
    }).join("");

    el.querySelectorAll(".exam-chip").forEach(chip => {
      chip.addEventListener("click", () => selectExamCard(chip.dataset.examSubj));
    });
  }

  window.selectExamCard = (subjKey) => {
    if (subjKey === "english") {
      switchTab("english");
      return;
    }
    if (subjKey === "politics") {
      switchTab("politics");
      return;
    }
    if (subjKey === "am" || subjKey === "la") {
      if (subjKey === activeSubject && !["home", "english", "politics", "session"].includes(activeTab)) return;
      replaceCurrentHistoryState();
      activeSubject = subjKey;
      localStorage.setItem("fc26_subject", subjKey);
      if (["home", "english", "politics", "session"].includes(activeTab)) {
        switchTab("overview", { recordHistory: false });
      }
      renderAll();
      window.scrollTo(0, 0);
      pushCurrentHistoryState(0);
    }
  };

  /* ========== Home: Global Overview ========== */
  function getAllDatesUnion() {
    const map = new Map();
    ["am", "la"].forEach(sid => {
      STATE.subjects[sid].schedule.forEach(d => {
        if (!map.has(d.date)) {
          map.set(d.date, { date: d.date, iso: d.iso, weekday: d.weekday });
        }
      });
    });
    return Array.from(map.values()).sort((a, b) => a.iso.localeCompare(b.iso));
  }

  function renderHome() {
    const allDates = getAllDatesUnion();
    if (!homeSelectedDate) {
      const match = allDates.find(d => d.date === STATE.today);
      homeSelectedDate = match ? match.date : (allDates[0]?.date || "12/11");
    }

    const sel = $("#homeDaySelector");
    if (sel) {
      sel.innerHTML = allDates.map(d =>
        `<option value="${d.date}" ${d.date === homeSelectedDate ? "selected" : ""}>${d.date} (${d.weekday})${d.date === STATE.today ? " · Today" : ""}</option>`
      ).join("");
    }

    const dualHtml = ["am", "la"].map(sid => {
      const S = STATE.subjects[sid];
      const meta = SUBJ_EN[sid];
      const day = S.schedule.find(d => d.date === homeSelectedDate);
      if (!day) {
        return `
          <article class="dual-card">
            <div class="dual-card-head">
              <div class="dual-card-title">${meta.name}</div>
              <span class="badge muted">No Schedule</span>
            </div>
            <div class="dual-main">
              <div class="dual-card-body" style="color:var(--text-muted)">No active session scheduled on ${homeSelectedDate}. Focus on your primary exam subjects.</div>
              <div class="formula-box">${meta.formula}</div>
            </div>
            <div class="dual-card-actions">
              <button type="button" class="cta-full cta-primary" onclick="enterSubject('${sid}', 'overview')">Open ${meta.short} Workbench →</button>
            </div>
          </article>
        `;
      }
      const matched = matchSlidesForDay(sid, day).slice(0, 4);
      const slideBtns = matched.map(s =>
        `<button type="button" class="btn btn-ghost btn-xs" onclick="event.stopPropagation(); openSlidePreview('${sid}', '${s.relpath}')">${escapeHtml(s.label)}</button>`
      ).join("");

      return `
        <article class="dual-card clickable" onclick="openStudySession('${sid}', '${day.date}')">
          <div class="dual-card-head">
            <div>
              <span class="dual-card-title">${meta.name}</span>
              <span class="dual-card-budget">· ${escapeHtml(day.budget)}</span>
            </div>
            <span class="badge p${day.phase}">PHASE 0${day.phase}</span>
          </div>
          <div class="dual-main">
            <div class="dual-card-body math-content">${renderMd(day.task)}</div>
            <div class="formula-box">${meta.formula}</div>
          </div>
          <div class="dual-card-slides">${slideBtns || `<span style="font-size:12px;color:var(--text-muted)">Materials: ${escapeHtml(day.materials)}</span>`}</div>
          <div class="dual-card-actions">
            <button type="button" class="cta-full ${day.checked ? "cta-ok" : "cta-primary"}" onclick="event.stopPropagation(); toggleHomeCheck('${sid}', '${day.date}', ${!day.checked})">
              ${day.checked ? "✓ Completed (Click to Undo)" : "Mark Session Complete →"}
            </button>
            <button type="button" class="dual-sub-link" onclick="event.stopPropagation(); enterSubject('${sid}', 'overview')">Open ${meta.short} Workbench →</button>
          </div>
        </article>
      `;
    }).join("");

    const dualEl = $("#dualFocusGrid");
    dualEl.innerHTML = dualHtml;
    typesetMath(dualEl);

    const kpiCards = ["am", "la"].map(sid => {
      const S = STATE.subjects[sid];
      const meta = SUBJ_EN[sid];
      const totalD = S.schedule.length;
      const doneD = S.schedule.filter(d => d.checked).length;
      const totalP = S.problems.length;
      const pSt = S.progress.problem_status || {};
      const mast = S.problems.filter(p => pSt[p.id] === "mastered").length;
      const weak = S.problems.filter(p => ["wrong", "review"].includes(pSt[p.id])).length;
      const pct = totalD ? Math.round((doneD / totalD) * 100) : 0;
      const fillCls = sid === "am" ? "accent" : "ok";
      return `
        <div class="kpi-card clickable" onclick="enterSubject('${sid}', 'daily')">
          <div class="kpi-label">${meta.name} · Check-in</div>
          <div class="kpi-val">${doneD} / ${totalD}</div>
          <div class="kpi-bar"><div class="kpi-fill ${fillCls}" style="width:${pct}%"></div></div>
          <div class="kpi-hint">${mast}/${totalP} mastered · ${weak} review · Target ${S.target_score}</div>
        </div>
      `;
    }).join("");

    const engCard = `
      <div class="kpi-card clickable" onclick="switchTab('english')">
        <div class="kpi-label">Academic English · WordPulse</div>
        <div class="kpi-val">12/29</div>
        <div class="kpi-bar"><div class="kpi-fill ink" style="width:65%"></div></div>
        <div class="kpi-hint">08:00 Room 1102 · Open embedded trainer →</div>
      </div>
    `;

    $("#homeKpiGrid").innerHTML = kpiCards + engCard;
  }

  window.toggleHomeCheck = async (sid, dateKey, nextVal) => {
    await saveProgress(sid, { schedule_checks: { [dateKey]: nextVal } }, `${enName(sid)} ${dateKey} ${nextVal ? "checked" : "unchecked"}`);
    renderAll();
  };

  window.enterSubject = (sid, tabName) => {
    replaceCurrentHistoryState();
    activeSubject = sid;
    localStorage.setItem("fc26_subject", sid);
    switchTab(tabName || "overview", { recordHistory: false });
    renderAll();
    window.scrollTo(0, 0);
    pushCurrentHistoryState(0);
  };

  /* ========== Subject Views ========== */

  function renderKPIs() {
    const S = curSubj();
    const totalDays = S.schedule.length;
    const doneDays = S.schedule.filter(d => d.checked).length;
    const totalProbs = S.problems.length;
    const pStatus = S.progress.problem_status || {};
    const mastered = S.problems.filter(p => pStatus[p.id] === "mastered").length;
    const weakCount = S.problems.filter(p => ["wrong", "review"].includes(pStatus[p.id])).length;

    if ($("#navDailyPill")) $("#navDailyPill").textContent = `${doneDays}/${totalDays}`;
    if ($("#navPracPill")) $("#navPracPill").textContent = `${mastered}/${totalProbs}`;

    const dayPct = totalDays ? Math.round((doneDays / totalDays) * 100) : 0;
    const pracPct = totalProbs ? Math.round((mastered / totalProbs) * 100) : 0;
    const mockPct = Math.round((S.mocks.length / 3) * 100);
    const subjEn = enName(activeSubject);

    $("#kpiGrid").innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label">${subjEn} · Study Days</div>
        <div class="kpi-val">${doneDays} / ${totalDays}</div>
        <div class="kpi-bar"><div class="kpi-fill accent" style="width:${dayPct}%"></div></div>
        <div class="kpi-hint">${dayPct}% completed · Synced with study_schedule.md</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Concept &amp; Problem Mastery</div>
        <div class="kpi-val">${pracPct}%</div>
        <div class="kpi-bar"><div class="kpi-fill ok" style="width:${pracPct}%"></div></div>
        <div class="kpi-hint">${mastered} / ${totalProbs} mastered · ${weakCount} review/errors</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Sprint Mock Exams</div>
        <div class="kpi-val">${S.mocks.length} / 3</div>
        <div class="kpi-bar"><div class="kpi-fill ink" style="width:${mockPct}%"></div></div>
        <div class="kpi-hint">Target score: ${S.target_score}</div>
      </div>
    `;
  }

  function renderDaySelector() {
    const S = curSubj();
    const sel = $("#daySelector");
    if (!selectedDates[activeSubject]) {
      const match = S.schedule.find(d => d.date === STATE.today);
      selectedDates[activeSubject] = match ? match.date : (S.schedule[0]?.date || "");
    }
    const curDate = selectedDates[activeSubject];
    sel.innerHTML = S.schedule.map(d =>
      `<option value="${d.date}" ${d.date === curDate ? "selected" : ""}>${d.date} (${d.weekday}) ${d.checked ? "✓" : ""}</option>`
    ).join("");
  }

  function renderTodayFocus() {
    const S = curSubj();
    const curDate = selectedDates[activeSubject];
    const day = S.schedule.find(d => d.date === curDate) || S.schedule[0];
    if (!day) return;

    const pLabels = activeSubject === "am"
      ? { 1: "阶段一 · 新课收尾与主干摸底 (1–1.5h)", 2: "阶段二 · 专题补强与 M6/真题 (3–4h)", 3: "阶段三 · 早08:00限时模考冲刺 (3–4h)" }
      : { 1: "阶段一 · 新课与主干摸底 (1–1.5h)", 2: "阶段二 · 让路高数/英语保手感 (20–30m)", 3: "阶段三 · 全天高代冲刺 (6–8h)" };

    const badge = $("#todayPhaseBadge");
    badge.className = `badge p${day.phase}`;
    badge.textContent = pLabels[day.phase] || "复习日程";

    $("#todayTitle").textContent = `${S.short_name} · ${day.date}（${day.weekday}）任务聚焦 ${day.date === STATE.today ? "· 今日" : ""}`;
    const bodyEl = $("#todayBody");
    bodyEl.innerHTML = renderMd(day.task) + `<div style="margin-top:8px;font-size:12.5px;color:var(--text-muted)">对应材料：${escapeHtml(day.materials)}</div>`;
    typesetMath(bodyEl);

    const matched = matchSlidesForDay(activeSubject, day);
    $("#todaySlides").innerHTML = matched.length
      ? matched.map(s => `
          <button class="btn btn-ghost btn-sm" onclick="openSlidePreview('${activeSubject}', '${s.relpath}')">📄 预览 ${escapeHtml(s.label)} 课件</button>
          <button class="btn btn-ghost btn-xs" onclick="openSlideNative('${activeSubject}', '${s.relpath}')" title="用系统默认软件打开">↗</button>
        `).join("")
      : `<span style="font-size:12.5px;color:var(--text-muted)">当日无特定关联课件，可打开左侧「核心提纲速查」复习。</span>`;

    const btn = $("#btnToggleToday");
    btn.textContent = day.checked ? "✓ 已完成当日打卡（点击取消）" : "标记当日已完成";
    btn.className = day.checked ? "btn btn-ok" : "btn btn-primary";
    const actWrap = $(".focus-actions");
    if (actWrap) {
      let openBtn = $("#btnOpenSessionFromFocus");
      if (!openBtn) {
        openBtn = document.createElement("button");
        openBtn.id = "btnOpenSessionFromFocus";
        openBtn.type = "button";
        openBtn.className = "btn btn-ghost";
        actWrap.appendChild(openBtn);
      }
      openBtn.textContent = "进入当日复习与刷题 →";
      openBtn.onclick = () => openStudySession(activeSubject, day.date);
    }
  }

  function renderTimeline() {
    const S = curSubj();
    const curDate = selectedDates[activeSubject];
    const examDates = new Map(STATE.exams.map(e => [e.short, e.name]));

    if (activeSubject === "am") {
      $("#timelineTitle").textContent = "高等数学Ⅰ · 三阶段作战时间轴（12/11 – 12/28）";
      $("#timelineLegend").innerHTML = `
        <span class="leg p1"><i></i>阶段一 1–1.5h (12/11–12/17)</span>
        <span class="leg p2"><i></i>阶段二 3–4h 专题/M6 (12/18–12/23)</span>
        <span class="leg p3"><i></i>阶段三 08:00模考冲刺 (12/24–12/28)</span>
      `;
    } else {
      $("#timelineTitle").textContent = "高等代数Ⅰ · 三阶段作战时间轴（12/08 – 01/04）";
      $("#timelineLegend").innerHTML = `
        <span class="leg p1"><i></i>阶段一 1–1.5h (12/08–12/17)</span>
        <span class="leg p2"><i></i>阶段二 让路高数/英语 20–30m (12/18起)</span>
        <span class="leg p3"><i></i>阶段三 全天冲刺 6–8h (12/31–01/04)</span>
      `;
    }

    $("#timelineGrid").innerHTML = S.schedule.map(d => {
      const ex = examDates.get(d.date);
      const plain = d.task.replace(/\*\*|`|\$|<br>/g, " ").replace(/\s+/g, " ").trim();
      return `
        <div class="tday p${d.phase} ${d.checked ? "done" : ""} ${d.date === curDate ? "selected" : ""}" data-date="${d.date}">
          <div class="tday-top">
            <span>${d.date} <span class="tday-wk">${d.weekday}</span></span>
            <span>${d.checked ? "✅" : (d.date === STATE.today ? "🔥" : "")}</span>
          </div>
          <div class="tday-snippet">${escapeHtml(plain)}</div>
          ${ex ? `<div class="tday-exam">📌 ${ex}</div>` : ""}
        </div>
      `;
    }).join("");

    $$("#timelineGrid .tday").forEach(el => {
      el.addEventListener("click", () => {
        selectedDates[activeSubject] = el.dataset.date;
        renderDaySelector();
        renderTodayFocus();
        renderTimeline();
        replaceCurrentHistoryState();
      });
    });
  }

  function renderScheduleTable() {
    const S = curSubj();
    $("#dailyTableTitle").textContent = `${S.name} · 每日打卡清单`;
    const rows = S.schedule.filter(d => {
      if (scheduleFilter === "p1") return d.phase === 1;
      if (scheduleFilter === "p2") return d.phase === 2;
      if (scheduleFilter === "p3") return d.phase === 3;
      if (scheduleFilter === "todo") return !d.checked;
      return true;
    });

    const tbody = $("#scheduleTableBody");
    tbody.innerHTML = rows.map(d => {
      const links = matchSlidesForDay(activeSubject, d).slice(0, 4).map(s =>
        `<button class="btn btn-ghost btn-xs" onclick="event.stopPropagation(); openSlidePreview('${activeSubject}', '${s.relpath}')">${escapeHtml(s.label)}</button>`
      ).join(" ");
      return `
        <tr class="${d.checked ? "done-row " : ""}clickable-row" onclick="openStudySession('${activeSubject}', '${d.date}')">
          <td onclick="event.stopPropagation()"><input type="checkbox" class="chk-box" data-date="${d.date}" ${d.checked ? "checked" : ""}></td>
          <td><strong>${d.date}</strong><br><span style="font-size:12px;color:var(--text-muted)">${d.weekday}</span></td>
          <td><span class="badge p${d.phase}">阶段${d.phase}</span><br><span style="font-size:11.5px;color:var(--text-muted)">${d.budget}</span></td>
          <td class="math-cell">${renderMd(d.task)}</td>
          <td>${links || '<span style="font-size:12px;color:var(--text-muted)">—</span>'}</td>
        </tr>
      `;
    }).join("");

    typesetMath(tbody);

    tbody.querySelectorAll(".chk-box").forEach(cb => {
      cb.addEventListener("change", async () => {
        const dt = cb.dataset.date;
        await saveProgress(activeSubject, { schedule_checks: { [dt]: cb.checked } }, `${S.short_name} ${dt} 已同步保存`);
        renderAll();
      });
    });
  }

  function renderSlideFilterChips() {
    const S = curSubj();
    const validIds = ["all", ...S.modules.map(m => m.id)];
    if (!validIds.includes(slideFilter)) slideFilter = "all";

    const bar = $("#slideFilters");
    bar.innerHTML = `<button class="chip ${slideFilter === "all" ? "active" : ""}" data-mod="all">全部模块</button>` +
      S.modules.map(m => `<button class="chip ${slideFilter === m.id ? "active" : ""}" data-mod="${m.id}">${m.id} (${m.lectures})</button>`).join("");

    bar.querySelectorAll(".chip").forEach(ch => {
      ch.addEventListener("click", () => {
        slideFilter = ch.dataset.mod;
        renderSlides();
        replaceCurrentHistoryState();
      });
    });
  }

  function renderSlides() {
    const S = curSubj();
    $("#slidesLibTitle").textContent = `${S.name} · 课件与模拟卷资料库（已收录 ${S.slides.length} 份）`;
    renderSlideFilterChips();

    const list = S.slides.filter(s => slideFilter === "all" || s.module === slideFilter);
    $("#slidesGrid").innerHTML = list.length
      ? list.map(s => `
          <div class="slide-item">
            <div class="slide-item-head">
              <span>${escapeHtml(s.label)} · ${escapeHtml(s.name)}</span>
              <span class="badge muted">${s.module}</span>
            </div>
            <div class="slide-item-actions">
              <button class="btn btn-primary btn-xs" onclick="openSlidePreview('${activeSubject}', '${s.relpath}')">浏览器预览</button>
              <button class="btn btn-ghost btn-xs" onclick="openSlideNative('${activeSubject}', '${s.relpath}')">默认软件打开</button>
            </div>
          </div>
        `).join("")
      : `<div style="font-size:13px;color:var(--text-muted);padding:8px 0">该模块暂无新课件（后续将新课件放入对应章节目录并刷新页面即可自动识别）。</div>`;

    const mockHtml = S.mocks.length
      ? S.mocks.map(f => `<div style="margin:4px 0"><button class="btn btn-ghost btn-xs" onclick="openSlidePreview('${activeSubject}', '${f.relpath}')">📝 ${escapeHtml(f.name)}</button></div>`).join("")
      : `<span style="color:var(--text-muted)">阶段一诊断完成后，将按薄弱点定向命制 3 套模拟卷并自动出现在此处（<code>mocks/</code>）。</span>`;

    const pastHtml = (S.past_exams || []).length
      ? `<div class="res-box"><h4>📜 历年真题参考（仅供节奏参考）</h4>${S.past_exams.map(f =>
          `<div style="margin:4px 0"><button class="btn btn-ghost btn-xs" onclick="openSlidePreview('${activeSubject}', '${f.relpath}')">📄 ${escapeHtml(f.name)}</button></div>`
        ).join("")}</div>`
      : "";

    $("#extraResources").innerHTML = `<div class="res-box"><h4>🎯 冲刺全真模拟卷（mocks/）</h4>${mockHtml}</div>${pastHtml}`;
  }

  function renderPracticeModuleOptions() {
    const S = curSubj();
    const sel = $("#pracModFilter");
    const prev = sel.value || "all";
    sel.innerHTML = `<option value="all">全部模块</option>` +
      S.modules.map(m => `<option value="${m.id}">${m.id} · ${m.name}</option>`).join("");
    sel.value = Array.from(sel.options).some(o => o.value === prev) ? prev : "all";
  }

  function renderProblems() {
    const S = curSubj();
    $("#practiceTitle").textContent = `${S.name} · 刷题与诊断工作台`;
    renderPracticeModuleOptions();

    const modF = $("#pracModFilter").value;
    const stF = $("#pracStatusFilter").value;
    const pStatus = S.progress.problem_status || {};
    const pNotes = S.progress.problem_notes || {};

    const hasSubset = pracIdFilter && pracIdFilter.subjId === activeSubject && Array.isArray(pracIdFilter.ids) && pracIdFilter.ids.length > 0;
    const bannerEl = $("#pracSubsetBanner");
    if (bannerEl) {
      if (hasSubset) {
        bannerEl.style.display = "flex";
        bannerEl.innerHTML = `
          <span>Focused on ${escapeHtml(pracIdFilter.label)} (${pracIdFilter.ids.length} problems)</span>
          <button type="button" class="btn btn-ghost btn-xs" onclick="clearPracSubset()">Show All Problems</button>
        `;
      } else {
        bannerEl.style.display = "none";
        bannerEl.innerHTML = "";
      }
    }

    const filtered = S.problems.filter(p => {
      const st = pStatus[p.id] || "todo";
      if (hasSubset && !pracIdFilter.ids.includes(p.id)) return false;
      if (modF !== "all" && p.module !== modF) return false;
      if (stF !== "all" && st !== stF) return false;
      return true;
    });

    const mastered = S.problems.filter(p => pStatus[p.id] === "mastered").length;
    const wrong = S.problems.filter(p => pStatus[p.id] === "wrong").length;
    const review = S.problems.filter(p => pStatus[p.id] === "review").length;
    $("#practiceSummary").textContent = `当前显示 ${filtered.length} / ${S.problems.length} 题 · 已掌握 ${mastered} · 待二刷 ${review} · 错题 ${wrong}`;

    const container = $("#problemsList");
    renderProblemCards(container, S, filtered, allSolOpen, () => {
      renderKPIs();
      renderProblems();
      renderAnalytics();
      renderHome();
    });
  }

  function renderTrendSVG() {
    const S = curSubj();
    const mocks = S.progress.mock_scores || [];
    const goals = S.goal_lines || [85, 90];
    const W = 420, H = 175, padL = 36, padR = 18, padT = 18, padB = 28;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const yOf = (score) => padT + plotH * (1 - Math.max(0, Math.min(100, score)) / 100);
    const xOf = (i) => padL + (mocks.length > 1 ? (plotW * i) / (mocks.length - 1) : plotW / 2);

    const gridLevels = Array.from(new Set([60, 80, ...goals, 100])).sort((a, b) => a - b);
    let grid = "";
    gridLevels.forEach(v => {
      const y = yOf(v);
      const isGoal = goals.includes(v);
      grid += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${isGoal ? "var(--ok)" : "var(--border)"}" stroke-dasharray="${isGoal ? "4 3" : ""}" stroke-width="1"/>`;
      grid += `<text x="${padL - 6}" y="${y}" text-anchor="end" dominant-baseline="middle" fill="${isGoal ? "var(--ok)" : "var(--text-muted)"}" font-size="10.5">${v}</text>`;
    });

    const validPts = [];
    let xLabels = "";
    mocks.forEach((m, i) => {
      const x = xOf(i);
      xLabels += `<text x="${x}" y="${H - 8}" text-anchor="middle" fill="var(--text-muted)" font-size="11">${m.id} (${m.date})</text>`;
      if (m.score !== null && m.score !== "" && !isNaN(Number(m.score))) {
        validPts.push({ x, y: yOf(Number(m.score)), val: Number(m.score) });
      }
    });

    const path = validPts.length >= 2
      ? `<polyline points="${validPts.map(p => `${p.x},${p.y}`).join(" ")}" fill="none" stroke="var(--accent)" stroke-width="2.5"/>`
      : "";
    const circles = validPts.map(p => `
      <circle cx="${p.x}" cy="${p.y}" r="5" fill="var(--accent)"/>
      <text x="${p.x}" y="${p.y - 10}" text-anchor="middle" fill="var(--text)" font-size="11.5" font-weight="700">${p.val}</text>
    `).join("");

    const emptyHint = validPts.length === 0
      ? `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="var(--text-muted)" font-size="12">录入模拟卷成绩后自动绘制趋势图</text>`
      : "";

    $("#trendBox").innerHTML = `
      <svg width="100%" viewBox="0 0 ${W} ${H}" style="max-height:190px">
        ${grid}${path}${circles}${xLabels}${emptyHint}
      </svg>
    `;
  }

  function renderAnalytics() {
    const S = curSubj();
    $("#analyticsMockTitle").textContent = `${S.name} · 冲刺模拟卷成绩趋势（目标 ${S.target_score}）`;
    const pStatus = S.progress.problem_status || {};

    renderTrendSVG();
    const mocks = S.progress.mock_scores || [];
    $("#mockInputs").innerHTML = mocks.map((m, idx) => `
      <div class="mock-box">
        <div><strong>${m.id}</strong> · ${m.date}</div>
        <input type="number" min="0" max="100" step="0.5" placeholder="得分 / 100" data-idx="${idx}" value="${m.score ?? ""}" />
      </div>
    `).join("");

    $$("#mockInputs input").forEach(inp => {
      inp.addEventListener("change", async () => {
        const idx = Number(inp.dataset.idx);
        const v = inp.value === "" ? null : Math.max(0, Math.min(100, Number(inp.value)));
        S.progress.mock_scores[idx].score = v;
        renderTrendSVG();
        await saveProgress(activeSubject, { mock_scores: S.progress.mock_scores }, "模拟卷成绩已保存");
      });
    });

    const pNotes = S.progress.problem_notes || {};
    const weaks = S.problems.filter(p => ["wrong", "review"].includes(pStatus[p.id]));
    $("#weakPointsList").innerHTML = weaks.length
      ? weaks.map(p => {
          const isWrong = pStatus[p.id] === "wrong";
          return `
            <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid var(--border);gap:10px;flex-wrap:wrap">
              <div>
                <span class="badge ${isWrong ? "danger" : "warn"}">${isWrong ? "错题" : "待二刷"}</span>
                <strong>${p.id} · ${escapeHtml(p.title)}</strong>
                <span class="badge muted">${p.module}</span>
                ${pNotes[p.id] ? `<div style="font-size:12.5px;color:var(--text-muted);margin-top:2px">笔记：${escapeHtml(pNotes[p.id])}</div>` : ""}
              </div>
              <button class="btn btn-ghost btn-xs" onclick="jumpToProblem('${p.id}')">去工作台重做 →</button>
            </div>
          `;
        }).join("")
      : `<div style="color:var(--text-muted);font-size:13.5px;padding:6px 0">目前暂无标记为「错题」或「待二刷」的题目。做完 Stage 1 题目后在这里会自动汇集薄弱点！</div>`;
  }

  window.jumpToProblem = (pid) => {
    replaceCurrentHistoryState();
    pracIdFilter = null;
    switchTab("practice", { recordHistory: false });
    $("#pracModFilter").value = "all";
    $("#pracStatusFilter").value = "all";
    renderProblems();
    pushCurrentHistoryState(0);
    setTimeout(() => {
      const card = document.querySelector(`.prob-card[data-id="${pid}"]`);
      if (card) {
        card.scrollIntoView({ behavior: "smooth", block: "center" });
        card.classList.add("prob-flash");
      }
    }, 60);
  };

  /* ========== Tabs, Sidebar, Theme, Drawer ========== */
  function updateTopHeader() {
    const S = curSubj();
    const subjEn = enName(activeSubject);
    const titles = {
      home: ["Study Overview", "Fall Term · Daily Focus & Exam Readiness"],
      overview: [`${subjEn} · Timeline`, `${S.exam.date} · ${S.exam.room} · Target ${S.target_score}`],
      daily: [`${subjEn} · Check-in & Slides`, `Bidirectional sync with study_schedule.md`],
      practice: [`${subjEn} · Practice Workbench`, `Stage 1 Diagnostic Bank (${S.problems.length} problems)`],
      analytics: [`${subjEn} · Analytics & Errors`, `Mock score trend & concentrated error log`],
      english: ["WordPulse · Academic English II", "12/29 08:00 · Room 1102 · Vocabulary Trainer"],
      politics: ["Politics · Exam Overview", "12/30 14:00 · Room 3103 · Sprint Cadence"],
      session: [`${subjEn} · Study Session`, `${sessionState?.date || ""} · Core Knowledge & Assigned Practice`],
    };
    const [t, sub] = titles[activeTab] || titles.home;
    if ($("#pageTitle")) $("#pageTitle").textContent = t;
    if ($("#pageSub")) $("#pageSub").textContent = sub;
    if ($("#homeDaySelector")) {
      $("#homeDaySelector").style.display = activeTab === "home" ? "" : "none";
    }
  }

  function switchTab(name, opts = {}) {
    if (opts.recordHistory !== false) {
      if (name === activeTab) {
        $("#sidebar")?.classList.remove("mobile-open");
        $("#sbMobileBackdrop")?.classList.remove("open");
        return;
      }
      replaceCurrentHistoryState();
    }
    activeTab = name;
    $$(".tab").forEach(t => t.classList.toggle("active", t.dataset.tab === name));
    $$(".tab-panel").forEach(p => p.classList.toggle("active", p.id === `tab-${name}`));
    updateTopHeader();
    renderCountdown();
    renderGlobalExamStrip();

    if (name === "english" && !wordpulseLoaded && STATE?.english?.url) {
      $("#wordpulseFrame").src = STATE.english.url;
      wordpulseLoaded = true;
    }

    $("#sidebar")?.classList.remove("mobile-open");
    $("#sbMobileBackdrop")?.classList.remove("open");

    if (opts.recordHistory !== false) {
      window.scrollTo(0, 0);
      pushCurrentHistoryState(0);
    }
  }
  window.switchTab = switchTab;

  async function loadNotesDrawer(subjId) {
    notesSubject = subjId;
    $$("#notesSubjSwitcher .subj-btn").forEach(b => b.classList.toggle("active", b.dataset.notesSubj === subjId));
    $("#notesDrawerTitle").textContent = `${STATE.subjects[subjId].short_name} · 核心提纲速查 (notes_core.md)`;
    const box = $("#notesContent");
    box.innerHTML = "Loading…";
    const data = IS_STATIC
      ? await apiGet(`./data/notes_${subjId}.json`)
      : await apiGet(`/api/notes?subject=${subjId}`);
    box.innerHTML = renderMd(data.content);
    typesetMath(box);
  }

  function initSidebar() {
    const collapsed = localStorage.getItem("la26_sb_collapsed") === "1";
    $("#appLayout").classList.toggle("sb-collapsed", collapsed);
    $("#btnSidebarToggle").setAttribute("aria-expanded", String(!collapsed));
  }

  function initTheme() {
    const saved = localStorage.getItem("la26_theme") || "light";
    document.documentElement.setAttribute("data-theme", saved);
    if ($("#themeLabel")) $("#themeLabel").textContent = saved === "dark" ? "Light Mode" : "Dark Mode";
  }

  function renderAll() {
    updateTopHeader();
    renderCountdown();
    renderGlobalExamStrip();
    renderHome();
    renderKPIs();
    renderDaySelector();
    renderTodayFocus();
    renderTimeline();
    renderScheduleTable();
    renderSlides();
    renderProblems();
    renderAnalytics();
  }

  async function loadState(toastMsg) {
    try {
      const res = await fetch("/api/state", { cache: "no-store" });
      if (!res.ok) throw new Error("API unavailable");
      STATE = await res.json();
      IS_STATIC = false;
    } catch {
      IS_STATIC = true;
      STATE = await apiGet("./data/state.json");
      applyStaticProgressOverlay();
    }
    if (STATE.english) {
      if ($("#btnEnglishOpenTab")) $("#btnEnglishOpenTab").href = STATE.english.url;
      if ($("#btnEnglishRepo")) $("#btnEnglishRepo").href = STATE.english.repo;
    }
    if (history.state && history.state.aaNav) {
      await restoreNavSnapshot(history.state);
    } else if (window.location.hash && window.location.hash !== "#") {
      await restoreNavSnapshot(parseHashRoute(window.location.hash));
      replaceCurrentHistoryState();
    } else {
      renderAll();
      replaceCurrentHistoryState(0);
    }
    if (toastMsg) showToast(toastMsg);
  }

  function bindEvents() {
    $$(".tab").forEach(t => t.addEventListener("click", () => switchTab(t.dataset.tab)));

    $("#btnTheme").addEventListener("click", () => {
      const cur = document.documentElement.getAttribute("data-theme");
      const next = cur === "dark" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      localStorage.setItem("la26_theme", next);
      if ($("#themeLabel")) $("#themeLabel").textContent = next === "dark" ? "Light Mode" : "Dark Mode";
    });

    $("#btnSidebarToggle").addEventListener("click", () => {
      const collapsed = $("#appLayout").classList.toggle("sb-collapsed");
      localStorage.setItem("la26_sb_collapsed", collapsed ? "1" : "0");
      $("#btnSidebarToggle").setAttribute("aria-expanded", String(!collapsed));
    });

    const closeMobileSb = () => {
      $("#sidebar").classList.remove("mobile-open");
      $("#sbMobileBackdrop").classList.remove("open");
    };
    $("#btnMobileMenu").addEventListener("click", () => {
      $("#sidebar").classList.toggle("mobile-open");
      $("#sbMobileBackdrop").classList.toggle("open");
    });
    $("#sbMobileBackdrop").addEventListener("click", closeMobileSb);

    $("#homeDaySelector").addEventListener("change", (e) => {
      homeSelectedDate = e.target.value;
      renderHome();
      replaceCurrentHistoryState();
    });

    $("#daySelector").addEventListener("change", (e) => {
      selectedDates[activeSubject] = e.target.value;
      renderTodayFocus();
      renderTimeline();
      replaceCurrentHistoryState();
    });

    $("#btnToggleToday").addEventListener("click", async () => {
      const S = curSubj();
      const day = S.schedule.find(d => d.date === selectedDates[activeSubject]);
      if (!day) return;
      const next = !day.checked;
      await saveProgress(activeSubject, { schedule_checks: { [day.date]: next } }, `${S.short_name} ${day.date} ${next ? "已打卡" : "已取消打卡"}`);
      renderAll();
    });

    $$("#scheduleFilters .chip").forEach(ch => {
      ch.addEventListener("click", () => {
        $$("#scheduleFilters .chip").forEach(x => x.classList.remove("active"));
        ch.classList.add("active");
        scheduleFilter = ch.dataset.filter;
        renderScheduleTable();
        replaceCurrentHistoryState();
      });
    });

    $("#pracModFilter").addEventListener("change", () => { pracIdFilter = null; renderProblems(); replaceCurrentHistoryState(); });
    $("#pracStatusFilter").addEventListener("change", () => { pracIdFilter = null; renderProblems(); replaceCurrentHistoryState(); });
    $("#btnToggleAllSol").addEventListener("click", () => {
      allSolOpen = !allSolOpen;
      renderProblems();
    });

    $("#btnToggleSessionNotes")?.addEventListener("click", () => {
      if (!sessionState) return;
      sessionState.notesCollapsed = !sessionState.notesCollapsed;
      $("#sessionNotesBody")?.classList.toggle("collapsed", sessionState.notesCollapsed);
      $("#btnToggleSessionNotes").textContent = sessionState.notesCollapsed ? "Expand Summary" : "Collapse Summary";
      replaceCurrentHistoryState();
    });

    $("#btnOpenFullNotes")?.addEventListener("click", async () => {
      $("#notesDrawer").classList.add("open");
      $("#notesBackdrop").classList.add("open");
      await loadNotesDrawer(sessionState?.subjId || activeSubject);
    });

    $("#btnSessionToggleAllSol")?.addEventListener("click", () => {
      if (!sessionState) return;
      sessionState.solOpen = !sessionState.solOpen;
      renderStudySession();
      replaceCurrentHistoryState();
    });

    const closeNotes = () => {
      $("#notesDrawer").classList.remove("open");
      $("#notesBackdrop").classList.remove("open");
    };
    $("#btnNotes").addEventListener("click", async () => {
      $("#notesDrawer").classList.add("open");
      $("#notesBackdrop").classList.add("open");
      await loadNotesDrawer(activeSubject);
    });
    $$("#notesSubjSwitcher .subj-btn").forEach(btn => {
      btn.addEventListener("click", () => loadNotesDrawer(btn.dataset.notesSubj));
    });
    $("#btnCloseNotes").addEventListener("click", closeNotes);
    $("#notesBackdrop").addEventListener("click", closeNotes);

    let scrollTimer = null;
    window.addEventListener("scroll", () => {
      if (isRestoringNav || !STATE) return;
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(() => replaceCurrentHistoryState(), 150);
    }, { passive: true });

    window.addEventListener("popstate", async (e) => {
      if ($("#notesDrawer")?.classList.contains("open")) {
        closeNotes();
      }
      if (!STATE) return;
      if (e.state && e.state.aaNav) {
        await restoreNavSnapshot(e.state);
      } else {
        await restoreNavSnapshot(parseHashRoute(window.location.hash));
        replaceCurrentHistoryState();
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if ($("#notesDrawer")?.classList.contains("open")) {
        closeNotes();
      }
    });
  }

  initSidebar();
  initTheme();
  bindEvents();
  loadState();
  setInterval(renderCountdown, 30000);
})();
