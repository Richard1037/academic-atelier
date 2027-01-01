#!/usr/bin/env python3
"""
期末备考多科统一作战台 · 本地轻量后端 (零第三方依赖)
支持：高等数学Ⅰ + 高等代数Ⅰ + WordPulse 背单词
用法: python server.py [--port 8765] [--open]
"""
import argparse
import glob
import json
import mimetypes
import os
import re
import sys
import threading
import urllib.parse
import webbrowser
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DASHBOARD_DIR = os.path.dirname(os.path.abspath(__file__))
LA_FINAL_DIR = os.path.dirname(DASHBOARD_DIR)
LA_ROOT_DIR = os.path.dirname(LA_FINAL_DIR)
NOTE_ROOT_DIR = os.path.dirname(LA_ROOT_DIR)
AM_ROOT_DIR = os.path.join(NOTE_ROOT_DIR, "advanced-mathematics")
AM_FINAL_DIR = os.path.join(AM_ROOT_DIR, "final")

PROGRESS_PATH = os.path.join(DASHBOARD_DIR, "progress.json")
LOCK = threading.Lock()

ENGLISH_INFO = {
    "name": "WordPulse · 大学英语综合Ⅱ",
    "url": "https://richard1037.github.io/wordpulse/",
    "repo": "https://github.com/Richard1037/wordpulse",
    "exam_date": "2026-12-29 08:00",
    "room": "教一 1102",
}

SUBJECTS_META = {
    "am": {
        "id": "am",
        "name": "高等数学Ⅰ",
        "short_name": "高数Ⅰ",
        "root_dir": AM_ROOT_DIR,
        "final_dir": AM_FINAL_DIR,
        "schedule_path": os.path.join(AM_FINAL_DIR, "study_schedule.md"),
        "notes_path": os.path.join(AM_FINAL_DIR, "notes_core.md"),
        "grading_path": os.path.join(AM_FINAL_DIR, "grading_notes.md"),
        "exam": {
            "name": "高等数学Ⅰ",
            "date": "2026-12-28 08:00",
            "short": "12/28",
            "room": "教一 1304",
        },
        "target_score": "85+",
        "goal_lines": [85, 90],
        "modules": [
            {"id": "M1", "name": "极限、连续与一元微分基础", "lectures": "§1.1–2.6", "weight": "低–中"},
            {"id": "M2", "name": "不定积分与定积分计算", "lectures": "§2.7–3.4", "weight": "核心高"},
            {"id": "M3", "name": "定积分的几何应用", "lectures": "§3.5", "weight": "高"},
            {"id": "M4", "name": "中值定理、洛必达、泰勒与极值", "lectures": "§4.1–4.6", "weight": "核心高"},
            {"id": "M5", "name": "向量代数与空间解析几何", "lectures": "§5.1–5.5", "weight": "中高"},
            {"id": "M6", "name": "多元函数、极限与连续", "lectures": "§6.1–6.3", "weight": "高"},
        ],
    },
    "la": {
        "id": "la",
        "name": "高等代数Ⅰ",
        "short_name": "高代Ⅰ",
        "root_dir": LA_ROOT_DIR,
        "final_dir": LA_FINAL_DIR,
        "schedule_path": os.path.join(LA_FINAL_DIR, "study_schedule.md"),
        "notes_path": os.path.join(LA_FINAL_DIR, "notes_core.md"),
        "grading_path": os.path.join(LA_FINAL_DIR, "grading_notes.md"),
        "exam": {
            "name": "高等代数Ⅰ（计算机类）",
            "date": "2027-01-04 14:00",
            "short": "01/04",
            "room": "教一 1402",
        },
        "target_score": "90+ / 95+",
        "goal_lines": [90, 95],
        "modules": [
            {"id": "M1", "name": "方程组、矩阵分解与子空间基础", "lectures": "L01–L12", "weight": "低–中"},
            {"id": "M2", "name": "Ax=b 全解、基维数与四大子空间", "lectures": "L13–L15", "weight": "中高"},
            {"id": "M3", "name": "正交子空间、投影、最小二乘与 QR", "lectures": "L16–L19", "weight": "高"},
            {"id": "M4", "name": "行列式全解（性质、展开、Cramer、分块）", "lectures": "L20–L23", "weight": "高"},
            {"id": "M5", "name": "特征值、对角化、实对称与正定矩阵", "lectures": "L24–L27", "weight": "核心高"},
        ],
    },
}


def default_subject_progress(subj_id):
    if subj_id == "am":
        return {
            "schedule_checks": {},
            "problem_status": {},
            "problem_notes": {},
            "module_mastery": {"M1": 75, "M2": 65, "M3": 65, "M4": 60, "M5": 50, "M6": 30},
            "mock_scores": [
                {"id": "M1", "name": "高数全真模拟卷 M1", "date": "12/24", "score": None, "note": ""},
                {"id": "M2", "name": "高数全真模拟卷 M2", "date": "12/25", "score": None, "note": ""},
                {"id": "M3", "name": "高数全真模拟卷 M3", "date": "12/26", "score": None, "note": ""},
            ],
        }
    return {
        "schedule_checks": {},
        "problem_status": {},
        "problem_notes": {},
        "module_mastery": {"M1": 75, "M2": 65, "M3": 60, "M4": 60, "M5": 40},
        "mock_scores": [
            {"id": "F1", "name": "全真模拟卷 F1", "date": "12/31", "score": None, "note": ""},
            {"id": "F2", "name": "全真模拟卷 F2", "date": "01/01", "score": None, "note": ""},
            {"id": "F3", "name": "全真模拟卷 F3", "date": "01/02", "score": None, "note": ""},
        ],
    }


def default_root_progress():
    return {
        "version": 2,
        "subjects": {
            "am": default_subject_progress("am"),
            "la": default_subject_progress("la"),
        },
        "updated_at": "",
    }


def ensure_progress_schema(raw):
    """兼容旧版单科 progress.json，无损迁移到 subjects.la 并补齐 subjects.am"""
    migrated = False
    if "subjects" not in raw or not isinstance(raw.get("subjects"), dict):
        la_prog = default_subject_progress("la")
        for key in ("schedule_checks", "problem_status", "problem_notes", "module_mastery", "mock_scores"):
            if key in raw:
                la_prog[key] = raw[key]
        data = default_root_progress()
        data["subjects"]["la"] = la_prog
        migrated = True
    else:
        data = raw
        data["version"] = 2
        for sid in ("am", "la"):
            defaults = default_subject_progress(sid)
            if sid not in data["subjects"] or not isinstance(data["subjects"][sid], dict):
                data["subjects"][sid] = defaults
                migrated = True
            else:
                for k, v in defaults.items():
                    if k not in data["subjects"][sid]:
                        data["subjects"][sid][k] = json.loads(json.dumps(v))
                        migrated = True
    return data, migrated


def save_progress_unlocked(data):
    data["updated_at"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    with open(PROGRESS_PATH, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


def load_progress():
    with LOCK:
        if not os.path.exists(PROGRESS_PATH):
            data = default_root_progress()
            save_progress_unlocked(data)
            return data
        with open(PROGRESS_PATH, "r", encoding="utf-8") as f:
            raw = json.load(f)
        data, migrated = ensure_progress_schema(raw)
        if migrated:
            save_progress_unlocked(data)
        return data


def sync_schedule_markdown(subj_id, schedule_checks):
    """双向同步：把勾选状态回写到对应科目的 study_schedule.md 的 [ ] / [x]"""
    schedule_path = SUBJECTS_META[subj_id]["schedule_path"]
    if not os.path.exists(schedule_path):
        return
    with open(schedule_path, "r", encoding="utf-8") as f:
        lines = f.readlines()

    changed = False
    new_lines = []
    date_re = re.compile(r"^\|\s*\*{0,2}(\d{2}/\d{2})(?:（[^）]+）)?\*{0,2}\s*\|")
    box_re = re.compile(r"\|\s*\[([ xX])\]\s*\|\s*$")

    for line in lines:
        dm = date_re.match(line)
        bm = box_re.search(line)
        if dm and bm:
            date_key = dm.group(1)
            if date_key in schedule_checks:
                mark = "x" if schedule_checks[date_key] else " "
                updated = box_re.sub(f"| [{mark}] |\n", line)
                if updated != line:
                    changed = True
                    line = updated
        new_lines.append(line)

    if changed:
        with open(schedule_path, "w", encoding="utf-8") as f:
            f.writelines(new_lines)


def _sec_tuple(sec_str):
    parts = sec_str.split(".")
    return (int(parts[0]), int(parts[1]))


def _extract_am_sections(text):
    """从高数日程文本提取所有小节区间，返回 [(a_tuple, b_tuple), ...]"""
    ranges = []
    for m in re.finditer(r"(\d+\.\d+)(?:\s*[–-]\s*(\d+\.\d+|\d+))?", text):
        a = _sec_tuple(m.group(1))
        if m.group(2):
            if "." in m.group(2):
                b = _sec_tuple(m.group(2))
            else:
                b = (a[0], int(m.group(2)))
        else:
            b = a
        ranges.append((a, b))
    return ranges


def parse_schedule(subj_id, subj_progress):
    """解析指定科目的 study_schedule.md"""
    schedule_path = SUBJECTS_META[subj_id]["schedule_path"]
    items = []
    if not os.path.exists(schedule_path):
        return items

    with open(schedule_path, "r", encoding="utf-8") as f:
        text = f.read()

    phase = 1
    date_re = re.compile(r"^\|\s*\*{0,2}(\d{2}/\d{2})(?:（([^）]+)）)?\*{0,2}\s*\|")

    for line in text.splitlines():
        if line.startswith("## 阶段一"):
            phase = 1
            continue
        elif line.startswith("## 阶段二"):
            phase = 2
            continue
        elif line.startswith("## 阶段三"):
            phase = 3
            continue

        m = date_re.match(line)
        if not m:
            continue
        cols = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cols) < 4:
            continue

        date_key = m.group(1)
        year = "2027" if date_key.startswith("01/") else "2026"
        iso_date = f"{year}-{date_key.replace('/', '-')}"
        md_checked = cols[-1].lower() == "[x]"
        checked = subj_progress.get("schedule_checks", {}).get(date_key, md_checked)

        if subj_id == "la":
            if phase in (1, 2):
                weekday = cols[1]
                task = cols[2]
                materials = cols[3]
                budget = "1–1.5h" if phase == 1 else "20–30min"
            else:
                weekday = m.group(2) or ""
                task = f"**上午**：{cols[1]}<br>**下午**：{cols[2]}<br>**晚间**：{cols[3]}"
                materials = "板块题型通关（practice_stage2.md）/ 错题复盘" if date_key != "01/04" else "notes_core.md 速查 / 防丢分清单"
                budget = "6–8h" if date_key != "01/04" else "上午保温 + 14:00考试"

            lectures = []
            for lm in re.finditer(r"L(\d{1,2})(?:[–-]L?(\d{1,2}))?", task + " " + materials):
                a = int(lm.group(1))
                b = int(lm.group(2)) if lm.group(2) else a
                for x in range(a, min(b, 35) + 1):
                    if x not in lectures:
                        lectures.append(x)
            for lm in re.finditer(r"`(\d{1,2})[–-](\d{1,2})`", materials):
                for x in range(int(lm.group(1)), int(lm.group(2)) + 1):
                    if x not in lectures:
                        lectures.append(x)
            refs = [f"L{x}" for x in sorted(lectures)]
        else:
            weekday = cols[1]
            task = cols[2]
            materials = cols[3]
            if phase == 1:
                budget = "1–1.5h"
            elif date_key == "12/27":
                budget = "2–2.5h"
            elif date_key == "12/28":
                budget = "08:00 考试"
            else:
                budget = "3–4h"
            lectures = []
            refs = []
            # Match section ranges for AM slides
            for a, b in _extract_am_sections(task + " " + materials):
                refs.append(f"{a[0]}.{a[1]}-{b[0]}.{b[1]}")
            if "fallfinal25" in (task + " " + materials):
                refs.append("fallfinal25")

        items.append({
            "date": date_key,
            "iso": iso_date,
            "weekday": weekday,
            "phase": phase,
            "budget": budget,
            "task": task,
            "materials": materials,
            "lectures": sorted(lectures),
            "refs": refs,
            "checked": checked,
        })
    return items


def parse_problems(subj_id):
    """解析指定科目的 practice_stage1.md、practice_stage2.md 与 practice_past25.md（网站端不展示答案解析）"""
    final_dir = SUBJECTS_META[subj_id]["final_dir"]
    problems = []

    def load_file(filename, source_label):
        q_path = os.path.join(final_dir, filename)
        if not os.path.exists(q_path):
            return
        with open(q_path, "r", encoding="utf-8") as f:
            q_text = f.read()

        current_module = "M1"
        cur = None

        def flush():
            if cur:
                cur["statement"] = re.sub(r"\n---\s*$", "", "\n".join(cur["lines"]).strip()).strip()
                del cur["lines"]
                cur["solution"] = ""
                problems.append(cur)

        for ln in q_text.splitlines():
            pm = re.match(r"^##\s+Part\s+[A-Z].*?[\(（](M\d)", ln)
            if pm:
                flush()
                cur = None
                current_module = pm.group(1)
                continue
            tm = re.match(r"^###\s+([TSP]\d+)\s*·\s*(.+)$", ln)
            if tm:
                flush()
                tid = tm.group(1).strip()
                title = tm.group(2).strip()
                pts_m = re.search(r"(\d+)\s*分", title)
                pts = int(pts_m.group(1)) if pts_m else 10
                cur = {
                    "id": tid,
                    "source": source_label,
                    "module": current_module,
                    "title": title,
                    "points": pts,
                    "lines": [],
                }
                continue
            if cur is not None:
                cur["lines"].append(ln)
        flush()

    load_file("practice_stage1.md", "Stage 1 诊断巩固")
    load_file("practice_stage2.md", "Stage 2 板块题型通关" if subj_id == "la" else "Stage 2 拔高专题")
    load_file("practice_past25.md", "2025 期末真题")
    return problems


def scan_la_slides():
    slides_by_lec = {}
    module_map = [(1, 12, "M1"), (13, 15, "M2"), (16, 19, "M3"), (20, 23, "M4"), (24, 35, "M5")]

    # Primary: unified linear-algebra/slide/ directory
    slide_dir = os.path.join(LA_ROOT_DIR, "slide")
    if os.path.isdir(slide_dir):
        for pdf in sorted(glob.glob(os.path.join(slide_dir, "*slide*.pdf"))):
            base = os.path.basename(pdf)
            m = re.search(r"(\d+)", base)
            if not m:
                continue
            i = int(m.group(1))
            mod = next((m_id for a, b, m_id in module_map if a <= i <= b), "M5")
            rel = os.path.relpath(pdf, LA_ROOT_DIR).replace("\\", "/")
            slides_by_lec[i] = {
                "key": f"L{i}",
                "label": f"第 {i} 讲",
                "lecture": i,
                "module": mod,
                "name": base,
                "relpath": rel,
                "type": "pdf",
            }

    # Fallback: legacy numbered folders (and 1/1.md)
    for i in range(1, 36):
        if i in slides_by_lec:
            continue
        folder = os.path.join(LA_ROOT_DIR, str(i))
        if not os.path.isdir(folder):
            continue
        pdfs = sorted(glob.glob(os.path.join(folder, "*slide*.pdf")))
        md_fallback = sorted(glob.glob(os.path.join(folder, "*.md")))
        mod = next((m_id for a, b, m_id in module_map if a <= i <= b), "M5")
        if pdfs:
            rel = os.path.relpath(pdfs[0], LA_ROOT_DIR).replace("\\", "/")
            slides_by_lec[i] = {
                "key": f"L{i}",
                "label": f"第 {i} 讲",
                "lecture": i,
                "module": mod,
                "name": os.path.basename(pdfs[0]),
                "relpath": rel,
                "type": "pdf",
            }
        elif md_fallback and i == 1:
            rel = os.path.relpath(md_fallback[0], LA_ROOT_DIR).replace("\\", "/")
            slides_by_lec[i] = {
                "key": f"L{i}",
                "label": f"第 {i} 讲",
                "lecture": i,
                "module": mod,
                "name": os.path.basename(md_fallback[0]),
                "relpath": rel,
                "type": "md",
            }

    return [slides_by_lec[k] for k in sorted(slides_by_lec)]


def _am_module_for_sec(ch, sec):
    if ch == 1:
        return "M1"
    if ch == 2:
        return "M1" if sec <= 6 else "M2"
    if ch == 3:
        return "M3" if sec >= 5 else "M2"
    if ch == 4:
        return "M4"
    if ch == 5:
        return "M5"
    return "M6"


def scan_am_slides():
    slides = []
    slide_root = os.path.join(AM_ROOT_DIR, "slide")
    if not os.path.isdir(slide_root):
        return slides

    for ch_dir in sorted(os.listdir(slide_root)):
        full_dir = os.path.join(slide_root, ch_dir)
        if not os.path.isdir(full_dir):
            continue
        for fname in sorted(os.listdir(full_dir)):
            if not fname.lower().endswith(".pdf"):
                continue
            full_path = os.path.join(full_dir, fname)
            rel = os.path.relpath(full_path, AM_ROOT_DIR).replace("\\", "/")
            m = re.match(r"(\d+)\.(\d+)(?:[-–](\d+)\.(\d+))?", fname)
            if m:
                ch1, sec1 = int(m.group(1)), int(m.group(2))
                ch2 = int(m.group(3)) if m.group(3) else ch1
                sec2 = int(m.group(4)) if m.group(4) else sec1
                sec_label = f"§{ch1}.{sec1}" + (f"–{ch2}.{sec2}" if m.group(3) else "")
                mod = _am_module_for_sec(ch1, sec1)
            else:
                ch_m = re.search(r"(\d+)", ch_dir)
                ch1 = int(ch_m.group(1)) if ch_m else 6
                sec1, ch2, sec2 = 1, ch1, 1
                sec_label = f"Ch.{ch1}"
                mod = _am_module_for_sec(ch1, 1)

            slides.append({
                "key": f"{ch1}.{sec1}-{ch2}.{sec2}",
                "label": sec_label,
                "sec_start": [ch1, sec1],
                "sec_end": [ch2, sec2],
                "module": mod,
                "name": fname,
                "relpath": rel,
                "type": "pdf",
            })
    slides.sort(key=lambda s: (s["sec_start"][0], s["sec_start"][1], s["name"]))
    return slides


def scan_folder(root_dir, target_dir):
    res = []
    if not os.path.isdir(target_dir):
        return res
    for name in sorted(os.listdir(target_dir)):
        if name.startswith("_") or name.startswith("."):
            continue
        full = os.path.join(target_dir, name)
        if os.path.isfile(full):
            rel = os.path.relpath(full, root_dir).replace("\\", "/")
            res.append({"name": name, "relpath": rel, "size": os.path.getsize(full)})
    return res


def scan_am_past_exams():
    res = []
    for f in scan_folder(AM_ROOT_DIR, AM_FINAL_DIR):
        if f["name"].lower().endswith(".pdf"):
            res.append(f)
    return res


def safe_resolve(subj_id, relpath):
    """安全校验路径必须在指定学科的 root_dir 内"""
    if subj_id not in SUBJECTS_META:
        return None
    root_dir = SUBJECTS_META[subj_id]["root_dir"]
    relpath = urllib.parse.unquote(relpath).lstrip("/\\")
    full = os.path.normpath(os.path.join(root_dir, relpath))
    if not full.lower().startswith(os.path.normpath(root_dir).lower()):
        return None
    if not os.path.isfile(full):
        return None
    return full


class DashboardHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        if sys.stdout is not None:
            print(f"[{datetime.now().strftime('%H:%M:%S')}] {self.address_string()} {format % args}")

    def send_json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, path, inline=True):
        ctype, _ = mimetypes.guess_type(path)
        if not ctype:
            ctype = "application/octet-stream"
        if path.endswith(".md"):
            ctype = "text/plain; charset=utf-8"
        elif path.endswith(".css"):
            ctype = "text/css; charset=utf-8"
        elif path.endswith(".js"):
            ctype = "application/javascript; charset=utf-8"
        elif path.endswith(".html"):
            ctype = "text/html; charset=utf-8"

        with open(path, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        if inline and path.lower().endswith(".pdf"):
            self.send_header("Content-Disposition", "inline")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path == "/" or path == "/index.html":
            return self.send_file(os.path.join(DASHBOARD_DIR, "index.html"))
        if path in ("/styles.css", "/app.js", "/favicon.svg"):
            return self.send_file(os.path.join(DASHBOARD_DIR, path.lstrip("/")))

        if path == "/api/state":
            progress = load_progress()
            am_prog = progress["subjects"]["am"]
            la_prog = progress["subjects"]["la"]

            state = {
                "server_time": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                "today": datetime.now().strftime("%m/%d"),
                "exams": [
                    {"name": "高等数学Ⅰ", "date": "2026-12-28 08:00", "short": "12/28", "room": "教一 1304", "subject": "am"},
                    {"name": "大学英语综合Ⅱ", "date": "2026-12-29 08:00", "short": "12/29", "room": "教一 1102", "subject": "english"},
                    {"name": "习概", "date": "2026-12-30 14:00", "short": "12/30", "room": "教三 3103", "subject": "politics"},
                    {"name": "高等代数Ⅰ（计算机类）", "date": "2027-01-04 14:00", "short": "01/04", "room": "教一 1402", "subject": "la"},
                ],
                "english": ENGLISH_INFO,
                "subjects": {
                    "am": {
                        "id": "am",
                        "name": SUBJECTS_META["am"]["name"],
                        "short_name": SUBJECTS_META["am"]["short_name"],
                        "exam": SUBJECTS_META["am"]["exam"],
                        "target_score": SUBJECTS_META["am"]["target_score"],
                        "goal_lines": SUBJECTS_META["am"]["goal_lines"],
                        "modules": SUBJECTS_META["am"]["modules"],
                        "schedule": parse_schedule("am", am_prog),
                        "problems": parse_problems("am"),
                        "slides": scan_am_slides(),
                        "mocks": scan_folder(AM_ROOT_DIR, os.path.join(AM_FINAL_DIR, "mocks")),
                        "past_exams": scan_am_past_exams(),
                        "progress": am_prog,
                    },
                    "la": {
                        "id": "la",
                        "name": SUBJECTS_META["la"]["name"],
                        "short_name": SUBJECTS_META["la"]["short_name"],
                        "exam": SUBJECTS_META["la"]["exam"],
                        "target_score": SUBJECTS_META["la"]["target_score"],
                        "goal_lines": SUBJECTS_META["la"]["goal_lines"],
                        "modules": SUBJECTS_META["la"]["modules"],
                        "schedule": parse_schedule("la", la_prog),
                        "problems": parse_problems("la"),
                        "slides": scan_la_slides(),
                        "mocks": scan_folder(LA_ROOT_DIR, os.path.join(LA_FINAL_DIR, "mocks")),
                        "past_exams": [],
                        "progress": la_prog,
                    },
                },
            }
            return self.send_json(state)

        if path == "/api/notes":
            qs = urllib.parse.parse_qs(parsed.query)
            subj = qs.get("subject", ["am"])[0]
            if subj not in SUBJECTS_META:
                subj = "am"
            notes_path = SUBJECTS_META[subj]["notes_path"]
            content = ""
            if os.path.exists(notes_path):
                with open(notes_path, "r", encoding="utf-8") as f:
                    content = f.read()
            return self.send_json({"subject": subj, "content": content})

        if path == "/api/grading":
            qs = urllib.parse.parse_qs(parsed.query)
            subj_id = qs.get("subject", ["la"])[0]
            if subj_id not in SUBJECTS_META:
                subj_id = "la"
            gpath = SUBJECTS_META[subj_id]["grading_path"]
            content = ""
            if os.path.exists(gpath):
                with open(gpath, "r", encoding="utf-8") as f:
                    content = f.read()
            return self.send_json({"subject": subj_id, "content": content})

        if path.startswith("/files/"):
            rest = path[len("/files/"):]
            parts = rest.split("/", 1)
            if len(parts) == 2 and parts[0] in SUBJECTS_META:
                subj, rel = parts[0], parts[1]
            else:
                subj, rel = "la", rest
            full = safe_resolve(subj, rel)
            if not full:
                return self.send_json({"error": "File not found"}, 404)
            return self.send_file(full, inline=True)

        if parsed.path == "/api/shutdown":
            self.send_json({"ok": True, "message": "shutting down"})
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return

        self.send_json({"error": "Not found"}, 404)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length).decode("utf-8") if length > 0 else "{}"
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError:
            return self.send_json({"error": "Invalid JSON"}, 400)

        if parsed.path == "/api/progress":
            subj = payload.get("subject", "la")
            if subj not in SUBJECTS_META:
                return self.send_json({"error": "Invalid subject"}, 400)

            with LOCK:
                if os.path.exists(PROGRESS_PATH):
                    with open(PROGRESS_PATH, "r", encoding="utf-8") as f:
                        raw_data = json.load(f)
                    data, _ = ensure_progress_schema(raw_data)
                else:
                    data = default_root_progress()

                s_data = data["subjects"][subj]
                for key in (
                    "schedule_checks",
                    "problem_status",
                    "problem_notes",
                    "module_mastery",
                    "mock_scores",
                ):
                    if key in payload:
                        if isinstance(payload[key], dict) and isinstance(s_data.get(key), dict):
                            s_data[key].update(payload[key])
                        else:
                            s_data[key] = payload[key]

                save_progress_unlocked(data)
                if "schedule_checks" in payload:
                    sync_schedule_markdown(subj, s_data["schedule_checks"])
            return self.send_json({"ok": True, "subject": subj, "progress": s_data})

        if parsed.path == "/api/open-file":
            subj = payload.get("subject", "la")
            rel = payload.get("relpath", "")
            full = safe_resolve(subj, rel)
            if not full:
                return self.send_json({"error": "File not found"}, 404)
            try:
                os.startfile(full)
                return self.send_json({"ok": True, "opened": full})
            except Exception as e:
                return self.send_json({"error": str(e)}, 500)

        if parsed.path == "/api/shutdown":
            self.send_json({"ok": True, "message": "shutting down"})
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return

        self.send_json({"error": "Not found"}, 404)


def main():
    parser = argparse.ArgumentParser(description="期末备考多科统一作战台")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--open", action="store_true", help="启动后自动打开浏览器")
    args = parser.parse_args()

    url = f"http://{args.host}:{args.port}"
    try:
        server = ThreadingHTTPServer((args.host, args.port), DashboardHandler)
    except OSError:
        if args.open:
            webbrowser.open(url)
        return

    if sys.stdout is not None:
        print("==================================================")
        print("  期末备考多科统一作战台已启动")
        print(f"  访问地址: {url}")
        print(f"  高数目录: {AM_ROOT_DIR}")
        print(f"  高代目录: {LA_ROOT_DIR}")
        print("  按 Ctrl+C 停止服务")
        print("==================================================")
    if args.open:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        if sys.stdout is not None:
            print("\n服务已停止。")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
