import os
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

    if not rows:
        message = "No entries this week. One voice note tonight restarts the streak."
    else:
        days = "\n".join(
            f"[{r['journal_entries']['entry_date']}] energy {r['energy']}/5, {r['mood']}: {r['summary']}"
            for r in rows)
        loop_lines = "\n".join(f"- ({l['status']}) {l['text']}" for l in loops) or "none"
        prompt = f"""Write Anmol's weekly journal debrief from these entries. Under 180 words.
Sections: "This week" (themes, 2-3 sentences), "Energy" (pattern, 1 sentence),
"Loops" (closed vs still open, name the oldest open one), "Next week" (one gentle suggestion).
Only use facts below. Refer to him as Anmol.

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
