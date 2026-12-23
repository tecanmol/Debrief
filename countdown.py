import argparse
import calendar
import os
from datetime import date

import requests 

topic = os.environ.get("NTFY_TOPIC", "countInt-alertsApril")


def send_ntfy(topic, message, title="What did you do today??"):
    requests.post(
        f"https://ntfy.sh/{topic}",
        data=f"{message}".encode(encoding="utf-8"),
        headers={
            "Title": title,
            "Actions": "view, Debrief, https://debrief.localplayer.dev/",
        },
    )


def fetch_open_loops():
    url = os.environ.get("SUPABASE_URL")
    key = os.environ.get("SUPABASE_ANON_KEY")
    if not url or not key:
        return []
    try:
        res = requests.get(
            f"{url}/rest/v1/open_loops",
            params={"status": "eq.open", "select": "text,created_at",
                    "order": "created_at.asc"},
            headers={"apikey": key, "Authorization": f"Bearer {key}"},
            timeout=10,
        )
        res.raise_for_status()
        return res.json()
    except Exception as e:
        print("open loops fetch failed:", e)
        return []


def days_until_monthEnd():
    today = date.today()
    last_day = calendar.monthrange(today.year, today.month)[1]  # e.g. 31 for Aug, 30 for Sep
    target = date(today.year, today.month, last_day)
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

    days_left, target = days_until_monthEnd()
    target_str = f"{target.strftime('%B')} {target.day}"

    if days_left == 0:
        message = f"Today is {target_str} ⁉️"
    elif days_left == 1:
        message = f"⏳ 1 day left until {target_str}!"
    else:
        message = f"⏳ {days_left} days left until {target_str}!"

    loops = fetch_open_loops()
    if loops:
        oldest = loops[0]["text"]
        message += f"\n↻ {len(loops)} open loop(s). Oldest: {oldest}"

    send_ntfy(topic, message)


if __name__ == "__main__":
    main()
