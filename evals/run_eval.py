import json, os, re, sys, time
import requests

URL = os.environ["SUPABASE_URL"]
KEY = os.environ["SUPABASE_ANON_KEY"]
REFUSAL = re.compile(
    r"(couldn't find|could not find|do not (contain|mention|include)"
    r"|doesn't mention|don't mention|no (journal )?entries|not mentioned)",
    re.I,
)
CITE = re.compile(r"\[\d{4}-\d{2}-\d{2}\]")

def ask(question):
    res = requests.post(
        f"{URL}/functions/v1/ask-debrief",
        json={"question": question},
        headers={"apikey": KEY, "Authorization": f"Bearer {KEY}"},
        timeout=60,
    )
    res.raise_for_status()
    return res.json()

def main():
    cases = json.load(open("evals/questions.json", encoding="utf-8"))
    hits = cites = refusals = answerable = refuse_cases = 0
    for c in cases:
        try:
            out = ask(c["q"])
        except Exception as e:
            print(f"ERROR  {c['q']}  -> {e}")
            continue
        answer = out.get("answer", "")
        sources = out.get("sources", [])
        got_dates = [s["entry_date"] for s in sources]
        top_sim = f"{sources[0]['similarity']:.3f}" if sources else "n/a"
        if c.get("should_refuse"):
            refuse_cases += 1
            ok = bool(REFUSAL.search(answer))
            refusals += ok
            print(f"{'PASS' if ok else 'FAIL'}  [refuse] {c['q']}  top_sim={top_sim}")
        else:
            answerable += 1
            expected = set(c["expected_dates"])
            found = expected & set(got_dates)
            hit = len(found) >= max(1, len(expected) // 2)
            hits += hit
            cited = bool(CITE.search(answer))
            cites += cited
            missing_kw = [k for k in c.get("must_contain", [])
                          if k.lower() not in answer.lower()]
            print(f"{'PASS' if hit and not missing_kw else 'FAIL'}  {c['q']}"
                  f"  top_sim={top_sim}"
                  f"  dates {sorted(found)}/{sorted(expected)}"
                  f"{'  missing: ' + str(missing_kw) if missing_kw else ''}"
                  f"{'' if cited else '  NO CITATIONS'}")
        time.sleep(2)  # be gentle with free-tier rate limits
    print(f"\nRetrieval hit: {hits}/{answerable}"
          f" · Cited: {cites}/{answerable}"
          f" · Refusals: {refusals}/{refuse_cases}")

if __name__ == "__main__":
    main()
