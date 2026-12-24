import argparse
import calendar
import os
from datetime import datetime, timedelta, timezone

import requests

IST = timezone(timedelta(hours=5, minutes=30))
topic = os.environ["NTFY_TOPIC"]


def today_ist():
    return datetime.now(IST).date()


def send_ntfy(topic, message, title="What did you do today??"):
    requests.post(
        f"https://ntfy.sh/{topic}",
        data=f"{message}".encode(encoding="utf-8"),
        headers={
            "Title": title,
            "Actions": "view, Debrief, https://debrief.localplayer.dev/?action=record#today",
        },
    )


def fetch_recent_open_loops(today):
    url = os.environ.get("SUPABASE_URL")
    key = os.environ.get("SUPABASE_ANON_KEY")
    if not url or not key:
        return []
    two_days_ago = (today - timedelta(days=2)).isoformat()
    yesterday = (today - timedelta(days=1)).isoformat()
    try:
        res = requests.get(
            f"{url}/rest/v1/open_loops",
            params=[
                ("status", "eq.open"),
                ("select", "text,created_at,journal_entries!inner(entry_date)"),
                ("journal_entries.entry_date", f"gte.{two_days_ago}"),
                ("journal_entries.entry_date", f"lte.{yesterday}"),
                ("order", "created_at.asc"),
            ],
            headers={"apikey": key, "Authorization": f"Bearer {key}"},
            timeout=10,
        )
        res.raise_for_status()
        return res.json()
    except Exception as e:
        print("open loops fetch failed:", e)
        return []


def fetch_recent_summary(today):
    url = os.environ.get("SUPABASE_URL")
    key = os.environ.get("SUPABASE_ANON_KEY")
    if not url or not key:
        return None
    two_days_ago = (today - timedelta(days=2)).isoformat()
    yesterday = (today - timedelta(days=1)).isoformat()
    try:
        res = requests.get(
            f"{url}/rest/v1/extractions",
            params=[
                ("select", "summary,journal_entries!inner(entry_date)"),
                ("journal_entries.entry_date", f"gte.{two_days_ago}"),
                ("journal_entries.entry_date", f"lte.{yesterday}"),
            ],
            headers={"apikey": key, "Authorization": f"Bearer {key}"},
            timeout=10,
        )
        res.raise_for_status()
        rows = res.json()
        if not rows:
            return None
        rows.sort(key=lambda r: r["journal_entries"]["entry_date"], reverse=True)
        return rows[0]["summary"]
    except Exception as e:
        print("recent summary fetch failed:", e)
        return None


def days_until_monthEnd(today):
    last_day = calendar.monthrange(today.year, today.month)[1]  # e.g. 31 for Aug, 30 for Sep
    target = today.replace(day=last_day)
    return (target - today).days, target


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--test",
        action="store_true",
        help="Send a one-off test notification instead of the real countdown",
    )
    args = parser.parse_args()

    if args.test:
        send_ntfy(
            topic,
            "✅ Countdown notifier is wired up and will run on schedule from here.",
            title="Test ping",
        )
        return

    today = today_ist()
    days_left, target = days_until_monthEnd(today)
    target_str = f"{target.strftime('%B')} {target.day}"

    loops = fetch_recent_open_loops(today)
    if loops:
        message = f"Still open: {loops[0]['text']}\nAny movement today? Record it."
    elif (summary := fetch_recent_summary(today)):
        message = f"Recently: {summary}\nWhat happened today?"
    else:
        message = "What did you do today??"

    if days_left == 0:
        message += f"\nToday is {target_str} ⁉️"
    elif days_left == 1:
        message += f"\n⏳ 1 day left until {target_str}!"
    else:
        message += f"\n⏳ {days_left} days left until {target_str}!"

    send_ntfy(topic, message)


if __name__ == "__main__":
    main()
