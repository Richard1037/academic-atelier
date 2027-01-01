(() => {
  let STATE = null;
  let activeSubject = localStorage.getItem("fc26_subject") || "am";
  let activeTab = "home";
  const selectedDates = { am: null, la: null };
  let scheduleFilter = "all";
  let slideFilter = "all";
  let notesSubject = activeSubject;
  let wordpulseLoaded = false;
  let IS_STATIC = false;
  let pracIdFilter = null;
  let hideDoneProbs = localStorage.getItem("fc26_hide_done_probs") !== "0";
  let sessionState = null;
  let isRestoringNav = false;
  const NOTES_CACHE = {};
  const GRADING_CACHE = {};
  const REMOTE_GRADED_IDS = { am: new Set(), la: new Set() };
  const STATIC_LS_KEY = "aa_static_progress_v1";
  const TAB_DIRTY = { home: true, overview: true, daily: true, practice: true, grading: true };
  let lastSessionNotesKey = "";
  let lastSessionProbsKey = "";
  let lastCountdownStr = "";

  function markAllTabsDirty() {
    Object.keys(TAB_DIRTY).forEach(k => { TAB_DIRTY[k] = true; });
  }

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
    text = text.replace(/\\\[([\s\S]*?)\\\]/g, (_, inner) => protect(`$$${inner}$$`));
    text = text.replace(/\\\(([^\n]+?)\\\)/g, (_, inner) => protect(`$${inner}$`));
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

  const KATEX_OPTS = {
    delimiters: [
      { left: "$$", right: "$$", display: true },
      { left: "\\[", right: "\\]", display: true },
      { left: "$", right: "$", display: false },
      { left: "\\(", right: "\\)", display: false },
    ],
    output: "html",
    throwOnError: false,
  };

  function typesetMath(el) {
    if (!el || typeof window.renderMathInElement !== "function") return;
    if (el._mathObserver) {
      el._mathObserver.disconnect();
      el._mathObserver = null;
    }
    const items = Array.from(el.children);
    if (items.length <= 4 || typeof IntersectionObserver !== "function") {
      try {
        window.renderMathInElement(el, KATEX_OPTS);
      } catch (e) {
        console.warn("KaTeX error:", e);
      }
      return;
    }
    const obs = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const target = entry.target;
        obs.unobserve(target);
        if (target.dataset.mathDone) continue;
        target.dataset.mathDone = "1";
        try {
          window.renderMathInElement(target, KATEX_OPTS);
        } catch (e) {
          console.warn("KaTeX error:", e);
        }
      }
    }, { rootMargin: "250px 0px" });
    el._mathObserver = obs;
    items.forEach(item => {
      if (!item.dataset.mathDone) obs.observe(item);
    });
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

  function applyRemoteProgress(remote) {
    if (!remote || !STATE) return;
    ["am", "la"].forEach(sid => {
      const S = STATE.subjects?.[sid];
      const rp = remote.subjects?.[sid];
      if (!S || !rp) return;
      if (rp.schedule_checks && typeof rp.schedule_checks === "object") {
        S.progress.schedule_checks = { ...(S.progress.schedule_checks || {}), ...rp.schedule_checks };
        S.schedule.forEach(d => {
          if (d.date in rp.schedule_checks) d.checked = Boolean(rp.schedule_checks[d.date]);
        });
      }
      if (Array.isArray(rp.graded_ids)) {
        if (!REMOTE_GRADED_IDS[sid]) REMOTE_GRADED_IDS[sid] = new Set();
        rp.graded_ids.forEach(id => REMOTE_GRADED_IDS[sid].add(id));
      }
    });
  }

  async function syncProgressToGitHub(label) {
    if (!STATE) return;
    const cfg = loadAiSettings();
    if (!cfg.ghToken || !cfg.ghToken.trim()) return;

    const repo = (cfg.ghRepo || "Richard1037/academic-atelier").trim();
    const apiPath = `https://api.github.com/repos/${repo}/contents/data/progress.json`;
    const headers = {
      Authorization: `Bearer ${cfg.ghToken.trim()}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
    };

    try {
      let sha = null;
      let remoteProg = null;
      const getRes = await fetch(apiPath, { headers, cache: "no-store" });
      if (getRes.ok) {
        const meta = await getRes.json();
        sha = meta.sha;
        remoteProg = JSON.parse(base64ToUtf8(meta.content));
      } else if (getRes.status !== 404) {
        throw new Error(`GitHub GET ${getRes.status}`);
      }

      const localGrades = loadAiGrades();
      const subjects = {};
      ["am", "la"].forEach(sid => {
        const S = STATE.subjects?.[sid];
        const rSubj = remoteProg?.subjects?.[sid] || {};
        const mergedChecks = {
          ...(rSubj.schedule_checks || {}),
          ...(S?.progress?.schedule_checks || {}),
        };
        const idSet = new Set([
          ...(Array.isArray(rSubj.graded_ids) ? rSubj.graded_ids : []),
          ...Array.from(REMOTE_GRADED_IDS[sid] || []),
          ...Object.keys(localGrades[sid] || {}),
        ]);
        REMOTE_GRADED_IDS[sid] = idSet;
        subjects[sid] = {
          schedule_checks: mergedChecks,
          graded_ids: Array.from(idSet),
        };
      });

      const payloadJson = JSON.stringify({
        updated_at: new Date().toISOString(),
        subjects,
      }, null, 2);

      const putBody = {
        message: `chore(progress): sync day completion (${label})`,
        content: utf8ToBase64(payloadJson),
      };
      if (sha) putBody.sha = sha;

      const putRes = await fetch(apiPath, {
        method: "PUT",
        headers,
        body: JSON.stringify(putBody),
      });
      if (!putRes.ok) {
        const errTxt = await putRes.text().catch(() => "");
        throw new Error(`GitHub PUT ${putRes.status}: ${errTxt.slice(0, 120)}`);
      }
      showToast("✓ 当日进度已同步至 GitHub（多端可见）");
    } catch (err) {
      console.warn("Progress sync failed:", err);
      showToast(`进度仅存本地，同步 GitHub 失败：${err.message}`);
    }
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

  async function getSubjectGrading(subjId) {
    if (subjId in GRADING_CACHE) return GRADING_CACHE[subjId];
    let remoteContent = "";
    try {
      const data = IS_STATIC
        ? await apiGet(`./data/grading_${subjId}.json`)
        : await apiGet(`/api/grading?subject=${subjId}`);
      remoteContent = data.content || "";
    } catch {
      remoteContent = "";
    }
    const localOverlay = loadLocalGradingOverlay()[subjId] || "";
    GRADING_CACHE[subjId] = localOverlay.length >= remoteContent.length ? localOverlay : remoteContent;
    return GRADING_CACHE[subjId];
  }

  /* ========== AI Settings, Vision Grader & Auto GitHub Sync ========== */
  const AI_SETTINGS_KEY = "aa_ai_settings_v1";
  const AI_GRADES_KEY = "aa_ai_grades_v1";
  const GRADING_MD_KEY = "aa_grading_md_v1";
  const GRADING_SYNC_KEY = "aa_grading_sync_v1";
  const DEFAULT_AI_SETTINGS = {
    baseUrl: "https://api.deepseek.com",
    apiKey: "",
    model: "deepseek-flash",
    ghToken: "",
    ghRepo: "Richard1037/academic-atelier",
  };

  function loadGradingSyncState() {
    try {
      return JSON.parse(localStorage.getItem(GRADING_SYNC_KEY) || "{}");
    } catch {
      return {};
    }
  }

  function saveGradingSyncState(subjId, info) {
    const all = loadGradingSyncState();
    all[subjId] = info;
    try {
      localStorage.setItem(GRADING_SYNC_KEY, JSON.stringify(all));
    } catch {}
    updateGradingSyncBadge(subjId);
  }

  function updateGradingSyncBadge(subjId) {
    if (subjId !== activeSubject) return;
    const badge = $("#gradingSyncBadge");
    const syncBtn = $("#btnSyncGradingNow");
    if (!badge) return;
    const info = loadGradingSyncState()[subjId];
    const hasLocal = Boolean(loadLocalGradingOverlay()[subjId]);

    if (!info && !hasLocal) {
      badge.className = "badge ok";
      badge.textContent = "✓ 已与 GitHub 同步";
      badge.removeAttribute("title");
      if (syncBtn) syncBtn.hidden = true;
      return;
    }

    const st = info?.status || (hasLocal ? "local_only" : "synced");
    if (st === "syncing") {
      badge.className = "badge p1";
      badge.textContent = "↻ 正在同步 GitHub…";
      badge.removeAttribute("title");
      if (syncBtn) syncBtn.hidden = true;
    } else if (st === "synced") {
      badge.className = "badge ok";
      badge.textContent = `✓ 已同步 GitHub${info?.time ? ` · ${info.time}` : ""}`;
      badge.removeAttribute("title");
      if (syncBtn) syncBtn.hidden = true;
    } else if (st === "error") {
      badge.className = "badge danger";
      badge.textContent = "✕ GitHub 同步失败";
      if (info?.detail) badge.title = info.detail;
      if (syncBtn) {
        syncBtn.hidden = false;
        syncBtn.textContent = "重试同步";
      }
    } else {
      badge.className = "badge warn";
      badge.textContent = "● 仅本地（未同步 GitHub）";
      badge.removeAttribute("title");
      if (syncBtn) {
        syncBtn.hidden = false;
        syncBtn.textContent = "立即同步到 GitHub";
      }
    }
  }

  function loadAiSettings() {
    try {
      const raw = JSON.parse(localStorage.getItem(AI_SETTINGS_KEY) || "{}");
      return { ...DEFAULT_AI_SETTINGS, ...raw };
    } catch {
      return { ...DEFAULT_AI_SETTINGS };
    }
  }

  function saveAiSettings(cfg) {
    localStorage.setItem(AI_SETTINGS_KEY, JSON.stringify(cfg));
    updateAiSettingsIndicator();
  }

  function updateAiSettingsIndicator() {
    const dot = $("#aiSettingsDot");
    if (!dot) return;
    const cfg = loadAiSettings();
    dot.classList.toggle("configured", Boolean(cfg.apiKey && cfg.apiKey.trim()));
  }

  function loadAiGrades() {
    try {
      return JSON.parse(localStorage.getItem(AI_GRADES_KEY) || "{}");
    } catch {
      return {};
    }
  }

  function saveAiGrade(subjId, probId, record) {
    const all = loadAiGrades();
    if (!all[subjId]) all[subjId] = {};
    all[subjId][probId] = record;
    try {
      localStorage.setItem(AI_GRADES_KEY, JSON.stringify(all));
    } catch {}
  }

  function loadLocalGradingOverlay() {
    try {
      return JSON.parse(localStorage.getItem(GRADING_MD_KEY) || "{}");
    } catch {
      return {};
    }
  }

  function saveLocalGradingOverlay(subjId, md) {
    const all = loadLocalGradingOverlay();
    all[subjId] = md;
    try {
      localStorage.setItem(GRADING_MD_KEY, JSON.stringify(all));
    } catch {}
  }

  function openAiSettingsModal() {
    const cfg = loadAiSettings();
    if ($("#aiBaseUrl")) $("#aiBaseUrl").value = cfg.baseUrl || "";
    if ($("#aiApiKey")) $("#aiApiKey").value = cfg.apiKey || "";
    if ($("#aiModel")) $("#aiModel").value = cfg.model || "";
    if ($("#ghToken")) $("#ghToken").value = cfg.ghToken || "";
    if ($("#ghRepo")) $("#ghRepo").value = cfg.ghRepo || "";
    $("#aiSettingsBackdrop")?.classList.add("open");
    const testRes = $("#aiTestResult");
    if (testRes) {
      testRes.hidden = true;
      testRes.innerHTML = "";
    }
    const dlg = $("#aiSettingsModal");
    if (dlg) dlg.hidden = false;
  }

  async function testAiAndGitHubConnection() {
    const out = $("#aiTestResult");
    const btn = $("#btnTestAiConn");
    if (!out) return;
    const baseUrl = ($("#aiBaseUrl")?.value || "").trim() || DEFAULT_AI_SETTINGS.baseUrl;
    const apiKey = ($("#aiApiKey")?.value || "").trim();
    const model = ($("#aiModel")?.value || "").trim() || DEFAULT_AI_SETTINGS.model;
    const ghToken = ($("#ghToken")?.value || "").trim();
    const ghRepo = ($("#ghRepo")?.value || "").trim() || DEFAULT_AI_SETTINGS.ghRepo;

    out.hidden = false;
    out.innerHTML = `<div class="muted">正在检测模型与 GitHub 连接…</div>`;
    if (btn) btn.disabled = true;

    const lines = [];
    if (!apiKey) {
      lines.push(`<div class="err">✗ 模型：请先填写 API Key</div>`);
    } else {
      const t0 = performance.now();
      try {
        const res = await fetch(buildChatEndpoint(baseUrl), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            messages: [{ role: "user", content: "Reply OK" }],
            max_tokens: 16,
            stream: false,
          }),
        });
        const ms = Math.round(performance.now() - t0);
        if (res.ok) {
          lines.push(`<div class="ok">✓ 模型 (${escapeHtml(model)}) 连接正常 · ${ms}ms</div>`);
        } else {
          const errTxt = await res.text().catch(() => "");
          lines.push(`<div class="err">✗ 模型异常：HTTP ${res.status} ${escapeHtml(errTxt.slice(0, 100))}</div>`);
        }
      } catch (err) {
        lines.push(`<div class="err">✗ 模型连接失败：${escapeHtml(err.message || "网络或跨域 CORS 受限")}</div>`);
      }
    }

    if (!ghToken) {
      lines.push(`<div class="muted">— GitHub：未填写 Token（仅本地浏览器保存）</div>`);
    } else {
      try {
        const res = await fetch(`https://api.github.com/repos/${ghRepo}`, {
          headers: {
            Authorization: `Bearer ${ghToken}`,
            Accept: "application/vnd.github+json",
          },
          cache: "no-store",
        });
        if (res.ok) {
          const repoInfo = await res.json();
          const canPush = repoInfo.permissions?.push;
          lines.push(`<div class="${canPush === false ? "err" : "ok"}">${canPush === false ? "✕" : "✓"} GitHub (${escapeHtml(ghRepo)}) ${canPush === false ? "无写入权限，请检查 Token 权限" : "连接正常（具备写入权限）"}</div>`);
        } else {
          lines.push(`<div class="err">✗ GitHub 异常：HTTP ${res.status}（请检查 Token 或仓库名）</div>`);
        }
      } catch (err) {
        lines.push(`<div class="err">✗ GitHub 连接失败：${escapeHtml(err.message || "网络异常")}</div>`);
      }
    }

    out.innerHTML = lines.join("");
    if (btn) btn.disabled = false;
  }

  function closeAiSettingsModal() {
    $("#aiSettingsBackdrop")?.classList.remove("open");
    const dlg = $("#aiSettingsModal");
    if (dlg) dlg.hidden = true;
  }

  function compressImageFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("读取图片失败"));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("解析图片失败"));
        img.onload = () => {
          const MAX = 1600;
          let { width, height } = img;
          if (Math.max(width, height) > MAX) {
            const scale = MAX / Math.max(width, height);
            width = Math.round(width * scale);
            height = Math.round(height * scale);
          }
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = "#FFFFFF";
          ctx.fillRect(0, 0, width, height);
          ctx.drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL("image/jpeg", 0.84));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function buildChatEndpoint(baseUrl) {
    const clean = String(baseUrl || "https://api.deepseek.com").trim().replace(/\/+$/, "");
    if (clean.endsWith("/chat/completions")) return clean;
    if (clean.endsWith("/v1")) return `${clean}/chat/completions`;
    return `${clean}/v1/chat/completions`;
  }

  function stripGradingNoteBlock(text) {
    return String(text || "")
      .replace(/<!--\s*GRADING_NOTE_START\s*-->[\s\S]*?(?:<!--\s*GRADING_NOTE_END\s*-->|$)/g, "")
      .trim();
  }

  function extractGradingNoteBlock(text) {
    const m = String(text || "").match(/<!--\s*GRADING_NOTE_START\s*-->([\s\S]*?)<!--\s*GRADING_NOTE_END\s*-->/);
    if (m) return m[1].trim();
    return stripGradingNoteBlock(text);
  }

  function buildGradingEntryMd(prob, compactBody) {
    const quotedStmt = String(prob.statement || "").trim().split("\n").map(l => `> ${l}`).join("\n");
    return `### ${prob.id} · ${prob.title}\n> **题面**：\n${quotedStmt}\n\n${compactBody.trim()}`;
  }

  function mergeGradingMarkdown(existingMd, subjName, todayIso, probId, entryMd) {
    let md = String(existingMd || "").replace(/\r\n/g, "\n").trim();
    if (!md) {
      md = `# ${subjName} · 判卷要点与考场提分速查（含题面 / 错因 / 推荐算法 / 拓展秒杀）`;
    }
    const escId = probId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const secRe = new RegExp(`(^|\\n)###\\s+${escId}\\s*·[\\s\\S]*?(?=\\n###\\s+|\\n##\\s+|$)`);
    if (secRe.test(md)) {
      return md.replace(secRe, (_, prefix) => `${prefix}${entryMd}\n`).trim() + "\n";
    }
    const dateHeader = `## ${todayIso} · AI 批改要点`;
    if (md.includes(dateHeader)) {
      return md.replace(dateHeader, `${dateHeader}\n\n${entryMd}`) + "\n";
    }
    return `${md}\n\n---\n\n${dateHeader}\n\n${entryMd}\n`;
  }

  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function base64ToUtf8(b64) {
    const bin = atob(String(b64 || "").replace(/\s+/g, ""));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  async function commitGradingToNotesAndGitHub(subjId, prob, compactBody) {
    const S = STATE?.subjects?.[subjId];
    const subjName = S?.name || subjId;
    const todayIso = getTodayIso();
    const entryMd = buildGradingEntryMd(prob, compactBody);

    const baseMd = await getSubjectGrading(subjId);
    const mergedMd = mergeGradingMarkdown(baseMd, subjName, todayIso, prob.id, entryMd);
    GRADING_CACHE[subjId] = mergedMd;
    saveLocalGradingOverlay(subjId, mergedMd);
    TAB_DIRTY.grading = true;
    if (activeTab === "grading") {
      renderGradingNotes();
    }

    const cfg = loadAiSettings();
    const nowTime = new Date().toTimeString().slice(0, 5);
    if (!cfg.ghToken || !cfg.ghToken.trim()) {
      saveGradingSyncState(subjId, { status: "local_only", time: nowTime });
      showToast(`${prob.id} 已写入本地 Grading Notes（未配置 GitHub Token）`);
      return { synced: false, reason: "no_token" };
    }

    saveGradingSyncState(subjId, { status: "syncing", time: nowTime });
    const repo = (cfg.ghRepo || "Richard1037/academic-atelier").trim();
    const apiPath = `https://api.github.com/repos/${repo}/contents/data/grading_${subjId}.json`;
    const headers = {
      Authorization: `Bearer ${cfg.ghToken.trim()}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
    };

    try {
      let sha = null;
      let remoteMd = "";
      const getRes = await fetch(apiPath, { headers, cache: "no-store" });
      if (getRes.ok) {
        const meta = await getRes.json();
        sha = meta.sha;
        const parsedJson = JSON.parse(base64ToUtf8(meta.content));
        remoteMd = parsedJson.content || "";
      } else if (getRes.status !== 404) {
        throw new Error(`GitHub GET ${getRes.status}`);
      }

      const finalMd = mergeGradingMarkdown(remoteMd || baseMd, subjName, todayIso, prob.id, entryMd);
      GRADING_CACHE[subjId] = finalMd;
      saveLocalGradingOverlay(subjId, finalMd);

      const payloadJson = JSON.stringify({ subject: subjId, content: finalMd }, null, 2);
      const putBody = {
        message: `chore(grading): update ${subjId} ${prob.id} via AI grader`,
        content: utf8ToBase64(payloadJson),
      };
      if (sha) putBody.sha = sha;

      const putRes = await fetch(apiPath, {
        method: "PUT",
        headers,
        body: JSON.stringify(putBody),
      });
      if (!putRes.ok) {
        const errTxt = await putRes.text();
        throw new Error(`GitHub PUT ${putRes.status}: ${errTxt.slice(0, 120)}`);
      }
      saveGradingSyncState(subjId, { status: "synced", time: new Date().toTimeString().slice(0, 5) });
      showToast(`✓ ${prob.id} 已自动写入 Grading Notes 并同步至 GitHub`);
      return { synced: true };
    } catch (err) {
      console.warn("GitHub sync failed:", err);
      saveGradingSyncState(subjId, { status: "error", time: nowTime, detail: err.message });
      showToast(`已写入本地 Grading Notes，GitHub 同步失败：${err.message}`);
      return { synced: false, reason: err.message };
    }
  }

  async function syncCurrentGradingToGitHub(subjId) {
    const cfg = loadAiSettings();
    if (!cfg.ghToken || !cfg.ghToken.trim()) {
      openAiSettingsModal();
      showToast("请先配置 GitHub Token");
      return;
    }
    const md = await getSubjectGrading(subjId);
    const nowTime = new Date().toTimeString().slice(0, 5);
    saveGradingSyncState(subjId, { status: "syncing", time: nowTime });
    const repo = (cfg.ghRepo || "Richard1037/academic-atelier").trim();
    const apiPath = `https://api.github.com/repos/${repo}/contents/data/grading_${subjId}.json`;
    const headers = {
      Authorization: `Bearer ${cfg.ghToken.trim()}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
    };
    try {
      let sha = null;
      const getRes = await fetch(apiPath, { headers, cache: "no-store" });
      if (getRes.ok) {
        const meta = await getRes.json();
        sha = meta.sha;
      } else if (getRes.status !== 404) {
        throw new Error(`GitHub GET ${getRes.status}`);
      }
      const payloadJson = JSON.stringify({ subject: subjId, content: md }, null, 2);
      const putBody = {
        message: `chore(grading): sync ${subjId} grading notes`,
        content: utf8ToBase64(payloadJson),
      };
      if (sha) putBody.sha = sha;
      const putRes = await fetch(apiPath, { method: "PUT", headers, body: JSON.stringify(putBody) });
      if (!putRes.ok) {
        const errTxt = await putRes.text();
        throw new Error(`GitHub PUT ${putRes.status}: ${errTxt.slice(0, 120)}`);
      }
      const allGrades = loadAiGrades();
      if (allGrades[subjId]) {
        Object.values(allGrades[subjId]).forEach(rec => { if (rec) rec.synced = true; });
        try { localStorage.setItem(AI_GRADES_KEY, JSON.stringify(allGrades)); } catch {}
      }
      saveGradingSyncState(subjId, { status: "synced", time: new Date().toTimeString().slice(0, 5) });
      showToast("✓ Grading Notes 已同步至 GitHub");
    } catch (err) {
      saveGradingSyncState(subjId, { status: "error", time: nowTime, detail: err.message });
      showToast(`GitHub 同步失败：${err.message}`);
    }
  }

  async function runAiGrading(subjId, prob, images, userNote, ui, signal) {
    const cfg = loadAiSettings();
    if (!cfg.apiKey || !cfg.apiKey.trim()) {
      openAiSettingsModal();
      throw new Error("请先配置 API Key");
    }

    const endpoint = buildChatEndpoint(cfg.baseUrl);
    const model = (cfg.model || "deepseek-flash").trim();
    const useThinking = /deepseek/i.test(endpoint) || /deepseek/i.test(model);

    const sysPrompt = [
      "你是严谨、惜字如金的大学数学（高等数学Ⅰ / 高等代数Ⅰ）期末阅卷老师与提分教练。",
      "请结合题目完整题面与学生手写解答图片进行批改（中文回答；所有行内公式用 `$...$`，独立公式用 `$$...$$`，勿用 `\\[...\\]` 或 `\\(...\\)`）。",
      "严格遵守以下输出规则（切忌凑字数、切忌重复学生已写过的内容）：",
      "1. `### 1. 结论与扣分点`（必填）：直接给出判分结论与扣分/严谨性要点；全对则一句话肯定即可。",
      "2. `### 2. 错误更正`（按需输出）：仅当存在计算错误、逻辑漏洞、漏条件或规范扣分时才写；完全正确则**直接省略本节**。",
      "3. `### 3. 更简 / 秒解方法`（按需输出，非必填）：**凡是学生自己已经使用的方法或思路，严禁在此重复！** 仅当存在比学生当前做法明显更简洁、更省时的不同解法时才写；否则**直接省略本节**。",
      "4. `### 4. 考场快速验算技巧`（按需输出，非必填）：**凡是学生已经做过的验算，严禁重复！** 仅当存在真正实用且学生未用到的考场快速检验技巧时才写；否则**直接省略本节**。",
      "",
      "最后，请在回答最末尾附带一段精简的 `grading_notes.md` 归档片段，严格用 `<!-- GRADING_NOTE_START -->` 和 `<!-- GRADING_NOTE_END -->` 包裹：",
      "规则：已做对部分及学生已掌握的方法全部省略，仅按需保留有价值的新增条目（`- **错误说明**` / `- **推荐算法 / 高阶秒杀**` / `- **考场验算**`），没有必要写的小项直接省略；若完全无错且无更优技巧，仅写一行 `- **状态**：全对，思路已最优。`。",
    ].join("\n");

    const userContent = [
      {
        type: "text",
        text: `学科：${enName(subjId)}\n题号与标题：${prob.id} · ${prob.title}\n完整题面：\n${prob.statement}${userNote ? `\n\n学生补充说明：${userNote}` : ""}`,
      },
      ...images.map(url => ({ type: "image_url", image_url: { url } })),
    ];

    const makeBody = (withThinking) => {
      const body = {
        model,
        messages: [
          { role: "system", content: sysPrompt },
          { role: "user", content: userContent },
        ],
        stream: true,
      };
      if (withThinking) body.thinking = { type: "enabled" };
      return body;
    };

    let res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.apiKey.trim()}`,
      },
      body: JSON.stringify(makeBody(useThinking)),
      signal,
    });

    if (res.status === 400 && useThinking) {
      const errText = await res.clone().text().catch(() => "");
      if (/thinking/i.test(errText)) {
        res = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cfg.apiKey.trim()}`,
          },
          body: JSON.stringify(makeBody(false)),
          signal,
        });
      }
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`API ${res.status}: ${errText.slice(0, 160)}`);
    }

    ui.resultBox.hidden = false;
    let rawAnswer = "";
    let statusPhase = "";
    const setStatus = (phase, text) => {
      if (statusPhase === phase) return;
      statusPhase = phase;
      ui.answerEl.innerHTML = `<div style="color:var(--text-muted);font-size:13px">${text}</div>`;
    };
    setStatus("init", "正在连接模型…");

    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buf = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() || "";
      for (const ln of lines) {
        const trimmed = ln.trim();
        if (!trimmed.startsWith("data:")) continue;
        const dataStr = trimmed.slice(5).trim();
        if (dataStr === "[DONE]") continue;
        try {
          const json = JSON.parse(dataStr);
          const delta = json.choices?.[0]?.delta;
          if (!delta) continue;
          if (delta.reasoning_content && !rawAnswer) {
            setStatus("thinking", "正在推理与核验步骤，稍后直接输出批改结论…");
          }
          if (delta.content) {
            rawAnswer += delta.content;
            setStatus("answering", "正在生成批改结果…");
          }
        } catch {}
      }
    }

    const visibleAnswer = stripGradingNoteBlock(rawAnswer);
    ui.answerEl.innerHTML = renderMd(visibleAnswer || "_模型未返回内容_");
    typesetMath(ui.answerEl);

    const compactBody = extractGradingNoteBlock(rawAnswer);
    const syncRes = await commitGradingToNotesAndGitHub(subjId, prob, compactBody);
    saveAiGrade(subjId, prob.id, {
      answer: visibleAnswer,
      noteBlock: compactBody,
      title: prob.title,
      updatedAt: new Date().toISOString(),
      synced: Boolean(syncRes?.synced),
    });
    await maybeAutoCompleteDays(subjId, prob.id);
    return syncRes;
  }

  async function maybeAutoCompleteDays(subjId, gradedProbId) {
    const S = STATE?.subjects?.[subjId];
    if (!S) return [];
    const gradedMap = loadAiGrades()[subjId] || {};
    const scheduleChecks = {};
    const completedDates = [];

    S.schedule.forEach(day => {
      if (day.checked) return;
      const pIds = extractDayProblemIds(subjId, day);
      if (pIds.length > 0 && pIds.includes(gradedProbId) && pIds.every(id => isProblemDone(S, id))) {
        scheduleChecks[day.date] = true;
        completedDates.push(day.date);
      }
    });

    if (completedDates.length > 0) {
      await saveProgress(subjId, { schedule_checks: scheduleChecks });
      markAllTabsDirty();
      updateNavPills();
      if (activeTab === "session" && sessionState?.subjId === subjId && completedDates.includes(sessionState.date)) {
        const hdrBtn = $("#sessionHeader .session-bar > button");
        if (hdrBtn) {
          hdrBtn.className = "btn btn-ok btn-sm";
          hdrBtn.textContent = "✓ Completed (Undo)";
          hdrBtn.setAttribute("onclick", `toggleSessionCheck('${subjId}', '${sessionState.date}', false)`);
        }
      }
      showToast(`🎉 ${S.short_name} ${completedDates.join("、")} 全部题目已批改，已自动标记完成！`);
      syncProgressToGitHub(`${subjId} ${completedDates.join(",")}`);
    }
    return completedDates;
  }

  function extractDayProblemIds(subjId, day) {
    const S = STATE?.subjects?.[subjId];
    if (!S || !day?.task) return [];
    const validIds = new Set((S.problems || []).map(p => p.id));
    const found = [];
    const rangeRe = /\b([TSP])(\d+)\s*[–\-~]\s*(?:[TSP])?(\d+)/gi;
    let m;
    while ((m = rangeRe.exec(day.task)) !== null) {
      const prefix = m[1].toUpperCase();
      const a = Number(m[2]);
      const b = Number(m[3]);
      if (a <= b && b - a <= 30) {
        for (let i = a; i <= b; i++) {
          const id = `${prefix}${i}`;
          if (validIds.has(id) && !found.includes(id)) found.push(id);
        }
      }
    }
    const singleRe = /\b([TSP])(\d+)\b/gi;
    while ((m = singleRe.exec(day.task)) !== null) {
      const id = `${m[1].toUpperCase()}${m[2]}`;
      if (validIds.has(id) && !found.includes(id)) found.push(id);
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
      const partMap = { A: "M1", B: "M2", C: "M3", D: "M4", E: "M5" };
      const partRe = /Part\s+([A-E])(?:\s*[–\-~]\s*(?:Part\s*)?([A-E]))?/gi;
      while ((m = partRe.exec(task)) !== null) {
        const a = m[1].toUpperCase().charCodeAt(0);
        const b = m[2] ? m[2].toUpperCase().charCodeAt(0) : a;
        for (let c = Math.min(a, b); c <= Math.max(a, b); c++) {
          const ch = String.fromCharCode(c);
          if (partMap[ch]) mods.add(partMap[ch]);
        }
      }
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

  function extractLectureNums(text) {
    const nums = new Set();
    if (!text) return nums;
    let m;
    const rangeRe = /L(\d+)\s*[–\-~]\s*L?(\d+)/g;
    while ((m = rangeRe.exec(text)) !== null) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      if (a <= b && b - a <= 40) {
        for (let i = a; i <= b; i++) nums.add(i);
      }
    }
    const singleRe = /L(\d+)/g;
    while ((m = singleRe.exec(text)) !== null) {
      nums.add(Number(m[1]));
    }
    return nums;
  }

  function sliceNotesByModules(md, modules, wantChecklist, dayLectures = []) {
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

    const lecSet = new Set((dayLectures || []).map(Number).filter(Boolean));
    const picked = [];
    const matchedNames = [];
    sections.forEach(sec => {
      const modHit = modules.some(mId => new RegExp(`\\b${mId}\\b`).test(sec.heading));
      const isChecklist = /防丢分|附录/.test(sec.heading);
      if (modHit && !isChecklist && lecSet.size > 0) {
        const leading = [];
        const items = [];
        let curItem = null;
        for (let idx = 0; idx < sec.body.length; idx++) {
          const ln = sec.body[idx];
          if (/^\d+\.\s+/.test(ln)) {
            if (curItem) items.push(curItem);
            curItem = [ln];
          } else if (/^---\s*$/.test(ln) && curItem) {
            items.push(curItem);
            curItem = null;
          } else if (curItem) {
            curItem.push(ln);
          } else {
            leading.push(ln);
          }
        }
        if (curItem) items.push(curItem);

        const kept = items.filter(it => {
          const itLecs = extractLectureNums(it[0]);
          if (itLecs.size > 0) {
            return Array.from(itLecs).some(n => lecSet.has(n));
          }
          return lecSet.size >= 3;
        });

        if (kept.length > 0) {
          picked.push([...leading, ...kept.flat()].join("\n"));
          matchedNames.push(sec.heading.replace(/（.*?）/g, "").trim());
          return;
        }
      }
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

  function renderProblemCards(container, S, list) {
    const pNotes = S.progress.problem_notes || {};
    const grades = loadAiGrades()[S.id] || {};
    container.innerHTML = list.length ? list.map(p => {
      const note = pNotes[p.id] || "";
      const cached = grades[p.id];
      const remoteGraded = Boolean(REMOTE_GRADED_IDS[S.id]?.has(p.id));
      let badgeHtml = "";
      if (cached) {
        badgeHtml = `<span class="badge ${cached.synced ? "ok" : "warn"} ai-cached-badge">${cached.synced ? "✓ 已批改 · 已同步 GitHub" : "✓ 已批改 · 仅本地未同步"}</span>`;
      } else if (remoteGraded) {
        badgeHtml = `<span class="badge ok ai-cached-badge">✓ 已批改 · 已同步 GitHub</span>`;
      } else if (isProblemDone(S, p.id)) {
        badgeHtml = `<span class="badge ok ai-cached-badge">✓ 已人工批改</span>`;
      }
      return `
        <article class="prob-card" data-id="${p.id}">
          <div class="prob-head">
            <div class="prob-title-wrap">
              <span class="prob-id">${p.id}</span>
              <span class="badge muted">${p.module}</span>
              <span class="prob-title">${escapeHtml(p.title)}</span>
            </div>
          </div>
          <div class="prob-statement math-content">${renderMd(p.statement)}</div>
          ${note ? `<div class="prob-note-readonly">${escapeHtml(note)}</div>` : ""}
          <div class="prob-ai-bar">
            <div class="prob-ai-bar-left">
              <button type="button" class="btn btn-ghost btn-xs btn-ai-toggle" data-id="${p.id}">✨ AI 批改</button>
              ${badgeHtml}
            </div>
          </div>
          <div class="prob-ai-panel" data-panel-id="${p.id}" hidden></div>
        </article>
      `;
    }).join("") : `<div style="color:var(--text-muted);padding:16px 0">没有符合当前筛选条件的题目。</div>`;

    const probMap = new Map(list.map(p => [p.id, p]));
    container.querySelectorAll(".btn-ai-toggle").forEach(btn => {
      btn.addEventListener("click", () => {
        const card = btn.closest(".prob-card");
        const panel = card?.querySelector(".prob-ai-panel");
        const prob = probMap.get(btn.dataset.id);
        if (!panel || !prob) return;
        const willOpen = panel.hidden;
        panel.hidden = !willOpen;
        btn.textContent = willOpen ? "收起 AI 批改" : "✨ AI 批改";
        if (willOpen && !panel.dataset.mounted) {
          mountAiPanel(panel, S.id, prob, card);
        }
      });
    });

    typesetMath(container);
  }

  function mountAiPanel(panel, subjId, prob, card) {
    panel.dataset.mounted = "1";
    const images = [];
    let abortCtrl = null;
    const cached = loadAiGrades()[subjId]?.[prob.id] || null;

    panel.innerHTML = `
      <div class="ai-dropzone" tabindex="0">
        点击此处后直接 <strong>Ctrl+V</strong> 粘贴手写解答截图（支持多张），或拖拽 / <span style="color:var(--accent);text-decoration:underline">选择图片</span>
        <input type="file" accept="image/*" multiple hidden />
      </div>
      <div class="ai-thumbs" hidden></div>
      <div class="ai-controls">
        <input type="text" class="ai-note-input" placeholder="可选：补充说明卡点或思路…" />
        <button type="button" class="btn btn-primary btn-sm btn-ai-run">开始批改</button>
        <button type="button" class="btn btn-ghost btn-sm btn-ai-stop" hidden>停止</button>
        <button type="button" class="btn btn-ghost btn-xs btn-ai-clear" hidden>清空图片</button>
      </div>
      <div class="ai-result-box" ${cached ? "" : "hidden"}>
        <div class="ai-answer math-content">${cached?.answer ? renderMd(cached.answer) : ""}</div>
      </div>
    `;

    const dropzone = panel.querySelector(".ai-dropzone");
    const fileInput = dropzone.querySelector("input[type=file]");
    const thumbsEl = panel.querySelector(".ai-thumbs");
    const noteInput = panel.querySelector(".ai-note-input");
    const runBtn = panel.querySelector(".btn-ai-run");
    const stopBtn = panel.querySelector(".btn-ai-stop");
    const clearBtn = panel.querySelector(".btn-ai-clear");
    const resultBox = panel.querySelector(".ai-result-box");
    const answerEl = panel.querySelector(".ai-answer");

    if (cached?.answer) typesetMath(answerEl);

    const renderThumbs = () => {
      thumbsEl.hidden = images.length === 0;
      clearBtn.hidden = images.length === 0;
      thumbsEl.innerHTML = images.map((src, i) => `
        <div class="ai-thumb">
          <img src="${src}" alt="Handwritten ${i + 1}" />
          <button type="button" class="ai-thumb-del" data-idx="${i}" title="移除">×</button>
        </div>
      `).join("");
      thumbsEl.querySelectorAll(".ai-thumb-del").forEach(del => {
        del.addEventListener("click", () => {
          images.splice(Number(del.dataset.idx), 1);
          renderThumbs();
        });
      });
    };

    const addFiles = async (fileList) => {
      for (const f of Array.from(fileList || [])) {
        if (!f || !f.type.startsWith("image/")) continue;
        try {
          const url = await compressImageFile(f);
          images.push(url);
        } catch (err) {
          showToast(err.message || "图片处理失败");
        }
      }
      renderThumbs();
    };

    dropzone.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", () => {
      addFiles(fileInput.files);
      fileInput.value = "";
    });
    dropzone.addEventListener("paste", (e) => {
      const items = e.clipboardData?.items || [];
      const files = [];
      for (const it of items) {
        if (it.type && it.type.startsWith("image/")) {
          const f = it.getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length) {
        e.preventDefault();
        addFiles(files);
      }
    });
    dropzone.addEventListener("dragover", (e) => { e.preventDefault(); dropzone.classList.add("dragover"); });
    dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
    dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropzone.classList.remove("dragover");
      addFiles(e.dataTransfer?.files);
    });

    clearBtn.addEventListener("click", () => {
      images.length = 0;
      renderThumbs();
    });

    stopBtn.addEventListener("click", () => {
      if (abortCtrl) abortCtrl.abort();
    });

    runBtn.addEventListener("click", async () => {
      if (images.length === 0) {
        showToast("请先粘贴或选择至少 1 张手写解答图片");
        dropzone.focus();
        return;
      }
      abortCtrl = new AbortController();
      runBtn.disabled = true;
      runBtn.textContent = "批改中…";
      stopBtn.hidden = false;
      resultBox.hidden = false;
      try {
        const syncRes = await runAiGrading(
          subjId,
          prob,
          images,
          noteInput.value.trim(),
          { resultBox, answerEl },
          abortCtrl.signal
        );
        const leftBar = card.querySelector(".prob-ai-bar-left");
        if (leftBar) {
          let badge = leftBar.querySelector(".ai-cached-badge");
          if (!badge) {
            badge = document.createElement("span");
            leftBar.appendChild(badge);
          }
          const isSynced = Boolean(syncRes?.synced);
          badge.className = `badge ${isSynced ? "ok" : "warn"} ai-cached-badge`;
          badge.textContent = isSynced ? "✓ 已批改 · 已同步 GitHub" : "✓ 已批改 · 仅本地未同步";
        }
      } catch (err) {
        if (err.name === "AbortError") {
          showToast("已停止批改");
        } else {
          answerEl.innerHTML = `<div style="color:var(--danger)">批改失败：${escapeHtml(err.message || "未知错误")}</div>`;
        }
      } finally {
        runBtn.disabled = false;
        runBtn.textContent = "开始批改";
        stopBtn.hidden = true;
        abortCtrl = null;
      }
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
            sessionState: { subjId: subj, date: day.date, notesCollapsed: false },
            scrollY: 0,
          };
        }
      }
      if (["overview", "daily", "practice", "grading"].includes(parts[1])) {
        return { aaNav: true, tab: parts[1], subject: subj, scrollY: 0 };
      }
      if (parts[1] === "analytics") {
        return { aaNav: true, tab: "grading", subject: subj, scrollY: 0 };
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
      selectedDates: { ...selectedDates },
      scheduleFilter,
      slideFilter,
      pracModFilter: $("#pracModFilter")?.value || "all",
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

      switchTab(snap.tab || "home", { recordHistory: false, skipRender: true });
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
    sessionState = { subjId, date: dateKey, notesCollapsed: false };
    markAllTabsDirty();
    switchTab("session", { recordHistory: false });
    await renderStudySession();
    window.scrollTo(0, 0);
    pushCurrentHistoryState(0);
  };

  window.toggleSessionCheck = async (subjId, dateKey, nextVal) => {
    await saveProgress(subjId, { schedule_checks: { [dateKey]: nextVal } }, `${enName(subjId)} ${dateKey} ${nextVal ? "checked" : "unchecked"}`);
    if (nextVal === true) syncProgressToGitHub(`${subjId} ${dateKey}`);
    markAllTabsDirty();
    renderGlobalExamStrip();
    await renderStudySession();
  };

  const EXAM_PITFALLS = {
    la: {
      M1: [
        "**初等行变换不保列空间 $C(A)$**：行变换只保行空间 $C(A^\\top)$ 与零空间 $N(A)$；求 $C(A)$ 的基必须回到**原矩阵 $A$ 的主元列**，严禁直接抄 RREF 的列。",
        "**RREF 化到底与乘子符号**：主元上方必须全清零且主元化为 $1$；写 $PA=LU$ 时注意 $L$ 存的是消元乘子的**相反数**（或直接验证 $LU=PA$）。",
      ],
      M2: [
        "**含参方程组穷尽临界值**：让主元或行列式为 $0$ 的参数值必须逐一单独讨论，区分唯一解、无解、无穷多解（通解 $=$ 特解 $+$ 齐次基础解系）。",
        "**秩证明核心跳板**：证 $r(A^\\top A)=r(A)$ 走 $N(A^\\top A)=N(A)$（左乘 $x^\\top$ 得 $\\|Ax\\|^2=0 \\Rightarrow Ax=0$）；自由变量回代别漏移项变号。",
      ],
      M3: [
        "**仅 $P^2=P$ 不能推正交补**：$P^2=P$（斜投影）只能推直和 $\\mathbb{R}^n=C(P)\\oplus N(P)$ 与 $\\mathrm{tr}(P)=r(P)$；必须同时有 **$P^\\top=P$** 才得正交补 $C(P)\\perp N(P)$。",
        "**最小二乘与投影降维顺序**：求 $p$ 或 $\\hat{x}$ 先算小向量 $A^\\top b$ 再左乘 $(A^\\top A)^{-1}$，勿先拼大矩阵 $P$；含截距直线拟合的残差和必为 $0$，残差平方和可用 $\\|e\\|^2=\\|b\\|^2-\\hat{x}^\\top(A^\\top b)$ 验算。",
        "**$A=QR$ 零乘法抄 $R$**：$r_{ii}=\\|q_i'\\|$，$r_{ij}=\\langle\\hat{q}_i,a_j\\rangle$ 即 Gram-Schmidt 过程已算出的投影系数，免乘 $Q^\\top A$ 防抄漏负号。",
      ],
      M4: [
        "**行变换不保矩阵相等**：行列式计算中严禁写 `A = (变换后矩阵)`，全程写 `|A| =`；倍加不变、换行反号、某行提公因子 $k$。",
        "**分块行列式交换前提**：$\\det\\begin{pmatrix}P&Q\\\\R&S\\end{pmatrix}=\\det(PS-RQ)$ **仅在 $PR=RP$ 或 $PQ=QP$ 时成立**；一般情况必须用 Schur 补 $\\det(P)\\det(S-RP^{-1}Q)$。",
        "**Sylvester 恒等式看清加减号**：证 $\\det(I_m+AB)=\\det(I_n+BA)$ 若构造 $\\begin{pmatrix}I_m&A\\\\B&I_n\\end{pmatrix}$ 得出的是减号，必须补收尾「将 $A$ 替换为 $-A$」。",
      ],
      M5: [
        "**特征多项式禁写 `= 0`**：$f_A(\\lambda)=|\\lambda I-A|$ 是多项式恒等式；算 $\\lambda I-A$ 时非对角元别漏负号；相似矩阵须写「特征值（含代数重数）相同」。",
        "**$AM$ vs $GM$ 与实对称规范**：可对角化判定须显式对比 $AM(\\lambda)$ 与 $GM(\\lambda)$（单特征值自动 $GM=AM=1$ 免算）；实对称阵重特征值必须先在特征子空间内正交化再单位化，别漏写谱分解 $A=\\sum\\lambda_i q_i q_i^\\top$。",
        "**半正定反例陷阱**：顺序主子式 $\\ge 0$ 对半正定**不充分**（反例 $\\mathrm{diag}(0,-1)$），须用特征值 $\\ge 0$ 或配方法 $x^\\top Ax\\ge 0$；题干专门点名讨论的参数值通常是 $|A_n|=0$ 的临界点信号。",
      ],
    },
    am: {
      ALL: [
        "**极限与泰勒**：洛必达前必查 `0/0` 或 `∞/∞` 且分母导数非零；泰勒展开到「首次不抵消的最低阶」，勿漏佩亚诺余项 $o(x^n)$。",
        "**积分与微分方程**：变限积分求导别漏外层链式法则；定积分换元必同步换上下限；微分方程通解别漏常数 $C$，特征根重根特解别忘乘 $x^k$。",
      ],
    },
  };

  function sliceGradingByModules(md, S, modules) {
    if (!md || !md.trim()) return { markdown: "", count: 0, matchedIds: [] };
    const lines = String(md).replace(/\r\n/g, "\n").split("\n");
    const blocks = [];
    let cur = null;
    for (const line of lines) {
      const hm = line.match(/^###\s+([TS]\d+)\b/);
      if (hm) {
        if (cur) blocks.push(cur);
        cur = { id: hm[1], lines: [line] };
      } else if (/^##\s+/.test(line) || (/^---\s*$/.test(line) && cur)) {
        if (cur) {
          blocks.push(cur);
          cur = null;
        }
      } else if (cur) {
        cur.lines.push(line);
      }
    }
    if (cur) blocks.push(cur);

    if (!modules || modules.length === 0) {
      return { markdown: md.trim(), count: blocks.length, matchedIds: blocks.map(b => b.id) };
    }
    const allowedIds = new Set(
      (S.problems || []).filter(p => modules.includes(p.module)).map(p => p.id)
    );
    const matched = blocks.filter(b => allowedIds.has(b.id));
    if (matched.length === 0) {
      return { markdown: "", count: 0, matchedIds: [] };
    }
    return {
      markdown: matched.map(b => b.lines.join("\n").trim()).join("\n\n---\n\n"),
      count: matched.length,
      matchedIds: matched.map(b => b.id),
    };
  }

  function buildPitfallsHtml(subjId, modules) {
    const map = EXAM_PITFALLS[subjId] || {};
    const keys = modules && modules.length > 0
      ? modules.filter(m => Array.isArray(map[m]))
      : Object.keys(map);
    const tips = keys.length > 0
      ? keys.flatMap(k => map[k].map(t => ({ mod: k, text: t })))
      : (map.ALL ? map.ALL.map(t => ({ mod: "", text: t })) : []);
    if (tips.length === 0) return "";
    const itemsHtml = tips.map(it =>
      `<li>${it.mod && it.mod !== "ALL" ? `<span class="badge muted pitfall-mod">${escapeHtml(it.mod)}</span> ` : ""}${renderMd(it.text).replace(/^<p>|<\/p>$/g, "")}</li>`
    ).join("");
    return `
      <div class="session-pitfalls-box math-content">
        <div class="pitfalls-head">⚠️ 考场针对性避坑提示（防非知识性丢分）</div>
        <ul class="pitfalls-list">${itemsHtml}</ul>
      </div>
    `;
  }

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
    const notesKey = `${subjId}:${day.date}`;
    if (notesKey !== lastSessionNotesKey) {
      notesEl.innerHTML = "Loading…";
      const fullMd = await getSubjectNotes(subjId);
      const dayLecs = subjId === "la" ? (day.lectures || []) : [];
      const sliced = sliceNotesByModules(fullMd, modules, wantChecklist, dayLecs);
      $("#sessionNotesTitle").textContent = `Core Knowledge · ${sliced.title}`;
      const lecTag = dayLecs.length
        ? ` · L${dayLecs[0]}${dayLecs.length > 1 ? `–L${dayLecs[dayLecs.length - 1]}` : ""}`
        : "";
      $("#sessionNotesSub").textContent = modules.length
        ? `Auto-matched from notes_core.md (${modules.join(", ")}${lecTag})`
        : "Exam checklist & key reminders from notes_core.md";
      notesEl.innerHTML = renderMd(sliced.markdown);
      typesetMath(notesEl);
      lastSessionNotesKey = notesKey;
    }

    const pIds = extractDayProblemIds(subjId, day);
    const isReviewDay = pIds.length === 0 && /错题|复盘/.test(day.task);
    const probContainer = $("#sessionProblemsList");
    let gradingMd = "";
    if (isReviewDay) {
      gradingMd = await getSubjectGrading(subjId);
    }
    const probsKey = `${subjId}:${day.date}:${pIds.join(",")}:${isReviewDay ? `${modules.join(",")}:${gradingMd.length}` : 0}`;
    if (probsKey !== lastSessionProbsKey) {
      if (pIds.length > 0) {
        const list = S.problems.filter(p => pIds.includes(p.id));
        $("#sessionProbTitle").textContent = `Assigned Practice (${pIds[0]}${pIds.length > 1 ? `–${pIds[pIds.length - 1]}` : ""})`;
        $("#sessionProbSub").textContent = `${list.length} problems scheduled for ${day.date}`;
        renderProblemCards(probContainer, S, list);
      } else if (isReviewDay) {
        const sliced = sliceGradingByModules(gradingMd, S, modules);
        const modLabel = modules.length ? modules.join(" / ") : "全部";
        $("#sessionProbTitle").textContent = `错题复盘 · 判卷要点 (${modLabel} · ${sliced.count} 题)`;
        $("#sessionProbSub").textContent = "来自 grading_notes.md（含完整题面、错因、推荐算法与考场避坑提示）";
        const pitfallsHtml = buildPitfallsHtml(subjId, modules);
        const gradingHtml = sliced.markdown
          ? `<div class="session-grading-body grading-body math-content">${renderMd(sliced.markdown)}</div>`
          : `
            <div class="session-empty-cta">
              <span>当前模块（${escapeHtml(modLabel)}）暂无已同步到线上 <code>grading_${escapeHtml(subjId)}.json</code> 的判卷记录。</span>
              <button type="button" class="btn btn-ghost btn-sm" onclick="enterSubject('${subjId}', 'grading')">查看全部判卷要点 →</button>
            </div>
          `;
        probContainer.innerHTML = pitfallsHtml + gradingHtml;
        typesetMath(probContainer);
      } else {
        $("#sessionProbTitle").textContent = "Practice Workbench";
        $("#sessionProbSub").textContent = "No fixed diagnostic problem range assigned for this session";
        probContainer.innerHTML = `
          <div class="session-empty-cta">
            <span>Self-study / mock prep session — review the knowledge summary above or open the full bank if needed.</span>
            <button type="button" class="btn btn-ghost btn-sm" onclick="enterSubject('${subjId}', 'practice')">Open Full Problem Bank →</button>
          </div>
        `;
      }
      lastSessionProbsKey = probsKey;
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
    let nextStr = "";
    if (diff <= 0) {
      nextStr = `${label} · IN PROGRESS`;
    } else {
      const days = Math.floor(diff / 86400000);
      const hrs = Math.floor((diff % 86400000) / 3600000);
      const pad = (n) => String(n).padStart(2, "0");
      nextStr = `NEXT EXAM · ${label} · ${days}D ${pad(hrs)}H`;
    }
    if (nextStr !== lastCountdownStr) {
      lastCountdownStr = nextStr;
      $("#countdownText").textContent = nextStr;
    }
  }

  function renderGlobalExamStrip() {
    if (!STATE) return;
    const el = $("#globalExamStrip");
    if (!el) return;
    if (activeTab !== "home") {
      el.style.display = "none";
      return;
    }
    el.style.display = "";
    const now = Date.now();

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
        switchTab("overview", { recordHistory: false, skipRender: true });
      }
      renderAll();
      window.scrollTo(0, 0);
      pushCurrentHistoryState(0);
    }
  };

  /* ========== Home: Global Overview ========== */
  function getTodayIso() {
    if (!IS_STATIC && STATE?.server_time) {
      return STATE.server_time.slice(0, 10);
    }
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function renderHome() {
    const todayIso = getTodayIso();
    const subjectIds = Object.keys(STATE.subjects || {});

    const dualHtml = subjectIds.map(sid => {
      const S = STATE.subjects[sid];
      const meta = SUBJ_EN[sid] || { name: S.name, short: S.short_name, formula: S.short_name };
      const day = S.schedule.find(d => !d.checked);
      if (!day) {
        return `
          <article class="dual-card">
            <div class="dual-card-head">
              <div class="dual-card-title">${escapeHtml(meta.name)}</div>
              <span class="badge ok">✓ 全部完成</span>
            </div>
            <div class="dual-main">
              <div class="dual-card-body" style="color:var(--text-muted)">${escapeHtml(S.name)} 的所有计划任务均已完成，可进入时间轴或题库自由巩固。</div>
              <div class="formula-box">${meta.formula}</div>
            </div>
            <div class="dual-card-actions">
              <button type="button" class="cta-full cta-ok" onclick="enterSubject('${sid}', 'overview')">Open ${escapeHtml(meta.short)} Timeline →</button>
            </div>
          </article>
        `;
      }

      let statusBadge = "";
      if (day.iso < todayIso) {
        statusBadge = `<span class="badge danger">滞后 · ${day.date} (${day.weekday})</span>`;
      } else if (day.iso === todayIso) {
        statusBadge = `<span class="badge p1">今日 · ${day.date} (${day.weekday})</span>`;
      } else {
        statusBadge = `<span class="badge ok">预告 · ${day.date} (${day.weekday})</span>`;
      }

      const matched = matchSlidesForDay(sid, day).slice(0, 4);
      const slideBtns = matched.map(s =>
        `<button type="button" class="btn btn-ghost btn-xs" onclick="event.stopPropagation(); openSlidePreview('${sid}', '${s.relpath}')">${escapeHtml(s.label)}</button>`
      ).join("");

      return `
        <article class="dual-card clickable" onclick="openStudySession('${sid}', '${day.date}')">
          <div class="dual-card-head">
            <div>
              <span class="dual-card-title">${escapeHtml(meta.name)}</span>
              <span class="dual-card-budget">· ${escapeHtml(day.budget)}</span>
            </div>
            <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
              ${statusBadge}
              <span class="badge p${day.phase}">PHASE 0${day.phase}</span>
            </div>
          </div>
          <div class="dual-main">
            <div class="dual-card-body math-content">${renderMd(day.task)}</div>
            <div class="formula-box">${meta.formula}</div>
          </div>
          <div class="dual-card-slides">${slideBtns || `<span style="font-size:12px;color:var(--text-muted)">Materials: ${escapeHtml(day.materials)}</span>`}</div>
          <div class="dual-card-actions">
            <button type="button" class="cta-full cta-primary" onclick="event.stopPropagation(); toggleHomeCheck('${sid}', '${day.date}', true)">
              Mark ${day.date} Complete →
            </button>
            <button type="button" class="dual-sub-link" onclick="event.stopPropagation(); enterSubject('${sid}', 'overview')">Open ${escapeHtml(meta.short)} Workbench →</button>
          </div>
        </article>
      `;
    }).join("");

    const dualEl = $("#dualFocusGrid");
    dualEl.innerHTML = dualHtml;
    typesetMath(dualEl);

    const kpiCards = subjectIds.map(sid => {
      const S = STATE.subjects[sid];
      const meta = SUBJ_EN[sid] || { name: S.name, short: S.short_name };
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
          <div class="kpi-label">${escapeHtml(meta.name)} · Check-in</div>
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
    if (nextVal === true) syncProgressToGitHub(`${sid} ${dateKey}`);
    renderAll();
  };

  window.enterSubject = (sid, tabName) => {
    replaceCurrentHistoryState();
    activeSubject = sid;
    localStorage.setItem("fc26_subject", sid);
    switchTab(tabName || "overview", { recordHistory: false, skipRender: true });
    renderAll();
    window.scrollTo(0, 0);
    pushCurrentHistoryState(0);
  };

  /* ========== Subject Views ========== */

  function updateNavPills() {
    if (!STATE) return;
    const S = curSubj();
    const totalDays = S.schedule.length;
    const doneDays = S.schedule.filter(d => d.checked).length;
    const totalProbs = S.problems.length;
    const pStatus = S.progress.problem_status || {};
    const mastered = S.problems.filter(p => pStatus[p.id] === "mastered").length;
    const review = S.problems.filter(p => pStatus[p.id] === "review").length;
    const wrong = S.problems.filter(p => pStatus[p.id] === "wrong").length;

    const dailyPill = $("#navDailyPill");
    if (dailyPill) {
      dailyPill.textContent = `${doneDays}/${totalDays}`;
      dailyPill.title = `${S.short_name} 已完成 ${doneDays} / ${totalDays} 天`;
    }
    const pracPill = $("#navPracPill");
    if (pracPill) {
      pracPill.textContent = `${mastered}/${totalProbs}`;
      pracPill.title = `${S.short_name} 已掌握 ${mastered} / ${totalProbs} 题（待二刷 ${review} · 错题 ${wrong}）`;
    }
  }

  function renderKPIs() {
    updateNavPills();
    const S = curSubj();
    const totalDays = S.schedule.length;
    const doneDays = S.schedule.filter(d => d.checked).length;
    const totalProbs = S.problems.length;
    const pStatus = S.progress.problem_status || {};
    const mastered = S.problems.filter(p => pStatus[p.id] === "mastered").length;
    const weakCount = S.problems.filter(p => ["wrong", "review"].includes(pStatus[p.id])).length;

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
        <span class="leg p3"><i></i>阶段三 板块题型通关 (01/01–01/04)</span>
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
        openStudySession(activeSubject, el.dataset.date);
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
        await saveProgress(activeSubject, { schedule_checks: { [dt]: cb.checked } }, `${S.short_name} ${dt} 已保存`);
        if (cb.checked === true) syncProgressToGitHub(`${activeSubject} ${dt}`);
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

  function isProblemDone(S, pid) {
    if (!S || !pid) return false;
    const grades = loadAiGrades()[S.id] || {};
    if (Boolean(grades[pid]) || Boolean(REMOTE_GRADED_IDS[S.id]?.has(pid))) return true;
    const note = (S.progress?.problem_notes?.[pid] || "").trim();
    const status = S.progress?.problem_status?.[pid];
    return Boolean(note) || Boolean(status && status !== "todo");
  }

  function renderProblems() {
    const S = curSubj();
    $("#practiceTitle").textContent = `${S.name} · 刷题与诊断工作台`;
    renderPracticeModuleOptions();

    const modF = $("#pracModFilter").value;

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

    const hideBtn = $("#btnHideDoneProbs");
    if (hideBtn) {
      hideBtn.classList.toggle("active", hideDoneProbs);
      hideBtn.setAttribute("aria-pressed", hideDoneProbs ? "true" : "false");
    }

    const modScoped = S.problems.filter(p => {
      if (hasSubset && !pracIdFilter.ids.includes(p.id)) return false;
      if (modF !== "all" && p.module !== modF) return false;
      return true;
    });
    const doneInScope = modScoped.filter(p => isProblemDone(S, p.id)).length;
    const applyHide = hideDoneProbs && !hasSubset;
    const filtered = applyHide ? modScoped.filter(p => !isProblemDone(S, p.id)) : modScoped;

    if (applyHide) {
      $("#practiceSummary").textContent = `当前显示 ${filtered.length} / ${S.problems.length} 题（已隐藏 ${doneInScope} 道已做题）`;
    } else {
      $("#practiceSummary").textContent = `当前显示 ${filtered.length} / ${S.problems.length} 题（含 ${doneInScope} 道已做题）`;
    }

    const container = $("#problemsList");
    if (filtered.length === 0 && applyHide && doneInScope > 0) {
      container.innerHTML = `
        <div class="grading-empty" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
          <span>当前筛选范围内的 ${doneInScope} 道题都已做完！</span>
          <button type="button" class="btn btn-ghost btn-xs" id="btnShowAllProbsInline">显示全部题目</button>
        </div>
      `;
      $("#btnShowAllProbsInline")?.addEventListener("click", () => {
        hideDoneProbs = false;
        localStorage.setItem("fc26_hide_done_probs", "0");
        renderProblems();
      });
      return;
    }
    renderProblemCards(container, S, filtered);
  }

  async function renderGradingNotes() {
    const S = curSubj();
    $("#gradingTitle").textContent = `${S.name} · 判卷要点与考场提分速查`;
    $("#gradingSub").textContent = "错误/扣分点 · 更简推荐算法 · 考场验算与秒杀拓展（grading_notes.md）";
    updateGradingSyncBadge(activeSubject);
    const bodyEl = $("#gradingNotesBody");
    bodyEl.innerHTML = "Loading…";
    const md = await getSubjectGrading(activeSubject);
    if (!md || !md.trim()) {
      bodyEl.innerHTML = `<div class="grading-empty">暂无 ${escapeHtml(S.short_name)} 判卷要点；完成阶段一题目并批改生成 <code>grading_notes.md</code> 后会自动在此展示。</div>`;
      return;
    }
    bodyEl.innerHTML = renderMd(md);
    typesetMath(bodyEl);
  }

  /* ========== Tabs, Sidebar, Theme, Drawer ========== */
  function updateTopHeader() {
    const S = curSubj();
    const subjEn = enName(activeSubject);
    const titles = {
      home: ["Study Overview", "Fall Term · Daily Focus & Exam Readiness"],
      overview: [`${subjEn} · Timeline`, `${S.exam.date} · ${S.exam.room} · Target ${S.target_score}`],
      daily: [`${subjEn} · Check-in & Slides`, `Bidirectional sync with study_schedule.md`],
      practice: [`${subjEn} · Practice Workbench`, `Problem Bank · Stage 1 + Stage 2 (${S.problems.length} problems)`],
      grading: [`${subjEn} · Grading Notes`, `判卷要点、错因复盘与考场秒杀速查`],
      english: ["WordPulse · Academic English II", "12/29 08:00 · Room 1102 · Vocabulary Trainer"],
      politics: ["Politics · Exam Overview", "12/30 14:00 · Room 3103 · Sprint Cadence"],
      session: [`${subjEn} · Study Session`, `${sessionState?.date || ""} · Core Knowledge & Assigned Practice`],
    };
    const [t, sub] = titles[activeTab] || titles.home;
    if ($("#pageTitle")) $("#pageTitle").textContent = t;
    if ($("#pageSub")) $("#pageSub").textContent = sub;
  }

  function updateBrandSwitcher() {
    const titleEl = $("#brandTitle");
    if (!titleEl) return;

    let activeKey = activeSubject;
    if (activeTab === "home") {
      activeKey = "home";
      titleEl.textContent = "Academic Atelier";
    } else if (activeTab === "english") {
      activeKey = "english";
      titleEl.textContent = "Academic English";
    } else if (activeTab === "politics") {
      activeKey = "politics";
      titleEl.textContent = "Politics";
    } else {
      titleEl.textContent = enName(activeSubject);
    }

    $$("#brandSwitcherMenu .brand-menu-item").forEach(item => {
      item.classList.toggle("active", item.dataset.switch === activeKey);
    });
  }

  function closeBrandMenu() {
    const menu = $("#brandSwitcherMenu");
    const btn = $("#btnBrandSwitcher");
    if (menu) menu.hidden = true;
    if (btn) btn.setAttribute("aria-expanded", "false");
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
    updateBrandSwitcher();
    renderCountdown();
    renderGlobalExamStrip();
    if (!opts.skipRender) {
      renderVisibleTab();
    }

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

  function renderVisibleTab() {
    if (!STATE) return;
    if (activeTab === "home" && TAB_DIRTY.home) {
      renderHome();
      TAB_DIRTY.home = false;
    } else if (activeTab === "overview" && TAB_DIRTY.overview) {
      renderKPIs();
      renderTimeline();
      TAB_DIRTY.overview = false;
    } else if (activeTab === "daily" && TAB_DIRTY.daily) {
      renderScheduleTable();
      renderSlides();
      TAB_DIRTY.daily = false;
    } else if (activeTab === "practice" && TAB_DIRTY.practice) {
      renderProblems();
      TAB_DIRTY.practice = false;
    } else if (activeTab === "grading" && TAB_DIRTY.grading) {
      renderGradingNotes();
      TAB_DIRTY.grading = false;
    }
  }

  function renderAll() {
    markAllTabsDirty();
    updateTopHeader();
    updateBrandSwitcher();
    updateNavPills();
    renderCountdown();
    renderGlobalExamStrip();
    renderVisibleTab();
  }

  async function loadState(toastMsg) {
    const forceStatic = location.hostname.endsWith("github.io") || location.protocol === "file:";
    if (!forceStatic) {
      try {
        const res = await fetch("/api/state", { cache: "no-store" });
        if (!res.ok) throw new Error("API unavailable");
        STATE = await res.json();
        IS_STATIC = false;
      } catch {
        IS_STATIC = true;
      }
    } else {
      IS_STATIC = true;
    }
    if (IS_STATIC) {
      STATE = await apiGet("./data/state.json");
      const now = new Date();
      STATE.today = `${String(now.getMonth() + 1).padStart(2, "0")}/${String(now.getDate()).padStart(2, "0")}`;
      try {
        const remoteProg = await apiGet("./data/progress.json");
        applyRemoteProgress(remoteProg);
      } catch {}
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

    $("#btnBrandSwitcher")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const menu = $("#brandSwitcherMenu");
      if (!menu) return;
      const open = menu.hidden;
      menu.hidden = !open;
      $("#btnBrandSwitcher").setAttribute("aria-expanded", String(open));
    });

    $$("#brandSwitcherMenu .brand-menu-item").forEach(item => {
      item.addEventListener("click", () => {
        const target = item.dataset.switch;
        closeBrandMenu();
        if (target === "home" || target === "english" || target === "politics") {
          switchTab(target);
          return;
        }
        if (target === "am" || target === "la") {
          if (target === activeSubject && !["home", "english", "politics", "session"].includes(activeTab)) return;
          replaceCurrentHistoryState();
          activeSubject = target;
          localStorage.setItem("fc26_subject", target);
          if (["home", "english", "politics", "session"].includes(activeTab)) {
            switchTab("overview", { recordHistory: false, skipRender: true });
          }
          renderAll();
          window.scrollTo(0, 0);
          pushCurrentHistoryState(0);
        }
      });
    });

    document.addEventListener("click", (e) => {
      const menu = $("#brandSwitcherMenu");
      if (menu && !menu.hidden && !e.target.closest(".sb-header")) {
        closeBrandMenu();
      }
    });

    $("#btnSidebarToggle").addEventListener("click", () => {
      closeBrandMenu();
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
    $("#btnHideDoneProbs")?.addEventListener("click", () => {
      hideDoneProbs = !hideDoneProbs;
      localStorage.setItem("fc26_hide_done_probs", hideDoneProbs ? "1" : "0");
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

    $("#btnAiSettings")?.addEventListener("click", openAiSettingsModal);
    $("#btnCloseAiSettings")?.addEventListener("click", closeAiSettingsModal);
    $("#aiSettingsBackdrop")?.addEventListener("click", closeAiSettingsModal);
    $("#btnTestAiConn")?.addEventListener("click", testAiAndGitHubConnection);
    $("#btnSyncGradingNow")?.addEventListener("click", () => syncCurrentGradingToGitHub(activeSubject));
    $("#btnSaveAiSettings")?.addEventListener("click", () => {
      const cfg = {
        baseUrl: ($("#aiBaseUrl")?.value || "").trim() || DEFAULT_AI_SETTINGS.baseUrl,
        apiKey: ($("#aiApiKey")?.value || "").trim(),
        model: ($("#aiModel")?.value || "").trim() || DEFAULT_AI_SETTINGS.model,
        ghToken: ($("#ghToken")?.value || "").trim(),
        ghRepo: ($("#ghRepo")?.value || "").trim() || DEFAULT_AI_SETTINGS.ghRepo,
      };
      saveAiSettings(cfg);
      closeAiSettingsModal();
      showToast("AI 与同步设置已保存（仅存本地浏览器）");
    });

    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      closeBrandMenu();
      closeAiSettingsModal();
      if ($("#notesDrawer")?.classList.contains("open")) {
        closeNotes();
      }
    });
  }

  initSidebar();
  initTheme();
  updateAiSettingsIndicator();
  bindEvents();
  loadState();
  setInterval(renderCountdown, 30000);
})();
