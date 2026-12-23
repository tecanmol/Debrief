import os
from collections import defaultdict
from datetime import date, timedelta

import requests

SUPABASE_URL = os.environ["SUPABASE_URL"]
ANON = os.environ["SUPABASE_ANON_KEY"]
GEMINI = os.environ["GEMINI_API_KEY"]
TOPIC = os.environ["NTFY_TOPIC"]
HEADERS = {"apikey": ANON, "Authorization": f"Bearer {ANON}"}


def get(path, params):
    r = requests.get(f"{SUPABASE_URL}/rest/v1/{path}", params=params, headers=HEADERS, timeout=20)
    r.raise_for_status()
    return r.json()


def compute_pattern_note():
    try:
        all_rows = get("extractions", {"select": "energy,topics,people,projects"})
    except Exception as e:
        print("pattern fetch failed:", e)
        return ""
    groups = defaultdict(list)
    for r in all_rows:
        energy = r.get("energy")
        if energy is None:
            continue
        for t in (r.get("topics") or []) + (r.get("people") or []) + (r.get("projects") or []):
            groups[t].append(energy)
    insights = [(t, sum(v) / len(v), len(v)) for t, v in groups.items() if len(v) >= 3]
    if not insights:
        return ""
    insights.sort(key=lambda x: x[1], reverse=True)
    top = insights[0]
    bottom = insights[-1]
    parts = [f"Computed: energy averages {top[1]:.1f}/5 on days mentioning {top[0]} (n={top[2]})"]
    if bottom[0] != top[0]:
        parts.append(f"and {bottom[1]:.1f}/5 on days mentioning {bottom[0]} (n={bottom[2]})")
    return " ".join(parts) + "."


def main():
    since = (date.today() - timedelta(days=7)).isoformat()
    rows = get("extractions", {
        "select": "summary,mood,energy,people,projects,topics,open_loops,journal_entries!inner(entry_date)",
        "journal_entries.entry_date": f"gte.{since}",
    })
    rows.sort(key=lambda r: r["journal_entries"]["entry_date"])
    loops = get("open_loops", {
        "select": "text,status,created_at,resolved_at",
        "or": f"(status.eq.open,resolved_at.gte.{since})",
    })
    pattern_note = compute_pattern_note()

    if not rows:
        message = "No entries this week. One voice note tonight restarts the streak."
    else:
        days = "\n".join(
            f"[{r['journal_entries']['entry_date']}] energy {r['energy']}/5, {r['mood']}: {r['summary']}"
            for r in rows)
        loop_lines = "\n".join(f"- ({l['status']}) {l['text']}" for l in loops) or "none"
        pattern_block = f"\nPattern data (include one pattern line only if n>=3, state n):\n{pattern_note}\n" if pattern_note else ""
        prompt = f"""Write Anmol's weekly journal debrief from these entries. Under 180 words.
Sections: "This week" (themes, 2-3 sentences), "Energy" (pattern, 1 sentence),
"Loops" (closed vs still open, name the oldest open one), "Next week" (one gentle suggestion).
Only use facts below. Refer to him as Anmol.
{pattern_block}
Entries:
{days}

Open loops:
{loop_lines}"""
        r = requests.post(
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
            headers={"x-goog-api-key": GEMINI},
            json={"contents": [{"parts": [{"text": prompt}]}],
                  "generationConfig": {"temperature": 0.3}},
            timeout=60)
        r.raise_for_status()
        message = r.json()["candidates"][0]["content"]["parts"][0]["text"]

    requests.post(f"https://ntfy.sh/{TOPIC}", data=message.encode("utf-8"),
                  headers={"Title": "Your weekly debrief",
                           "Click": "https://debrief.localplayer.dev/#ask"},
                  timeout=20).raise_for_status()
    print("weekly debrief sent")


if __name__ == "__main__":
    main()
